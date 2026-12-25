import type {
  AiConnectionDraft,
  AiSelection,
  AiSettings,
  ApprovalMode,
  AlertSettings,
  AlertSettingsDraft,
  AppDraft,
  AuditEntry,
  CopilotMessage,
  CopilotProposal,
  CopilotState,
  CopilotStreamEvent,
  DiskItem,
  DiskJob,
  DiskReport,
  SiteList,
  CronEntry,
  DbColumn,
  DbConnection,
  DbConnectionDraft,
  DbQueryInput,
  DbQueryResult,
  DbRows,
  DbTable,
  DockerOverview,
  FileContent,
  FileListing,
  FleetApp,
  FleetEntry,
  HistoryRange,
  MetricsHistory,
  NginxOverview,
  PortInfo,
  ProcessInfo,
  ScreenSession,
  Server,
  ServerDraft,
  SystemdUnit,
  TestResult,
  TwoFactorSetup,
  TwoFactorStatus,
} from './types';

export class ApiError extends Error {
  status: number;
  // Set when the backend refused a destructive database statement until
  // the user confirms it explicitly.
  needsConfirm: boolean;

  constructor(status: number, message: string, needsConfirm = false) {
    super(message);
    this.status = status;
    this.needsConfirm = needsConfirm;
  }
}

// Lets App drop back to the login screen when the session expires mid-use,
// instead of every view having to handle 401 on its own.
let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
      ...init,
    });
  } catch {
    throw new ApiError(0, 'Could not reach the Servup server. Check that the backend is running.');
  }

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    const message =
      body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
        ? body.error
        : `Request failed (${response.status}).`;
    if (response.status === 401 && !path.startsWith('/api/auth/')) {
      unauthorizedHandler?.();
    }
    const needsConfirm =
      body !== null &&
      typeof body === 'object' &&
      'needsConfirm' in body &&
      body.needsConfirm === true;
    throw new ApiError(response.status, message, needsConfirm);
  }

  return body as T;
}

function post<T>(path: string, payload?: unknown): Promise<T> {
  return request<T>(path, {
    method: 'POST',
    body: payload === undefined ? undefined : JSON.stringify(payload),
  });
}

