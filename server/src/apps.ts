import crypto from "node:crypto";
import { decryptCredential, encryptCredential } from "./security";
import type { SshPool } from "./ssh";
import type {
  AppEnvEntry,
  AppRecord,
  AppSourceType,
  DeployRecord,
  ServerRecord,
  Store,
} from "./store";

export class AppHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly needsConfirm = false,
  ) {
    super(message);
  }
}

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/;
const BRANCH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const DOMAIN_PATTERN =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const CONTROL_PATTERN = /[\0-\x1f\x7f]/;

const BUILD_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_DEPLOY_HISTORY = 20;
const MAX_JOB_LINES = 2000;

export type AppStatus =
  | "running"
  | "stopped"
  | "failed"
  | "starting"
  | "not-deployed"
  | "unknown";

export interface PublicApp {
  id: string;
  serverId: string;
  name: string;
  slug: string;
  sourceType: AppSourceType;
  repoUrl: string | null;
  branch: string | null;
  directory: string;
  composeFile: string | null;
  buildCommand: string | null;
  startCommand: string | null;
  port: number | null;
  domain: string | null;
  healthPath: string;
  buildMemoryMb: number | null;
  runtimeMemoryMb: number | null;
  // Keys only; values are never sent back to the browser.
  env: Array<{ key: string; configured: true }>;
  deploys: DeployRecord[];
  unit: string | null;
  status: AppStatus;
  deploying: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DeployEvent {
  type: "stage" | "line" | "done" | "error";
  stage?: string;
  data?: string;
  status?: "success" | "failed";
  message?: string;
  commitAfter?: string | null;
}

interface DeployJob {
  id: string;
  appId: string;
  kind: "deploy" | "rollback";
  events: DeployEvent[];
  subscribers: Set<(event: DeployEvent) => void>;
  done: boolean;
}

interface TargetInfo {
  uid: number;
  home: string;
  root: boolean;
  unitDir: string;
  envDir: string;
  systemctl: string;
  systemdRun: string;
  journalctl: string;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function readString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  return typeof value === "string" ? value : "";
}

function validateAbsolutePath(value: string, label: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed.startsWith("/") || trimmed === "/") {
    throw new AppHttpError(400, `${label} must be an absolute path below /`);
  }
  if (CONTROL_PATTERN.test(trimmed) || /[\s'"\\]/.test(trimmed)) {
    throw new AppHttpError(
      400,
      `${label} must not contain spaces, quotes, or control characters`,
    );
  }
  if (trimmed.split("/").includes("..")) {
    throw new AppHttpError(400, `${label} must not contain .. segments`);
  }
  return trimmed;
}

function validateCommand(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length > 1000 || CONTROL_PATTERN.test(trimmed)) {
    throw new AppHttpError(400, `${label} must be a single line of at most 1000 characters`);
  }
  return trimmed;
}

function readMemoryMb(
  body: Record<string, unknown>,
  field: string,
  fallback: number,
): number | null {
  const raw = body[field];
  if (raw === undefined) return fallback;
  if (raw === null || raw === "") return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 64 || value > 65536) {
    throw new AppHttpError(
      400,
      `${field} must be empty (no limit) or an integer between 64 and 65536 MB`,
    );
  }
  return value;
}

export interface AppInput {
  name: string;
  slug: string;
  sourceType: AppSourceType;
  repoUrl: string | null;
  branch: string | null;
  directory: string;
  composeFile: string | null;
  buildCommand: string | null;
  startCommand: string | null;
  port: number | null;
  domain: string | null;
  healthPath: string;
  buildMemoryMb: number | null;
  runtimeMemoryMb: number | null;
  env: AppEnvEntry[];
  envKeysChanged: string[];
}

