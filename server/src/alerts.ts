import type { Metrics } from "./parsers";
import { decryptCredential } from "./security";
import type { ServerRecord, Store } from "./store";

// What the poller needs from the fleet overview; app.ts supplies the real
// implementation so alerts and the UI judge "offline" the same way.
export interface AlertOverview {
  status: "online" | "offline";
  metrics: Metrics | null;
  error: string | null;
}

const DEFAULT_POLL_MS = 60 * 1000;
const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000;
const SEND_TIMEOUT_MS = 10 * 1000;

function envMs(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// The poll cadence doubles as the monitoring sample cadence, so the metrics
// recorder needs the same number the poller runs on.
export function pollIntervalMs(): number {
  return envMs("ALERT_POLL_MS", DEFAULT_POLL_MS);
}

export function alertCooldownMs(): number {
  return envMs("ALERT_COOLDOWN_MS", DEFAULT_COOLDOWN_MS);
}

// The token only ever appears in the request URL path, which Telegram
// requires. It is never logged, audited, or included in error messages.
export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
): Promise<void> {
  const base = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(
    /\/+$/,
    "",
  );
  let response: Response;
  try {
    response = await fetch(`${base}/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "network error";
    throw new Error(`Could not reach the Telegram API: ${detail}`);
  }
  let body: { ok?: boolean; description?: string } | null = null;
  try {
    body = (await response.json()) as { ok?: boolean; description?: string };
  } catch {
    body = null;
  }
  if (!response.ok || body?.ok !== true) {
    const description = body?.description ?? `HTTP ${response.status}`;
    throw new Error(`Telegram rejected the message: ${description}`);
  }
}

interface Problem {
  key: string;
  summary: string;
}

interface ActiveProblem {
  summary: string;
  since: number;
  lastNotifiedAt: number;
}

function percent(used: number, total: number): number {
  if (!total || total <= 0) return 0;
  return (used / total) * 100;
}

export class AlertEngine {
  // serverId -> problem key -> state. In memory only: after a restart a
  // still-broken server alerts once more, which beats silently forgetting it.
  private readonly active = new Map<string, Map<string, ActiveProblem>>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;

  constructor(
    private readonly store: Store,
    private readonly overviewFor: (server: ServerRecord) => Promise<AlertOverview>,
    // Called with every poll result, alerting configured or not: this is
    // where monitoring history gets its samples.
    private readonly onSample?: (server: ServerRecord, overview: AlertOverview) => void,
  ) {}

  start(): void {
    if (this.timer) return;
    // Poll once right away so history and alert state start from boot,
    // not one interval later.
    void this.poll();
    this.timer = setInterval(() => {
      void this.poll();
    }, pollIntervalMs());
    // Alerts must never keep the process alive on their own.
    this.timer.unref();
  }

  private credentials(): { botToken: string; chatId: string } | null {
    const settings = this.store.alerts;
    if (!settings.botTokenEncrypted || !settings.chatId) return null;
    try {
      return {
        botToken: decryptCredential(settings.botTokenEncrypted, this.store.masterKey),
        chatId: settings.chatId,
      };
    } catch {
      return null;
    }
  }

  // For other monitors, such as website checks. False when Telegram is not
  // set up or did not take the message.
  async send(text: string): Promise<boolean> {
    const credentials = this.credentials();
    return credentials ? this.notify(credentials, text) : false;
  }

  private currentProblems(overview: AlertOverview): Problem[] {
    const settings = this.store.alerts;
    const problems: Problem[] = [];
    if (overview.status === "offline") {
      if (settings.offline) {
        problems.push({
          key: "offline",
          summary: `Server is unreachable over SSH${overview.error ? `: ${overview.error}` : ""}`,
        });
      }
      // Thresholds need metrics; offline already says everything there is.
      return problems;
    }
    const metrics = overview.metrics;
    if (!metrics) return problems;
    if (settings.cpuEnabled && metrics.cpuPercent >= settings.cpuThreshold) {
      problems.push({
        key: "cpu",
        summary: `CPU at ${metrics.cpuPercent.toFixed(1)}% (threshold ${settings.cpuThreshold}%)`,
      });
    }
    const memoryPercent = percent(metrics.memoryUsedBytes, metrics.memoryTotalBytes);
    if (settings.memoryEnabled && memoryPercent >= settings.memoryThreshold) {
      problems.push({
        key: "memory",
        summary: `Memory at ${memoryPercent.toFixed(1)}% (threshold ${settings.memoryThreshold}%)`,
      });
    }
    const diskPercent = percent(metrics.diskUsedBytes, metrics.diskTotalBytes);
    if (settings.diskEnabled && diskPercent >= settings.diskThreshold) {
      problems.push({
        key: "disk",
        summary: `Disk at ${diskPercent.toFixed(1)}% (threshold ${settings.diskThreshold}%)`,
      });
    }
    return problems;
  }

  async poll(): Promise<void> {
    if (this.polling) return;
    // No Telegram credentials only silences notifications; the poll still
    // runs so monitoring history keeps recording.
    const credentials = this.credentials();
    this.polling = true;
    try {
      const cooldownMs = alertCooldownMs();
      const servers = this.store.listServers();
      const knownIds = new Set(servers.map((server) => server.id));
      for (const serverId of [...this.active.keys()]) {
        if (!knownIds.has(serverId)) this.active.delete(serverId);
      }
      for (const server of servers) {
        const overview = await this.overviewFor(server);
        try {
          this.onSample?.(server, overview);
        } catch {
          // Recording a sample must never break alerting.
        }
        if (credentials) {
          await this.evaluate(server, overview, credentials, cooldownMs);
        }
      }
    } catch {
      // A failed poll retries next interval; alerting must not crash the app.
    } finally {
      this.polling = false;
    }
  }

  private async evaluate(
    server: ServerRecord,
    overview: AlertOverview,
    credentials: { botToken: string; chatId: string },
    cooldownMs: number,
  ): Promise<void> {
    const now = Date.now();
    const problems = this.currentProblems(overview);
    let state = this.active.get(server.id);
    if (!state) {
      state = new Map();
      this.active.set(server.id, state);
    }
    const currentKeys = new Set(problems.map((problem) => problem.key));

    for (const problem of problems) {
      const existing = state.get(problem.key);
      if (!existing) {
        const sent = await this.notify(
          credentials,
          `Fleetdeck alert\nServer: ${server.name} (${server.host})\nProblem: ${problem.summary}\nTime: ${new Date(now).toISOString()}`,
        );
        // Record the problem even when sending failed, but leave
        // lastNotifiedAt at 0 so the next poll retries instead of waiting
        // out the cooldown in silence.
        state.set(problem.key, {
          summary: problem.summary,
          since: now,
          lastNotifiedAt: sent ? now : 0,
        });
      } else {
        existing.summary = problem.summary;
        if (now - existing.lastNotifiedAt >= cooldownMs) {
          const sent = await this.notify(
            credentials,
            `Fleetdeck alert (still ongoing)\nServer: ${server.name} (${server.host})\nProblem: ${problem.summary}\nSince: ${new Date(existing.since).toISOString()}\nTime: ${new Date(now).toISOString()}`,
          );
          if (sent) existing.lastNotifiedAt = now;
        }
      }
    }

    for (const [key, existing] of [...state.entries()]) {
      if (currentKeys.has(key)) continue;
      state.delete(key);
      // Only announce recovery for problems that were actually announced;
      // a problem whose alert never got out needs no all-clear.
      if (existing.lastNotifiedAt > 0) {
        await this.notify(
          credentials,
          `Fleetdeck recovered\nServer: ${server.name} (${server.host})\nResolved: ${existing.summary}\nTime: ${new Date(now).toISOString()}`,
        );
      }
    }
  }

  private async notify(
    credentials: { botToken: string; chatId: string },
    text: string,
  ): Promise<boolean> {
    try {
      await sendTelegramMessage(credentials.botToken, credentials.chatId, text);
      return true;
    } catch {
      return false;
    }
  }
}
