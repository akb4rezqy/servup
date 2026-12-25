import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import express, { type NextFunction, type Request, type Response } from "express";
import type { SFTPWrapper, Stats } from "ssh2";
import { WebSocketServer, type WebSocket } from "ws";
import { AlertEngine, pollIntervalMs, sendTelegramMessage } from "./alerts";
import {
  AppHttpError,
  AppsEngine,
  publicApp,
  validateAppInput,
  type AppStatus,
} from "./apps";
import {
  classifyMongoOperation,
  classifyStatement,
  DbHttpError,
  openDbSession,
  validateMongoDocument,
  type DbSession,
} from "./database";
import {
  buildServerContext,
  buildSystemPrompt,
  classifyCommand,
  CopilotHttpError,
  historyToTurns,
  isDestructiveCommand,
  listProviderModels,
  messageSegments,
  ProposalStreamParser,
  runsAutomatically,
  streamChatCompletion,
  testProvider,
  truncateCommandOutput,
  type ProviderConfig,
} from "./copilot";
import { DiskCleaner, DiskHttpError } from "./disk";
import { isHistoryRange, MetricsStore } from "./metrics";
import {
  isValidCronSchedule,
  parseCronEntries,
  parseDockerContainers,
  parseDockerImages,
  parseMetrics,
  parseNginxSite,
  parsePorts,
  parseProcesses,
  parseScreenSessions,
  parseSystemdUnits,
  type CronEntry,
  type Metrics,
  type NginxSite,
} from "./parsers";
import {
  decryptCredential,
  encryptCredential,
  hashPassword,
  hashSessionToken,
  newSessionToken,
  verifyPassword,
} from "./security";
import { connectOnce, SshPool } from "./ssh";
import {
  hashRecoveryCode,
  newRecoveryCodes,
  newTotpSecret,
  totpUri,
  verifyTotp,
} from "./totp";
import {
  APPROVAL_MODES,
  Store,
  AI_PROVIDERS,
  type AiConnection,
  type AiProvider,
  type AiSelection,
  type ApprovalMode,
  type AlertSettings,
  type AppRecord,
  type AuthType,
  type CommandClass,
  type CopilotMessage,
  type CopilotProposal,
  type DbConnectionRecord,
  type DbEngine,
  type ServerRecord,
  type SiteRecord,
} from "./store";
import { newSite, UptimeMonitor } from "./uptime";

const SESSION_COOKIE = "fleetdeck_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
// Wrong codes after a correct password, counted across all addresses, so a
// leaked password cannot be paired with guessing from many IPs.
const TWO_FACTOR_MAX_FAILURES = 20;
const TWO_FACTOR_BUCKET = "two-factor";
const TWO_FACTOR_SETUP_TTL_MS = 10 * 60 * 1000;
const FLEET_CACHE_MS = 10 * 1000;
const FLEET_ERROR_CACHE_MS = 5 * 1000;

const UNIT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.@:-]*\.service$/;
const SCREEN_SESSION_PATTERN = /^[0-9]+\.[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const CONTAINER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const NGINX_SITE_PATTERN =
  /^\/etc\/nginx\/(?:sites-enabled|conf\.d)\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const CRON_ENTRY_ID_PATTERN = /^user:(\d+):([a-f0-9]{16})$/;

// One round trip for every metric. CPU percent needs two /proc/stat samples,
// so the script sleeps briefly between reads instead of the client polling twice.
const METRICS_SCRIPT = [
  "hostname_value=$(hostname 2>/dev/null || echo unknown)",
  "os_value=$(. /etc/os-release 2>/dev/null; echo \"$PRETTY_NAME\")",
  "kernel_value=$(uname -r 2>/dev/null)",
  "uptime_value=$(cut -d. -f1 /proc/uptime 2>/dev/null)",
  "set -- $(cut -d' ' -f1-3 /proc/loadavg 2>/dev/null)",
  "load1=$1; load5=$2; load15=$3",
  "cpu_count=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null)",
  "set -- $(head -n1 /proc/stat); shift",
  "total1=0; for v in \"$@\"; do total1=$((total1+v)); done; idle1=$(($4+$5))",
  "sleep 0.5",
  "set -- $(head -n1 /proc/stat); shift",
  "total2=0; for v in \"$@\"; do total2=$((total2+v)); done; idle2=$(($4+$5))",
  "cpu_percent=$(awk -v t1=$total1 -v t2=$total2 -v i1=$idle1 -v i2=$idle2 'BEGIN { dt=t2-t1; if (dt<=0) print 0; else printf \"%.1f\", (1-(i2-i1)/dt)*100 }')",
  "set -- $(awk '/^MemTotal:/ {t=$2} /^MemAvailable:/ {a=$2} END {print t*1024; print (t-a)*1024}' /proc/meminfo)",
  "memory_total=$1; memory_used=$2",
  "set -- $(df -kP / 2>/dev/null | awk 'NR==2 {print $2*1024; print $3*1024}')",
  "disk_total=$1; disk_used=$2",
  // Counters of the default-route interface; the recorder turns successive
  // readings into rx/tx rates. No default route means no network sample.
  "net_iface=$(awk '$2 == \"00000000\" { print $1; exit }' /proc/net/route 2>/dev/null)",
  "net_rx=; net_tx=",
  "if [ -n \"$net_iface\" ]; then set -- $(awk -v iface=\"$net_iface:\" '$1 == iface { print $2; print $10 }' /proc/net/dev 2>/dev/null); net_rx=$1; net_tx=$2; fi",
  "echo \"hostname=$hostname_value\"",
  "echo \"os=$os_value\"",
  "echo \"kernel=$kernel_value\"",
  "echo \"uptimeSeconds=$uptime_value\"",
  "echo \"load1=$load1\"",
  "echo \"load5=$load5\"",
  "echo \"load15=$load15\"",
  "echo \"cpuCount=$cpu_count\"",
  "echo \"cpuPercent=$cpu_percent\"",
  "echo \"memoryTotalBytes=$memory_total\"",
  "echo \"memoryUsedBytes=$memory_used\"",
  "echo \"diskTotalBytes=$disk_total\"",
  "echo \"diskUsedBytes=$disk_used\"",
  "echo \"networkInterface=$net_iface\"",
  "echo \"networkRxBytes=$net_rx\"",
  "echo \"networkTxBytes=$net_tx\"",
].join("\n");

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type AsyncHandler = (req: Request, res: Response) => Promise<void>;

function handle(fn: AsyncHandler) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

function sanitize(server: ServerRecord) {
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    username: server.username,
    authType: server.authType,
    hostFingerprint: server.hostFingerprint,
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
    hasCredential: true,
  };
}

interface ServerInput {
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  credential: string;
}

function readString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  return typeof value === "string" ? value : "";
}

function validateServerInput(
  body: Record<string, unknown>,
  credentialRequired: boolean,
): ServerInput {
  const name = readString(body, "name").trim();
  const host = readString(body, "host").trim();
  const username = readString(body, "username").trim();
  const credential = readString(body, "credential");
  const authType = readString(body, "authType");
  const rawPort = body.port === undefined || body.port === "" ? 22 : Number(body.port);

  if (!name) throw new HttpError(400, "Server name is required");
  if (name.length > 100) throw new HttpError(400, "Server name is too long");
  if (!host) throw new HttpError(400, "Host is required");
  if (!/^[A-Za-z0-9._:-]+$/.test(host)) {
    throw new HttpError(400, "Host must be a hostname or IP address without spaces");
  }
  if (!username) throw new HttpError(400, "Username is required");
  if (/\s/.test(username) || username.startsWith("-")) {
    throw new HttpError(400, "Username must not contain spaces");
  }
  if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
    throw new HttpError(400, "Port must be an integer between 1 and 65535");
  }
  if (authType !== "key" && authType !== "password") {
    throw new HttpError(400, "authType must be \"key\" or \"password\"");
  }
  if (credentialRequired && !credential) {
    throw new HttpError(400, "Credential is required");
  }
  return { name, host, port: rawPort, username, authType, credential };
}

function parseCookies(req: http.IncomingMessage): Map<string, string> {
  const cookies = new Map<string, string>();
  const header = req.headers.cookie;
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    cookies.set(part.slice(0, eq).trim(), decodeURIComponent(part.slice(eq + 1).trim()));
  }
  return cookies;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

interface Overview {
  server: ReturnType<typeof sanitize>;
  status: "online" | "offline";
  metrics: Metrics | null;
  error: string | null;
  checkedAt: string;
  // CPU per minute for the last hour, for the fleet card sparkline.
  cpuSparkline: Array<number | null>;
}

export interface FleetdeckApp {
  app: express.Express;
  store: Store;
  attachWebSocket: (server: http.Server) => void;
}

// SameSite cookies are still sent from sibling subdomains, and WebSockets are not
// covered by CORS, so a browser's Origin must match the host it connected to.
// Clients that send no Origin are not browsers and carry no ambient cookies.
function isSameOrigin(req: http.IncomingMessage): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined) return true;
  if (!host) return false;
  try {
    return new URL(origin).host === host.toLowerCase();
  } catch {
    return false;
  }
}

