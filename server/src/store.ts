import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type AuthType = "key" | "password";

export interface ServerRecord {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  credentialEncrypted: string;
  hostFingerprint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord {
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
}

// Kept apart from admin, which a password change replaces as a whole.
export interface TwoFactorRecord {
  secretEncrypted: string;
  enabledAt: string;
  // Time step of the last accepted code, so it cannot be used twice.
  lastCounter: number;
  recoveryHashes: string[];
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  detail: string;
}

export type DbEngine = "mysql" | "postgres" | "sqlite" | "mongodb";

// A saved database connection belonging to one managed server. The secret is
// the database password, or a full MongoDB connection string when
// connectionString is set; either way it is encrypted with the master key
// and never leaves the backend.
export interface DbConnectionRecord {
  id: string;
  serverId: string;
  name: string;
  engine: DbEngine;
  // Host and port are as seen from the managed server; Fleetdeck reaches
  // them through the SSH connection, never directly. Null for SQLite and
  // for MongoDB connection strings.
  host: string | null;
  port: number | null;
  username: string | null;
  // Database selected on connect / shown first when browsing.
  database: string | null;
  sqlitePath: string | null;
  connectionString: boolean;
  secretEncrypted: string | null;
  // Read-only is the default posture: the query editor then refuses
  // anything that is not a plain read.
  readOnly: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AppSourceType = "git" | "folder" | "compose";

export interface AppEnvEntry {
  key: string;
  valueEncrypted: string;
}

export interface DeployRecord {
  id: string;
  at: string;
  kind: "deploy" | "rollback";
  status: "success" | "failed";
  // Stage the deploy reached; for a failure, the stage that failed.
  stage: string;
  commitBefore: string | null;
  commitAfter: string | null;
  durationMs: number;
  // Last lines of deploy output, for diagnosing a failure after the fact.
  // Env values are never written to deploy output, so this is safe to keep.
  logTail: string;
}

// An application Fleetdeck deploys and runs on one managed server. The
// definition lives here; the systemd unit / compose stack and the env file
// live on the target and are (re)written from this record on save/deploy.
export interface AppRecord {
  id: string;
  serverId: string;
  name: string;
  // Becomes the unit name fleetdeck-app-<slug>.service; immutable after
  // creation so the unit and env file never get orphaned by a rename.
  slug: string;
  sourceType: AppSourceType;
  repoUrl: string | null;
  branch: string | null;
  // App directory on the target; for compose, the directory holding the file.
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
  deploys: DeployRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface AlertSettings {
  // Encrypted with the same master key as SSH credentials; null until set.
  botTokenEncrypted: string | null;
  chatId: string;
  offline: boolean;
  cpuEnabled: boolean;
  cpuThreshold: number;
  memoryEnabled: boolean;
  memoryThreshold: number;
  diskEnabled: boolean;
  diskThreshold: number;
}

export const DEFAULT_ALERT_SETTINGS: AlertSettings = {
  botTokenEncrypted: null,
  chatId: "",
  offline: true,
  cpuEnabled: true,
  cpuThreshold: 90,
  memoryEnabled: true,
  memoryThreshold: 90,
  diskEnabled: true,
  diskThreshold: 90,
};

// How much the admin has to click before a proposed command runs. The
// backend classifies every proposal (read-only, state-changing, or
// destructive) and the mode decides which classes run on their own;
// destructive commands always need the extra confirmation.
export type ApprovalMode = "auto-readonly" | "always-ask" | "auto-except-destructive";

export const APPROVAL_MODES: ApprovalMode[] = [
  "auto-readonly",
  "always-ask",
  "auto-except-destructive",
];

export type CommandClass = "readonly" | "state-changing" | "destructive";

export type AiProvider = "anthropic" | "openai" | "gemini" | "custom";

export const AI_PROVIDERS: AiProvider[] = ["anthropic", "openai", "gemini", "custom"];

// One saved AI account. The key is encrypted with the same master key as SSH
// credentials and only ever sent to this connection's own endpoint.
export interface AiConnection {
  id: string;
  name: string;
  provider: AiProvider;
  // Only for "custom" (any OpenAI-compatible API); the others are fixed.
  baseUrl: string | null;
  // Models offered in the Copilot panel.
  models: string[];
  apiKeyEncrypted: string | null;
}

export interface AiSelection {
  connectionId: string;
  model: string;
}

export interface AiSettings {
  connections: AiConnection[];
  active: AiSelection | null;
  approvalMode: ApprovalMode;
}

export const DEFAULT_AI_SETTINGS: AiSettings = {
  connections: [],
  active: null,
  // Read-only diagnostics run without a click; anything that changes
  // state still waits for approval.
  approvalMode: "auto-readonly",
};

// Before connections existed there was a single provider with one model.
function loadAiSettings(
  parsed: Partial<AiSettings> & {
    baseUrl?: string;
    model?: string;
    apiKeyEncrypted?: string | null;
  } = {},
): AiSettings {
  const approvalMode = APPROVAL_MODES.includes(parsed.approvalMode as ApprovalMode)
    ? (parsed.approvalMode as ApprovalMode)
    : DEFAULT_AI_SETTINGS.approvalMode;
  if (Array.isArray(parsed.connections)) {
    return { connections: parsed.connections, active: parsed.active ?? null, approvalMode };
  }
  if (!parsed.baseUrl || (!parsed.model && !parsed.apiKeyEncrypted)) {
    return { ...DEFAULT_AI_SETTINGS, connections: [], approvalMode };
  }
  const isOpenAi = parsed.baseUrl === "https://api.openai.com/v1";
  const connection: AiConnection = {
    id: crypto.randomUUID(),
    name: isOpenAi ? "OpenAI" : new URL(parsed.baseUrl).host,
    provider: isOpenAi ? "openai" : "custom",
    baseUrl: isOpenAi ? null : parsed.baseUrl,
    models: parsed.model ? [parsed.model] : [],
    apiKeyEncrypted: parsed.apiKeyEncrypted ?? null,
  };
  return {
    connections: [connection],
    active: parsed.model ? { connectionId: connection.id, model: parsed.model } : null,
    approvalMode,
  };
}

// One shell command the model proposed inside an assistant message. Whether
// it runs on its own depends on its class and the approval mode;
// destructive proposals always need an explicit confirmation.
export interface CopilotProposal {
  id: string;
  command: string;
  reason: string;
  destructive: boolean;
  // Absent on proposals stored before classification existed; the backend
  // recomputes it when serializing and before executing.
  commandClass?: CommandClass;
  // True when the approval mode ran it without a click.
  autoRan?: boolean;
  state: "pending" | "executed" | "rejected";
}

export type CopilotMessage =
  | { id: string; role: "user"; text: string; at: string }
  | {
      id: string;
      role: "assistant";
      text: string;
      proposals: CopilotProposal[];
      // Which model answered; absent on older messages.
      model?: string;
      at: string;
    }
  | {
      id: string;
      role: "command";
      proposalId: string;
      command: string;
      // Null when the command was rejected or could not be started at all.
      exitCode: number | null;
      output: string;
      rejected: boolean;
      // How the command was classified and approved; absent on records
      // stored before approval modes existed.
      commandClass?: CommandClass;
      approvalMode?: ApprovalMode;
      autoRan?: boolean;
      at: string;
    };

// Chat history is a convenience, not a record of truth (the audit log is),
// so each server keeps only the most recent messages.
export const MAX_COPILOT_MESSAGES = 100;

// A website checked for uptime; its history lives in uptime.json.
export interface SiteRecord {
  id: string;
  name: string;
  url: string;
  paused: boolean;
  createdAt: string;
}

interface StoreData {
  admin: { passwordHash: string } | null;
  twoFactor: TwoFactorRecord | null;
  sessions: SessionRecord[];
  servers: ServerRecord[];
  databaseConnections: DbConnectionRecord[];
  apps: AppRecord[];
  sites: SiteRecord[];
  audit: AuditEntry[];
  alerts: AlertSettings;
  ai: AiSettings;
  copilotChats: Record<string, CopilotMessage[]>;
}

const MAX_AUDIT_ENTRIES = 500;

export class Store {
  readonly dataDir: string;
  readonly masterKey: Buffer;
  private readonly filePath: string;
  private data: StoreData;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.masterKey = this.loadOrCreateMasterKey();
    this.filePath = path.join(this.dataDir, "fleetdeck.json");
    this.data = this.load();
    this.pruneSessions();
  }