// Validates a create/update payload. Env entries arrive as
// [{ key, value }] where value null means "keep the stored value" (the UI
// never receives values, so it cannot send them back); a string replaces
// the value, and a key missing from the list is removed.
export function validateAppInput(
  body: Record<string, unknown>,
  store: Store,
  existing: AppRecord | null,
): AppInput {
  const name = readString(body, "name").trim();
  if (!name || name.length > 100 || CONTROL_PATTERN.test(name)) {
    throw new AppHttpError(400, "App name is required (at most 100 characters)");
  }
  const slug = existing ? existing.slug : readString(body, "slug").trim();
  if (!SLUG_PATTERN.test(slug)) {
    throw new AppHttpError(
      400,
      "Slug must be lowercase letters, digits, and hyphens, starting and ending with a letter or digit",
    );
  }
  const sourceType = readString(body, "sourceType");
  if (sourceType !== "git" && sourceType !== "folder" && sourceType !== "compose") {
    throw new AppHttpError(400, "sourceType must be git, folder, or compose");
  }

  let repoUrl: string | null = null;
  let branch: string | null = null;
  let composeFile: string | null = null;
  let directory: string;

  if (sourceType === "git") {
    repoUrl = readString(body, "repoUrl").trim();
    if (
      !repoUrl ||
      repoUrl.length > 500 ||
      CONTROL_PATTERN.test(repoUrl) ||
      /\s/.test(repoUrl) ||
      repoUrl.startsWith("-") ||
      !/^(https?:\/\/|git@|ssh:\/\/|git:\/\/|file:\/\/|\/)/.test(repoUrl)
    ) {
      throw new AppHttpError(
        400,
        "Repository URL must be an https, ssh, git, or file URL without spaces",
      );
    }
    branch = readString(body, "branch").trim() || "main";
    if (
      !BRANCH_PATTERN.test(branch) ||
      branch.includes("..") ||
      branch.endsWith("/") ||
      branch.endsWith(".lock")
    ) {
      throw new AppHttpError(400, "Branch name is not valid");
    }
    directory = validateAbsolutePath(readString(body, "directory"), "Directory");
  } else if (sourceType === "folder") {
    directory = validateAbsolutePath(readString(body, "directory"), "Directory");
  } else {
    composeFile = validateAbsolutePath(
      readString(body, "composeFile"),
      "Compose file",
    );
    if (!/\.ya?ml$/.test(composeFile)) {
      throw new AppHttpError(400, "Compose file must end in .yml or .yaml");
    }
    directory = composeFile.slice(0, composeFile.lastIndexOf("/")) || "/";
    if (directory === "/") {
      throw new AppHttpError(400, "Compose file must live in a directory below /");
    }
  }

  const buildCommand = validateCommand(readString(body, "buildCommand"), "Build command") || null;
  let startCommand: string | null = null;
  if (sourceType !== "compose") {
    startCommand = validateCommand(readString(body, "startCommand"), "Start command");
    if (!startCommand) {
      throw new AppHttpError(400, "Start command is required for git and folder apps");
    }
  }

  let port: number | null = null;
  const rawPort = body.port;
  if (rawPort !== undefined && rawPort !== null && rawPort !== "") {
    port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new AppHttpError(400, "Port must be an integer between 1 and 65535");
    }
  }

  const domainRaw = readString(body, "domain").trim().toLowerCase();
  let domain: string | null = null;
  if (domainRaw) {
    if (!DOMAIN_PATTERN.test(domainRaw)) {
      throw new AppHttpError(400, "Domain must be a hostname such as app.example.com");
    }
    domain = domainRaw;
  }

  const healthPath = readString(body, "healthPath").trim() || "/";
  if (
    !healthPath.startsWith("/") ||
    healthPath.length > 200 ||
    /[\s'"\\]/.test(healthPath) ||
    CONTROL_PATTERN.test(healthPath)
  ) {
    throw new AppHttpError(400, "Health check path must start with / and contain no spaces");
  }

  const buildMemoryMb = readMemoryMb(body, "buildMemoryMb", 768);
  const runtimeMemoryMb = readMemoryMb(body, "runtimeMemoryMb", 512);

  const env: AppEnvEntry[] = [];
  const envKeysChanged: string[] = [];
  const rawEnv = Array.isArray(body.env) ? body.env : [];
  if (rawEnv.length > 100) {
    throw new AppHttpError(400, "At most 100 environment variables");
  }
  const seen = new Set<string>();
  for (const item of rawEnv) {
    if (!item || typeof item !== "object") {
      throw new AppHttpError(400, "Environment entries must be { key, value } objects");
    }
    const entry = item as Record<string, unknown>;
    const key = readString(entry, "key").trim();
    if (!ENV_KEY_PATTERN.test(key)) {
      throw new AppHttpError(400, `Environment key "${key}" is not a valid variable name`);
    }
    if (seen.has(key)) {
      throw new AppHttpError(400, `Environment key ${key} is listed twice`);
    }
    seen.add(key);
    const previous = existing?.env.find((e) => e.key === key);
    if (entry.value === null || entry.value === undefined) {
      if (!previous) {
        throw new AppHttpError(400, `Environment key ${key} needs a value`);
      }
      env.push(previous);
      continue;
    }
    if (typeof entry.value !== "string") {
      throw new AppHttpError(400, `Environment value for ${key} must be text`);
    }
    if (entry.value.length > 4096 || CONTROL_PATTERN.test(entry.value)) {
      throw new AppHttpError(
        400,
        `Environment value for ${key} must be a single line of at most 4096 characters`,
      );
    }
    env.push({
      key,
      valueEncrypted: encryptCredential(entry.value, store.masterKey),
    });
    envKeysChanged.push(key);
  }
  if (existing) {
    for (const old of existing.env) {
      if (!seen.has(old.key)) envKeysChanged.push(old.key);
    }
  }

  return {
    name,
    slug,
    sourceType,
    repoUrl,
    branch,
    directory,
    composeFile,
    buildCommand,
    startCommand,
    port,
    domain,
    healthPath,
    buildMemoryMb,
    runtimeMemoryMb,
    env,
    envKeysChanged,
  };
}

