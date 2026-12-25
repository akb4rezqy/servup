import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { alertCooldownMs } from "./alerts";
import type { SiteRecord, Store } from "./store";

// Website checks. Each site is requested once a minute from this machine; a
// failure is tried again a few seconds later before it counts, so one lost
// packet does not wake anybody.

const CHECK_TIMEOUT_MS = 10 * 1000;
const CERT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SAVE_INTERVAL_MS = 5 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KEEP_HOURS = 30 * 24;
const MAX_INCIDENTS = 20;
// Days left at which an expiring certificate is announced.
const CERT_STAGES = [14, 7, 3, 1];

function envMs(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

interface CheckResult {
  at: number;
  ok: boolean;
  ms: number;
  status: number | null;
  error: string | null;
}

interface HourBucket {
  hour: number;
  ok: number;
  fail: number;
  // Sum over successful checks, for the average response time.
  ms: number;
}

interface Incident {
  from: number;
  to: number | null;
  error: string;
}

interface SiteHistory {
  hours: HourBucket[];
  incidents: Incident[];
  last: CheckResult | null;
  // 0 while the current outage has not been announced.
  notifiedAt: number;
  cert: { checkedAt: number; expiresAt: number; lifetimeMs: number; notifiedStage: number } | null;
}

function emptyHistory(): SiteHistory {
  return { hours: [], incidents: [], last: null, notifiedAt: 0, cert: null };
}

function describeError(err: unknown): string {
  if (err instanceof Error && err.name === "TimeoutError") {
    return `No answer within ${CHECK_TIMEOUT_MS / 1000} seconds`;
  }
  // fetch hides the reason ("fetch failed") in the cause.
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  const known: Record<string, string> = {
    ENOTFOUND: "Domain name not found",
    EAI_AGAIN: "Domain name lookup failed",
    ECONNREFUSED: "Connection refused",
    ECONNRESET: "Connection was reset",
    CERT_HAS_EXPIRED: "SSL certificate has expired",
    ERR_TLS_CERT_ALTNAME_INVALID: "SSL certificate is for another domain",
    DEPTH_ZERO_SELF_SIGNED_CERT: "SSL certificate is self-signed",
  };
  return (
    known[cause?.code ?? ""] ??
    cause?.message ??
    (err instanceof Error ? err.message : "Request failed")
  );
}

async function request(url: string): Promise<CheckResult> {
  const at = Date.now();
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "Servup-Uptime/1.0", "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    void response.body?.cancel().catch(() => undefined);
    // A sign-in wall or bot check still proves the site answers.
    const ok = response.status < 400 || response.status === 401 || response.status === 403;
    return {
      at,
      ok,
      ms: Date.now() - at,
      status: response.status,
      error: ok ? null : `HTTP ${response.status}`,
    };
  } catch (err) {
    return { at, ok: false, ms: Date.now() - at, status: null, error: describeError(err) };
  }
}

function readCertificate(url: string): Promise<{ expiresAt: number; lifetimeMs: number } | null> {
  const { protocol, hostname, port } = new URL(url);
  if (protocol !== "https:") return Promise.resolve(null);
  const host = hostname.replace(/^\[|\]$/g, "");
  return new Promise((resolve) => {
    const socket = tls.connect({
      host,
      port: Number(port) || 443,
      servername: net.isIP(host) ? undefined : host,
      // Only the dates are read here; request() does the verifying.
      rejectUnauthorized: false,
      timeout: CHECK_TIMEOUT_MS,
    });
    const finish = (value: { expiresAt: number; lifetimeMs: number } | null) => {
      socket.destroy();
      resolve(value);
    };
    socket.once("secureConnect", () => {
      const cert = socket.getPeerCertificate();
      const expiresAt = Date.parse(cert.valid_to);
      const lifetimeMs = expiresAt - Date.parse(cert.valid_from);
      finish(Number.isFinite(lifetimeMs) ? { expiresAt, lifetimeMs } : null);
    });
    socket.once("timeout", () => finish(null));
    socket.once("error", () => finish(null));
  });
}

// The announcement stage a certificate is in, or 0. Short-lived certificates
// (some last six days) are normally renewed late, so stages longer than a
// third of the lifetime do not apply.
export function certStage(expiresAt: number, lifetimeMs: number, now: number): number {
  const daysLeft = (expiresAt - now) / DAY_MS;
  const stages = CERT_STAGES.filter((days) => days * DAY_MS <= lifetimeMs / 3 || days === 1);
  return stages.filter((days) => daysLeft <= days).pop() ?? 0;
}