  private loadOrCreateMasterKey(): Buffer {
    const keyPath = path.join(this.dataDir, "secret.key");
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath);
      if (raw.length === 32) return raw;
      const hex = raw.toString("utf8").trim();
      if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, "hex");
      throw new Error(`Master key at ${keyPath} is not 32 bytes; refusing to start`);
    }
    const key = crypto.randomBytes(32);
    // mode 600 at creation time, not chmod after, so the key is never briefly world-readable.
    fs.writeFileSync(keyPath, key, { mode: 0o600 });
    return key;
  }

  private load(): StoreData {
    if (!fs.existsSync(this.filePath)) {
      return {
        admin: null,
        twoFactor: null,
        sessions: [],
        servers: [],
        databaseConnections: [],
        apps: [],
        sites: [],
        audit: [],
        alerts: { ...DEFAULT_ALERT_SETTINGS },
        ai: loadAiSettings(),
        copilotChats: {},
      };
    }
    const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<StoreData>;
    return {
      admin: parsed.admin ?? null,
      // Older data files predate two-factor sign-in.
      twoFactor: parsed.twoFactor ?? null,
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      servers: Array.isArray(parsed.servers) ? parsed.servers : [],
      // Older data files predate the database browser.
      databaseConnections: Array.isArray(parsed.databaseConnections)
        ? parsed.databaseConnections
        : [],
      // Older data files predate the Apps tab.
      apps: Array.isArray(parsed.apps) ? parsed.apps : [],
      // Older data files predate website checks.
      sites: Array.isArray(parsed.sites) ? parsed.sites : [],
      audit: Array.isArray(parsed.audit) ? parsed.audit : [],
      // Older data files predate alerts; defaults fill the gaps.
      alerts: { ...DEFAULT_ALERT_SETTINGS, ...(parsed.alerts ?? {}) },
      // Older data files predate the AI copilot and its approval modes.
      ai: loadAiSettings(parsed.ai),
      copilotChats:
        parsed.copilotChats && typeof parsed.copilotChats === "object"
          ? parsed.copilotChats
          : {},
    };
  }

  // Write to a temp file in the same directory, then rename over the target:
  // a crash mid-write leaves the previous file intact.
  private save(): void {
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmpPath, this.filePath);
  }

  get admin(): { passwordHash: string } | null {
    return this.data.admin;
  }

  setAdminPasswordHash(passwordHash: string): void {
    this.data.admin = { passwordHash };
    this.save();
  }

  get twoFactor(): TwoFactorRecord | null {
    return this.data.twoFactor;
  }

  setTwoFactor(twoFactor: TwoFactorRecord | null): void {
    this.data.twoFactor = twoFactor;
    this.save();
  }

  addSession(session: SessionRecord): void {
    this.data.sessions.push(session);
    this.save();
  }

  findSession(tokenHash: string): SessionRecord | null {
    const now = Date.now();
    const session = this.data.sessions.find((s) => s.tokenHash === tokenHash);
    if (!session) return null;
    if (new Date(session.expiresAt).getTime() <= now) {
      this.removeSession(tokenHash);
      return null;
    }
    return session;
  }

  removeSession(tokenHash: string): void {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash !== tokenHash);
    if (this.data.sessions.length !== before) this.save();
  }

  // Used after a password change: every other signed-in browser must log in
  // again with the new password, the current one stays signed in.
  removeOtherSessions(keepTokenHash: string): number {
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter((s) => s.tokenHash === keepTokenHash);
    const removed = before - this.data.sessions.length;
    if (removed > 0) this.save();
    return removed;
  }

  private pruneSessions(): void {
    const now = Date.now();
    const before = this.data.sessions.length;
    this.data.sessions = this.data.sessions.filter(
      (s) => new Date(s.expiresAt).getTime() > now,
    );
    if (this.data.sessions.length !== before) this.save();
  }

  listServers(): ServerRecord[] {
    return [...this.data.servers];
  }

  getServer(id: string): ServerRecord | null {
    return this.data.servers.find((s) => s.id === id) ?? null;
  }

  addServer(server: ServerRecord): void {
    this.data.servers.push(server);
    this.save();
  }

  updateServer(server: ServerRecord): void {
    const index = this.data.servers.findIndex((s) => s.id === server.id);
    if (index === -1) throw new Error(`Server ${server.id} no longer exists`);
    this.data.servers[index] = server;
    this.save();
  }

  removeServer(id: string): boolean {
    const before = this.data.servers.length;
    this.data.servers = this.data.servers.filter((s) => s.id !== id);
    if (this.data.servers.length === before) return false;
    // Saved database connections belong to the server; deleting the server
    // must not leave orphaned database credentials behind.
    this.data.databaseConnections = this.data.databaseConnections.filter(
      (c) => c.serverId !== id,
    );
    // Same for app definitions and their encrypted env values.
    this.data.apps = this.data.apps.filter((a) => a.serverId !== id);
    // And the copilot conversation about that server.
    delete this.data.copilotChats[id];
    this.save();
    return true;
  }

  listApps(serverId: string): AppRecord[] {
    return this.data.apps.filter((a) => a.serverId === serverId);
  }

  getApp(serverId: string, id: string): AppRecord | null {
    return (
      this.data.apps.find((a) => a.serverId === serverId && a.id === id) ?? null
    );
  }

  addApp(app: AppRecord): void {
    this.data.apps.push(app);
    this.save();
  }

  updateApp(app: AppRecord): void {
    const index = this.data.apps.findIndex((a) => a.id === app.id);
    if (index === -1) throw new Error(`App ${app.id} no longer exists`);
    this.data.apps[index] = app;
    this.save();
  }

  removeApp(serverId: string, id: string): boolean {
    const before = this.data.apps.length;
    this.data.apps = this.data.apps.filter(
      (a) => !(a.serverId === serverId && a.id === id),
    );
    if (this.data.apps.length === before) return false;
    this.save();
    return true;
  }

  listDbConnections(serverId: string): DbConnectionRecord[] {
    return this.data.databaseConnections.filter((c) => c.serverId === serverId);
  }

  getDbConnection(serverId: string, id: string): DbConnectionRecord | null {
    return (
      this.data.databaseConnections.find(
        (c) => c.serverId === serverId && c.id === id,
      ) ?? null
    );
  }

  addDbConnection(connection: DbConnectionRecord): void {
    this.data.databaseConnections.push(connection);
    this.save();
  }

  updateDbConnection(connection: DbConnectionRecord): void {
    const index = this.data.databaseConnections.findIndex((c) => c.id === connection.id);
    if (index === -1) throw new Error(`Database connection ${connection.id} no longer exists`);
    this.data.databaseConnections[index] = connection;
    this.save();
  }

  removeDbConnection(serverId: string, id: string): boolean {
    const before = this.data.databaseConnections.length;
    this.data.databaseConnections = this.data.databaseConnections.filter(
      (c) => !(c.serverId === serverId && c.id === id),
    );
    if (this.data.databaseConnections.length === before) return false;
    this.save();
    return true;
  }

  recordFingerprint(id: string, fingerprint: string): void {
    const server = this.getServer(id);
    if (!server || server.hostFingerprint === fingerprint) return;
    server.hostFingerprint = fingerprint;
    this.save();
  }

  addAudit(action: string, detail: string): void {
    this.data.audit.push({
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      action,
      detail,
    });
    if (this.data.audit.length > MAX_AUDIT_ENTRIES) {
      this.data.audit = this.data.audit.slice(-MAX_AUDIT_ENTRIES);
    }
    this.save();
  }

  listAudit(): AuditEntry[] {
    return [...this.data.audit].reverse();
  }

  get alerts(): AlertSettings {
    return { ...this.data.alerts };
  }

  setAlerts(alerts: AlertSettings): void {
    this.data.alerts = { ...alerts };
    this.save();
  }

  get sites(): SiteRecord[] {
    return this.data.sites.map((site) => ({ ...site }));
  }

  setSites(sites: SiteRecord[]): void {
    this.data.sites = sites;
    this.save();
  }

  get ai(): AiSettings {
    return { ...this.data.ai };
  }

  setAi(ai: AiSettings): void {
    this.data.ai = { ...ai };
    this.save();
  }

  getCopilotChat(serverId: string): CopilotMessage[] {
    const messages = this.data.copilotChats[serverId];
    return Array.isArray(messages) ? [...messages] : [];
  }

  setCopilotChat(serverId: string, messages: CopilotMessage[]): void {
    this.data.copilotChats[serverId] = messages.slice(-MAX_COPILOT_MESSAGES);
    this.save();
  }

  clearCopilotChat(serverId: string): void {
    if (!(serverId in this.data.copilotChats)) return;
    delete this.data.copilotChats[serverId];
    this.save();
  }
}