export function createFleetdeck(dataDir: string): FleetdeckApp {
  const store = new Store(dataDir);
  const pool = new SshPool(store, (server) =>
    decryptCredential(server.credentialEncrypted, store.masterKey),
  );
  const metricsStore = new MetricsStore(store.dataDir, pollIntervalMs());
  const appsEngine = new AppsEngine(store, pool);

  const envPassword = process.env.DASHBOARD_PASSWORD;
  if (!store.admin && envPassword) {
    store.setAdminPasswordHash(hashPassword(envPassword));
    store.addAudit("auth.setup", "Admin password initialized from DASHBOARD_PASSWORD");
  }

  const app = express();
  app.disable("x-powered-by");
  // The server binds to loopback, so every request arrives via a local tunnel or
  // proxy. Trust only that hop so req.ip is the address it appended.
  app.set("trust proxy", "loopback");
  app.use(express.json({ limit: "1mb" }));

  const loginFailures = new Map<string, { count: number; windowStart: number }>();
  // Secrets shown in Settings but not confirmed with a code yet, per session.
  const pendingTwoFactor = new Map<string, { secret: string; expiresAt: number }>();
  const fleetCache = new Map<string, { at: number; overview: Overview }>();

  function isAuthenticated(req: http.IncomingMessage): boolean {
    const token = parseCookies(req).get(SESSION_COOKIE);
    if (!token) return false;
    return store.findSession(hashSessionToken(token)) !== null;
  }

  function startSession(res: Response): void {
    const token = newSessionToken();
    const now = new Date();
    store.addSession({
      tokenHash: hashSessionToken(token),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS).toISOString(),
    });
    // Behind a TLS tunnel the browser only ever sees HTTPS, so the cookie can
    // be marked Secure there; on plain localhost it must stay unset.
    const secure = process.env.COOKIE_SECURE === "1" ? "; Secure" : "";
    res.setHeader(
      "Set-Cookie",
      `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_MS / 1000}${secure}`,
    );
  }

  function requireAuth(req: Request, res: Response, next: NextFunction): void {
    if (!isAuthenticated(req)) {
      res.status(401).json({ error: "Not authenticated" });
      return;
    }
    next();
  }

  function getServerOr404(id: string): ServerRecord {
    const server = store.getServer(id);
    if (!server) throw new HttpError(404, "Server not found");
    return server;
  }

  async function overviewFor(server: ServerRecord, force = false): Promise<Overview> {
    const cached = fleetCache.get(server.id);
    if (cached && !force) {
      const ttl = cached.overview.status === "online" ? FLEET_CACHE_MS : FLEET_ERROR_CACHE_MS;
      if (Date.now() - cached.at < ttl) {
        // Refresh the embedded server copy so renames show up inside the cache window.
        return {
          ...cached.overview,
          server: sanitize(server),
          cpuSparkline: metricsStore.sparkline(server.id),
        };
      }
    }
    let overview: Overview;
    try {
      const result = await pool.exec(server, METRICS_SCRIPT);
      if (result.exitCode !== 0) {
        throw new Error(
          `Metrics command failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      overview = {
        server: sanitize(server),
        status: "online",
        metrics: parseMetrics(result.stdout),
        error: null,
        checkedAt: new Date().toISOString(),
        cpuSparkline: metricsStore.sparkline(server.id),
      };
    } catch (err) {
      overview = {
        server: sanitize(server),
        status: "offline",
        metrics: null,
        error: err instanceof Error ? err.message : "Connection failed",
        checkedAt: new Date().toISOString(),
        cpuSparkline: metricsStore.sparkline(server.id),
      };
    }
    fleetCache.set(server.id, { at: Date.now(), overview });
    return overview;
  }

  // The poller bypasses the fleet cache: an alert decision needs the
  // server's state now, not a snapshot from inside the cache window. Every
  // poll also records a monitoring sample, Telegram configured or not.
  const alertEngine = new AlertEngine(
    store,
    (server) => overviewFor(server, true),
    (server, overview) => metricsStore.record(server.id, overview),
  );
  alertEngine.start();

  const uptime = new UptimeMonitor(store, dataDir, (text) => alertEngine.send(text));
  uptime.start();
  const diskCleaner = new DiskCleaner(pool, (action, detail) => store.addAudit(action, detail));

  // --- Auth ---------------------------------------------------------------

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get("/api/auth/status", (req, res) => {
    res.json({
      setupRequired: store.admin === null,
      authenticated: isAuthenticated(req),
    });
  });

  app.post(
    "/api/auth/setup",
    handle(async (req, res) => {
      if (store.admin) throw new HttpError(409, "Admin password is already set up");
      const password = readString(req.body ?? {}, "password");
      if (password.length < 8) {
        throw new HttpError(400, "Password must be at least 8 characters");
      }
      store.setAdminPasswordHash(hashPassword(password));
      store.addAudit("auth.setup", "Admin password created");
      startSession(res);
      res.json({ ok: true });
    }),
  );

  // Login and change-password share one failure bucket per IP, so guessing
  // the current password cannot dodge the limit by alternating endpoints.
  function assertNotRateLimited(
    key: string,
    message: string,
    maxFailures = LOGIN_MAX_FAILURES,
  ): void {
    const failures = loginFailures.get(key);
    if (
      failures &&
      Date.now() - failures.windowStart < LOGIN_WINDOW_MS &&
      failures.count >= maxFailures
    ) {
      throw new HttpError(429, message);
    }
  }

  function recordAuthFailure(ip: string): void {
    const now = Date.now();
    const failures = loginFailures.get(ip);
    if (!failures || now - failures.windowStart >= LOGIN_WINDOW_MS) {
      loginFailures.set(ip, { count: 1, windowStart: now });
    } else {
      failures.count += 1;
    }
  }

  function clientIp(req: Request): string {
    return req.ip ?? req.socket.remoteAddress ?? "unknown";
  }

  // Checks an authenticator or recovery code and uses it up. Call only after
  // the password was verified.
  function consumeTwoFactorCode(ip: string, input: string): void {
    const current = store.twoFactor;
    if (!current) throw new HttpError(409, "Two-factor sign-in is not on");
    assertNotRateLimited(
      TWO_FACTOR_BUCKET,
      "Too many wrong codes. Try again in 15 minutes.",
      TWO_FACTOR_MAX_FAILURES,
    );
    const code = input.replace(/\s/g, "");
    const secret = decryptCredential(current.secretEncrypted, store.masterKey);
    const counter = verifyTotp(secret, code, current.lastCounter);
    if (counter !== null) {
      store.setTwoFactor({ ...current, lastCounter: counter });
      return;
    }
    const hash = hashRecoveryCode(code);
    if (current.recoveryHashes.includes(hash)) {
      const recoveryHashes = current.recoveryHashes.filter((entry) => entry !== hash);
      store.setTwoFactor({ ...current, recoveryHashes });
      store.addAudit(
        "auth.2fa_recovery_used",
        `Recovery code used from ${ip}; ${recoveryHashes.length} left`,
      );
      return;
    }
    recordAuthFailure(ip);
    recordAuthFailure(TWO_FACTOR_BUCKET);
    store.addAudit("auth.2fa_failed", `Correct password but wrong two-factor code from ${ip}`);
    throw new HttpError(401, "That code is wrong or was already used");
  }

  // Settings changes ask for the password again, so an unattended browser is
  // not enough to change how sign-in works.
  function assertCurrentPassword(req: Request): string {
    if (!store.admin) throw new HttpError(409, "Admin password is not set up yet");
    const ip = clientIp(req);
    assertNotRateLimited(ip, "Too many failed attempts. Try again in 15 minutes.");
    if (!verifyPassword(readString(req.body ?? {}, "password"), store.admin.passwordHash)) {
      recordAuthFailure(ip);
      store.addAudit("auth.2fa_change_failed", `Wrong password for two-factor settings from ${ip}`);
      throw new HttpError(401, "Current password is incorrect");
    }
    return ip;
  }

  function sessionKey(req: Request): string {
    return hashSessionToken(parseCookies(req).get(SESSION_COOKIE) ?? "");
  }

  app.post(
    "/api/auth/login",
    handle(async (req, res) => {
      if (!store.admin) throw new HttpError(409, "Admin password is not set up yet");
      const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
      assertNotRateLimited(ip, "Too many failed login attempts. Try again in 15 minutes.");
      const password = readString(req.body ?? {}, "password");
      if (!password || !verifyPassword(password, store.admin.passwordHash)) {
        recordAuthFailure(ip);
        store.addAudit("auth.login_failed", `Failed login from ${ip}`);
        throw new HttpError(401, "Incorrect password");
      }
      if (store.twoFactor) {
        const code = readString(req.body ?? {}, "code").trim();
        if (!code) {
          // Not signed in yet, and the failure count stays as it is.
          res.json({ ok: false, twoFactorRequired: true });
          return;
        }
        consumeTwoFactorCode(ip, code);
      }
      loginFailures.delete(ip);
      store.addAudit("auth.login", `Login from ${ip}`);
      startSession(res);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/auth/change-password",
    requireAuth,
    handle(async (req, res) => {
      if (!store.admin) throw new HttpError(409, "Admin password is not set up yet");
      const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
      assertNotRateLimited(ip, "Too many failed attempts. Try again in 15 minutes.");
      const currentPassword = readString(req.body ?? {}, "currentPassword");
      const newPassword = readString(req.body ?? {}, "newPassword");
      if (!currentPassword || !verifyPassword(currentPassword, store.admin.passwordHash)) {
        recordAuthFailure(ip);
        store.addAudit("auth.password_change_failed", `Wrong current password from ${ip}`);
        throw new HttpError(401, "Current password is incorrect");
      }
      if (newPassword.length < 10) {
        throw new HttpError(400, "New password must be at least 10 characters");
      }
      loginFailures.delete(ip);
      store.setAdminPasswordHash(hashPassword(newPassword));
      // Sessions are server-side records, so every other browser can be
      // signed out immediately; only this session survives the change.
      const token = parseCookies(req).get(SESSION_COOKIE);
      const signedOut = token ? store.removeOtherSessions(hashSessionToken(token)) : 0;
      store.addAudit(
        "auth.password_change",
        `Admin password changed from ${ip}; ${signedOut} other session(s) signed out`,
      );
      res.json({ ok: true });
    }),
  );

  app.get("/api/auth/2fa", requireAuth, (_req, res) => {
    res.json({
      enabled: store.twoFactor !== null,
      enabledAt: store.twoFactor?.enabledAt ?? null,
      recoveryCodesLeft: store.twoFactor?.recoveryHashes.length ?? 0,
    });
  });

  app.post(
    "/api/auth/2fa/setup",
    requireAuth,
    handle(async (req, res) => {
      if (store.twoFactor) throw new HttpError(409, "Two-factor sign-in is already on");
      assertCurrentPassword(req);
      const now = Date.now();
      for (const [key, entry] of pendingTwoFactor) {
        if (entry.expiresAt <= now) pendingTwoFactor.delete(key);
      }
      const secret = newTotpSecret();
      pendingTwoFactor.set(sessionKey(req), {
        secret,
        expiresAt: now + TWO_FACTOR_SETUP_TTL_MS,
      });
      res.setHeader("Cache-Control", "no-store");
      res.json({ secret, uri: totpUri(secret, "admin") });
    }),
  );

  app.post(
    "/api/auth/2fa/enable",
    requireAuth,
    handle(async (req, res) => {
      if (store.twoFactor) throw new HttpError(409, "Two-factor sign-in is already on");
      const key = sessionKey(req);
      const pending = pendingTwoFactor.get(key);
      if (!pending || pending.expiresAt <= Date.now()) {
        pendingTwoFactor.delete(key);
        throw new HttpError(409, "This setup expired. Cancel and start again.");
      }
      const code = readString(req.body ?? {}, "code").replace(/\s/g, "");
      const counter = verifyTotp(pending.secret, code, 0);
      if (counter === null) {
        throw new HttpError(
          401,
          "That code does not match. Check that the time on your phone is set automatically.",
        );
      }
      const recoveryCodes = newRecoveryCodes();
      store.setTwoFactor({
        secretEncrypted: encryptCredential(pending.secret, store.masterKey),
        enabledAt: new Date().toISOString(),
        lastCounter: counter,
        recoveryHashes: recoveryCodes.map(hashRecoveryCode),
      });
      pendingTwoFactor.clear();
      const signedOut = store.removeOtherSessions(key);
      store.addAudit(
        "auth.2fa_enabled",
        `Two-factor sign-in turned on from ${clientIp(req)}; ${signedOut} other session(s) signed out`,
      );
      res.setHeader("Cache-Control", "no-store");
      res.json({ recoveryCodes });
    }),
  );

  app.post(
    "/api/auth/2fa/recovery-codes",
    requireAuth,
    handle(async (req, res) => {
      const ip = assertCurrentPassword(req);
      consumeTwoFactorCode(ip, readString(req.body ?? {}, "code"));
      const current = store.twoFactor;
      if (!current) throw new HttpError(409, "Two-factor sign-in is not on");
      const recoveryCodes = newRecoveryCodes();
      store.setTwoFactor({ ...current, recoveryHashes: recoveryCodes.map(hashRecoveryCode) });
      store.addAudit("auth.2fa_recovery_codes", `New recovery codes created from ${ip}`);
      res.setHeader("Cache-Control", "no-store");
      res.json({ recoveryCodes });
    }),
  );

  app.post(
    "/api/auth/2fa/disable",
    requireAuth,
    handle(async (req, res) => {
      const ip = assertCurrentPassword(req);
      consumeTwoFactorCode(ip, readString(req.body ?? {}, "code"));
      store.setTwoFactor(null);
      store.addAudit("auth.2fa_disabled", `Two-factor sign-in turned off from ${ip}`);
      res.json({ ok: true });
    }),
  );

  app.post("/api/auth/logout", requireAuth, (req, res) => {
    const token = parseCookies(req).get(SESSION_COOKIE);
    if (token) store.removeSession(hashSessionToken(token));
    res.setHeader(
      "Set-Cookie",
      `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    );
    res.json({ ok: true });
  });

  app.get("/api/auth/me", requireAuth, (_req, res) => {
    res.json({ authenticated: true });
  });

  // Everything below requires a session.
  app.use("/api", requireAuth);

  // --- Servers --------------------------------------------------------------

  app.get("/api/servers", (_req, res) => {
    res.json({ servers: store.listServers().map(sanitize) });
  });

  app.post(
    "/api/servers",
    handle(async (req, res) => {
      const input = validateServerInput(req.body ?? {}, true);
      const now = new Date().toISOString();
      const server: ServerRecord = {
        id: crypto.randomUUID(),
        name: input.name,
        host: input.host,
        port: input.port,
        username: input.username,
        authType: input.authType,
        credentialEncrypted: encryptCredential(input.credential, store.masterKey),
        hostFingerprint: null,
        createdAt: now,
        updatedAt: now,
      };
      store.addServer(server);
      store.addAudit("server.create", `Added server ${server.name} (${server.username}@${server.host}:${server.port})`);
      res.status(201).json({ server: sanitize(server) });
    }),
  );

  app.put(
    "/api/servers/:id",
    handle(async (req, res) => {
      const existing = getServerOr404(req.params.id);
      const input = validateServerInput(req.body ?? {}, false);
      // The stored credential belongs to the old auth type; keeping it after
      // a switch would store a private key as a password (or the reverse).
      if (input.authType !== existing.authType && !input.credential) {
        throw new HttpError(
          400,
          input.authType === "key"
            ? "Enter the private key when switching authentication to SSH key"
            : "Enter the password when switching authentication to password",
        );
      }
      const hostChanged = input.host !== existing.host || input.port !== existing.port;
      const updated: ServerRecord = {
        ...existing,
        name: input.name,
        host: input.host,
        port: input.port,
        username: input.username,
        authType: input.authType,
        // Empty credential on edit means "keep the stored one".
        credentialEncrypted: input.credential
          ? encryptCredential(input.credential, store.masterKey)
          : existing.credentialEncrypted,
        // A different host is a different machine; its key must be pinned fresh.
        hostFingerprint: hostChanged ? null : existing.hostFingerprint,
        updatedAt: new Date().toISOString(),
      };
      store.updateServer(updated);
      pool.close(updated.id);
      fleetCache.delete(updated.id);
      store.addAudit("server.update", `Updated server ${updated.name} (${updated.username}@${updated.host}:${updated.port})`);
      res.json({ server: sanitize(updated) });
    }),
  );

  app.delete(
    "/api/servers/:id",
    handle(async (req, res) => {
      const existing = getServerOr404(req.params.id);
      pool.close(existing.id);
      fleetCache.delete(existing.id);
      store.removeServer(existing.id);
      metricsStore.remove(existing.id);
      store.addAudit("server.delete", `Deleted server ${existing.name} (${existing.host})`);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/servers/test",
    handle(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const id = readString(body, "id");
      const saved = id ? getServerOr404(id) : null;
      const input = validateServerInput(
        {
          name: readString(body, "name") || saved?.name || "test",
          // Absent fields fall back to the saved server (the fleet card tests
          // by id only); fields sent empty still fail validation as typed.
          host: body.host === undefined ? saved?.host : body.host,
          port: body.port === undefined ? saved?.port : body.port,
          username: body.username === undefined ? saved?.username : body.username,
          authType: body.authType === undefined ? saved?.authType : body.authType,
          credential: body.credential,
        },
        false,
      );
      if (saved && input.authType !== saved.authType && !input.credential) {
        throw new HttpError(
          400,
          input.authType === "key"
            ? "Enter the private key when switching authentication to SSH key"
            : "Enter the password when switching authentication to password",
        );
      }
      const credential =
        input.credential ||
        (saved ? decryptCredential(saved.credentialEncrypted, store.masterKey) : "");
      if (!credential) throw new HttpError(400, "Credential is required to test the connection");

      // Pin verification only applies when testing the exact stored endpoint;
      // a draft pointing elsewhere is a different machine until it is saved.
      const sameEndpoint =
        saved !== null && saved.host === input.host && saved.port === input.port;
      const startedAt = Date.now();
      let client;
      let fingerprint: string;
      try {
        ({ client, fingerprint } = await connectOnce({
          host: input.host,
          port: input.port,
          username: input.username,
          authType: input.authType,
          credential,
          expectedFingerprint: sameEndpoint ? saved.hostFingerprint : null,
        }));
      } catch (err) {
        store.addAudit(
          "server.test",
          `Connection test to ${input.username}@${input.host}:${input.port} failed`,
        );
        throw new HttpError(502, err instanceof Error ? err.message : "Connection test failed");
      }
      const latencyMs = Date.now() - startedAt;
      client.end();
      if (saved && sameEndpoint && !saved.hostFingerprint) {
        store.recordFingerprint(saved.id, fingerprint);
      }
      store.addAudit(
        "server.test",
        `Connection test to ${input.username}@${input.host}:${input.port} succeeded (${latencyMs} ms)`,
      );
      res.json({ ok: true, fingerprint, latencyMs });
    }),
  );

  // --- Fleet ----------------------------------------------------------------

  app.get(
    "/api/fleet",
    handle(async (_req, res) => {
      const servers = await Promise.all(
        store.listServers().map((server) => overviewFor(server)),
      );
      res.json({ servers });
    }),
  );

  app.get(
    "/api/servers/:id/overview",
    handle(async (req, res) => {
      res.json(await overviewFor(getServerOr404(req.params.id)));
    }),
  );

  app.get(
    "/api/servers/:id/metrics/history",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const range = typeof req.query.range === "string" ? req.query.range : "24h";
      if (!isHistoryRange(range)) {
        throw new HttpError(400, "Range must be one of 1h, 6h, 24h, 7d, 30d");
      }
      res.json(metricsStore.history(server.id, range));
    }),
  );

  // --- Services ---------------------------------------------------------------

  app.get(
    "/api/servers/:id/services",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const [systemdResult, screenResult] = await Promise.all([
        pool.exec(server, "systemctl list-units --type=service --all --no-pager --no-legend"),
        // screen exits non-zero when it is missing or has no sessions; both mean "none".
        pool.exec(server, "screen -ls 2>/dev/null || true"),
      ]);
      if (systemdResult.exitCode !== 0) {
        throw new HttpError(
          502,
          `systemctl failed on ${server.name}: ${systemdResult.stderr.trim() || `exit code ${systemdResult.exitCode}`}`,
        );
      }
      res.json({
        systemd: parseSystemdUnits(systemdResult.stdout),
        screen: parseScreenSessions(screenResult.stdout),
      });
    }),
  );

  app.post(
    "/api/servers/:id/services/systemd/:unit/action",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const unit = req.params.unit;
      const action = readString(req.body ?? {}, "action");
      if (!UNIT_PATTERN.test(unit)) {
        throw new HttpError(400, "Unit name must be a valid .service name");
      }
      if (action !== "start" && action !== "stop" && action !== "restart") {
        throw new HttpError(400, "Action must be start, stop, or restart");
      }
      const result = await pool.exec(server, `systemctl ${action} ${unit}`);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `systemctl ${action} ${unit} failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      fleetCache.delete(server.id);
      store.addAudit("service.systemd", `${action} ${unit} on ${server.name}`);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/servers/:id/services/screen/:session/kill",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const session = req.params.session;
      if (!SCREEN_SESSION_PATTERN.test(session)) {
        throw new HttpError(400, "Screen session must look like \"12345.name\"");
      }
      const result = await pool.exec(server, `screen -S ${shellQuote(session)} -X quit`);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `Killing screen session ${session} failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      store.addAudit("service.screen_kill", `Killed screen session ${session} on ${server.name}`);
      res.json({ ok: true });
    }),
  );

  // --- Processes and ports ----------------------------------------------------

  app.get(
    "/api/servers/:id/processes",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const result = await pool.exec(
        server,
        "ps -eo pid=,user=,%cpu=,%mem=,args= --sort=-%cpu | head -n 50",
      );
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `ps failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      res.json({ processes: parseProcesses(result.stdout) });
    }),
  );

  app.get(
    "/api/servers/:id/ports",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const result = await pool.exec(server, "ss -tulnp");
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `ss failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      res.json({ ports: parsePorts(result.stdout) });
    }),
  );

  // --- Logs -------------------------------------------------------------------

  function validateLogPath(filePath: string): void {
    if (!filePath.startsWith("/") || /[\0-\x1f\x7f]/.test(filePath)) {
      throw new HttpError(400, "Log path must be an absolute file path");
    }
  }

  function logStreamCommand(url: URL): { command: string; label: string } {
    const source = url.searchParams.get("source");
    if (source === "journal") {
      const unit = url.searchParams.get("unit") ?? "";
      if (!UNIT_PATTERN.test(unit)) {
        throw new HttpError(400, "Query parameter unit must be a valid .service name");
      }
      return {
        command: `journalctl -n 100 -f -u ${unit} --no-pager`,
        label: `journal ${unit}`,
      };
    }
    if (source === "file") {
      const filePath = url.searchParams.get("path") ?? "";
      validateLogPath(filePath);
      return {
        command: `tail -n 100 -f -- ${shellQuote(filePath)}`,
        label: `file ${filePath}`,
      };
    }
    throw new HttpError(400, "Query parameter source must be journal, file, or app");
  }


  app.get(
    "/api/servers/:id/logs/journal",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const unit = typeof req.query.unit === "string" ? req.query.unit : "";
      if (!UNIT_PATTERN.test(unit)) {
        throw new HttpError(400, "Query parameter unit must be a valid .service name");
      }
      const result = await pool.exec(server, `journalctl -u ${unit} -n 200 --no-pager`);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `journalctl for ${unit} failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      res.json({ text: result.stdout });
    }),
  );

  app.get(
    "/api/servers/:id/logs/file",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const filePath = typeof req.query.path === "string" ? req.query.path : "";
      validateLogPath(filePath);
      const result = await pool.exec(server, `tail -n 200 -- ${shellQuote(filePath)}`);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `Reading ${filePath} failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      res.json({ text: result.stdout });
    }),
  );

  // --- Docker -----------------------------------------------------------------

  function dockerUnavailableReason(stderr: string): string {
    const detail = stderr.trim().split("\n")[0] ?? "";
    if (/permission denied/i.test(stderr)) {
      return "Docker is installed, but the SSH user cannot access the Docker daemon. Add the user to the docker group or connect as root.";
    }
    if (/cannot connect|connection refused|is the docker daemon running/i.test(stderr)) {
      return "Docker is installed, but the Docker daemon is not reachable on this server.";
    }
    return detail
      ? `Docker is not available on this server: ${detail}`
      : "Docker is not available on this server.";
  }

  app.get(
    "/api/servers/:id/docker",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const version = await pool.exec(
        server,
        "if ! command -v docker >/dev/null 2>&1; then echo __FLEETDECK_DOCKER_MISSING__; exit 0; fi; docker version --format '{{.Server.Version}}'",
      );
      if (version.stdout.includes("__FLEETDECK_DOCKER_MISSING__")) {
        res.json({
          available: false,
          reason: "Docker is not installed on this server.",
          version: null,
          containers: [],
          images: [],
        });
        return;
      }
      if (version.exitCode !== 0) {
        res.json({
          available: false,
          reason: dockerUnavailableReason(version.stderr),
          version: null,
          containers: [],
          images: [],
        });
        return;
      }

      const [containers, images] = await Promise.all([
        pool.exec(server, "docker ps -a --format '{{json .}}'"),
        pool.exec(server, "docker images --format '{{json .}}'"),
      ]);
      const failed = containers.exitCode !== 0 ? containers : images;
      if (failed.exitCode !== 0) {
        res.json({
          available: false,
          reason: dockerUnavailableReason(failed.stderr),
          version: version.stdout.trim() || null,
          containers: [],
          images: [],
        });
        return;
      }
      res.json({
        available: true,
        reason: null,
        version: version.stdout.trim() || null,
        containers: parseDockerContainers(containers.stdout),
        images: parseDockerImages(images.stdout),
      });
    }),
  );

  app.post(
    "/api/servers/:id/docker/containers/:container/action",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const container = req.params.container;
      const action = readString(req.body ?? {}, "action");
      if (!CONTAINER_PATTERN.test(container)) {
        throw new HttpError(400, "Container must be a valid container name or ID");
      }
      if (action !== "start" && action !== "stop" && action !== "restart") {
        throw new HttpError(400, "Action must be start, stop, or restart");
      }
      const result = await pool.exec(
        server,
        `docker ${action} -- ${shellQuote(container)}`,
      );
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `docker ${action} ${container} failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      store.addAudit("docker.action", `${action} container ${container} on ${server.name}`);
      res.json({ ok: true });
    }),
  );

  app.get(
    "/api/servers/:id/docker/containers/:container/logs",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const container = req.params.container;
      if (!CONTAINER_PATTERN.test(container)) {
        throw new HttpError(400, "Container must be a valid container name or ID");
      }
      // Container apps write to both stdout and stderr; merging them here is
      // the only way the panel shows the same stream as `docker logs`.
      const result = await pool.exec(
        server,
        `docker logs --tail 200 -- ${shellQuote(container)} 2>&1`,
      );
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `Reading logs for container ${container} failed on ${server.name}: ${result.stderr.trim() || result.stdout.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      res.json({ text: result.stdout });
    }),
  );

  // --- Cron -------------------------------------------------------------------

  type PublicCronEntry = Omit<CronEntry, "raw" | "lineIndex">;

  function publicCronEntry(entry: CronEntry): PublicCronEntry {
    const { raw: _raw, lineIndex: _lineIndex, ...publicEntry } = entry;
    return publicEntry;
  }

  async function readUserCrontab(server: ServerRecord): Promise<string> {
    const result = await pool.exec(server, "crontab -l");
    if (result.exitCode === 0) return result.stdout;
    if (/no crontab/i.test(result.stderr)) return "";
    throw new HttpError(
      502,
      `Reading the user crontab failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
    );
  }

  async function readCronEntries(server: ServerRecord): Promise<CronEntry[]> {
    const [userText, systemText, cronDir] = await Promise.all([
      readUserCrontab(server),
      pool.exec(server, "cat /etc/crontab 2>/dev/null || true"),
      pool.exec(
        server,
        "for file in /etc/cron.d/*; do [ -f \"$file\" ] || continue; printf '\\n__FLEETDECK_CRON_FILE__\\t%s\\n' \"$file\"; cat -- \"$file\" 2>/dev/null; printf '\\n__FLEETDECK_CRON_END__\\n'; done",
      ),
    ]);
    const entries = [
      ...parseCronEntries(userText, "User crontab", {
        system: false,
        editable: true,
        idPrefix: "user",
      }),
      ...parseCronEntries(systemText.stdout, "/etc/crontab", {
        system: true,
        editable: false,
        idPrefix: "system:/etc/crontab",
      }),
    ];
    const sectionPattern =
      /__FLEETDECK_CRON_FILE__\t([^\n]+)\n([\s\S]*?)\n__FLEETDECK_CRON_END__/g;
    for (const match of cronDir.stdout.matchAll(sectionPattern)) {
      const source = match[1].trim();
      if (!/^\/etc\/cron\.d\/[A-Za-z0-9_.-]+$/.test(source)) continue;
      entries.push(
        ...parseCronEntries(match[2], source, {
          system: true,
          editable: false,
          idPrefix: `system:${source}`,
        }),
      );
    }
    return entries;
  }

  app.get(
    "/api/servers/:id/cron",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const entries = await readCronEntries(server);
      res.json({ entries: entries.map(publicCronEntry) });
    }),
  );

  app.post(
    "/api/servers/:id/cron",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const schedule = readString(req.body ?? {}, "schedule").trim().replace(/\s+/g, " ");
      const command = readString(req.body ?? {}, "command").trim();
      if (!isValidCronSchedule(schedule)) {
        throw new HttpError(
          400,
          "Schedule must be five cron fields or an alias such as @daily or @reboot",
        );
      }
      if (!command || command.length > 1000 || /[\0-\x1f\x7f]/.test(command)) {
        throw new HttpError(400, "Command is required and must be a single line");
      }
      const current = await readUserCrontab(server);
      const separator = current && !current.endsWith("\n") ? "\n" : "";
      const next = `${current}${separator}${schedule} ${command}\n`;
      const result = await pool.execInput(server, "crontab -", next);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `Writing the user crontab failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      store.addAudit("cron.create", `Added ${schedule} job to the user crontab on ${server.name}`);
      const entries = await readCronEntries(server);
      res.status(201).json({ entries: entries.map(publicCronEntry) });
    }),
  );

  app.delete(
    "/api/servers/:id/cron/:entryId",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const entryId = req.params.entryId;
      if (entryId.startsWith("system:")) {
        throw new HttpError(400, "System cron entries are read-only in Fleetdeck");
      }
      const match = entryId.match(CRON_ENTRY_ID_PATTERN);
      if (!match) throw new HttpError(400, "Cron entry ID is not valid");
      const lineIndex = Number(match[1]);
      const current = await readUserCrontab(server);
      const lines = current.split("\n");
      const raw = lines[lineIndex];
      const entry = parseCronEntries(current, "User crontab", {
        system: false,
        editable: true,
        idPrefix: "user",
      }).find((candidate) => candidate.id === entryId);
      if (raw === undefined || !entry) {
        throw new HttpError(409, "This cron entry changed on the server. Refresh and try again.");
      }
      lines.splice(lineIndex, 1);
      const next = lines.join("\n");
      const result = await pool.execInput(server, "crontab -", next);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `Writing the user crontab failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      store.addAudit(
        "cron.delete",
        `Deleted ${entry.schedule} job from the user crontab on ${server.name}`,
      );
      const entries = await readCronEntries(server);
      res.json({ entries: entries.map(publicCronEntry) });
    }),
  );

  // --- Nginx ------------------------------------------------------------------

  function parseNginxListing(text: string): { version: string | null; sites: NginxSite[] } {
    let version: string | null = null;
    const versionMatch = text.match(/__FLEETDECK_NGINX_VERSION__\t([^\n]+)/);
    if (versionMatch) version = versionMatch[1].trim() || null;
    const sites: NginxSite[] = [];
    const sectionPattern =
      /__FLEETDECK_NGINX_FILE__\t([^\n]+)\n([\s\S]*?)\n__FLEETDECK_NGINX_END__/g;
    for (const match of text.matchAll(sectionPattern)) {
      const sitePath = match[1].trim();
      if (!NGINX_SITE_PATTERN.test(sitePath)) continue;
      if (match[2].trim() === "__FLEETDECK_NGINX_UNREADABLE__") {
        const site = parseNginxSite(sitePath, "");
        sites.push({ ...site, error: "Config file could not be read by the SSH user." });
      } else {
        sites.push(parseNginxSite(sitePath, match[2]));
      }
    }
    return { version, sites };
  }

  app.get(
    "/api/servers/:id/nginx",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const script = [
        "if ! command -v nginx >/dev/null 2>&1; then echo __FLEETDECK_NGINX_MISSING__; exit 0; fi",
        "version=$(nginx -v 2>&1 | head -n 1); printf '__FLEETDECK_NGINX_VERSION__\\t%s\\n' \"$version\"",
        "for dir in /etc/nginx/sites-enabled /etc/nginx/conf.d; do [ -d \"$dir\" ] || continue; for file in \"$dir\"/*; do [ -f \"$file\" ] || continue; printf '\\n__FLEETDECK_NGINX_FILE__\\t%s\\n' \"$file\"; if ! cat -- \"$file\" 2>/dev/null; then echo '__FLEETDECK_NGINX_UNREADABLE__'; fi; printf '\\n__FLEETDECK_NGINX_END__\\n'; done; done",
      ].join("\n");
      const result = await pool.exec(server, script);
      if (result.stdout.includes("__FLEETDECK_NGINX_MISSING__")) {
        res.json({
          available: false,
          reason: "Nginx is not installed on this server.",
          version: null,
          sites: [],
        });
        return;
      }
      if (result.exitCode !== 0) {
        res.json({
          available: false,
          reason: `Nginx could not be inspected on this server: ${result.stderr.trim().split("\n")[0] || `exit code ${result.exitCode}`}`,
          version: null,
          sites: [],
        });
        return;
      }
      const listing = parseNginxListing(result.stdout);
      res.json({ available: true, reason: null, ...listing });
    }),
  );

  app.get(
    "/api/servers/:id/nginx/site",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const sitePath = typeof req.query.path === "string" ? req.query.path : "";
      if (!NGINX_SITE_PATTERN.test(sitePath)) {
        throw new HttpError(
          400,
          "Query parameter path must be a site file in sites-enabled or conf.d",
        );
      }
      // sites-enabled entries are usually symlinks into sites-available, so
      // the resolved target may move within /etc/nginx but never outside it.
      const script = [
        `file=${shellQuote(sitePath)}`,
        "resolved=$(readlink -f -- \"$file\" 2>/dev/null || echo \"$file\")",
        "case \"$resolved\" in /etc/nginx/*) cat -- \"$file\" ;; *) echo 'Site file resolves outside /etc/nginx' >&2; exit 3 ;; esac",
      ].join("\n");
      const result = await pool.exec(server, script);
      if (result.exitCode !== 0) {
        throw new HttpError(
          502,
          `Reading ${sitePath} failed on ${server.name}: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      res.json({ path: sitePath, text: result.stdout });
    }),
  );

  app.post(
    "/api/servers/:id/nginx/test",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const result = await pool.exec(
        server,
        "if ! command -v nginx >/dev/null 2>&1; then echo __FLEETDECK_NGINX_MISSING__; exit 0; fi; nginx -t 2>&1",
      );
      if (result.stdout.includes("__FLEETDECK_NGINX_MISSING__")) {
        res.json({
          available: false,
          ok: false,
          output: "Nginx is not installed on this server.",
          exitCode: null,
        });
        return;
      }
      const ok = result.exitCode === 0;
      store.addAudit(
        "nginx.test",
        `Tested nginx config on ${server.name}: ${ok ? "ok" : "failed"}`,
      );
      res.json({
        available: true,
        ok,
        output: result.stdout.trim(),
        exitCode: result.exitCode,
      });
    }),
  );

  app.post(
    "/api/servers/:id/nginx/reload",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const script = [
        "if ! command -v nginx >/dev/null 2>&1; then echo __FLEETDECK_NGINX_MISSING__; exit 0; fi",
        "systemctl reload nginx 2>&1 || nginx -s reload 2>&1",
      ].join("\n");
      const result = await pool.exec(server, script);
      if (result.stdout.includes("__FLEETDECK_NGINX_MISSING__")) {
        throw new HttpError(502, "Nginx is not installed on this server.");
      }
      if (result.exitCode !== 0) {
        store.addAudit("nginx.reload_failed", `Reloading nginx failed on ${server.name}`);
        throw new HttpError(
          502,
          `Reloading nginx failed on ${server.name}: ${result.stdout.trim() || result.stderr.trim() || `exit code ${result.exitCode}`}`,
        );
      }
      store.addAudit("nginx.reload", `Reloaded nginx on ${server.name}`);
      res.json({ ok: true, output: result.stdout.trim() });
    }),
  );

  // --- Files ------------------------------------------------------------------
  // All file access goes over SFTP; paths never reach a shell.

  const MAX_EDIT_BYTES = 512 * 1024;
  const MAX_LIST_ENTRIES = 5000;

  function uploadLimitBytes(): number {
    const parsed = Number(process.env.UPLOAD_MAX_BYTES);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 100 * 1024 * 1024;
  }

  function validateRemotePath(value: unknown): string {
    if (typeof value !== "string" || !value) {
      throw new HttpError(400, "Path is required");
    }
    if (value.length > 4096 || /[\0-\x1f\x7f]/.test(value)) {
      throw new HttpError(400, "Path contains invalid characters");
    }
    if (!value.startsWith("/")) {
      throw new HttpError(400, "Path must be absolute");
    }
    const normalized = path.posix.normalize(value);
    return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
  }

  function validateEntryName(value: unknown): string {
    if (typeof value !== "string" || !value.trim()) {
      throw new HttpError(400, "Name is required");
    }
    const name = value.trim();
    if (
      name.length > 255 ||
      name === "." ||
      name === ".." ||
      name.includes("/") ||
      /[\0-\x1f\x7f]/.test(name)
    ) {
      throw new HttpError(400, "Name must be a single file or folder name");
    }
    return name;
  }

  function joinRemote(dir: string, name: string): string {
    return dir === "/" ? `/${name}` : `${dir}/${name}`;
  }

  // ssh2 surfaces the SFTP status code on err.code; translate the two the
  // user can act on and keep the rest as upstream failures.
  function mapSftpError(err: unknown, remotePath: string): HttpError {
    const code = (err as { code?: unknown })?.code;
    if (code === 2) return new HttpError(404, `Path not found: ${remotePath}`);
    if (code === 3) return new HttpError(403, `Permission denied: ${remotePath}`);
    const message = err instanceof Error ? err.message : "SFTP operation failed";
    return new HttpError(502, `${message} (${remotePath})`);
  }

  function sftpStat(sftp: SFTPWrapper, remotePath: string): Promise<Stats> {
    return new Promise((resolve, reject) => {
      sftp.stat(remotePath, (err, stats) => (err ? reject(err) : resolve(stats)));
    });
  }

  function sftpLstat(sftp: SFTPWrapper, remotePath: string): Promise<Stats> {
    return new Promise((resolve, reject) => {
      sftp.lstat(remotePath, (err, stats) => (err ? reject(err) : resolve(stats)));
    });
  }

  function sftpReaddir(sftp: SFTPWrapper, remotePath: string) {
    return new Promise<{ filename: string; attrs: Stats }[]>((resolve, reject) => {
      sftp.readdir(remotePath, (err, list) => (err ? reject(err) : resolve(list)));
    });
  }

  function sftpRealpath(sftp: SFTPWrapper, remotePath: string): Promise<string> {
    return new Promise((resolve, reject) => {
      sftp.realpath(remotePath, (err, absPath) => (err ? reject(err) : resolve(absPath)));
    });
  }

  function sftpSimple(
    run: (callback: (err?: Error | null) => void) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      run((err) => (err ? reject(err) : resolve()));
    });
  }

  async function withSftp<T>(
    server: ServerRecord,
    fn: (sftp: SFTPWrapper) => Promise<T>,
  ): Promise<T> {
    const sftp = await pool.sftp(server);
    try {
      return await fn(sftp);
    } finally {
      sftp.end();
    }
  }

  function entryType(mode: number): "directory" | "file" | "symlink" | "other" {
    switch (mode & 0o170000) {
      case 0o040000:
        return "directory";
      case 0o120000:
        return "symlink";
      case 0o100000:
        return "file";
      default:
        return "other";
    }
  }

  function permissionString(mode: number): string {
    const bits = ["r", "w", "x"];
    let out = "";
    for (let i = 8; i >= 0; i -= 1) {
      out += mode & (1 << i) ? bits[2 - (i % 3)] : "-";
    }
    return out;
  }

  app.get(
    "/api/servers/:id/files",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const requested =
        typeof req.query.path === "string" && req.query.path
          ? validateRemotePath(req.query.path)
          : null;
      const listing = await withSftp(server, async (sftp) => {
        // No path means "start at the SSH user's home directory".
        const dirPath = requested ?? validateRemotePath(await sftpRealpath(sftp, "."));
        let stats: Stats;
        try {
          stats = await sftpStat(sftp, dirPath);
        } catch (err) {
          throw mapSftpError(err, dirPath);
        }
        if (!stats.isDirectory()) {
          throw new HttpError(400, `${dirPath} is not a directory`);
        }
        let list;
        try {
          list = await sftpReaddir(sftp, dirPath);
        } catch (err) {
          throw mapSftpError(err, dirPath);
        }
        const entries = list
          .filter((entry) => entry.filename !== "." && entry.filename !== "..")
          .map((entry) => ({
            name: entry.filename,
            path: joinRemote(dirPath, entry.filename),
            type: entryType(entry.attrs.mode),
            size: entry.attrs.size,
            modifiedAt: new Date(entry.attrs.mtime * 1000).toISOString(),
            permissions: permissionString(entry.attrs.mode),
            targetIsDirectory: false,
          }));
        // A symlink to a folder should behave like a folder in the UI;
        // broken links simply stay non-navigable.
        await Promise.all(
          entries
            .filter((entry) => entry.type === "symlink")
            .map(async (entry) => {
              try {
                entry.targetIsDirectory = (await sftpStat(sftp, entry.path)).isDirectory();
              } catch {
                entry.targetIsDirectory = false;
              }
            }),
        );
        entries.sort((a, b) => {
          const rank = (entry: (typeof entries)[number]) =>
            entry.type === "directory" || entry.targetIsDirectory ? 0 : 1;
          return rank(a) - rank(b) || a.name.localeCompare(b.name);
        });
        return {
          path: dirPath,
          parent: dirPath === "/" ? null : path.posix.dirname(dirPath),
          entries: entries.slice(0, MAX_LIST_ENTRIES),
          truncated: entries.length > MAX_LIST_ENTRIES,
        };
      });
      res.json(listing);
    }),
  );

  app.get(
    "/api/servers/:id/files/download",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const filePath = validateRemotePath(req.query.path);
      const sftp = await pool.sftp(server);
      let stats: Stats;
      try {
        stats = await sftpStat(sftp, filePath);
      } catch (err) {
        sftp.end();
        throw mapSftpError(err, filePath);
      }
      if (!stats.isFile()) {
        sftp.end();
        throw new HttpError(400, `${filePath} is not a regular file`);
      }
      store.addAudit("file.download", `Downloaded ${filePath} from ${server.name}`);
      const filename = path.posix.basename(filePath);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(stats.size));
      res.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      );
      const stream = sftp.createReadStream(filePath);
      stream.on("error", (err: Error) => {
        sftp.end();
        res.destroy(err);
      });
      res.on("close", () => {
        stream.destroy();
        sftp.end();
      });
      stream.pipe(res);
    }),
  );

  app.post(
    "/api/servers/:id/files/upload",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const dirPath = validateRemotePath(req.query.path);
      const name = validateEntryName(req.query.name);
      const target = joinRemote(dirPath, name);
      const limit = uploadLimitBytes();
      const declaredLength = Number(req.headers["content-length"]);
      if (Number.isFinite(declaredLength) && declaredLength > limit) {
        throw new HttpError(
          413,
          `Upload is larger than the ${Math.round(limit / (1024 * 1024))} MB limit`,
        );
      }
      const size = await withSftp(server, async (sftp) => {
        let dirStats: Stats;
        try {
          dirStats = await sftpStat(sftp, dirPath);
        } catch (err) {
          throw mapSftpError(err, dirPath);
        }
        if (!dirStats.isDirectory()) {
          throw new HttpError(400, `${dirPath} is not a directory`);
        }
        try {
          return await new Promise<number>((resolve, reject) => {
            const write = sftp.createWriteStream(target);
            let bytes = 0;
            let settled = false;
            const fail = (err: Error) => {
              if (settled) return;
              settled = true;
              req.unpipe(write);
              write.destroy();
              // Drain whatever the browser still sends so the error
              // response is not racing a half-written request body.
              req.resume();
              reject(err);
            };
            req.on("data", (chunk: Buffer) => {
              bytes += chunk.length;
              if (bytes > limit) {
                fail(
                  new HttpError(
                    413,
                    `Upload is larger than the ${Math.round(limit / (1024 * 1024))} MB limit`,
                  ),
                );
              }
            });
            req.on("error", fail);
            write.on("error", (err: Error) => fail(mapSftpError(err, target)));
            write.on("close", () => {
              if (!settled) {
                settled = true;
                resolve(bytes);
              }
            });
            req.pipe(write);
          });
        } catch (err) {
          // Never leave a partial file behind after a failed upload.
          await sftpSimple((cb) => sftp.unlink(target, cb)).catch(() => undefined);
          throw err;
        }
      });
      store.addAudit(
        "file.upload",
        `Uploaded ${target} (${size} bytes) to ${server.name}`,
      );
      res.status(201).json({ ok: true, path: target, size });
    }),
  );

  app.post(
    "/api/servers/:id/files/mkdir",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const dirPath = validateRemotePath(readString(req.body ?? {}, "path"));
      const name = validateEntryName(readString(req.body ?? {}, "name"));
      const target = joinRemote(dirPath, name);
      await withSftp(server, async (sftp) => {
        try {
          await sftpSimple((cb) => sftp.mkdir(target, cb));
        } catch (err) {
          throw mapSftpError(err, target);
        }
      });
      store.addAudit("file.mkdir", `Created folder ${target} on ${server.name}`);
      res.status(201).json({ ok: true, path: target });
    }),
  );

  app.post(
    "/api/servers/:id/files/rename",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const from = validateRemotePath(readString(req.body ?? {}, "from"));
      const name = validateEntryName(readString(req.body ?? {}, "name"));
      if (from === "/") throw new HttpError(400, "The root directory cannot be renamed");
      const to = joinRemote(path.posix.dirname(from), name);
      if (to === from) throw new HttpError(400, "The new name is the same as the old name");
      await withSftp(server, async (sftp) => {
        try {
          await sftpLstat(sftp, from);
        } catch (err) {
          throw mapSftpError(err, from);
        }
        try {
          await sftpSimple((cb) => sftp.rename(from, to, cb));
        } catch (err) {
          throw mapSftpError(err, to);
        }
      });
      store.addAudit("file.rename", `Renamed ${from} to ${to} on ${server.name}`);
      res.json({ ok: true, path: to });
    }),
  );

  async function deleteRecursive(
    sftp: SFTPWrapper,
    target: string,
    depth: number,
  ): Promise<void> {
    if (depth > 64) throw new HttpError(400, `Directory tree is too deep: ${target}`);
    let stats: Stats;
    try {
      stats = await sftpLstat(sftp, target);
    } catch (err) {
      throw mapSftpError(err, target);
    }
    if (!stats.isDirectory()) {
      // Files and symlinks (including links to folders) are unlinked,
      // never followed into the target.
      try {
        await sftpSimple((cb) => sftp.unlink(target, cb));
      } catch (err) {
        throw mapSftpError(err, target);
      }
      return;
    }
    let list;
    try {
      list = await sftpReaddir(sftp, target);
    } catch (err) {
      throw mapSftpError(err, target);
    }
    for (const entry of list) {
      if (entry.filename === "." || entry.filename === "..") continue;
      await deleteRecursive(sftp, joinRemote(target, entry.filename), depth + 1);
    }
    try {
      await sftpSimple((cb) => sftp.rmdir(target, cb));
    } catch (err) {
      throw mapSftpError(err, target);
    }
  }

  app.delete(
    "/api/servers/:id/files",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const target = validateRemotePath(req.query.path);
      if (target === "/") throw new HttpError(400, "The root directory cannot be deleted");
      await withSftp(server, (sftp) => deleteRecursive(sftp, target, 0));
      store.addAudit("file.delete", `Deleted ${target} on ${server.name}`);
      res.json({ ok: true });
    }),
  );

  app.get(
    "/api/servers/:id/files/content",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const filePath = validateRemotePath(req.query.path);
      const result = await withSftp(server, async (sftp) => {
        let stats: Stats;
        try {
          stats = await sftpStat(sftp, filePath);
        } catch (err) {
          throw mapSftpError(err, filePath);
        }
        if (!stats.isFile()) {
          throw new HttpError(400, `${filePath} is not a regular file`);
        }
        if (stats.size > MAX_EDIT_BYTES) {
          throw new HttpError(
            413,
            `${filePath} is ${stats.size} bytes; the editor is limited to ${MAX_EDIT_BYTES / 1024} KB. Download it instead.`,
          );
        }
        const chunks: Buffer[] = [];
        await new Promise<void>((resolve, reject) => {
          const stream = sftp.createReadStream(filePath);
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("error", (err: Error) => reject(mapSftpError(err, filePath)));
          stream.on("end", resolve);
        });
        const buffer = Buffer.concat(chunks);
        // A NUL byte or invalid UTF-8 means binary; editing it as text
        // would corrupt it on save.
        let content: string;
        try {
          if (buffer.includes(0)) throw new Error("nul byte");
          content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
        } catch {
          throw new HttpError(415, `${filePath} looks like a binary file and cannot be edited as text`);
        }
        return { path: filePath, content, size: buffer.length };
      });
      res.json(result);
    }),
  );

  app.put(
    "/api/servers/:id/files/content",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const filePath = validateRemotePath(readString(req.body ?? {}, "path"));
      const content = (req.body ?? {}).content;
      if (typeof content !== "string") {
        throw new HttpError(400, "Content must be a string");
      }
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > MAX_EDIT_BYTES) {
        throw new HttpError(
          413,
          `Content is ${bytes} bytes; the editor is limited to ${MAX_EDIT_BYTES / 1024} KB`,
        );
      }
      await withSftp(server, async (sftp) => {
        let stats: Stats;
        try {
          stats = await sftpStat(sftp, filePath);
        } catch (err) {
          throw mapSftpError(err, filePath);
        }
        if (!stats.isFile()) {
          throw new HttpError(400, `${filePath} is not a regular file`);
        }
        await new Promise<void>((resolve, reject) => {
          const write = sftp.createWriteStream(filePath);
          write.on("error", (err: Error) => reject(mapSftpError(err, filePath)));
          write.on("close", resolve);
          write.end(content, "utf8");
        });
      });
      store.addAudit("file.edit", `Edited ${filePath} (${bytes} bytes) on ${server.name}`);
      res.json({ ok: true, path: filePath, size: bytes });
    }),
  );

  // --- Databases --------------------------------------------------------------
  // Saved connections per server; see database.ts for how each engine is
  // reached. Secrets are encrypted at rest and never returned by the API.

  const DB_ENGINES: DbEngine[] = ["mysql", "postgres", "sqlite", "mongodb"];
  const DB_DEFAULT_PORTS: Record<string, number> = {
    mysql: 3306,
    postgres: 5432,
    mongodb: 27017,
  };

  function sanitizeDbConnection(connection: DbConnectionRecord) {
    return {
      id: connection.id,
      serverId: connection.serverId,
      name: connection.name,
      engine: connection.engine,
      host: connection.host,
      port: connection.port,
      username: connection.username,
      database: connection.database,
      sqlitePath: connection.sqlitePath,
      connectionString: connection.connectionString,
      hasSecret: connection.secretEncrypted !== null,
      readOnly: connection.readOnly,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }

  interface DbConnectionInput {
    name: string;
    engine: DbEngine;
    host: string | null;
    port: number | null;
    username: string | null;
    database: string | null;
    sqlitePath: string | null;
    connectionString: boolean;
    // Password or MongoDB URI as typed; empty on edit means "keep stored".
    secret: string;
    readOnly: boolean;
  }

  function validateDbConnectionInput(
    body: Record<string, unknown>,
  ): DbConnectionInput {
    const name = readString(body, "name").trim();
    const engine = readString(body, "engine") as DbEngine;
    if (!name) throw new HttpError(400, "Connection name is required");
    if (name.length > 100) throw new HttpError(400, "Connection name is too long");
    if (!DB_ENGINES.includes(engine)) {
      throw new HttpError(400, "Engine must be mysql, postgres, sqlite, or mongodb");
    }
    let readOnly = true;
    if (body.readOnly !== undefined) {
      if (typeof body.readOnly !== "boolean") {
        throw new HttpError(400, "readOnly must be true or false");
      }
      readOnly = body.readOnly;
    }
    const secret = readString(body, "secret");
    const database = readString(body, "database").trim() || null;
    if (database && (database.length > 128 || /[\0-\x1f\x7f]/.test(database))) {
      throw new HttpError(400, "Database name is not valid");
    }

    if (engine === "sqlite") {
      const sqlitePath = readString(body, "sqlitePath").trim();
      if (!sqlitePath.startsWith("/") || sqlitePath.length > 4096 || /[\0-\x1f\x7f]/.test(sqlitePath)) {
        throw new HttpError(400, "SQLite path must be an absolute file path on the server");
      }
      return {
        name, engine, host: null, port: null, username: null,
        database: null, sqlitePath, connectionString: false, secret: "", readOnly,
      };
    }

    const connectionString = engine === "mongodb" && body.connectionString === true;
    if (connectionString) {
      if (secret && !/^mongodb(\+srv)?:\/\/[^\s]+$/.test(secret)) {
        throw new HttpError(400, "Connection string must start with mongodb:// or mongodb+srv://");
      }
      if (secret.length > 2048) {
        throw new HttpError(400, "Connection string is too long");
      }
      return {
        name, engine, host: null, port: null, username: null,
        database, sqlitePath: null, connectionString: true, secret, readOnly,
      };
    }

    const host = readString(body, "host").trim() || "127.0.0.1";
    if (!/^[A-Za-z0-9._:-]+$/.test(host)) {
      throw new HttpError(400, "Host must be a hostname or IP address without spaces");
    }
    const rawPort =
      body.port === undefined || body.port === "" ? DB_DEFAULT_PORTS[engine] : Number(body.port);
    if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
      throw new HttpError(400, "Port must be an integer between 1 and 65535");
    }
    const username = readString(body, "username").trim() || null;
    if (engine !== "mongodb" && !username) {
      throw new HttpError(400, "Username is required");
    }
    if (username && (/\s/.test(username) || username.startsWith("-"))) {
      throw new HttpError(400, "Username must not contain spaces");
    }
    return {
      name, engine, host, port: rawPort, username,
      database, sqlitePath: null, connectionString: false, secret, readOnly,
    };
  }

  // Empty secret on edit keeps the stored one, unless the engine or mode
  // changed in a way that makes the old secret meaningless (a MongoDB URI
  // is not a password, and SQLite has no secret at all).
  function resolveDbSecret(
    input: DbConnectionInput,
    existing: DbConnectionRecord | null,
  ): string | null {
    if (input.engine === "sqlite") return null;
    if (input.secret) return encryptCredential(input.secret, store.masterKey);
    if (input.connectionString) {
      if (existing?.connectionString && existing.engine === input.engine) {
        return existing.secretEncrypted;
      }
      throw new HttpError(400, "Connection string is required");
    }
    if (!existing || existing.connectionString || existing.engine === "sqlite") {
      return null;
    }
    return existing.secretEncrypted;
  }

  function getDbConnectionOr404(serverId: string, connId: string): DbConnectionRecord {
    const connection = store.getDbConnection(serverId, connId);
    if (!connection) throw new HttpError(404, "Database connection not found");
    return connection;
  }

  async function withDbSession<T>(
    server: ServerRecord,
    connection: DbConnectionRecord,
    database: string | null,
    fn: (session: DbSession) => Promise<T>,
  ): Promise<T> {
    const secret = connection.secretEncrypted
      ? decryptCredential(connection.secretEncrypted, store.masterKey)
      : null;
    const session = await openDbSession({ pool, server, connection, secret, database });
    try {
      return await fn(session);
    } finally {
      await session.close();
    }
  }

  function dbConnectionLabel(connection: DbConnectionRecord, server: ServerRecord): string {
    return `${connection.name} (${connection.engine}) on ${server.name}`;
  }

  app.get(
    "/api/servers/:id/databases",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      res.json({
        connections: store.listDbConnections(server.id).map(sanitizeDbConnection),
      });
    }),
  );

  app.post(
    "/api/servers/:id/databases",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const input = validateDbConnectionInput(req.body ?? {});
      const now = new Date().toISOString();
      const connection: DbConnectionRecord = {
        id: crypto.randomUUID(),
        serverId: server.id,
        name: input.name,
        engine: input.engine,
        host: input.host,
        port: input.port,
        username: input.username,
        database: input.database,
        sqlitePath: input.sqlitePath,
        connectionString: input.connectionString,
        secretEncrypted: resolveDbSecret(input, null),
        readOnly: input.readOnly,
        createdAt: now,
        updatedAt: now,
      };
      store.addDbConnection(connection);
      store.addAudit(
        "db.create",
        `Added database connection ${dbConnectionLabel(connection, server)}${connection.readOnly ? " (read-only)" : " (read-write)"}`,
      );
      res.status(201).json({ connection: sanitizeDbConnection(connection) });
    }),
  );

  // Defined before the :connId routes so "test" is never read as an ID.
  app.post(
    "/api/servers/:id/databases/test",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const savedId = readString(body, "id");
      const saved = savedId ? getDbConnectionOr404(server.id, savedId) : null;
      const input = validateDbConnectionInput(body);
      const now = new Date().toISOString();
      const draft: DbConnectionRecord = {
        id: saved?.id ?? "test",
        serverId: server.id,
        name: input.name,
        engine: input.engine,
        host: input.host,
        port: input.port,
        username: input.username,
        database: input.database,
        sqlitePath: input.sqlitePath,
        connectionString: input.connectionString,
        secretEncrypted: resolveDbSecret(input, saved),
        readOnly: input.readOnly,
        createdAt: saved?.createdAt ?? now,
        updatedAt: now,
      };
      const startedAt = Date.now();
      try {
        await withDbSession(server, draft, null, (session) => session.test());
      } catch (err) {
        store.addAudit(
          "db.test",
          `Database connection test for ${dbConnectionLabel(draft, server)} failed`,
        );
        throw err;
      }
      const latencyMs = Date.now() - startedAt;
      store.addAudit(
        "db.test",
        `Database connection test for ${dbConnectionLabel(draft, server)} succeeded (${latencyMs} ms)`,
      );
      res.json({ ok: true, latencyMs });
    }),
  );

  app.put(
    "/api/servers/:id/databases/:connId",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const existing = getDbConnectionOr404(server.id, req.params.connId);
      const input = validateDbConnectionInput(req.body ?? {});
      const updated: DbConnectionRecord = {
        ...existing,
        name: input.name,
        engine: input.engine,
        host: input.host,
        port: input.port,
        username: input.username,
        database: input.database,
        sqlitePath: input.sqlitePath,
        connectionString: input.connectionString,
        secretEncrypted: resolveDbSecret(input, existing),
        readOnly: input.readOnly,
        updatedAt: new Date().toISOString(),
      };
      store.updateDbConnection(updated);
      store.addAudit(
        "db.update",
        `Updated database connection ${dbConnectionLabel(updated, server)}${updated.readOnly ? " (read-only)" : " (read-write)"}`,
      );
      res.json({ connection: sanitizeDbConnection(updated) });
    }),
  );

  app.delete(
    "/api/servers/:id/databases/:connId",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const existing = getDbConnectionOr404(server.id, req.params.connId);
      store.removeDbConnection(server.id, existing.id);
      store.addAudit(
        "db.delete",
        `Deleted database connection ${dbConnectionLabel(existing, server)}`,
      );
      res.json({ ok: true });
    }),
  );

  function requestedDatabase(req: Request): string | null {
    const value = typeof req.query.database === "string" ? req.query.database.trim() : "";
    return value || null;
  }

  app.get(
    "/api/servers/:id/databases/:connId/schemas",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const connection = getDbConnectionOr404(server.id, req.params.connId);
      const databases = await withDbSession(server, connection, null, (session) =>
        session.listDatabases(),
      );
      res.json({
        databases,
        current: connection.database ?? databases[0] ?? null,
      });
    }),
  );

  app.get(
    "/api/servers/:id/databases/:connId/tables",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const connection = getDbConnectionOr404(server.id, req.params.connId);
      const database = requestedDatabase(req) ?? connection.database;
      if (connection.engine === "mysql" && !database) {
        throw new HttpError(400, "Select a database first");
      }
      const tables = await withDbSession(server, connection, database, (session) =>
        session.listTables(database ?? ""),
      );
      res.json({ database, tables });
    }),
  );

  app.get(
    "/api/servers/:id/databases/:connId/columns",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const connection = getDbConnectionOr404(server.id, req.params.connId);
      const database = requestedDatabase(req) ?? connection.database;
      const table = typeof req.query.table === "string" ? req.query.table : "";
      if (!table) throw new HttpError(400, "Query parameter table is required");
      const columns = await withDbSession(server, connection, database, (session) =>
        session.listColumns(database ?? "", table),
      );
      res.json({ database, table, columns });
    }),
  );

  app.get(
    "/api/servers/:id/databases/:connId/rows",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const connection = getDbConnectionOr404(server.id, req.params.connId);
      const database = requestedDatabase(req) ?? connection.database;
      const table = typeof req.query.table === "string" ? req.query.table : "";
      if (!table) throw new HttpError(400, "Query parameter table is required");
      if (connection.engine === "mysql" && !database) {
        throw new HttpError(400, "Select a database first");
      }
      const page = Math.max(1, Math.floor(Number(req.query.page)) || 1);
      const pageSize = Math.min(
        100,
        Math.max(1, Math.floor(Number(req.query.pageSize)) || 50),
      );
      const sortColumn =
        typeof req.query.sort === "string" && req.query.sort ? req.query.sort : null;
      const sortDir = req.query.dir === "desc" ? "desc" : "asc";
      let filter: Record<string, unknown> | undefined;
      if (connection.engine === "mongodb" && typeof req.query.filter === "string" && req.query.filter) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(req.query.filter);
        } catch {
          throw new HttpError(400, "Filter must be valid JSON");
        }
        filter = validateMongoDocument(parsed, "Filter");
      }
      const result = await withDbSession(server, connection, database, (session) =>
        session.tableRows(database ?? "", table, {
          page,
          pageSize,
          sortColumn,
          sortDir,
          filter,
        }),
      );
      res.json({ database, table, ...result });
    }),
  );

  app.post(
    "/api/servers/:id/databases/:connId/query",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const connection = getDbConnectionOr404(server.id, req.params.connId);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const database =
        readString(body, "database").trim() || connection.database;
      const confirm = body.confirm === true;
      const startedAt = Date.now();

      if (connection.engine === "mongodb") {
        const operation = readString(body, "operation");
        const collection = readString(body, "collection").trim();
        if (!collection) throw new HttpError(400, "Collection is required");
        const filter = validateMongoDocument(body.filter, "Filter");
        const update = validateMongoDocument(body.update, "Update");
        const info = classifyMongoOperation(operation, filter);
        if (connection.readOnly && !info.readOnly) {
          store.addAudit(
            "db.query_rejected",
            `Rejected ${info.type} on read-only connection ${dbConnectionLabel(connection, server)}`,
          );
          throw new HttpError(
            403,
            `Connection "${connection.name}" is read-only; ${operation} is not allowed. Edit the connection to allow writes.`,
          );
        }
        if (info.destructive && !confirm) {
          res.status(409).json({
            error: `${operation} with an empty filter affects every document in ${collection}. Confirm to run it.`,
            needsConfirm: true,
            statementType: info.type,
          });
          return;
        }
        const result = await withDbSession(server, connection, database, (session) =>
          session.query({ collection, operation, filter, update }),
        );
        const durationMs = Date.now() - startedAt;
        store.addAudit(
          "db.query",
          `${info.type} on ${dbConnectionLabel(connection, server)}${database ? `/${database}` : ""} collection ${collection}: ` +
            `${result.affectedRows ?? result.rowCount} rows, ${durationMs} ms`,
        );
        res.json({ ...result, statementType: info.type, durationMs });
        return;
      }

      const sql = readString(body, "sql");
      if (!sql.trim()) throw new HttpError(400, "Query is required");
      if (sql.length > 50000) throw new HttpError(400, "Query is too long");
      const info = classifyStatement(sql, connection.engine);
      if (info.type === "EMPTY") {
        throw new HttpError(400, "Query contains no statement");
      }
      if (info.multiStatement) {
        store.addAudit(
          "db.query_rejected",
          `Rejected multi-statement query on ${dbConnectionLabel(connection, server)}`,
        );
        throw new HttpError(
          400,
          "Only one statement at a time; split the query and run each part separately.",
        );
      }
      if (connection.readOnly && !info.readOnly) {
        store.addAudit(
          "db.query_rejected",
          `Rejected ${info.type} on read-only connection ${dbConnectionLabel(connection, server)}`,
        );
        throw new HttpError(
          403,
          `Connection "${connection.name}" is read-only; ${info.type} is not allowed. Edit the connection to allow writes.`,
        );
      }
      if (info.destructive && !confirm) {
        res.status(409).json({
          error: `${info.type} without a WHERE clause (or dropping/truncating) affects the whole table. Confirm to run it.`,
          needsConfirm: true,
          statementType: info.type,
        });
        return;
      }
      const result = await withDbSession(server, connection, database, (session) =>
        session.query({ sql }),
      );
      const durationMs = Date.now() - startedAt;
      // The SQL text itself is never logged: literals in it may be sensitive.
      store.addAudit(
        "db.query",
        `${info.type} on ${dbConnectionLabel(connection, server)}${database ? `/${database}` : ""}: ` +
          `${result.affectedRows ?? result.rowCount} rows, ${durationMs} ms`,
      );
      res.json({ ...result, statementType: info.type, durationMs });
    }),
  );

  // --- Apps -------------------------------------------------------------------

  function getAppOr404(serverId: string, appId: string): AppRecord {
    const app = store.getApp(serverId, appId);
    if (!app) throw new HttpError(404, "App not found");
    return app;
  }

  async function publicApps(server: ServerRecord) {
    const apps = store.listApps(server.id);
    let statuses = new Map<string, AppStatus>();
    let statusError: string | null = null;
    try {
      statuses = await appsEngine.statuses(server, apps);
    } catch (err) {
      // Definitions must stay visible (and editable/deletable) even when
      // the target is unreachable; only the live status is unknown.
      statusError = err instanceof Error ? err.message : "Status check failed";
    }
    return {
      apps: apps.map((app) =>
        publicApp(app, statuses.get(app.id) ?? "unknown", appsEngine.isDeploying(app.id)),
      ),
      statusError,
    };
  }

  app.get(
    "/api/servers/:id/apps",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      res.json(await publicApps(server));
    }),
  );

  app.post(
    "/api/servers/:id/apps",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const input = validateAppInput((req.body ?? {}) as Record<string, unknown>, store, null);
      if (store.listApps(server.id).some((a) => a.slug === input.slug)) {
        throw new HttpError(400, `An app with slug "${input.slug}" already exists on this server`);
      }
      const now = new Date().toISOString();
      const { envKeysChanged: _changed, ...fields } = input;
      const app: AppRecord = {
        id: crypto.randomUUID(),
        serverId: server.id,
        ...fields,
        deploys: [],
        createdAt: now,
        updatedAt: now,
      };
      store.addApp(app);
      store.addAudit(
        "app.create",
        `Created app ${app.name} (${app.slug}, ${app.sourceType}) on ${server.name}` +
          (input.envKeysChanged.length > 0
            ? ` with env keys ${input.envKeysChanged.join(", ")}`
            : ""),
      );
      let warning: string | null = null;
      try {
        await appsEngine.writeEnvFile(server, app);
      } catch (err) {
        warning = `App saved, but writing the env file failed: ${err instanceof Error ? err.message : "unknown error"}. It will be written on deploy.`;
      }
      res.status(201).json({
        app: publicApp(app, "not-deployed", false),
        warning,
      });
    }),
  );

  app.put(
    "/api/servers/:id/apps/:appId",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const existing = getAppOr404(server.id, req.params.appId);
      if (appsEngine.isDeploying(existing.id)) {
        throw new HttpError(409, `A deploy is running for ${existing.name}; wait for it to finish`);
      }
      const input = validateAppInput(
        (req.body ?? {}) as Record<string, unknown>,
        store,
        existing,
      );
      const { envKeysChanged, ...fields } = input;
      const updated: AppRecord = {
        ...existing,
        ...fields,
        updatedAt: new Date().toISOString(),
      };
      store.updateApp(updated);
      store.addAudit(
        "app.update",
        `Updated app ${updated.name} (${updated.slug}) on ${server.name}` +
          (envKeysChanged.length > 0 ? `; env keys changed: ${envKeysChanged.join(", ")}` : ""),
      );
      let warning: string | null = null;
      try {
        await appsEngine.writeEnvFile(server, updated);
      } catch (err) {
        warning = `App saved, but writing the env file failed: ${err instanceof Error ? err.message : "unknown error"}. It will be written on deploy.`;
      }
      const { apps } = await publicApps(server);
      res.json({ app: apps.find((a) => a.id === updated.id), warning });
    }),
  );

  app.delete(
    "/api/servers/:id/apps/:appId",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const app = getAppOr404(server.id, req.params.appId);
      if (appsEngine.isDeploying(app.id)) {
        throw new HttpError(409, `A deploy is running for ${app.name}; wait for it to finish`);
      }
      const warning = await appsEngine.cleanupOnDelete(server, app);
      store.removeApp(server.id, app.id);
      store.addAudit(
        "app.delete",
        `Deleted app ${app.name} (${app.slug}) on ${server.name}; unit and env file removed, app directory kept`,
      );
      res.json({ ok: true, warning });
    }),
  );

  app.post(
    "/api/servers/:id/apps/:appId/action",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const app = getAppOr404(server.id, req.params.appId);
      const action = readString(req.body ?? {}, "action");
      if (action !== "start" && action !== "stop" && action !== "restart") {
        throw new HttpError(400, "Action must be start, stop, or restart");
      }
      await appsEngine.action(server, app, action);
      const { apps } = await publicApps(server);
      res.json({ ok: true, app: apps.find((a) => a.id === app.id) });
    }),
  );

  app.post(
    "/api/servers/:id/apps/:appId/deploy",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const app = getAppOr404(server.id, req.params.appId);
      const deployId = appsEngine.startDeploy(server, app);
      res.status(202).json({ ok: true, deployId });
    }),
  );

  app.post(
    "/api/servers/:id/apps/:appId/rollback",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const app = getAppOr404(server.id, req.params.appId);
      const confirm = (req.body ?? {}).confirm === true;
      const deployId = appsEngine.startRollback(server, app, confirm);
      res.status(202).json({ ok: true, deployId });
    }),
  );

  app.get(
    "/api/servers/:id/apps/:appId/logs",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const app = getAppOr404(server.id, req.params.appId);
      res.json({ text: await appsEngine.logs(server, app) });
    }),
  );

  // --- Alert settings -----------------------------------------------------------

  function publicAlertSettings(settings: AlertSettings) {
    return {
      configured: settings.botTokenEncrypted !== null,
      chatId: settings.chatId,
      offline: settings.offline,
      cpuEnabled: settings.cpuEnabled,
      cpuThreshold: settings.cpuThreshold,
      memoryEnabled: settings.memoryEnabled,
      memoryThreshold: settings.memoryThreshold,
      diskEnabled: settings.diskEnabled,
      diskThreshold: settings.diskThreshold,
    };
  }

  // --- Website uptime -------------------------------------------------------------

  const MAX_SITES = 30;

  function publicSites() {
    const { botTokenEncrypted, chatId } = store.alerts;
    return {
      sites: store.sites.map((site) => uptime.view(site)),
      telegram: Boolean(botTokenEncrypted && chatId),
    };
  }

  function getSiteOr404(id: string): SiteRecord {
    const site = store.sites.find((entry) => entry.id === id);
    if (!site) throw new HttpError(404, "Site not found");
    return site;
  }

  function readSite(body: Record<string, unknown>): { name: string; url: string } {
    const raw = readString(body, "url").trim();
    let url: URL;
    try {
      // "example.com" is what people type.
      url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
      throw new HttpError(400, "Enter a valid address, such as https://example.com");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new HttpError(400, "The address must start with http:// or https://");
    }
    if (url.username || url.password) {
      throw new HttpError(400, "The address must not contain a username or password");
    }
    if (url.href.length > 500) throw new HttpError(400, "The address is too long");
    const name = readString(body, "name").trim() || url.host;
    if (name.length > 80) throw new HttpError(400, "The name is too long");
    return { name, url: url.href };
  }

  app.get("/api/sites", (_req, res) => {
    res.json(publicSites());
  });

  app.post(
    "/api/sites",
    handle(async (req, res) => {
      const { name, url } = readSite((req.body ?? {}) as Record<string, unknown>);
      const sites = store.sites;
      if (sites.length >= MAX_SITES) throw new HttpError(400, `${MAX_SITES} sites at most`);
      if (sites.some((site) => site.url === url)) {
        throw new HttpError(409, "That address is already being checked");
      }
      const site = newSite(name, url);
      store.setSites([...sites, site]);
      store.addAudit("site.create", `Uptime check added for ${name} (${url})`);
      void uptime.check(site.id);
      res.status(201).json(publicSites());
    }),
  );

  app.put(
    "/api/sites/:siteId",
    handle(async (req, res) => {
      const saved = getSiteOr404(req.params.siteId);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const { name, url } = readSite({ name: saved.name, url: saved.url, ...body });
      const paused = typeof body.paused === "boolean" ? body.paused : saved.paused;
      if (store.sites.some((site) => site.url === url && site.id !== saved.id)) {
        throw new HttpError(409, "That address is already being checked");
      }
      store.setSites(
        store.sites.map((site) => (site.id === saved.id ? { ...site, name, url, paused } : site)),
      );
      if (url !== saved.url) uptime.reset(saved.id);
      else if (paused && !saved.paused) uptime.pause(saved.id);
      store.addAudit(
        "site.update",
        `Uptime check ${paused === saved.paused ? "updated" : paused ? "paused" : "resumed"} for ${name} (${url})`,
      );
      if (!paused) void uptime.check(saved.id);
      res.json(publicSites());
    }),
  );

  app.delete(
    "/api/sites/:siteId",
    handle(async (req, res) => {
      const saved = getSiteOr404(req.params.siteId);
      store.setSites(store.sites.filter((site) => site.id !== saved.id));
      uptime.reset(saved.id);
      store.addAudit("site.delete", `Uptime check removed for ${saved.name} (${saved.url})`);
      res.json(publicSites());
    }),
  );

  app.post(
    "/api/sites/:siteId/check",
    handle(async (req, res) => {
      const site = getSiteOr404(req.params.siteId);
      if (site.paused) throw new HttpError(409, "Resume the check first");
      await uptime.check(site.id);
      res.json(publicSites());
    }),
  );

  // --- Disk cleanup ---------------------------------------------------------------

  app.get(
    "/api/servers/:id/disk",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      res.json({ ...(await diskCleaner.measure(server)), job: diskCleaner.job(server.id) });
    }),
  );

  app.get("/api/servers/:id/disk/job", (req, res) => {
    res.json({ job: diskCleaner.job(getServerOr404(req.params.id).id) });
  });

  app.get(
    "/api/servers/:id/disk/largest",
    handle(async (req, res) => {
      res.json({ folders: await diskCleaner.largest(getServerOr404(req.params.id)) });
    }),
  );

  app.post(
    "/api/servers/:id/disk/clean",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const job = await diskCleaner.start(server, readString(body, "itemId"), body.packages);
      res.status(202).json({ job });
    }),
  );

  app.get("/api/settings/alerts", (_req, res) => {
    res.json(publicAlertSettings(store.alerts));
  });

  app.put(
    "/api/settings/alerts",
    handle(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const current = store.alerts;
      const readBoolean = (field: string, fallback: boolean): boolean => {
        const value = body[field];
        if (value === undefined) return fallback;
        if (typeof value !== "boolean") {
          throw new HttpError(400, `${field} must be true or false`);
        }
        return value;
      };
      const readThreshold = (field: string, fallback: number): number => {
        const value = body[field];
        if (value === undefined) return fallback;
        const parsed = Number(value);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 100) {
          throw new HttpError(400, `${field} must be a percentage between 1 and 100`);
        }
        return Math.round(parsed);
      };
      const chatId =
        body.chatId === undefined ? current.chatId : readString(body, "chatId").trim();
      if (chatId && !/^(-?\d+|@[A-Za-z0-9_]{5,})$/.test(chatId)) {
        throw new HttpError(
          400,
          "Chat ID must be a numeric ID (groups are negative) or an @channel name",
        );
      }
      const botToken = readString(body, "botToken").trim();
      let botTokenEncrypted = current.botTokenEncrypted;
      if (botToken) {
        if (botToken.length < 20 || botToken.length > 200 || !/^[A-Za-z0-9:_-]+$/.test(botToken)) {
          throw new HttpError(400, "Bot token does not look like a Telegram bot token");
        }
        botTokenEncrypted = encryptCredential(botToken, store.masterKey);
      }
      const next: AlertSettings = {
        botTokenEncrypted,
        chatId,
        offline: readBoolean("offline", current.offline),
        cpuEnabled: readBoolean("cpuEnabled", current.cpuEnabled),
        cpuThreshold: readThreshold("cpuThreshold", current.cpuThreshold),
        memoryEnabled: readBoolean("memoryEnabled", current.memoryEnabled),
        memoryThreshold: readThreshold("memoryThreshold", current.memoryThreshold),
        diskEnabled: readBoolean("diskEnabled", current.diskEnabled),
        diskThreshold: readThreshold("diskThreshold", current.diskThreshold),
      };
      store.setAlerts(next);
      const rule = (enabled: boolean, threshold: number) =>
        enabled ? `${threshold}%` : "off";
      store.addAudit(
        "alerts.settings",
        `Alert settings updated: chat ${next.chatId || "unset"}, offline ${next.offline ? "on" : "off"}, ` +
          `CPU ${rule(next.cpuEnabled, next.cpuThreshold)}, memory ${rule(next.memoryEnabled, next.memoryThreshold)}, ` +
          `disk ${rule(next.diskEnabled, next.diskThreshold)}${botToken ? ", bot token replaced" : ""}`,
      );
      res.json(publicAlertSettings(next));
    }),
  );

  app.delete(
    "/api/settings/alerts/token",
    handle(async (_req, res) => {
      const current = store.alerts;
      store.setAlerts({ ...current, botTokenEncrypted: null });
      store.addAudit("alerts.token_delete", "Telegram bot token removed from alert settings");
      res.json(publicAlertSettings(store.alerts));
    }),
  );

  app.post(
    "/api/settings/alerts/test",
    handle(async (_req, res) => {
      const settings = store.alerts;
      if (!settings.botTokenEncrypted || !settings.chatId) {
        throw new HttpError(400, "Set a bot token and chat ID before sending a test message");
      }
      const botToken = decryptCredential(settings.botTokenEncrypted, store.masterKey);
      try {
        await sendTelegramMessage(
          botToken,
          settings.chatId,
          `Fleetdeck test message\nAlerts are configured and this chat will receive them.\nTime: ${new Date().toISOString()}`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : "Sending the test message failed";
        store.addAudit("alerts.test_failed", `Test message to chat ${settings.chatId} failed`);
        throw new HttpError(502, message);
      }
      store.addAudit("alerts.test", `Test message sent to chat ${settings.chatId}`);
      res.json({ ok: true });
    }),
  );

  // --- AI connections -------------------------------------------------------------

  // Overridable for a corporate proxy and for tests.
  const AI_ENDPOINTS: Record<Exclude<AiProvider, "custom">, string> = {
    anthropic: process.env.ANTHROPIC_API_BASE ?? "https://api.anthropic.com",
    openai: process.env.OPENAI_API_BASE ?? "https://api.openai.com/v1",
    gemini:
      process.env.GEMINI_API_BASE ?? "https://generativelanguage.googleapis.com/v1beta/openai",
  };
  const MAX_AI_CONNECTIONS = 20;
  const MAX_AI_MODELS = 30;

  function aiBaseUrl(connection: Pick<AiConnection, "provider" | "baseUrl">): string {
    return connection.provider === "custom"
      ? (connection.baseUrl ?? "")
      : AI_ENDPOINTS[connection.provider];
  }

  function publicAiConnection(connection: AiConnection) {
    return {
      id: connection.id,
      name: connection.name,
      provider: connection.provider,
      baseUrl: aiBaseUrl(connection),
      models: connection.models,
      hasKey: connection.apiKeyEncrypted !== null,
    };
  }

  function publicAiSettings() {
    const { connections, active, approvalMode } = store.ai;
    return { connections: connections.map(publicAiConnection), active, approvalMode };
  }

  function validateAiBaseUrl(raw: string): string {
    // Pasting the full endpoint is the common mistake; keep only the base.
    const trimmed = raw
      .trim()
      .replace(/\/+$/, "")
      .replace(/\/(?:chat\/completions|models)$/, "");
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new HttpError(400, "Base URL must be a valid http(s) URL");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new HttpError(400, "Base URL must start with http:// or https://");
    }
    if (url.username || url.password) {
      throw new HttpError(400, "Base URL must not contain credentials; use the API key field");
    }
    if (url.search || url.hash) {
      throw new HttpError(400, "Base URL must not contain a query string or fragment");
    }
    return trimmed;
  }

  function getAiConnectionOr404(id: string): AiConnection {
    const connection = store.ai.connections.find((entry) => entry.id === id);
    if (!connection) throw new HttpError(404, "AI connection not found");
    return connection;
  }

  function readAiModel(value: unknown): string {
    const model = typeof value === "string" ? value.trim() : "";
    if (model.length > 200) throw new HttpError(400, "Model name is too long");
    return model;
  }

  // Reads the form over the saved connection, if there is one. The provider
  // is fixed once saved. An empty key keeps the saved one, but only while the
  // address stays the same: a key never goes to a different host.
  function readAiConnection(
    body: Record<string, unknown>,
    saved: AiConnection | null,
  ): AiConnection {
    const provider = saved?.provider ?? (readString(body, "provider") as AiProvider);
    if (!AI_PROVIDERS.includes(provider)) throw new HttpError(400, "Unknown AI provider");
    const baseUrl =
      provider === "custom" ? validateAiBaseUrl(readString(body, "baseUrl")) : null;
    const name = readString(body, "name").trim();
    if (name.length > 60) throw new HttpError(400, "Connection name is too long");
    const models = [
      ...new Set((Array.isArray(body.models) ? body.models : []).map(readAiModel).filter(Boolean)),
    ];
    if (models.length > MAX_AI_MODELS) {
      throw new HttpError(400, `A connection can hold ${MAX_AI_MODELS} models at most`);
    }
    const apiKey = readString(body, "apiKey").trim();
    if (apiKey.length > 500) throw new HttpError(400, "API key is too long");
    const sameHost =
      saved !== null &&
      (baseUrl === null || new URL(baseUrl).origin === new URL(aiBaseUrl(saved)).origin);
    const apiKeyEncrypted = apiKey
      ? encryptCredential(apiKey, store.masterKey)
      : sameHost
        ? (saved?.apiKeyEncrypted ?? null)
        : null;
    if (!apiKeyEncrypted && provider !== "custom") {
      throw new HttpError(400, "Enter an API key for this provider");
    }
    return {
      id: saved?.id ?? crypto.randomUUID(),
      name,
      provider,
      baseUrl,
      models,
      apiKeyEncrypted,
    };
  }

  function aiProviderConfig(connection: AiConnection, model: string): ProviderConfig {
    return {
      provider: connection.provider,
      baseUrl: aiBaseUrl(connection),
      model,
      apiKey: connection.apiKeyEncrypted
        ? decryptCredential(connection.apiKeyEncrypted, store.masterKey)
        : null,
    };
  }

  function readAiSelection(value: unknown): AiSelection {
    const input = (value ?? {}) as Record<string, unknown>;
    const connection = getAiConnectionOr404(readString(input, "connectionId"));
    const model = readString(input, "model");
    if (!connection.models.includes(model)) {
      throw new HttpError(400, "That model is not part of the connection any more. Pick another.");
    }
    return { connectionId: connection.id, model };
  }

  // Keeps the selected model valid after a connection changed or went away.
  // Another connection is never chosen automatically while one was selected:
  // that would send server data to a provider nobody picked.
  function saveAiConnections(connections: AiConnection[]): void {
    const current = store.ai;
    let active = current.active;
    const selected = connections.find((entry) => entry.id === active?.connectionId);
    if (active && !selected?.models.includes(active.model)) {
      active = selected?.models[0]
        ? { connectionId: selected.id, model: selected.models[0] }
        : null;
    } else if (!active && current.connections.length === 0 && connections[0]?.models[0]) {
      active = { connectionId: connections[0].id, model: connections[0].models[0] };
    }
    store.setAi({ ...current, connections, active });
  }

  function requireAiName(connection: AiConnection): void {
    if (!connection.name) throw new HttpError(400, "Give the connection a name");
    if (connection.models.length === 0) throw new HttpError(400, "Add at least one model");
  }

  app.get("/api/settings/ai", (_req, res) => {
    res.json(publicAiSettings());
  });

  app.put(
    "/api/settings/ai",
    handle(async (req, res) => {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const next = store.ai;
      if (body.approvalMode !== undefined) {
        next.approvalMode = readString(body, "approvalMode") as ApprovalMode;
        if (!APPROVAL_MODES.includes(next.approvalMode)) {
          throw new HttpError(400, "Unknown command approval mode");
        }
      }
      if (body.active !== undefined) next.active = readAiSelection(body.active);
      store.setAi(next);
      const connection = next.connections.find((entry) => entry.id === next.active?.connectionId);
      store.addAudit(
        "ai.settings",
        `AI copilot settings updated: ${connection ? `${connection.name}, model ${next.active?.model}` : "no model"}, ` +
          `command approval ${next.approvalMode}`,
      );
      res.json(publicAiSettings());
    }),
  );

  app.post(
    "/api/settings/ai/connections",
    handle(async (req, res) => {
      const connection = readAiConnection((req.body ?? {}) as Record<string, unknown>, null);
      requireAiName(connection);
      const { connections } = store.ai;
      if (connections.length >= MAX_AI_CONNECTIONS) {
        throw new HttpError(400, `${MAX_AI_CONNECTIONS} AI connections at most`);
      }
      saveAiConnections([...connections, connection]);
      store.addAudit(
        "ai.connection_create",
        `AI connection ${connection.name} added (${aiBaseUrl(connection)})`,
      );
      res.status(201).json(publicAiSettings());
    }),
  );

  app.put(
    "/api/settings/ai/connections/:connectionId",
    handle(async (req, res) => {
      const saved = getAiConnectionOr404(req.params.connectionId);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const next = readAiConnection(body, saved);
      requireAiName(next);
      saveAiConnections(
        store.ai.connections.map((entry) => (entry.id === saved.id ? next : entry)),
      );
      store.addAudit(
        "ai.connection_update",
        `AI connection ${next.name} updated (${aiBaseUrl(next)})` +
          `${readString(body, "apiKey").trim() ? ", API key replaced" : saved.apiKeyEncrypted && !next.apiKeyEncrypted ? ", saved API key cleared for the new address" : ""}`,
      );
      res.json(publicAiSettings());
    }),
  );

  app.delete(
    "/api/settings/ai/connections/:connectionId",
    handle(async (req, res) => {
      const saved = getAiConnectionOr404(req.params.connectionId);
      saveAiConnections(store.ai.connections.filter((entry) => entry.id !== saved.id));
      store.addAudit("ai.connection_delete", `AI connection ${saved.name} removed`);
      res.json(publicAiSettings());
    }),
  );

  // Test and model listing work on the form as it is now, saved or not.
  function draftAiConnection(req: Request): AiConnection {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = readString(body, "id");
    return readAiConnection(body, id ? getAiConnectionOr404(id) : null);
  }

  app.post(
    "/api/settings/ai/test",
    handle(async (req, res) => {
      const connection = draftAiConnection(req);
      const model = readAiModel((req.body as Record<string, unknown>).model);
      if (!model) throw new HttpError(400, "Add a model to test the connection with");
      const config = aiProviderConfig(connection, model);
      try {
        await testProvider(config);
      } catch (err) {
        store.addAudit(
          "ai.test_failed",
          `AI provider test failed for ${config.baseUrl} model ${model}`,
        );
        throw err;
      }
      store.addAudit("ai.test", `AI provider test succeeded for ${config.baseUrl} model ${model}`);
      res.json({ ok: true });
    }),
  );

  app.post(
    "/api/settings/ai/models",
    handle(async (req, res) => {
      const config = aiProviderConfig(draftAiConnection(req), "");
      let models: string[];
      try {
        models = await listProviderModels(config);
      } catch (err) {
        store.addAudit("ai.models_failed", `AI provider model list failed for ${config.baseUrl}`);
        throw err;
      }
      store.addAudit(
        "ai.models",
        `AI provider listed ${models.length} models for ${config.baseUrl}`,
      );
      res.json({ models });
    }),
  );

  // --- AI Copilot chat ------------------------------------------------------------

  const copilotStreaming = new Set<string>();
  const copilotExecuting = new Set<string>();

  function serializeCopilotMessage(message: CopilotMessage) {
    if (message.role === "assistant") {
      // Proposals stored before classification existed get their class
      // computed here so the UI can label them correctly.
      const proposals = message.proposals.map((proposal) => ({
        ...proposal,
        commandClass: proposal.commandClass ?? classifyCommand(proposal.command),
        destructive: proposal.destructive || isDestructiveCommand(proposal.command),
      }));
      return { ...message, proposals, segments: messageSegments(message.text, proposals) };
    }
    return message;
  }

  type CopilotCommandRecord = Extract<CopilotMessage, { role: "command" }>;

  // Runs one proposal over SSH and records the outcome. Shared by manual
  // approval and the approval modes that run a class automatically; the
  // audit log always says which class ran under which mode, and whether
  // a click was involved.
  async function executeProposal(
    server: ServerRecord,
    messages: CopilotMessage[],
    proposal: CopilotProposal,
    approvalMode: ApprovalMode,
    auto: boolean,
  ): Promise<CopilotCommandRecord> {
    const commandClass: CommandClass = classifyCommand(proposal.command);
    proposal.commandClass = commandClass;
    proposal.destructive = commandClass === "destructive";
    copilotExecuting.add(proposal.id);
    store.addAudit(
      auto ? "copilot.command_auto" : "copilot.command_approved",
      auto
        ? `Copilot command ran automatically on ${server.name} (${commandClass}, approval mode ${approvalMode}): ${proposal.command.slice(0, 300)}`
        : `Copilot command approved for ${server.name} (${commandClass}, approval mode ${approvalMode}): ${proposal.command.slice(0, 300)}`,
    );
    let exitCode: number | null = null;
    let output = "";
    try {
      const result = await pool.exec(server, proposal.command, {
        timeoutMs: 30 * 1000,
        maxStdoutBytes: 256 * 1024,
      });
      exitCode = result.exitCode;
      output = [result.stdout, result.stderr].filter(Boolean).join("");
    } catch (err) {
      output = err instanceof Error ? err.message : "Command could not be run";
    } finally {
      copilotExecuting.delete(proposal.id);
    }
    proposal.state = "executed";
    proposal.autoRan = auto;
    const record: CopilotCommandRecord = {
      id: crypto.randomUUID(),
      role: "command",
      proposalId: proposal.id,
      command: proposal.command,
      exitCode,
      output: truncateCommandOutput(output),
      rejected: false,
      commandClass,
      approvalMode,
      autoRan: auto,
      at: new Date().toISOString(),
    };
    messages.push(record);
    store.setCopilotChat(server.id, messages);
    store.addAudit(
      "copilot.command_executed",
      `Copilot command executed on ${server.name}: ${proposal.command.slice(0, 300)} ` +
        `(exit ${exitCode ?? "unknown"}, ${commandClass}, approval mode ${approvalMode}, ` +
        `${auto ? "automatic" : "approved"})`,
    );
    return record;
  }

  // After a streamed answer, run the proposals the approval mode covers
  // without waiting for a click. Capped per turn so one answer cannot
  // queue an unbounded batch; the rest stay pending for manual approval.
  const MAX_AUTO_COMMANDS_PER_TURN = 5;
  async function autoRunProposals(
    server: ServerRecord,
    proposals: CopilotProposal[],
    approvalMode: ApprovalMode,
  ): Promise<CopilotCommandRecord[]> {
    const records: CopilotCommandRecord[] = [];
    const messages = store.getCopilotChat(server.id);
    for (const proposal of proposals) {
      if (records.length >= MAX_AUTO_COMMANDS_PER_TURN) break;
      if (proposal.state !== "pending" || copilotExecuting.has(proposal.id)) continue;
      if (!runsAutomatically(classifyCommand(proposal.command), approvalMode)) continue;
      records.push(await executeProposal(server, messages, proposal, approvalMode, true));
    }
    return records;
  }

  app.get(
    "/api/servers/:id/copilot",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const settings = store.ai;
      res.json({
        messages: store.getCopilotChat(server.id).map(serializeCopilotMessage),
        connections: settings.connections.map((connection) => ({
          id: connection.id,
          name: connection.name,
          host: new URL(aiBaseUrl(connection)).host,
          models: connection.models,
        })),
        active: settings.active,
        approvalMode: settings.approvalMode,
      });
    }),
  );

  app.delete(
    "/api/servers/:id/copilot",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      store.clearCopilotChat(server.id);
      store.addAudit("copilot.clear", `Copilot conversation cleared for ${server.name}`);
      res.json({ ok: true });
    }),
  );

  // Best-effort context: a slow or missing systemctl/ps must not block chat.
  async function copilotContext(server: ServerRecord): Promise<string> {
    const overview = await overviewFor(server);
    const [unitsResult, processesResult] = await Promise.all([
      pool
        .exec(server, "systemctl list-units --type=service --all --no-pager --no-legend", {
          timeoutMs: 8000,
        })
        .catch(() => null),
      pool
        .exec(server, "ps -eo pid=,user=,%cpu=,%mem=,args= --sort=-%cpu | head -n 8", {
          timeoutMs: 8000,
        })
        .catch(() => null),
    ]);
    return buildServerContext({
      serverName: server.name,
      status: overview.status,
      metrics: overview.metrics,
      overviewError: overview.error,
      failedUnits:
        unitsResult && unitsResult.exitCode === 0
          ? parseSystemdUnits(unitsResult.stdout).filter(
              (unit) => unit.active === "failed" || unit.sub === "failed",
            )
          : null,
      topProcesses:
        processesResult && processesResult.exitCode === 0
          ? parseProcesses(processesResult.stdout)
          : null,
    });
  }

  app.post(
    "/api/servers/:id/copilot/chat",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const continueTurn = body.continue === true;
      const text = readString(body, "message").trim();
      if (!continueTurn && !text) throw new HttpError(400, "Message is required");
      if (text.length > 4000) {
        throw new HttpError(400, "Message is too long (4000 characters max)");
      }
      // The panel names the model it shows, so a switch in another tab cannot
      // send this conversation to a provider the admin does not see here.
      const selection = body.selection ? readAiSelection(body.selection) : store.ai.active;
      if (!selection) throw new HttpError(400, "Choose an AI model before using the copilot.");
      const config = aiProviderConfig(
        getAiConnectionOr404(selection.connectionId),
        selection.model,
      );
      const approvalMode = store.ai.approvalMode;
      if (copilotStreaming.has(server.id)) {
        throw new HttpError(409, "The copilot is already answering for this server");
      }

      const messages = store.getCopilotChat(server.id);
      if (continueTurn && messages.length === 0) {
        throw new HttpError(400, "Nothing to continue yet");
      }
      if (!continueTurn) {
        messages.push({
          id: crypto.randomUUID(),
          role: "user",
          text,
          at: new Date().toISOString(),
        });
        store.setCopilotChat(server.id, messages);
        store.addAudit(
          "copilot.message",
          `Copilot message sent for ${server.name} (${text.length} characters)`,
        );
      }

      copilotStreaming.add(server.id);
      const abort = new AbortController();
      let finished = false;
      res.on("close", () => {
        if (!finished) abort.abort();
      });
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      const send = (event: Record<string, unknown>) => {
        if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
      };

      send({ type: "start" });
      // Models can think for a while without output; proxies drop silent
      // connections.
      const heartbeat = setInterval(() => {
        if (!res.writableEnded) res.write(": waiting\n\n");
      }, 15000);

      let fullText = "";
      const parser = new ProposalStreamParser(
        (chunk) => send({ type: "delta", text: chunk }),
        (proposal) => {
          store.addAudit(
            "copilot.command_proposed",
            `Copilot proposed a command for ${server.name} (${proposal.commandClass ?? classifyCommand(proposal.command)}, approval mode ${approvalMode}): ${proposal.command.slice(0, 300)}`,
          );
          if (proposal.destructive) {
            store.addAudit(
              "copilot.command_destructive",
              `Destructive command proposed for ${server.name}: ${proposal.command.slice(0, 300)}`,
            );
          }
          send({ type: "proposal", proposal });
        },
      );

      const saveAssistant = (): CopilotMessage | null => {
        if (!fullText.trim() && parser.proposals.length === 0) return null;
        const message: CopilotMessage = {
          id: crypto.randomUUID(),
          role: "assistant",
          text: fullText,
          proposals: parser.proposals,
          model: selection.model,
          at: new Date().toISOString(),
        };
        const current = store.getCopilotChat(server.id);
        current.push(message);
        store.setCopilotChat(server.id, current);
        return message;
      };

      try {
        const context = await copilotContext(server);
        const turns = [
          {
            role: "system" as const,
            content: buildSystemPrompt(server.name, context, approvalMode),
          },
          ...historyToTurns(messages),
        ];
        await streamChatCompletion(config, turns, abort.signal, (delta) => {
          fullText += delta;
          parser.push(delta);
        });
        parser.finish(true);
        const saved = saveAssistant();
        if (!saved) {
          send({
            type: "error",
            error: "The AI provider returned an empty answer. Try again.",
          });
        } else {
          // Proposals the approval mode covers run now, before the done
          // event, so the saved message already shows them as executed
          // and the client can continue the turn for interpretation.
          const commandMessages =
            saved.role === "assistant"
              ? await autoRunProposals(server, saved.proposals, approvalMode)
              : [];
          send({
            type: "done",
            message: serializeCopilotMessage(saved),
            commandMessages,
            autoExecuted: commandMessages.length,
          });
        }
      } catch (err) {
        parser.finish(false);
        // Keep whatever partial answer arrived, including on user Stop.
        const saved = saveAssistant();
        if (!abort.signal.aborted) {
          const message =
            err instanceof Error ? err.message : "The copilot request failed";
          send({ type: "error", error: message, message: saved ? serializeCopilotMessage(saved) : null });
        }
      } finally {
        finished = true;
        clearInterval(heartbeat);
        copilotStreaming.delete(server.id);
        if (!res.writableEnded) res.end();
      }
    }),
  );

  function findProposal(serverId: string, proposalId: string) {
    const messages = store.getCopilotChat(serverId);
    for (const message of messages) {
      if (message.role !== "assistant") continue;
      const proposal = message.proposals.find((entry) => entry.id === proposalId);
      if (proposal) return { messages, proposal };
    }
    throw new HttpError(404, "Proposed command not found");
  }

  app.post(
    "/api/servers/:id/copilot/proposals/:proposalId/approve",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const { messages, proposal } = findProposal(server.id, req.params.proposalId);
      if (proposal.state !== "pending" || copilotExecuting.has(proposal.id)) {
        throw new HttpError(409, "This command has already been handled");
      }
      // Rechecked in the backend at execution time, not trusted from the UI.
      const commandClass = classifyCommand(proposal.command);
      const destructive = commandClass === "destructive";
      if (destructive && (req.body ?? {}).confirm !== true) {
        store.addAudit(
          "copilot.command_destructive",
          `Destructive command awaiting extra confirmation for ${server.name}: ${proposal.command.slice(0, 300)}`,
        );
        throw new CopilotHttpError(
          409,
          "This command looks destructive and needs explicit confirmation before it runs.",
          true,
        );
      }
      const record = await executeProposal(
        server,
        messages,
        proposal,
        store.ai.approvalMode,
        false,
      );
      res.json({ proposal, message: record });
    }),
  );

  app.post(
    "/api/servers/:id/copilot/proposals/:proposalId/reject",
    handle(async (req, res) => {
      const server = getServerOr404(req.params.id);
      const { messages, proposal } = findProposal(server.id, req.params.proposalId);
      if (proposal.state !== "pending" || copilotExecuting.has(proposal.id)) {
        throw new HttpError(409, "This command has already been handled");
      }
      proposal.state = "rejected";
      const approvalMode = store.ai.approvalMode;
      const commandClass = classifyCommand(proposal.command);
      proposal.commandClass = commandClass;
      const record: CopilotMessage = {
        id: crypto.randomUUID(),
        role: "command",
        proposalId: proposal.id,
        command: proposal.command,
        exitCode: null,
        output: "",
        rejected: true,
        commandClass,
        approvalMode,
        autoRan: false,
        at: new Date().toISOString(),
      };
      messages.push(record);
      store.setCopilotChat(server.id, messages);
      store.addAudit(
        "copilot.command_rejected",
        `Copilot command rejected for ${server.name} (${commandClass}, approval mode ${approvalMode}): ${proposal.command.slice(0, 300)}`,
      );
      res.json({ proposal, message: record });
    }),
  );

  // --- Audit --------------------------------------------------------------------

  app.get("/api/audit", (_req, res) => {
    res.json({ entries: store.listAudit() });
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // --- Static client --------------------------------------------------------------
  // The client is built separately; the API must keep working before it exists.
  const clientDist =
    process.env.CLIENT_DIST ?? path.join(__dirname, "../../client/dist");
  const indexHtml = path.join(clientDist, "index.html");
  if (fs.existsSync(clientDist)) {
    app.use(
      express.static(clientDist, {
        setHeaders: (res, filePath) => {
          // index.html names the hashed bundles, so it must never be served
          // stale after a deploy; the bundles themselves never change.
          if (filePath.endsWith("index.html")) {
            res.setHeader("Cache-Control", "no-cache");
          } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      }),
    );
  }
  app.get("*", (req, res) => {
    // A missing bundle must 404, not fall through to index.html: the browser
    // refuses HTML as a module script and the panel renders blank with no
    // error anywhere (rename deploy, 2026-12-18).
    if (req.path.startsWith("/assets/") || path.extname(req.path)) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (fs.existsSync(indexHtml)) {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtml);
    } else {
      res.status(404).json({ error: "Client build not found; the API is available under /api" });
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppHttpError || err instanceof CopilotHttpError) {
      res.status(err.status).json({
        error: err.message,
        ...(err.needsConfirm ? { needsConfirm: true } : {}),
      });
      return;
    }
    if (
      err instanceof HttpError ||
      err instanceof DbHttpError ||
      err instanceof DiskHttpError
    ) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if (err instanceof SyntaxError) {
      res.status(400).json({ error: "Request body is not valid JSON" });
      return;
    }
    const message = err instanceof Error ? err.message : "Internal server error";
    // SSH and other upstream failures land here; they are not the caller's fault.
    res.status(502).json({ error: message });
  });

  // --- Terminal WebSocket -----------------------------------------------------------

  function attachWebSocket(httpServer: http.Server): void {
    const wss = new WebSocketServer({ noServer: true });

    httpServer.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const terminalMatch = url.pathname.match(/^\/ws\/terminal\/([^/]+)$/);
      const logMatch = url.pathname.match(/^\/ws\/logs\/([^/]+)$/);
      const deployMatch = url.pathname.match(/^\/ws\/apps\/([^/]+)\/([^/]+)\/deploy$/);
      const match = terminalMatch ?? logMatch ?? deployMatch;
      if (!match) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!isAuthenticated(req)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!isSameOrigin(req)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      const server = store.getServer(decodeURIComponent(match[1]));
      if (!server) {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        socket.destroy();
        return;
      }
      if (deployMatch) {
        const app = store.getApp(server.id, decodeURIComponent(deployMatch[2]));
        if (!app) {
          socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
          socket.destroy();
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          openDeployStream(ws, app.id);
        });
        return;
      }
      if (logMatch) {
        const resolveCommand = async (): Promise<{ command: string; label: string }> => {
          if (url.searchParams.get("source") === "app") {
            const appId = url.searchParams.get("appId") ?? "";
            const app = store.getApp(server.id, appId);
            if (!app) throw new HttpError(404, "App not found");
            return appsEngine.liveLogCommand(server, app);
          }
          return logStreamCommand(url);
        };
        resolveCommand()
          .then((streamCommand) => {
            wss.handleUpgrade(req, socket, head, (ws) => {
              void openLogStream(ws, server, streamCommand.command, streamCommand.label);
            });
          })
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : "Invalid log stream request";
            const status =
              err instanceof HttpError || err instanceof AppHttpError ? err.status : 400;
            socket.write(
              `HTTP/1.1 ${status} Error\r\nContent-Type: text/plain\r\n\r\n${message}`,
            );
            socket.destroy();
          });
        return;
      }
      const cols = clampDimension(url.searchParams.get("cols"), 80, 10, 500);
      const rows = clampDimension(url.searchParams.get("rows"), 24, 5, 200);
      wss.handleUpgrade(req, socket, head, (ws) => {
        void openTerminal(ws, server, cols, rows);
      });
    });
  }

  async function openTerminal(
    ws: WebSocket,
    server: ServerRecord,
    cols: number,
    rows: number,
  ): Promise<void> {
    store.addAudit("terminal.open", `Opened terminal on ${server.name}`);
    // Input can arrive before the shell channel is ready; hold it instead of dropping it.
    const pendingInput: string[] = [];
    let stream: Awaited<ReturnType<SshPool["shell"]>> | null = null;
    let closed = false;

    ws.on("message", (data) => {
      let message: { type?: string; data?: string; cols?: number; rows?: number };
      try {
        message = JSON.parse(data.toString()) as typeof message;
      } catch {
        return;
      }
      if (message.type === "input" && typeof message.data === "string") {
        if (stream) stream.write(message.data);
        else pendingInput.push(message.data);
      } else if (
        message.type === "resize" &&
        stream &&
        Number.isInteger(message.cols) &&
        Number.isInteger(message.rows)
      ) {
        stream.setWindow(
          clampDimension(String(message.rows), rows, 5, 200),
          clampDimension(String(message.cols), cols, 10, 500),
          0,
          0,
        );
      }
    });

    ws.on("close", () => {
      closed = true;
      // Closing the terminal ends the shell channel only; the pooled SSH
      // connection stays up for metrics and the next terminal.
      stream?.close();
    });

    try {
      stream = await pool.shell(server, cols, rows);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not open terminal";
      if (ws.readyState === ws.OPEN) {
        ws.send(`\r\n${message}\r\n`);
        ws.close(1011, "Terminal failed to open");
      }
      return;
    }

    if (closed) {
      stream.close();
      return;
    }
    for (const chunk of pendingInput) stream.write(chunk);
    pendingInput.length = 0;

    stream.on("data", (chunk: Buffer) => {
      if (ws.readyState === ws.OPEN) ws.send(chunk.toString("utf8"));
    });
    stream.on("close", () => {
      if (ws.readyState === ws.OPEN) ws.close(1000, "Shell exited");
    });
  }

  async function openLogStream(
    ws: WebSocket,
    server: ServerRecord,
    command: string,
    label: string,
  ): Promise<void> {
    store.addAudit("log.live_open", `Opened live log tail (${label}) on ${server.name}`);
    let stream: Awaited<ReturnType<SshPool["stream"]>> | null = null;
    let closed = false;

    const send = (payload: Record<string, string>) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
    };
    const stop = () => {
      closed = true;
      // Closing the SSH channel terminates journalctl/tail on the target;
      // the pooled connection itself stays up for the next request.
      stream?.close();
    };

    ws.on("message", (data) => {
      try {
        const message = JSON.parse(data.toString()) as { type?: string };
        if (message.type === "stop") {
          stop();
          if (ws.readyState === ws.OPEN) ws.close(1000, "Stopped");
        }
      } catch {
        // Unknown client messages do not affect the stream.
      }
    });
    ws.on("close", stop);

    try {
      stream = await pool.stream(server, command);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not open log stream";
      send({ type: "error", message });
      if (ws.readyState === ws.OPEN) ws.close(1011, "Log stream failed to open");
      return;
    }
    if (closed) {
      stream.close();
      return;
    }
    const forward = (chunk: Buffer) => send({ type: "data", data: chunk.toString("utf8") });
    stream.on("data", forward);
    stream.stderr.on("data", forward);
    stream.on("close", () => {
      if (!closed && ws.readyState === ws.OPEN) {
        send({ type: "end", message: "Log stream ended." });
        ws.close(1000, "Log stream ended");
      }
    });
    stream.on("error", (err: Error) => {
      send({ type: "error", message: err.message });
      if (ws.readyState === ws.OPEN) ws.close(1011, "Log stream failed");
    });
  }

  // Deploy output: subscribing replays everything buffered so far, then
  // streams live until the done event. The deploy itself runs whether or
  // not anyone is watching.
  function openDeployStream(ws: WebSocket, appId: string): void {
    const unsubscribe = appsEngine.subscribe(appId, (event) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(event));
      if (event.type === "done" && ws.readyState === ws.OPEN) {
        ws.close(1000, "Deploy finished");
      }
    });
    if (!unsubscribe) {
      if (ws.readyState === ws.OPEN) {
        ws.send(
          JSON.stringify({ type: "error", message: "No deploy has run for this app yet." }),
        );
        ws.close(1000, "No deploy");
      }
      return;
    }
    ws.on("close", unsubscribe);
  }

  return { app, store, attachWebSocket };
}

function clampDimension(
  value: string | null,
  fallback: number,
  min: number,
  max: number,
): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}