export class UptimeMonitor {
  private readonly filePath: string;
  private readonly history: Map<string, SiteHistory>;
  private readonly running = new Map<string, Promise<void>>();
  private savedAt = 0;

  constructor(
    private readonly store: Store,
    dataDir: string,
    // Resolves to false when the message could not be sent.
    private readonly notify: (text: string) => Promise<boolean>,
  ) {
    this.filePath = path.join(dataDir, "uptime.json");
    this.history = this.load();
  }

  private load(): Map<string, SiteHistory> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Record<
        string,
        SiteHistory
      >;
      return new Map(
        Object.entries(parsed).map(([id, entry]) => [id, { ...emptyHistory(), ...entry }]),
      );
    } catch {
      // Missing or corrupt history starts empty rather than stopping checks.
      return new Map();
    }
  }

  private save(): void {
    this.savedAt = Date.now();
    const known = new Set(this.store.sites.map((site) => site.id));
    for (const id of [...this.history.keys()]) if (!known.has(id)) this.history.delete(id);
    try {
      const tmpPath = `${this.filePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(Object.fromEntries(this.history)), { mode: 0o600 });
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error("Could not save uptime history:", err);
    }
  }

  start(): void {
    void this.poll();
    setInterval(() => void this.poll(), envMs("UPTIME_POLL_MS", 60 * 1000)).unref();
  }

  private async poll(): Promise<void> {
    await Promise.all(
      this.store.sites.filter((site) => !site.paused).map((site) => this.check(site.id)),
    );
    if (Date.now() - this.savedAt >= SAVE_INTERVAL_MS) this.save();
  }

  check(siteId: string): Promise<void> {
    const existing = this.running.get(siteId);
    if (existing) return existing;
    const run = this.checkSite(siteId)
      .catch((err) => console.error("Uptime check failed:", err))
      .finally(() => this.running.delete(siteId));
    this.running.set(siteId, run);
    return run;
  }

  // Drops what was recorded, for a site whose address changed.
  reset(siteId: string): void {
    this.history.delete(siteId);
    this.save();
  }

  // A paused site is not down, it is unknown: close the open outage quietly.
  pause(siteId: string): void {
    const entry = this.history.get(siteId);
    if (entry) {
      if (entry.incidents[0]?.to === null) entry.incidents[0].to = Date.now();
      entry.notifiedAt = 0;
      entry.last = null;
    }
    this.save();
  }

  private async checkSite(siteId: string): Promise<void> {
    const site = this.store.sites.find((entry) => entry.id === siteId);
    if (!site) return;
    let result = await request(site.url);
    if (!result.ok) {
      const first = result.at;
      await new Promise((resolve) => setTimeout(resolve, envMs("UPTIME_RETRY_MS", 5000)));
      result = await request(site.url);
      if (!result.ok) result.at = first;
    }
    const known = this.history.get(siteId)?.cert ?? null;
    const cert =
      !known || Date.now() - known.checkedAt >= CERT_INTERVAL_MS
        ? await readCertificate(site.url)
        : null;

    // Edited, paused, or deleted while the request was under way.
    const current = this.store.sites.find((entry) => entry.id === siteId);
    if (!current || current.paused || current.url !== site.url) return;
    const entry = this.history.get(siteId) ?? emptyHistory();
    this.history.set(siteId, entry);
    if (cert) {
      const renewed = known?.expiresAt !== cert.expiresAt;
      entry.cert = {
        ...cert,
        checkedAt: Date.now(),
        notifiedStage: renewed ? 0 : (known?.notifiedStage ?? 0),
      };
    }
    this.record(entry, result);
    await this.announce(current, entry, result);
    await this.announceCertificate(current, entry);
  }

  private record(entry: SiteHistory, result: CheckResult): void {
    entry.last = result;
    const hour = Math.floor(result.at / HOUR_MS);
    let bucket = entry.hours.at(-1);
    if (bucket?.hour !== hour) {
      bucket = { hour, ok: 0, fail: 0, ms: 0 };
      entry.hours.push(bucket);
      entry.hours = entry.hours.filter((item) => item.hour > hour - KEEP_HOURS);
    }
    if (result.ok) {
      bucket.ok += 1;
      bucket.ms += result.ms;
    } else {
      bucket.fail += 1;
    }
  }

  private async announce(site: SiteRecord, entry: SiteHistory, result: CheckResult): Promise<void> {
    const open = entry.incidents[0]?.to === null ? entry.incidents[0] : null;
    const name = `Site: ${site.name} (${site.url})`;
    if (result.ok) {
      if (!open) return;
      open.to = result.at;
      const announced = entry.notifiedAt > 0;
      entry.notifiedAt = 0;
      this.save();
      if (announced) {
        const minutes = Math.max(1, Math.round((open.to - open.from) / 60000));
        await this.notify(`Servup: site is back up\n${name}\nDown for: ${minutes} min`);
      }
      return;
    }
    const error = result.error ?? "Unknown error";
    const incident = open ?? { from: result.at, to: null, error };
    incident.error = error;
    if (!open) {
      entry.incidents.unshift(incident);
      entry.incidents.length = Math.min(entry.incidents.length, MAX_INCIDENTS);
      this.save();
    }
    const reminder = entry.notifiedAt > 0;
    if (reminder && Date.now() - entry.notifiedAt < alertCooldownMs()) return;
    const sent = await this.notify(
      `Servup: site is ${reminder ? "still down" : "down"}\n${name}\nProblem: ${error}\nSince: ${new Date(incident.from).toISOString()}`,
    );
    // A pause during sending has closed the incident already.
    if (sent && incident.to === null) {
      entry.notifiedAt = Date.now();
      this.save();
    }
  }

  private async announceCertificate(site: SiteRecord, entry: SiteHistory): Promise<void> {
    const { cert } = entry;
    if (!cert) return;
    const now = Date.now();
    const stage = certStage(cert.expiresAt, cert.lifetimeMs, now);
    if (stage === 0 || (cert.notifiedStage > 0 && cert.notifiedStage <= stage)) return;
    // Already expired is reported as an outage by the check itself.
    if (cert.expiresAt <= now) return;
    const days = Math.ceil((cert.expiresAt - now) / DAY_MS);
    const sent = await this.notify(
      `Servup: SSL certificate expires in ${days} ${days === 1 ? "day" : "days"}\nSite: ${site.name} (${site.url})\nExpires: ${new Date(cert.expiresAt).toISOString()}`,
    );
    if (sent) {
      cert.notifiedStage = stage;
      this.save();
    }
  }

  view(site: SiteRecord) {
    const entry = this.history.get(site.id) ?? emptyHistory();
    const nowHour = Math.floor(Date.now() / HOUR_MS);
    const uptime = (hours: number): number | null => {
      let ok = 0;
      let total = 0;
      for (const bucket of entry.hours) {
        if (bucket.hour <= nowHour - hours) continue;
        ok += bucket.ok;
        total += bucket.ok + bucket.fail;
      }
      return total === 0 ? null : (ok / total) * 100;
    };
    const byHour = new Map(entry.hours.map((bucket) => [bucket.hour, bucket]));
    const iso = (time: number) => new Date(time).toISOString();
    return {
      id: site.id,
      name: site.name,
      url: site.url,
      status: site.paused ? "paused" : !entry.last ? "pending" : entry.last.ok ? "up" : "down",
      last: entry.last ? { ...entry.last, at: iso(entry.last.at) } : null,
      certExpiresAt: entry.cert ? iso(entry.cert.expiresAt) : null,
      certWarning: entry.cert
        ? certStage(entry.cert.expiresAt, entry.cert.lifetimeMs, Date.now()) > 0
        : false,
      uptime: { day: uptime(24), week: uptime(7 * 24), month: uptime(KEEP_HOURS) },
      // Oldest first; null where nothing was checked.
      hours: Array.from({ length: 24 }, (_, index) => {
        const hour = nowHour - 23 + index;
        const bucket = byHour.get(hour);
        return {
          at: iso(hour * HOUR_MS),
          ok: bucket?.ok ?? 0,
          fail: bucket?.fail ?? 0,
          averageMs: bucket?.ok ? Math.round(bucket.ms / bucket.ok) : null,
        };
      }),
      incidents: entry.incidents.slice(0, 5).map((incident) => ({
        from: iso(incident.from),
        to: incident.to === null ? null : iso(incident.to),
        error: incident.error,
      })),
    };
  }
}

export function newSite(name: string, url: string): SiteRecord {
  return { id: crypto.randomUUID(), name, url, paused: false, createdAt: new Date().toISOString() };
}
