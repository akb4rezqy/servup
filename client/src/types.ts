export type AuthType = 'key' | 'password';

export interface Server {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  hasCredential: boolean;
  hostFingerprint: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ServerMetrics {
  hostname: string;
  os: string;
  kernel: string;
  uptimeSeconds: number;
  load: [number, number, number];
  cpuCount: number;
  cpuPercent: number;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  networkInterface: string | null;
  networkRxBytes: number | null;
  networkTxBytes: number | null;
}

export interface FleetEntry {
  server: Server;
  status: 'online' | 'offline';
  metrics: ServerMetrics | null;
  error: string | null;
  checkedAt: string;
  cpuSparkline: Array<number | null>;
}

export type HistoryRange = '1h' | '6h' | '24h' | '7d' | '30d';

export interface HistoryPoint {
  at: string;
  online: boolean;
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  load: number | null;
  rxRate: number | null;
  txRate: number | null;
}

export interface MetricSummary {
  min: number;
  avg: number;
  max: number;
}

export interface MetricsHistory {
  range: HistoryRange;
  from: string;
  to: string;
  points: HistoryPoint[];
  summary: {
    cpu: MetricSummary | null;
    memory: MetricSummary | null;
    disk: MetricSummary | null;
  };
  uptimePercent: number | null;
  downtime: Array<{ from: string; to: string }>;
}

export interface SystemdUnit {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export interface ScreenSession {
  pid: number;
  name: string;
  session: string;
  state: string;
}

export interface ProcessInfo {
  pid: number;
  user: string;
  cpuPercent: number;
  memoryPercent: number;
  command: string;
}

export interface PortInfo {
  protocol: string;
  state: string;
  address: string;
  port: number;
  process: string;
}

export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesLeft: number;
}

export interface TwoFactorSetup {
  secret: string;
  uri: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  action: string;
  detail: string;
}

export interface ServerDraft {
  name: string;
  host: string;
  port: number;
  username: string;
  authType: AuthType;
  credential: string;
}

export interface TestResult {
  ok: boolean;
  fingerprint: string | null;
  latencyMs: number;
}

export interface DockerContainer {
  id: string;
  name: string;
  image: string;
  status: string;
  state: string;
  runningFor: string;
  ports: string;
}

export interface DockerImage {
  id: string;
  repository: string;
  tag: string;
  size: string;
  createdSince: string;
}

export interface DockerOverview {
  available: boolean;
  reason: string | null;
  version: string | null;
  containers: DockerContainer[];
  images: DockerImage[];
}

export interface CronEntry {
  id: string;
  schedule: string;
  command: string;
  user: string | null;
  source: string;
  editable: boolean;
}

export interface NginxSite {
  id: string;
  name: string;
  path: string;
  serverNames: string[];
  listen: string[];
  root: string | null;
  error: string | null;
}

export interface NginxOverview {
  available: boolean;
  reason: string | null;
  version: string | null;
  sites: NginxSite[];
}

export interface FileEntry {
  name: string;
  path: string;
  type: 'directory' | 'file' | 'symlink' | 'other';
  size: number;
  modifiedAt: string;
  permissions: string;
  targetIsDirectory: boolean;
}

export interface FileListing {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  truncated: boolean;
}

export interface FileContent {
  path: string;
  content: string;
  size: number;
}

export interface AlertSettings {
  configured: boolean;
  chatId: string;
  offline: boolean;
  cpuEnabled: boolean;
  cpuThreshold: number;
  memoryEnabled: boolean;
  memoryThreshold: number;
  diskEnabled: boolean;
  diskThreshold: number;
}

export interface AlertSettingsDraft extends Omit<AlertSettings, 'configured'> {
  botToken: string;
}

export type DbEngine = 'mysql' | 'postgres' | 'sqlite' | 'mongodb';

export interface DbConnection {
  id: string;
  serverId: string;
  name: string;
  engine: DbEngine;
  host: string | null;
  port: number | null;
  username: string | null;
  database: string | null;
  sqlitePath: string | null;
  connectionString: boolean;
  hasSecret: boolean;
  readOnly: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DbConnectionDraft {
  name: string;
  engine: DbEngine;
  host: string;
  port: number;
  username: string;
  database: string;
  sqlitePath: string;
  connectionString: boolean;
  secret: string;
  readOnly: boolean;
}

export interface DbTable {
  name: string;
  type: string;
}

export interface DbColumn {
  name: string;
  type: string;
  nullable: boolean | null;
  key: string | null;
}

export interface DbRows {
  database: string | null;
  table: string;
  columns: string[];
  rows: unknown[][];
  documents?: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DbQueryResult {
  columns: string[];
  rows: unknown[][];
  documents?: Record<string, unknown>[];
  rowCount: number;
  affectedRows: number | null;
  truncated: boolean;
  statementType: string;
  durationMs: number;
}

export interface DbQueryInput {
  database?: string;
  sql?: string;
  collection?: string;
  operation?: string;
  filter?: Record<string, unknown>;
  update?: Record<string, unknown>;
  confirm?: boolean;
}

export type AppSourceType = 'git' | 'folder' | 'compose';

export type AppStatus =
  | 'running'
  | 'stopped'
  | 'failed'
  | 'starting'
  | 'not-deployed'
  | 'unknown';

export interface DeployRecord {
  id: string;
  at: string;
  kind: 'deploy' | 'rollback';
  status: 'success' | 'failed';
  stage: string;
  commitBefore: string | null;
  commitAfter: string | null;
  durationMs: number;
  logTail: string;
}

export interface FleetApp {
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
  env: Array<{ key: string; configured: true }>;
  deploys: DeployRecord[];
  unit: string | null;
  status: AppStatus;
  deploying: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AppDraft {
  name: string;
  slug: string;
  sourceType: AppSourceType;
  repoUrl: string;
  branch: string;
  directory: string;
  composeFile: string;
  buildCommand: string;
  startCommand: string;
  port: number | null;
  domain: string;
  healthPath: string;
  buildMemoryMb: number | null;
  runtimeMemoryMb: number | null;
  // value null keeps the stored value; the panel never receives values.
  env: Array<{ key: string; value: string | null }>;
}

export type ApprovalMode =
  | 'auto-readonly'
  | 'always-ask'
  | 'auto-except-destructive';

export type CommandClass = 'readonly' | 'state-changing' | 'destructive';

export interface Site {
  id: string;
  name: string;
  url: string;
  status: 'up' | 'down' | 'pending' | 'paused';
  last: { at: string; ok: boolean; ms: number; status: number | null; error: string | null } | null;
  certExpiresAt: string | null;
  certWarning: boolean;
  uptime: { day: number | null; week: number | null; month: number | null };
  hours: { at: string; ok: number; fail: number; averageMs: number | null }[];
  incidents: { from: string; to: string | null; error: string }[];
}

export interface SiteList {
  sites: Site[];
  // Whether Telegram alerts are set up.
  telegram: boolean;
}

export interface DiskItem {
  id: string;
  label: string;
  description: string;
  command: string;
  bytes: number;
  packages?: string[];
}

export interface DiskJob {
  itemId: string;
  label: string;
  state: 'running' | 'done' | 'failed';
  startedAt: string;
  freedBytes: number | null;
  error: string | null;
}

export interface DiskReport {
  filesystems: { mount: string; totalBytes: number; usedBytes: number; freeBytes: number }[];
  items: DiskItem[];
  job: DiskJob | null;
}

export type AiProvider = 'anthropic' | 'openai' | 'gemini' | 'custom';

export interface AiConnection {
  id: string;
  name: string;
  provider: AiProvider;
  baseUrl: string;
  models: string[];
  hasKey: boolean;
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

export interface AiConnectionDraft {
  // Set when editing a saved connection.
  id?: string;
  provider: AiProvider;
  name: string;
  baseUrl: string;
  models: string[];
  // Empty keeps the stored key; the panel never receives it back.
  apiKey: string;
}

export interface CopilotProposal {
  id: string;
  command: string;
  reason: string;
  destructive: boolean;
  commandClass?: CommandClass;
  autoRan?: boolean;
  state: 'pending' | 'executed' | 'rejected';
}

export type CopilotSegment =
  | { type: 'text'; text: string }
  | { type: 'proposal'; proposal: CopilotProposal };

export type CopilotMessage =
  | { id: string; role: 'user'; text: string; at: string }
  | {
      id: string;
      role: 'assistant';
      text: string;
      proposals: CopilotProposal[];
      segments: CopilotSegment[];
      model?: string;
      at: string;
    }
  | {
      id: string;
      role: 'command';
      proposalId: string;
      command: string;
      exitCode: number | null;
      output: string;
      rejected: boolean;
      commandClass?: CommandClass;
      approvalMode?: ApprovalMode;
      autoRan?: boolean;
      at: string;
    };

export interface CopilotState {
  messages: CopilotMessage[];
  connections: { id: string; name: string; host: string; models: string[] }[];
  active: AiSelection | null;
  approvalMode: ApprovalMode;
}

export type CopilotStreamEvent =
  | { type: 'start' }
  | { type: 'delta'; text: string }
  | { type: 'proposal'; proposal: CopilotProposal }
  | {
      type: 'done';
      message: CopilotMessage;
      commandMessages?: CopilotMessage[];
      autoExecuted?: number;
    }
  | { type: 'error'; error: string; message: CopilotMessage | null };