export function unitName(app: AppRecord): string {
  return `fleetdeck-app-${app.slug}.service`;
}

export function publicApp(
  app: AppRecord,
  status: AppStatus,
  deploying: boolean,
): PublicApp {
  return {
    id: app.id,
    serverId: app.serverId,
    name: app.name,
    slug: app.slug,
    sourceType: app.sourceType,
    repoUrl: app.repoUrl,
    branch: app.branch,
    directory: app.directory,
    composeFile: app.composeFile,
    buildCommand: app.buildCommand,
    startCommand: app.startCommand,
    port: app.port,
    domain: app.domain,
    healthPath: app.healthPath,
    buildMemoryMb: app.buildMemoryMb,
    runtimeMemoryMb: app.runtimeMemoryMb,
    env: app.env.map((entry) => ({ key: entry.key, configured: true as const })),
    deploys: [...app.deploys].reverse(),
    unit: app.sourceType === "compose" ? null : unitName(app),
    status,
    deploying,
    createdAt: app.createdAt,
    updatedAt: app.updatedAt,
  };
}

// Env file lines are double-quoted so the same file works as a systemd
// EnvironmentFile and when sourced by /bin/sh for the build step. Values
// are single-line (validated), so escaping \, ", $, and ` is enough.
function envFileContent(app: AppRecord, store: Store): string {
  const lines = [`# Managed by Fleetdeck for app ${app.slug}. Do not edit by hand.`];
  const keys = new Set<string>();
  for (const entry of app.env) {
    keys.add(entry.key);
    const value = decryptCredential(entry.valueEncrypted, store.masterKey);
    const escaped = value.replace(/([\\"$`])/g, "\\$1");
    lines.push(`${entry.key}="${escaped}"`);
  }
  // Most web frameworks read PORT; inject the configured port unless the
  // user set PORT themselves.
  if (app.port !== null && !keys.has("PORT")) {
    lines.push(`PORT="${app.port}"`);
  }
  return `${lines.join("\n")}\n`;
}

// systemd expands $VAR and %specifiers in unit files; doubling both keeps
// the user's start command byte-identical when /bin/sh finally sees it.
function systemdEscape(value: string): string {
  return value.replace(/%/g, "%%").replace(/\$/g, "$$");
}

function unitFileContent(app: AppRecord, envPath: string, root: boolean): string {
  const start = systemdEscape(app.startCommand ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  const lines = [
    "[Unit]",
    `Description=Fleetdeck app ${systemdEscape(app.name)} (${app.slug})`,
    "After=network.target",
    "",
    "[Service]",
    `WorkingDirectory=${systemdEscape(app.directory)}`,
    `EnvironmentFile=${systemdEscape(envPath)}`,
    `ExecStart=/bin/sh -c "${start}"`,
    "Restart=on-failure",
    "RestartSec=3",
  ];
  if (app.runtimeMemoryMb !== null) {
    lines.push(`MemoryMax=${app.runtimeMemoryMb}M`);
  }
  lines.push("", "[Install]", `WantedBy=${root ? "multi-user.target" : "default.target"}`, "");
  return lines.join("\n");
}

interface ToolProbe {
  git: boolean;
  docker: boolean;
  compose: boolean;
  curl: boolean;
  timeout: boolean;
  systemdRunScope: boolean;
}

export class AppsEngine {
  private readonly targetCache = new Map<string, TargetInfo>();
  private readonly jobs = new Map<string, DeployJob>();
  private readonly lastJobs = new Map<string, DeployJob>();

  constructor(
    private readonly store: Store,
    private readonly pool: SshPool,
  ) {}

  isDeploying(appId: string): boolean {
    return this.jobs.has(appId);
  }

  // Root gets system units; a regular SSH user gets user units under their
  // home, which work without sudo (enable-linger is attempted so the app
  // also starts at boot).
  private async targetFor(server: ServerRecord): Promise<TargetInfo> {
    const cached = this.targetCache.get(server.id);
    if (cached) return cached;
    const result = await this.pool.exec(
      server,
      `printf 'uid=%s\\nhome=%s\\n' "$(id -u)" "$HOME"`,
    );
    const uidMatch = result.stdout.match(/^uid=(\d+)$/m);
    const homeMatch = result.stdout.match(/^home=(.+)$/m);
    if (result.exitCode !== 0 || !uidMatch || !homeMatch) {
      throw new AppHttpError(
        502,
        `Could not inspect the SSH user on ${server.name}: ${result.stderr.trim() || "unexpected output"}`,
      );
    }
    const uid = Number(uidMatch[1]);
    const home = homeMatch[1].trim();
    const root = uid === 0;
    const info: TargetInfo = root
      ? {
          uid,
          home,
          root,
          unitDir: "/etc/systemd/system",
          envDir: "/etc/fleetdeck",
          systemctl: "systemctl",
          systemdRun: "systemd-run",
          journalctl: "journalctl",
        }
      : {
          uid,
          home,
          root,
          unitDir: `${home}/.config/systemd/user`,
          envDir: `${home}/.config/fleetdeck`,
          systemctl: "systemctl --user",
          systemdRun: "systemd-run --user",
          journalctl: "journalctl --user",
        };
    this.targetCache.set(server.id, info);
    return info;
  }

  private envPath(target: TargetInfo, app: AppRecord): string {
    return `${target.envDir}/${app.slug}.env`;
  }

  private unitPath(target: TargetInfo, app: AppRecord): string {
    return `${target.unitDir}/${unitName(app)}`;
  }

  private async writeRemoteFile(
    server: ServerRecord,
    remotePath: string,
    content: string,
    mode: string,
  ): Promise<void> {
    const dir = remotePath.slice(0, remotePath.lastIndexOf("/"));
    // Content goes over stdin so it never passes through shell quoting.
    const result = await this.pool.execInput(
      server,
      `mkdir -p -- ${shellQuote(dir)} && umask 077 && cat > ${shellQuote(remotePath)} && chmod ${mode} -- ${shellQuote(remotePath)}`,
      content,
    );
    if (result.exitCode !== 0) {
      throw new AppHttpError(
        502,
        `Writing ${remotePath} on ${server.name} failed: ${result.stderr.trim() || `exit code ${result.exitCode}`}`,
      );
    }
  }

  async writeEnvFile(server: ServerRecord, app: AppRecord): Promise<void> {
    const target = await this.targetFor(server);
    await this.writeRemoteFile(
      server,
      this.envPath(target, app),
      envFileContent(app, this.store),
      "600",
    );
  }

  // Writes env + unit and reloads systemd. Only ever touches this app's
  // own fleetdeck-app-<slug> unit.
  private async configureUnit(server: ServerRecord, app: AppRecord): Promise<TargetInfo> {
    const target = await this.targetFor(server);
    await this.writeEnvFile(server, app);
    await this.writeRemoteFile(
      server,
      this.unitPath(target, app),
      unitFileContent(app, this.envPath(target, app), target.root),
      "644",
    );
    const reload = await this.pool.exec(server, `${target.systemctl} daemon-reload`);
    if (reload.exitCode !== 0) {
      throw new AppHttpError(
        502,
        `systemctl daemon-reload failed on ${server.name}: ${reload.stderr.trim() || `exit code ${reload.exitCode}`}`,
      );
    }
    // Enable so the app survives a reboot; failure here (read-only rootfs,
    // no linger) should not block the deploy itself.
    await this.pool.exec(
      server,
      `${target.systemctl} enable ${shellQuote(unitName(app))} >/dev/null 2>&1 || true`,
    );
    if (!target.root) {
      await this.pool.exec(
        server,
        `loginctl enable-linger ${shellQuote(server.username)} >/dev/null 2>&1 || true`,
      );
    }
    return target;
  }

  private composeCommand(target: TargetInfo, app: AppRecord, args: string): string {
    return `docker compose -f ${shellQuote(app.composeFile ?? "")} --env-file ${shellQuote(this.envPath(target, app))} ${args}`;
  }

  async statuses(
    server: ServerRecord,
    apps: AppRecord[],
  ): Promise<Map<string, AppStatus>> {
    const result = new Map<string, AppStatus>();
    if (apps.length === 0) return result;
    const target = await this.targetFor(server);

    const systemdApps = apps.filter((a) => a.sourceType !== "compose");
    if (systemdApps.length > 0) {
      const script = systemdApps
        .map(
          (app) =>
            `if [ -f ${shellQuote(this.unitPath(target, app))} ]; then state=$(${target.systemctl} is-active ${shellQuote(unitName(app))} 2>/dev/null); else state=not-installed; fi; printf '%s\\t%s\\n' ${shellQuote(app.slug)} "$state"`,
        )
        .join("\n");
      const exec = await this.pool.exec(server, script);
      const bySlug = new Map<string, string>();
      for (const line of exec.stdout.split("\n")) {
        const [slug, state] = line.split("\t");
        if (slug && state) bySlug.set(slug.trim(), state.trim());
      }
      for (const app of systemdApps) {
        const state = bySlug.get(app.slug);
        result.set(
          app.id,
          state === "active"
            ? "running"
            : state === "failed"
              ? "failed"
              : state === "activating" || state === "reloading"
                ? "starting"
                : state === "not-installed"
                  ? "not-deployed"
                  : state === "inactive" || state === "deactivating"
                    ? "stopped"
                    : "unknown",
        );
      }
    }

    for (const app of apps.filter((a) => a.sourceType === "compose")) {
      try {
        const exec = await this.pool.exec(
          server,
          `${this.composeCommand(target, app, "ps --format json")} 2>/dev/null`,
        );
        if (exec.exitCode !== 0) {
          result.set(app.id, "unknown");
          continue;
        }
        const states: string[] = [];
        for (const line of exec.stdout.split("\n")) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line) as { State?: string; Status?: string };
            states.push((parsed.State ?? parsed.Status ?? "").toLowerCase());
          } catch {
            // Older compose versions print a table despite --format; the
            // status then stays unknown rather than guessing.
          }
        }
        if (states.some((s) => s.includes("running") || s.startsWith("up"))) {
          result.set(app.id, "running");
        } else if (states.some((s) => s.includes("restarting"))) {
          result.set(app.id, "starting");
        } else if (states.length > 0) {
          result.set(app.id, "stopped");
        } else {
          result.set(
            app.id,
            app.deploys.some((d) => d.status === "success") ? "stopped" : "not-deployed",
          );
        }
      } catch {
        result.set(app.id, "unknown");
      }
    }
    return result;
  }

  async action(
    server: ServerRecord,
    app: AppRecord,
    action: "start" | "stop" | "restart",
  ): Promise<void> {
    if (this.isDeploying(app.id)) {
      throw new AppHttpError(409, `A deploy is running for ${app.name}; wait for it to finish`);
    }
    const target = await this.targetFor(server);
    let command: string;
    let verb: string;
    if (app.sourceType === "compose") {
      await this.writeEnvFile(server, app);
      // start and restart both converge the stack to the saved definition
      // (new env included); stop tears containers down but keeps volumes.
      verb = action === "stop" ? "down" : "up -d";
      command = this.composeCommand(target, app, verb);
    } else {
      if (action !== "stop") await this.configureUnit(server, app);
      verb = action;
      command = `${target.systemctl} ${action} ${shellQuote(unitName(app))}`;
    }
    const result = await this.pool.exec(server, command, { timeoutMs: 120000 });
    if (result.exitCode !== 0) {
      throw new AppHttpError(
        502,
        `${action} for app ${app.name} failed on ${server.name}: ${(result.stderr || result.stdout).trim() || `exit code ${result.exitCode}`}`,
      );
    }
    this.store.addAudit(
      "app.action",
      `${action} app ${app.name} (${app.slug}) on ${server.name} via ${verb}`,
    );
  }

  async logs(server: ServerRecord, app: AppRecord): Promise<string> {
    const target = await this.targetFor(server);
    const command =
      app.sourceType === "compose"
        ? `${this.composeCommand(target, app, "logs --tail 200 --no-color")} 2>&1`
        : `${target.journalctl} -u ${shellQuote(unitName(app))} -n 200 --no-pager`;
    const result = await this.pool.exec(server, command);
    if (result.exitCode !== 0) {
      throw new AppHttpError(
        502,
        `Reading logs for app ${app.name} failed on ${server.name}: ${(result.stderr || result.stdout).trim() || `exit code ${result.exitCode}`}`,
      );
    }
    return result.stdout;
  }

  async liveLogCommand(
    server: ServerRecord,
    app: AppRecord,
  ): Promise<{ command: string; label: string }> {
    const target = await this.targetFor(server);
    if (app.sourceType === "compose") {
      return {
        command: `${this.composeCommand(target, app, "logs -f --tail 100 --no-color")} 2>&1`,
        label: `app ${app.slug} compose logs`,
      };
    }
    return {
      command: `${target.journalctl} -n 100 -f -u ${shellQuote(unitName(app))} --no-pager`,
      label: `app ${app.slug} journal`,
    };
  }

  // Best-effort target cleanup on delete: the definition is removed either
  // way, a warning reports what could not be cleaned. The app directory /
  // repository is deliberately left alone.
  async cleanupOnDelete(server: ServerRecord, app: AppRecord): Promise<string | null> {
    try {
      const target = await this.targetFor(server);
      const envPath = this.envPath(target, app);
      const command =
        app.sourceType === "compose"
          ? `${this.composeCommand(target, app, "down")} >/dev/null 2>&1 || docker compose -f ${shellQuote(app.composeFile ?? "")} down >/dev/null 2>&1; rm -f -- ${shellQuote(envPath)}`
          : `${target.systemctl} stop ${shellQuote(unitName(app))} >/dev/null 2>&1; ${target.systemctl} disable ${shellQuote(unitName(app))} >/dev/null 2>&1; rm -f -- ${shellQuote(this.unitPath(target, app))} ${shellQuote(envPath)}; ${target.systemctl} daemon-reload >/dev/null 2>&1; true`;
      const result = await this.pool.exec(server, command, { timeoutMs: 120000 });
      if (result.exitCode !== 0) {
        return `Definition removed, but cleanup on ${server.name} reported: ${(result.stderr || result.stdout).trim() || `exit code ${result.exitCode}`}`;
      }
      return null;
    } catch (err) {
      return `Definition removed, but the target could not be cleaned up: ${err instanceof Error ? err.message : "unknown error"}`;
    }
  }

  private async probeTools(server: ServerRecord, target: TargetInfo): Promise<ToolProbe> {
    const result = await this.pool.exec(
      server,
      "for tool in git docker curl timeout systemd-run; do if command -v $tool >/dev/null 2>&1; then echo \"$tool=yes\"; else echo \"$tool=no\"; fi; done",
    );
    const has = (tool: string) => result.stdout.includes(`${tool}=yes`);
    const probe: ToolProbe = {
      git: has("git"),
      docker: has("docker"),
      compose: false,
      curl: has("curl"),
      timeout: has("timeout"),
      systemdRunScope: false,
    };
    if (probe.docker) {
      const compose = await this.pool.exec(server, "docker compose version >/dev/null 2>&1; echo $?");
      probe.compose = compose.stdout.trim() === "0";
    }
    if (has("systemd-run")) {
      // --scope needs a working systemd user/system instance; probe with a
      // no-op so a build never fails just because the scope could not start.
      const scope = await this.pool.exec(
        server,
        `${target.systemdRun} --scope -q true >/dev/null 2>&1; echo $?`,
      );
      probe.systemdRunScope = scope.stdout.trim() === "0";
    }
    return probe;
  }

  // Runs one deploy step, streaming output to subscribers and keeping a
  // bounded tail for the history record.
  private async runStep(
    server: ServerRecord,
    job: DeployJob,
    command: string,
    timeoutMs: number,
  ): Promise<{ exitCode: number; output: string }> {
    let output = "";
    const { exitCode } = await this.pool.streamExec(
      server,
      command,
      (chunk) => {
        const text = chunk.toString("utf8");
        output = (output + text).slice(-65536);
        this.emit(job, { type: "line", data: text });
      },
      timeoutMs,
    );
    return { exitCode, output };
  }

  private emit(job: DeployJob, event: DeployEvent): void {
    job.events.push(event);
    if (job.events.length > MAX_JOB_LINES) {
      job.events.splice(0, job.events.length - MAX_JOB_LINES);
    }
    for (const subscriber of job.subscribers) subscriber(event);
  }

  subscribe(
    appId: string,
    subscriber: (event: DeployEvent) => void,
  ): (() => void) | null {
    const job = this.jobs.get(appId) ?? this.lastJobs.get(appId);
    if (!job) return null;
    for (const event of job.events) subscriber(event);
    if (job.done) return () => {};
    job.subscribers.add(subscriber);
    return () => job.subscribers.delete(subscriber);
  }

  startDeploy(server: ServerRecord, app: AppRecord): string {
    return this.startJob(server, app, "deploy", null);
  }

  startRollback(server: ServerRecord, app: AppRecord, confirm: boolean): string {
    if (app.sourceType !== "git") {
      throw new AppHttpError(400, "Rollback is only available for git apps");
    }
    const target = this.rollbackTarget(app);
    if (!target) {
      throw new AppHttpError(
        400,
        "No earlier successful deploy to roll back to",
      );
    }
    if (!confirm) {
      throw new AppHttpError(
        409,
        `Rollback resets ${app.directory} to commit ${target.slice(0, 12)} with git reset --hard. Local changes on the server will be lost. Confirm to continue.`,
        true,
      );
    }
    return this.startJob(server, app, "rollback", target);
  }

  rollbackTarget(app: AppRecord): string | null {
    const successes = app.deploys.filter(
      (d) => d.status === "success" && d.commitAfter,
    );
    if (successes.length === 0) return null;
    const current = successes[successes.length - 1].commitAfter;
    for (let i = successes.length - 2; i >= 0; i -= 1) {
      if (successes[i].commitAfter !== current) return successes[i].commitAfter;
    }
    return null;
  }

  private startJob(
    server: ServerRecord,
    app: AppRecord,
    kind: "deploy" | "rollback",
    rollbackCommit: string | null,
  ): string {
    if (this.jobs.has(app.id)) {
      throw new AppHttpError(
        409,
        `A deploy is already running for ${app.name}; wait for it to finish`,
      );
    }
    const job: DeployJob = {
      id: crypto.randomUUID(),
      appId: app.id,
      kind,
      events: [],
      subscribers: new Set(),
      done: false,
    };
    this.jobs.set(app.id, job);
    this.store.addAudit(
      kind === "deploy" ? "app.deploy_start" : "app.rollback_start",
      `${kind} started for app ${app.name} (${app.slug}) on ${server.name}`,
    );
    void this.runJob(server, app, job, rollbackCommit).catch((err) => {
      // runJob records its own failures; this only guards against a bug in
      // the recording path leaving the job marked running forever.
      job.done = true;
      this.jobs.delete(app.id);
      this.lastJobs.set(app.id, job);
      this.emit(job, {
        type: "error",
        message: err instanceof Error ? err.message : "Deploy failed unexpectedly",
      });
    });
    return job.id;
  }

  private async runJob(
    server: ServerRecord,
    app: AppRecord,
    job: DeployJob,
    rollbackCommit: string | null,
  ): Promise<void> {
    const startedAt = Date.now();
    let stage = "prepare";
    let commitBefore: string | null = null;
    let commitAfter: string | null = null;
    let tail = "";
    const line = (text: string) => {
      tail = (tail + text).slice(-65536);
      this.emit(job, { type: "line", data: text });
    };
    const setStage = (next: string) => {
      stage = next;
      this.emit(job, { type: "stage", stage: next });
      line(`\n==> ${next}\n`);
    };
    const step = async (
      command: string,
      timeoutMs = 120000,
    ): Promise<{ exitCode: number; output: string }> => {
      const result = await this.runStep(server, job, command, timeoutMs);
      tail = (tail + result.output).slice(-65536);
      return result;
    };
    const mustSucceed = async (
      command: string,
      what: string,
      timeoutMs?: number,
    ): Promise<string> => {
      const result = await step(command, timeoutMs);
      if (result.exitCode !== 0) {
        throw new Error(`${what} failed with exit code ${result.exitCode}`);
      }
      return result.output;
    };

    try {
      const target = await this.targetFor(server);
      const tools = await this.probeTools(server, target);
      const envPath = this.envPath(target, app);

      // --- Source ---------------------------------------------------------
      setStage("source");
      if (app.sourceType === "git") {
        if (!tools.git) throw new Error("git is not installed on this server");
        const state = (
          await mustSucceed(
            `if [ -d ${shellQuote(`${app.directory}/.git`)} ]; then echo repo; elif [ -e ${shellQuote(app.directory)} ] && [ -n "$(ls -A -- ${shellQuote(app.directory)} 2>/dev/null)" ]; then echo occupied; else echo empty; fi`,
            "Checking the app directory",
          )
        ).trim();
        if (state === "occupied") {
          throw new Error(
            `${app.directory} exists and is not empty, but it is not a git checkout. Empty it or pick another directory.`,
          );
        }
        if (state === "repo") {
          commitBefore = (
            await mustSucceed(
              `git -C ${shellQuote(app.directory)} rev-parse HEAD`,
              "Reading the current commit",
            )
          ).trim();
          if (job.kind === "rollback" && rollbackCommit) {
            line(`Resetting to ${rollbackCommit}\n`);
            await mustSucceed(
              `git -C ${shellQuote(app.directory)} reset --hard ${shellQuote(rollbackCommit)}`,
              "git reset --hard",
            );
          } else {
            await mustSucceed(
              `git -C ${shellQuote(app.directory)} fetch origin && git -C ${shellQuote(app.directory)} checkout ${shellQuote(app.branch ?? "main")} && git -C ${shellQuote(app.directory)} pull --ff-only origin ${shellQuote(app.branch ?? "main")}`,
              "git fetch/checkout/pull",
              300000,
            );
          }
        } else {
          if (job.kind === "rollback") {
            throw new Error("Nothing to roll back: the repository is not cloned yet");
          }
          const parent = app.directory.slice(0, app.directory.lastIndexOf("/")) || "/";
          await mustSucceed(
            `mkdir -p -- ${shellQuote(parent)} && git clone --branch ${shellQuote(app.branch ?? "main")} ${shellQuote(app.repoUrl ?? "")} ${shellQuote(app.directory)}`,
            "git clone",
            300000,
          );
        }
        commitAfter = (
          await mustSucceed(
            `git -C ${shellQuote(app.directory)} rev-parse HEAD`,
            "Reading the deployed commit",
          )
        ).trim();
        line(`Commit: ${commitBefore ? `${commitBefore.slice(0, 12)} -> ` : ""}${commitAfter.slice(0, 12)}\n`);
      } else if (app.sourceType === "folder") {
        const exists = await step(`test -d ${shellQuote(app.directory)}`);
        if (exists.exitCode !== 0) {
          throw new Error(`Directory ${app.directory} does not exist on this server`);
        }
        line(`Using existing directory ${app.directory}\n`);
      } else {
        if (!tools.docker || !tools.compose) {
          throw new Error("Docker with the compose plugin is not available on this server");
        }
        const exists = await step(`test -f ${shellQuote(app.composeFile ?? "")}`);
        if (exists.exitCode !== 0) {
          throw new Error(`Compose file ${app.composeFile} does not exist on this server`);
        }
        await this.writeEnvFile(server, app);
        line("Pulling images (a failure here only warns; local builds still deploy)\n");
        const pull = await step(
          this.composeCommand(target, app, "pull"),
          600000,
        );
        if (pull.exitCode !== 0) {
          line("Warning: docker compose pull failed; continuing with local images.\n");
        }
      }

      // --- Configure --------------------------------------------------------
      setStage("configure");
      if (app.sourceType === "compose") {
        await this.writeEnvFile(server, app);
        line(`Env file written to ${envPath} (mode 600)\n`);
      } else {
        await this.configureUnit(server, app);
        line(
          `Unit ${unitName(app)} written, env file ${envPath} (mode 600)` +
            `${app.runtimeMemoryMb ? `, runtime memory limit ${app.runtimeMemoryMb} MB` : ", no runtime memory limit"}\n`,
        );
      }

      // --- Build ------------------------------------------------------------
      if (app.buildCommand) {
        setStage("build");
        const script =
          `cd ${shellQuote(app.directory)} && set -a && . ${shellQuote(envPath)} && set +a && ${app.buildCommand}`;
        let command = `/bin/sh -c ${shellQuote(script)}`;
        if (tools.timeout) {
          command = `timeout -k 10s ${BUILD_TIMEOUT_MS / 1000}s ${command}`;
        }
        if (app.buildMemoryMb !== null && tools.systemdRunScope) {
          command = `${target.systemdRun} --scope -q -p MemoryMax=${app.buildMemoryMb}M ${command}`;
          line(`Build memory limit: ${app.buildMemoryMb} MB (systemd scope)\n`);
        } else if (app.buildMemoryMb !== null) {
          line(
            "Warning: systemd-run scope is unavailable, so the build runs without a memory limit.\n",
          );
        } else {
          line("Warning: no build memory limit configured.\n");
        }
        line(`$ ${app.buildCommand}\n`);
        await mustSucceed(command, "Build command", BUILD_TIMEOUT_MS + 30000);
      }

      // --- Restart ------------------------------------------------------------
      setStage("restart");
      if (app.sourceType === "compose") {
        await mustSucceed(
          this.composeCommand(target, app, "up -d"),
          "docker compose up",
          300000,
        );
      } else {
        await mustSucceed(
          `${target.systemctl} restart ${shellQuote(unitName(app))}`,
          "Restarting the unit",
        );
      }

      // --- Health -------------------------------------------------------------
      setStage("health");
      if (app.port === null) {
        line("No port configured; skipping the health check.\n");
      } else if (!tools.curl) {
        line("Warning: curl is not installed; skipping the health check.\n");
      } else {
        const url = `http://127.0.0.1:${app.port}${app.healthPath}`;
        line(`Waiting for ${url} to answer\n`);
        const health = await step(
          `code=000; for i in $(seq 1 15); do code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 3 ${shellQuote(url)} || echo 000); case "$code" in 2*|3*|4*) break;; esac; sleep 2; done; echo "health check HTTP $code"; case "$code" in 2*|3*|4*) exit 0;; *) exit 1;; esac`,
          90000,
        );
        if (health.exitCode !== 0) {
          throw new Error(
            `Health check failed: ${url} did not answer with an HTTP status below 500. The app may still be starting or may have crashed; check its logs.`,
          );
        }
      }

      this.finishJob(server, app, job, {
        status: "success",
        stage: "done",
        commitBefore,
        commitAfter,
        durationMs: Date.now() - startedAt,
        logTail: tail,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Deploy failed";
      line(`\nDeploy failed during ${stage}: ${message}\n`);
      this.finishJob(server, app, job, {
        status: "failed",
        stage,
        commitBefore,
        commitAfter,
        durationMs: Date.now() - startedAt,
        logTail: tail,
      });
    }
  }

  private finishJob(
    server: ServerRecord,
    app: AppRecord,
    job: DeployJob,
    outcome: {
      status: "success" | "failed";
      stage: string;
      commitBefore: string | null;
      commitAfter: string | null;
      durationMs: number;
      logTail: string;
    },
  ): void {
    const record: DeployRecord = {
      id: job.id,
      at: new Date().toISOString(),
      kind: job.kind,
      status: outcome.status,
      stage: outcome.stage,
      commitBefore: outcome.commitBefore,
      commitAfter: outcome.commitAfter,
      durationMs: outcome.durationMs,
      logTail: outcome.logTail.split("\n").slice(-40).join("\n"),
    };
    // Re-read the record: the definition may have been edited mid-deploy.
    const current = this.store.getApp(server.id, app.id);
    if (current) {
      current.deploys = [...current.deploys, record].slice(-MAX_DEPLOY_HISTORY);
      current.updatedAt = new Date().toISOString();
      this.store.updateApp(current);
    }
    this.store.addAudit(
      job.kind === "deploy"
        ? outcome.status === "success"
          ? "app.deploy"
          : "app.deploy_failed"
        : outcome.status === "success"
          ? "app.rollback"
          : "app.rollback_failed",
      `${job.kind} ${outcome.status} for app ${app.name} (${app.slug}) on ${server.name}` +
        `${outcome.commitAfter ? ` at commit ${outcome.commitAfter.slice(0, 12)}` : ""}` +
        `${outcome.status === "failed" ? ` during ${outcome.stage}` : ""}` +
        `, ${Math.round(outcome.durationMs / 1000)}s`,
    );
    job.done = true;
    this.jobs.delete(app.id);
    this.lastJobs.set(app.id, job);
    this.emit(job, {
      type: "done",
      status: outcome.status,
      stage: outcome.stage,
      commitAfter: outcome.commitAfter,
      message:
        outcome.status === "success"
          ? `${job.kind === "deploy" ? "Deploy" : "Rollback"} succeeded.`
          : `${job.kind === "deploy" ? "Deploy" : "Rollback"} failed during ${outcome.stage}.`,
    });
  }
}