export const api = {
  authStatus: () =>
    request<{ setupRequired: boolean; authenticated: boolean }>('/api/auth/status'),
  setup: (password: string) => post('/api/auth/setup', { password }),
  login: (password: string, code?: string) =>
    post<{ ok: boolean; twoFactorRequired?: boolean }>('/api/auth/login', { password, code }),
  twoFactor: () => request<TwoFactorStatus>('/api/auth/2fa'),
  setupTwoFactor: (password: string) =>
    post<TwoFactorSetup>('/api/auth/2fa/setup', { password }),
  enableTwoFactor: (code: string) =>
    post<{ recoveryCodes: string[] }>('/api/auth/2fa/enable', { code }),
  regenerateRecoveryCodes: (password: string, code: string) =>
    post<{ recoveryCodes: string[] }>('/api/auth/2fa/recovery-codes', { password, code }),
  disableTwoFactor: (password: string, code: string) =>
    post('/api/auth/2fa/disable', { password, code }),
  changePassword: (currentPassword: string, newPassword: string) =>
    post('/api/auth/change-password', { currentPassword, newPassword }),
  logout: () => post('/api/auth/logout'),
  me: () => request<Record<string, unknown>>('/api/auth/me'),

  fleet: () => request<{ servers: FleetEntry[] }>('/api/fleet'),
  createServer: (draft: ServerDraft) =>
    post<{ server: Server }>('/api/servers', draft),
  updateServer: (id: string, draft: ServerDraft) =>
    request<{ server: Server }>(`/api/servers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(draft),
    }),
  deleteServer: (id: string) =>
    request(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testServer: (draft: Partial<ServerDraft> & { id?: string }) =>
    post<TestResult>('/api/servers/test', draft),

  overview: (id: string) =>
    request<FleetEntry>(`/api/servers/${encodeURIComponent(id)}/overview`),
  metricsHistory: (id: string, range: HistoryRange) =>
    request<MetricsHistory>(
      `/api/servers/${encodeURIComponent(id)}/metrics/history?range=${range}`,
    ),
  services: (id: string) =>
    request<{ systemd: SystemdUnit[]; screen: ScreenSession[] }>(
      `/api/servers/${encodeURIComponent(id)}/services`,
    ),
  systemdAction: (id: string, unit: string, action: 'start' | 'stop' | 'restart') =>
    post(
      `/api/servers/${encodeURIComponent(id)}/services/systemd/${encodeURIComponent(unit)}/action`,
      { action },
    ),
  killScreen: (id: string, session: string) =>
    post(
      `/api/servers/${encodeURIComponent(id)}/services/screen/${encodeURIComponent(session)}/kill`,
    ),
  processes: (id: string) =>
    request<{ processes: ProcessInfo[] }>(
      `/api/servers/${encodeURIComponent(id)}/processes`,
    ),
  ports: (id: string) =>
    request<{ ports: PortInfo[] }>(`/api/servers/${encodeURIComponent(id)}/ports`),
  journalLog: (id: string, unit: string) =>
    request<{ text: string }>(
      `/api/servers/${encodeURIComponent(id)}/logs/journal?unit=${encodeURIComponent(unit)}`,
    ),
  fileLog: (id: string, path: string) =>
    request<{ text: string }>(
      `/api/servers/${encodeURIComponent(id)}/logs/file?path=${encodeURIComponent(path)}`,
    ),

  docker: (id: string) =>
    request<DockerOverview>(`/api/servers/${encodeURIComponent(id)}/docker`),
  dockerAction: (id: string, container: string, action: 'start' | 'stop' | 'restart') =>
    post(
      `/api/servers/${encodeURIComponent(id)}/docker/containers/${encodeURIComponent(container)}/action`,
      { action },
    ),
  dockerLogs: (id: string, container: string) =>
    request<{ text: string }>(
      `/api/servers/${encodeURIComponent(id)}/docker/containers/${encodeURIComponent(container)}/logs`,
    ),

  cron: (id: string) =>
    request<{ entries: CronEntry[] }>(`/api/servers/${encodeURIComponent(id)}/cron`),
  addCron: (id: string, schedule: string, command: string) =>
    post<{ entries: CronEntry[] }>(`/api/servers/${encodeURIComponent(id)}/cron`, {
      schedule,
      command,
    }),
  deleteCron: (id: string, entryId: string) =>
    request<{ entries: CronEntry[] }>(
      `/api/servers/${encodeURIComponent(id)}/cron/${encodeURIComponent(entryId)}`,
      { method: 'DELETE' },
    ),

  nginx: (id: string) =>
    request<NginxOverview>(`/api/servers/${encodeURIComponent(id)}/nginx`),
  nginxSite: (id: string, path: string) =>
    request<{ path: string; text: string }>(
      `/api/servers/${encodeURIComponent(id)}/nginx/site?path=${encodeURIComponent(path)}`,
    ),
  nginxTest: (id: string) =>
    post<{ available: boolean; ok: boolean; output: string; exitCode: number | null }>(
      `/api/servers/${encodeURIComponent(id)}/nginx/test`,
    ),
  nginxReload: (id: string) =>
    post<{ ok: boolean; output: string }>(
      `/api/servers/${encodeURIComponent(id)}/nginx/reload`,
    ),

  files: (id: string, path?: string) =>
    request<FileListing>(
      `/api/servers/${encodeURIComponent(id)}/files${path ? `?path=${encodeURIComponent(path)}` : ''}`,
    ),
  fileDownloadUrl: (id: string, path: string) =>
    `/api/servers/${encodeURIComponent(id)}/files/download?path=${encodeURIComponent(path)}`,
  fileMkdir: (id: string, path: string, name: string) =>
    post<{ ok: boolean; path: string }>(
      `/api/servers/${encodeURIComponent(id)}/files/mkdir`,
      { path, name },
    ),
  fileRename: (id: string, from: string, name: string) =>
    post<{ ok: boolean; path: string }>(
      `/api/servers/${encodeURIComponent(id)}/files/rename`,
      { from, name },
    ),
  fileDelete: (id: string, path: string) =>
    request<{ ok: boolean }>(
      `/api/servers/${encodeURIComponent(id)}/files?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    ),
  fileContent: (id: string, path: string) =>
    request<FileContent>(
      `/api/servers/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(path)}`,
    ),
  fileSaveContent: (id: string, path: string, content: string) =>
    request<{ ok: boolean; path: string; size: number }>(
      `/api/servers/${encodeURIComponent(id)}/files/content`,
      { method: 'PUT', body: JSON.stringify({ path, content }) },
    ),

  // fetch() cannot report upload progress; XHR still can.
  fileUpload: (
    id: string,
    dirPath: string,
    file: File,
    onProgress: (percent: number) => void,
  ): Promise<{ ok: boolean; path: string; size: number }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const url =
        `/api/servers/${encodeURIComponent(id)}/files/upload` +
        `?path=${encodeURIComponent(dirPath)}&name=${encodeURIComponent(file.name)}`;
      xhr.open('POST', url);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          onProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
      xhr.onload = () => {
        let body: { error?: string } | null = null;
        try {
          body = JSON.parse(xhr.responseText) as { error?: string };
        } catch {
          body = null;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(body as { ok: boolean; path: string; size: number });
        } else {
          if (xhr.status === 401) unauthorizedHandler?.();
          reject(
            new ApiError(xhr.status, body?.error ?? `Upload failed (${xhr.status}).`),
          );
        }
      };
      xhr.onerror = () =>
        reject(new ApiError(0, 'Could not reach the Servup server during upload.'));
      xhr.send(file);
    }),

  dbConnections: (id: string) =>
    request<{ connections: DbConnection[] }>(
      `/api/servers/${encodeURIComponent(id)}/databases`,
    ),
  createDbConnection: (id: string, draft: DbConnectionDraft) =>
    post<{ connection: DbConnection }>(
      `/api/servers/${encodeURIComponent(id)}/databases`,
      draft,
    ),
  updateDbConnection: (id: string, connId: string, draft: DbConnectionDraft) =>
    request<{ connection: DbConnection }>(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}`,
      { method: 'PUT', body: JSON.stringify(draft) },
    ),
  deleteDbConnection: (id: string, connId: string) =>
    request(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}`,
      { method: 'DELETE' },
    ),
  testDbConnection: (id: string, draft: DbConnectionDraft & { id?: string }) =>
    post<{ ok: boolean; latencyMs: number }>(
      `/api/servers/${encodeURIComponent(id)}/databases/test`,
      draft,
    ),
  dbSchemas: (id: string, connId: string) =>
    request<{ databases: string[]; current: string | null }>(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}/schemas`,
    ),
  dbTables: (id: string, connId: string, database: string | null) =>
    request<{ database: string | null; tables: DbTable[] }>(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}/tables` +
        (database ? `?database=${encodeURIComponent(database)}` : ''),
    ),
  dbColumns: (id: string, connId: string, database: string | null, table: string) =>
    request<{ database: string | null; table: string; columns: DbColumn[] }>(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}/columns` +
        `?table=${encodeURIComponent(table)}` +
        (database ? `&database=${encodeURIComponent(database)}` : ''),
    ),
  dbRows: (
    id: string,
    connId: string,
    params: {
      database: string | null;
      table: string;
      page: number;
      sort?: string | null;
      dir?: 'asc' | 'desc';
      filter?: string;
    },
  ) => {
    const query = new URLSearchParams({
      table: params.table,
      page: String(params.page),
      pageSize: '50',
    });
    if (params.database) query.set('database', params.database);
    if (params.sort) {
      query.set('sort', params.sort);
      query.set('dir', params.dir ?? 'asc');
    }
    if (params.filter) query.set('filter', params.filter);
    return request<DbRows>(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}/rows?${query.toString()}`,
    );
  },
  dbQuery: (id: string, connId: string, input: DbQueryInput) =>
    post<DbQueryResult>(
      `/api/servers/${encodeURIComponent(id)}/databases/${encodeURIComponent(connId)}/query`,
      input,
    ),

  apps: (id: string) =>
    request<{ apps: FleetApp[]; statusError: string | null }>(
      `/api/servers/${encodeURIComponent(id)}/apps`,
    ),
  createApp: (id: string, draft: AppDraft) =>
    post<{ app: FleetApp; warning: string | null }>(
      `/api/servers/${encodeURIComponent(id)}/apps`,
      draft,
    ),
  updateApp: (id: string, appId: string, draft: AppDraft) =>
    request<{ app: FleetApp; warning: string | null }>(
      `/api/servers/${encodeURIComponent(id)}/apps/${encodeURIComponent(appId)}`,
      { method: 'PUT', body: JSON.stringify(draft) },
    ),
  deleteApp: (id: string, appId: string) =>
    request<{ ok: boolean; warning: string | null }>(
      `/api/servers/${encodeURIComponent(id)}/apps/${encodeURIComponent(appId)}`,
      { method: 'DELETE' },
    ),
  appAction: (id: string, appId: string, action: 'start' | 'stop' | 'restart') =>
    post<{ ok: boolean; app: FleetApp }>(
      `/api/servers/${encodeURIComponent(id)}/apps/${encodeURIComponent(appId)}/action`,
      { action },
    ),
  appDeploy: (id: string, appId: string) =>
    post<{ ok: boolean; deployId: string }>(
      `/api/servers/${encodeURIComponent(id)}/apps/${encodeURIComponent(appId)}/deploy`,
    ),
  appRollback: (id: string, appId: string, confirm: boolean) =>
    post<{ ok: boolean; deployId: string }>(
      `/api/servers/${encodeURIComponent(id)}/apps/${encodeURIComponent(appId)}/rollback`,
      { confirm },
    ),
  appLogs: (id: string, appId: string) =>
    request<{ text: string }>(
      `/api/servers/${encodeURIComponent(id)}/apps/${encodeURIComponent(appId)}/logs`,
    ),

  sites: () => request<SiteList>('/api/sites'),
  addSite: (name: string, url: string) => post<SiteList>('/api/sites', { name, url }),
  updateSite: (id: string, patch: { name?: string; url?: string; paused?: boolean }) =>
    request<SiteList>(`/api/sites/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  deleteSite: (id: string) =>
    request<SiteList>(`/api/sites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  checkSite: (id: string) => post<SiteList>(`/api/sites/${encodeURIComponent(id)}/check`),

  disk: (id: string) => request<DiskReport>(`/api/servers/${encodeURIComponent(id)}/disk`),
  diskJob: (id: string) =>
    request<{ job: DiskJob | null }>(`/api/servers/${encodeURIComponent(id)}/disk/job`),
  largestFolders: (id: string) =>
    request<{ folders: { path: string; bytes: number }[] }>(
      `/api/servers/${encodeURIComponent(id)}/disk/largest`,
    ),
  cleanDisk: (id: string, item: DiskItem) =>
    post<{ job: DiskJob }>(`/api/servers/${encodeURIComponent(id)}/disk/clean`, {
      itemId: item.id,
      packages: item.packages,
    }),

  alertSettings: () => request<AlertSettings>('/api/settings/alerts'),
  saveAlertSettings: (draft: AlertSettingsDraft) =>
    request<AlertSettings>('/api/settings/alerts', {
      method: 'PUT',
      body: JSON.stringify(draft),
    }),
  deleteAlertToken: () =>
    request<AlertSettings>('/api/settings/alerts/token', { method: 'DELETE' }),
  testAlert: () => post<{ ok: boolean }>('/api/settings/alerts/test'),

  aiSettings: () => request<AiSettings>('/api/settings/ai'),
  saveAiSettings: (patch: { approvalMode?: ApprovalMode; active?: AiSelection }) =>
    request<AiSettings>('/api/settings/ai', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  saveAiConnection: (draft: AiConnectionDraft) =>
    request<AiSettings>(
      `/api/settings/ai/connections${draft.id ? `/${encodeURIComponent(draft.id)}` : ''}`,
      { method: draft.id ? 'PUT' : 'POST', body: JSON.stringify(draft) },
    ),
  deleteAiConnection: (id: string) =>
    request<AiSettings>(`/api/settings/ai/connections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  testAi: (draft: AiConnectionDraft & { model: string }) => post<{ ok: boolean }>('/api/settings/ai/test', draft),
  listAiModels: (draft: AiConnectionDraft) =>
    post<{ models: string[] }>('/api/settings/ai/models', draft),

  copilotState: (id: string) =>
    request<CopilotState>(`/api/servers/${encodeURIComponent(id)}/copilot`),
  clearCopilot: (id: string) =>
    request(`/api/servers/${encodeURIComponent(id)}/copilot`, { method: 'DELETE' }),
  approveCopilotCommand: (id: string, proposalId: string, confirm: boolean) =>
    post<{ proposal: CopilotProposal; message: CopilotMessage }>(
      `/api/servers/${encodeURIComponent(id)}/copilot/proposals/${encodeURIComponent(proposalId)}/approve`,
      { confirm },
    ),
  rejectCopilotCommand: (id: string, proposalId: string) =>
    post<{ proposal: CopilotProposal; message: CopilotMessage }>(
      `/api/servers/${encodeURIComponent(id)}/copilot/proposals/${encodeURIComponent(proposalId)}/reject`,
    ),

  audit: () => request<{ entries: AuditEntry[] }>('/api/audit'),
};

// Streams one copilot turn over SSE. The caller aborts `signal` to stop;
// the backend keeps the partial answer, so the caller reloads history after
// an abort instead of trusting its local draft.
export async function streamCopilot(
  id: string,
  body: ({ message: string } | { continue: true }) & { selection: AiSelection },
  signal: AbortSignal,
  onEvent: (event: CopilotStreamEvent) => void,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`/api/servers/${encodeURIComponent(id)}/copilot/chat`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new ApiError(0, 'Could not reach the Servup server. Check that the backend is running.');
  }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => '');
    let message = `Request failed (${response.status}).`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed.error) message = parsed.error;
    } catch {
      // Keep the generic message.
    }
    if (response.status === 401) unauthorizedHandler?.();
    throw new ApiError(response.status, message);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decoder.decode(chunk.value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const raw = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf('\n\n');
      for (const line of raw.split('\n')) {
        if (!line.startsWith('data:')) continue;
        try {
          onEvent(JSON.parse(line.slice(5).trim()) as CopilotStreamEvent);
        } catch {
          // A malformed event must not kill the stream.
        }
      }
    }
  }
}
