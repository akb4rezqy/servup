import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { FormPage, useDirtySnapshot, useFormPageGuard } from '../components/formpage';
import { PlusIcon, RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { AppListSkeleton, LogSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage, formatDateTime } from '../format';
import type { AppDraft, AppSourceType, AppStatus, FleetApp } from '../types';

const STATUS_LABEL: Record<AppStatus, string> = {
  running: 'Running',
  stopped: 'Stopped',
  failed: 'Failed',
  starting: 'Starting',
  'not-deployed': 'Not deployed',
  unknown: 'Unknown',
};

function statusClass(status: AppStatus): string {
  if (status === 'running') return 'badge badge-online';
  if (status === 'failed') return 'badge badge-offline';
  if (status === 'starting') return 'badge badge-warn';
  return 'badge';
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/, '');
}

function rollbackTarget(app: FleetApp): string | null {
  const successes = app.deploys.filter((d) => d.status === 'success' && d.commitAfter);
  if (successes.length === 0) return null;
  const current = successes[0].commitAfter;
  const previous = successes.find((d) => d.commitAfter !== current);
  return previous?.commitAfter ?? null;
}

export function Apps({ serverId }: { serverId: string }) {
  const [apps, setApps] = useState<FleetApp[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [formApp, setFormApp] = useState<FleetApp | 'new' | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<FleetApp | null>(null);
  const [confirmRollback, setConfirmRollback] = useState<FleetApp | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [deployWatch, setDeployWatch] = useState<string | null>(null);
  const [logsApp, setLogsApp] = useState<FleetApp | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.apps(serverId);
      setApps(result.apps);
      setStatusError(result.statusError);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(app: FleetApp, action: 'start' | 'stop' | 'restart') {
    setBusyKey(`${app.id}:${action}`);
    setNotice(null);
    try {
      await api.appAction(serverId, app.id, action);
      setNotice({ ok: true, text: `${action} sent to ${app.name}.` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusyKey(null);
    }
  }

  async function startDeploy(app: FleetApp) {
    setBusyKey(`${app.id}:deploy`);
    setNotice(null);
    try {
      await api.appDeploy(serverId, app.id);
      setDeployWatch(app.id);
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRollback() {
    if (!confirmRollback) return;
    const app = confirmRollback;
    setConfirmBusy(true);
    setNotice(null);
    try {
      await api.appRollback(serverId, app.id, true);
      setConfirmRollback(null);
      setDeployWatch(app.id);
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      setConfirmRollback(null);
    } finally {
      setConfirmBusy(false);
    }
  }

  async function handleDelete() {
    if (!confirmDelete) return;
    const app = confirmDelete;
    setConfirmBusy(true);
    setNotice(null);
    try {
      const result = await api.deleteApp(serverId, app.id);
      setNotice({
        ok: !result.warning,
        text: result.warning ?? `${app.name} deleted. Its directory was kept on the server.`,
      });
      setConfirmDelete(null);
      if (deployWatch === app.id) setDeployWatch(null);
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      setConfirmDelete(null);
    } finally {
      setConfirmBusy(false);
    }
  }

  if (apps === null && !loadError) return <AppListSkeleton />;
  if (loadError && apps === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }
  if (!apps) return null;

  const watched = deployWatch ? apps.find((a) => a.id === deployWatch) : undefined;

  if (formApp) {
    return (
      <AppForm
        serverId={serverId}
        app={formApp === 'new' ? null : formApp}
        onClose={() => setFormApp(null)}
        onSaved={(warning) => {
          setFormApp(null);
          if (warning) setNotice({ ok: false, text: warning });
          void load();
        }}
      />
    );
  }

  return (
    <div className="view-enter">
      <div className="toolbar">
        <p className="toolbar-summary">
          {apps.length} {apps.length === 1 ? 'app' : 'apps'} defined on this server
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            <RefreshIcon />
            Refresh
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setFormApp('new')}>
            <PlusIcon />
            New app
          </button>
        </div>
      </div>

      {notice ? (
        <p className={notice.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {notice.text}
        </p>
      ) : null}
      {statusError ? (
        <p className="notice notice-error" role="alert">
          Live status unavailable: {statusError}
        </p>
      ) : null}
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}

      {watched ? (
        <DeployPanel
          key={watched.id}
          serverId={serverId}
          app={watched}
          onClose={() => setDeployWatch(null)}
          onFinished={() => void load()}
        />
      ) : null}

      {apps.length === 0 ? (
        <EmptyState title="No apps yet">
          <p>
            Define an app from a git repository, an existing folder, or a Docker Compose
            file, then deploy it from here. Git and folder apps run as a systemd unit
            Servup manages for you.
          </p>
        </EmptyState>
      ) : (
        <div className="app-list">
          {apps.map((app) => (
            <AppCard
              key={app.id}
              app={app}
              busyKey={busyKey}
              onAction={(action) => void runAction(app, action)}
              onDeploy={() => void startDeploy(app)}
              onWatch={() => setDeployWatch(app.id)}
              onRollback={() => setConfirmRollback(app)}
              onEdit={() => setFormApp(app)}
              onDelete={() => setConfirmDelete(app)}
              onLogs={() => setLogsApp(app)}
            />
          ))}
        </div>
      )}

      {logsApp ? (
        <AppLogs
          serverId={serverId}
          app={logsApp}
          onClose={() => setLogsApp(null)}
        />
      ) : null}

      {confirmDelete ? (
        <ConfirmDialog
          title={`Delete ${confirmDelete.name}?`}
          body={
            confirmDelete.sourceType === 'compose'
              ? `This stops the compose stack (docker compose down, volumes kept), removes the env file Servup wrote, and deletes the definition. The compose file and app directory stay on the server.`
              : `This stops and removes the systemd unit ${confirmDelete.unit} and the env file Servup wrote, and deletes the definition. The app directory stays on the server.`
          }
          confirmLabel="Delete app"
          busy={confirmBusy}
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      ) : null}

      {confirmRollback ? (
        <ConfirmDialog
          title={`Roll back ${confirmRollback.name}?`}
          body={`This runs git reset --hard to commit ${(rollbackTarget(confirmRollback) ?? '').slice(0, 12)} in ${confirmRollback.directory}, rebuilds, and restarts the app. Local changes on the server will be lost.`}
          confirmLabel="Roll back"
          busy={confirmBusy}
          onConfirm={() => void handleRollback()}
          onCancel={() => setConfirmRollback(null)}
        />
      ) : null}
    </div>
  );
}

interface AppCardProps {
  app: FleetApp;
  busyKey: string | null;
  onAction: (action: 'start' | 'stop' | 'restart') => void;
  onDeploy: () => void;
  onWatch: () => void;
  onRollback: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onLogs: () => void;
}

function AppCard({
  app,
  busyKey,
  onAction,
  onDeploy,
  onWatch,
  onRollback,
  onEdit,
  onDelete,
  onLogs,
}: AppCardProps) {
  const [showDomain, setShowDomain] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const busy = (key: string) => busyKey === `${app.id}:${key}`;
  const anyBusy = busyKey !== null && busyKey.startsWith(`${app.id}:`);
  const lastDeploy = app.deploys[0];
  const canRollback = app.sourceType === 'git' && rollbackTarget(app) !== null;

  return (
    <article className="app-card">
      <div className="app-card-head">
        <div className="app-card-title">
          <h3>{app.name}</h3>
          <span className={statusClass(app.status)}>
            <span className="badge-dot" aria-hidden="true" />
            {app.deploying ? 'Deploying' : STATUS_LABEL[app.status]}
          </span>
        </div>
        <p className="server-host mono">
          {app.slug} · {app.sourceType}
          {app.port ? ` · :${app.port}` : ''}
          {app.domain ? ` · ${app.domain}` : ''}
        </p>
        <p className="app-card-meta">
          {app.sourceType === 'git'
            ? `${app.repoUrl} (${app.branch}) → ${app.directory}`
            : app.sourceType === 'compose'
              ? app.composeFile
              : app.directory}
        </p>
        {lastDeploy ? (
          <p className="app-card-meta">
            Last {lastDeploy.kind} {formatDateTime(lastDeploy.at)} ·{' '}
            <span className={lastDeploy.status === 'success' ? 'state-text-ok' : 'state-text-bad'}>
              {lastDeploy.status}
              {lastDeploy.status === 'failed' ? ` during ${lastDeploy.stage}` : ''}
            </span>
            {lastDeploy.commitAfter ? (
              <span className="mono"> · {lastDeploy.commitAfter.slice(0, 12)}</span>
            ) : null}
          </p>
        ) : (
          <p className="app-card-meta">Never deployed from Servup.</p>
        )}
      </div>

      <div className="app-card-actions">
        {app.deploying ? (
          <button type="button" className="btn btn-primary btn-small" onClick={onWatch}>
            Watch deploy
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-small"
            disabled={anyBusy}
            onClick={onDeploy}
          >
            {busy('deploy') ? 'Starting…' : 'Deploy'}
          </button>
        )}
        <KebabMenu
          label={`Actions for ${app.name}`}
          items={[
            {
              label: 'Start',
              disabled: anyBusy || app.deploying,
              onSelect: () => onAction('start'),
            },
            {
              label: 'Stop',
              danger: true,
              disabled: anyBusy || app.deploying,
              onSelect: () => onAction('stop'),
            },
            {
              label: 'Restart',
              disabled: anyBusy || app.deploying,
              onSelect: () => onAction('restart'),
            },
            { label: 'Logs', onSelect: onLogs },
            ...(canRollback
              ? [
                  {
                    label: 'Rollback',
                    disabled: anyBusy || app.deploying,
                    onSelect: onRollback,
                  },
                ]
              : []),
            ...(app.domain && app.port
              ? [
                  {
                    label: showDomain ? 'Hide domain' : 'Domain',
                    onSelect: () => setShowDomain((v) => !v),
                  },
                ]
              : []),
            {
              label: showHistory ? 'Hide history' : 'History',
              onSelect: () => setShowHistory((v) => !v),
            },
            { label: 'Edit', disabled: app.deploying, onSelect: onEdit },
            {
              label: 'Delete',
              danger: true,
              disabled: app.deploying,
              onSelect: onDelete,
            },
          ]}
        />
      </div>

      {showDomain && app.domain && app.port ? <DomainSnippet app={app} /> : null}
      {showHistory ? <DeployHistory app={app} /> : null}
    </article>
  );
}

function DomainSnippet({ app }: { app: FleetApp }) {
  const [copied, setCopied] = useState(false);
  const snippet = `${app.domain} {\n    reverse_proxy 127.0.0.1:${app.port}\n}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="app-domain">
      <p className="app-card-meta">
        Servup does not change your reverse proxy. Install one of these once, by hand:
      </p>
      <div className="output-panel-head">
        <h3>Caddyfile</h3>
        <button type="button" className="btn btn-small" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="log-output output-block">{snippet}</pre>
      <p className="app-card-meta">
        Or add a Cloudflare Tunnel public hostname <span className="mono">{app.domain}</span>{' '}
        pointing to <span className="mono">http://127.0.0.1:{app.port}</span> in the
        Cloudflare dashboard.
      </p>
    </div>
  );
}

function DeployHistory({ app }: { app: FleetApp }) {
  if (app.deploys.length === 0) {
    return <p className="app-card-meta app-history-empty">No deploys recorded yet.</p>;
  }
  return (
    <div className="table-scroll app-history">
      <table className="table">
        <thead>
          <tr>
            <th>When</th>
            <th>Kind</th>
            <th>Result</th>
            <th>Commit</th>
            <th className="num">Duration</th>
          </tr>
        </thead>
        <tbody>
          {app.deploys.map((deploy) => (
            <tr key={deploy.id}>
              <td data-label="When">{formatDateTime(deploy.at)}</td>
              <td className="cell-title">{deploy.kind}</td>
              <td className="cell-state">
                <span
                  className={
                    deploy.status === 'success'
                      ? 'state-badge state-badge-ok'
                      : 'state-badge state-badge-bad'
                  }
                >
                  <span className="badge-dot" aria-hidden="true" />
                  {deploy.status}
                  {deploy.status === 'failed' ? ` (${deploy.stage})` : ''}
                </span>
              </td>
              <td className="mono" data-label="Commit">
                {deploy.commitAfter ? deploy.commitAfter.slice(0, 12) : '—'}
              </td>
              <td className="num" data-label="Duration">
                {Math.max(1, Math.round(deploy.durationMs / 1000))}s
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface DeployPanelProps {
  serverId: string;
  app: FleetApp;
  onClose: () => void;
  onFinished: () => void;
}

function DeployPanel({ serverId, app, onClose, onFinished }: DeployPanelProps) {
  const [output, setOutput] = useState('');
  const [stage, setStage] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const outputRef = useRef<HTMLPreElement | null>(null);
  const finishedRef = useRef(false);

  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(
      `${protocol}//${window.location.host}/ws/apps/${encodeURIComponent(serverId)}/${encodeURIComponent(app.id)}/deploy`,
    );
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const message = JSON.parse(event.data) as {
          type?: string;
          stage?: string;
          data?: string;
          status?: string;
          message?: string;
        };
        if (message.type === 'line' && typeof message.data === 'string') {
          setOutput((current) => (current + message.data).slice(-200000));
        } else if (message.type === 'stage') {
          setStage(message.stage ?? null);
        } else if (message.type === 'done') {
          setResult({
            ok: message.status === 'success',
            text: message.message ?? 'Deploy finished.',
          });
          setStage(null);
          if (!finishedRef.current) {
            finishedRef.current = true;
            onFinished();
          }
        } else if (message.type === 'error') {
          setResult({ ok: false, text: message.message ?? 'Deploy stream failed.' });
        }
      } catch {
        // Non-JSON frames are not part of this protocol.
      }
    };
    socket.onerror = () => {
      setResult((current) => current ?? { ok: false, text: 'Deploy stream connection failed.' });
    };
    return () => {
      socket.onmessage = null;
      socket.onerror = null;
      socket.close();
    };
    // onFinished is stable enough via useCallback in the parent load; the
    // socket must not reconnect when it changes identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, app.id]);

  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  return (
    <section className="output-panel" aria-label={`Deploy output for ${app.name}`}>
      <div className="output-panel-head">
        <h3>
          Deploying {app.name}
          {stage ? <span className="app-card-meta"> · stage: {stage}</span> : null}
        </h3>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      </div>
      {result ? (
        <p className={result.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {result.text}
        </p>
      ) : null}
      <pre className="log-output" ref={outputRef}>
        {output || 'Waiting for deploy output…'}
      </pre>
    </section>
  );
}

function AppLogs({
  serverId,
  app,
  onClose,
}: {
  serverId: string;
  app: FleetApp;
  onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(false);
  const [liveLines, setLiveLines] = useState<string[]>([]);
  const socketRef = useRef<WebSocket | null>(null);
  const partialRef = useRef('');
  const outputRef = useRef<HTMLPreElement | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.appLogs(serverId, app.id);
      setText(result.text);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [serverId, app.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [liveLines]);

  function stopLive() {
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket) {
      socket.onmessage = null;
      socket.onerror = null;
      socket.onclose = null;
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'stop' }));
      }
      socket.close();
    }
    setLive(false);
  }

  useEffect(() => {
    return () => {
      const socket = socketRef.current;
      socketRef.current = null;
      if (socket) {
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'stop' }));
        }
        socket.close();
      }
    };
  }, []);

  function startLive() {
    stopLive();
    setError(null);
    setLiveLines([]);
    partialRef.current = '';
    setLive(true);
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({ source: 'app', appId: app.id });
    const socket = new WebSocket(
      `${protocol}//${window.location.host}/ws/logs/${encodeURIComponent(serverId)}?${params}`,
    );
    socketRef.current = socket;
    socket.onmessage = (event) => {
      if (socketRef.current !== socket || typeof event.data !== 'string') return;
      try {
        const message = JSON.parse(event.data) as {
          type?: string;
          data?: string;
          message?: string;
        };
        if (message.type === 'data' && typeof message.data === 'string') {
          partialRef.current += message.data;
          const parts = partialRef.current.split('\n');
          partialRef.current = parts.pop() ?? '';
          if (parts.length > 0) {
            setLiveLines((current) => [...current, ...parts].slice(-1000));
          }
        } else if (message.type === 'error') {
          setError(message.message || 'Live log stream failed.');
          stopLive();
        } else if (message.type === 'end') {
          stopLive();
        }
      } catch {
        // Ignore non-JSON frames.
      }
    };
    socket.onerror = () => {
      if (socketRef.current === socket) {
        setError('Live log connection failed.');
        setLive(false);
      }
    };
    socket.onclose = () => {
      if (socketRef.current === socket) {
        socketRef.current = null;
        setLive(false);
      }
    };
  }

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label={`Logs for ${app.name}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="output-panel-head">
          <h2>Logs · {app.name}</h2>
          <div className="toolbar-actions">
            {live ? (
              <button type="button" className="btn btn-small" onClick={stopLive}>
                Stop live
              </button>
            ) : (
              <button type="button" className="btn btn-small" onClick={startLive}>
                Start live
              </button>
            )}
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                stopLive();
                void load();
              }}
            >
              Refresh
            </button>
            <button type="button" className="btn btn-small" onClick={onClose}>
              Close
            </button>
          </div>
        </div>
        {error ? (
          <p className="notice notice-error" role="alert">
            {error}
          </p>
        ) : null}
        {live || liveLines.length > 0 ? (
          <pre className="log-output" ref={outputRef}>
            {liveLines.length > 0 ? liveLines.join('\n') : 'Waiting for log lines…'}
          </pre>
        ) : text === null && !error ? (
          <LogSkeleton label="Loading logs…" />
        ) : (
          <pre className="log-output">{text?.trim() ? text : 'Log is empty.'}</pre>
        )}
      </div>
    </div>
  );
}

interface EnvRow {
  key: string;
  value: string;
  existing: boolean;
}

interface AppFormProps {
  serverId: string;
  app: FleetApp | null;
  onClose: () => void;
  onSaved: (warning: string | null) => void;
}

function AppForm({ serverId, app, onClose, onSaved }: AppFormProps) {
  const [name, setName] = useState(app?.name ?? '');
  const [slug, setSlug] = useState(app?.slug ?? '');
  const [slugTouched, setSlugTouched] = useState(Boolean(app));
  const [sourceType, setSourceType] = useState<AppSourceType>(app?.sourceType ?? 'git');
  const [repoUrl, setRepoUrl] = useState(app?.repoUrl ?? '');
  const [branch, setBranch] = useState(app?.branch ?? 'main');
  const [directory, setDirectory] = useState(app?.directory ?? '');
  const [composeFile, setComposeFile] = useState(app?.composeFile ?? '');
  const [buildCommand, setBuildCommand] = useState(app?.buildCommand ?? '');
  const [startCommand, setStartCommand] = useState(app?.startCommand ?? '');
  const [port, setPort] = useState(app?.port ? String(app.port) : '');
  const [domain, setDomain] = useState(app?.domain ?? '');
  const [healthPath, setHealthPath] = useState(app?.healthPath ?? '/');
  const [buildMemory, setBuildMemory] = useState(
    app ? (app.buildMemoryMb ? String(app.buildMemoryMb) : '') : '768',
  );
  const [runtimeMemory, setRuntimeMemory] = useState(
    app ? (app.runtimeMemoryMb ? String(app.runtimeMemoryMb) : '') : '512',
  );
  const [envRows, setEnvRows] = useState<EnvRow[]>(
    app ? app.env.map((entry) => ({ key: entry.key, value: '', existing: true })) : [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function handleName(next: string) {
    setName(next);
    if (!slugTouched) setSlug(slugify(next));
  }

  function updateEnvRow(index: number, patch: Partial<EnvRow>) {
    setEnvRows((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const env: AppDraft['env'] = [];
    for (const row of envRows) {
      const key = row.key.trim();
      if (!key && !row.value) continue;
      if (!key) {
        setError('Every environment row needs a key.');
        return;
      }
      if (row.existing && row.value === '') {
        env.push({ key, value: null });
      } else {
        env.push({ key, value: row.value });
      }
    }
    const draft: AppDraft = {
      name: name.trim(),
      slug: slug.trim(),
      sourceType,
      repoUrl: repoUrl.trim(),
      branch: branch.trim(),
      directory: directory.trim(),
      composeFile: composeFile.trim(),
      buildCommand: buildCommand.trim(),
      startCommand: startCommand.trim(),
      port: port.trim() ? Number(port) : null,
      domain: domain.trim(),
      healthPath: healthPath.trim() || '/',
      buildMemoryMb: buildMemory.trim() ? Number(buildMemory) : null,
      runtimeMemoryMb: runtimeMemory.trim() ? Number(runtimeMemory) : null,
      env,
    };
    setSaving(true);
    try {
      const result = app
        ? await api.updateApp(serverId, app.id, draft)
        : await api.createApp(serverId, draft);
      onSaved(result.warning);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const dirty = useDirtySnapshot(
    JSON.stringify({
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
      buildMemory,
      runtimeMemory,
      envRows,
    }),
  );
  const guard = useFormPageGuard({ dirty, busy: saving, onClose });

  return (
    <FormPage
      title={app ? `Edit ${app.name}` : 'New app'}
      backLabel="Back to apps"
      onBack={guard.requestClose}
    >
        <form onSubmit={handleSubmit} noValidate>
          <div className="form-page-card">
          <div className="field-row">
            <label className="field field-grow">
              <span>Name</span>
              <input
                value={name}
                onChange={(event) => handleName(event.target.value)}
                placeholder="Anti-contek"
                autoComplete="off"
              />
            </label>
            <label className="field field-grow">
              <span>Slug</span>
              <input
                value={slug}
                onChange={(event) => {
                  setSlug(event.target.value);
                  setSlugTouched(true);
                }}
                placeholder="anti-contek"
                autoComplete="off"
                spellCheck={false}
                disabled={Boolean(app)}
              />
              <span className="field-hint">
                {app
                  ? 'Slug names the systemd unit, so it cannot change.'
                  : 'Becomes the unit name fleetdeck-app-<slug>.service.'}
              </span>
            </label>
          </div>

          <fieldset className="field">
            <legend>Source</legend>
            <div className="radio-row">
              {(
                [
                  ['git', 'Git repository'],
                  ['folder', 'Existing folder'],
                  ['compose', 'Docker Compose'],
                ] as Array<[AppSourceType, string]>
              ).map(([value, label]) => (
                <label key={value} className="radio-option">
                  <input
                    type="radio"
                    name="appSourceType"
                    checked={sourceType === value}
                    onChange={() => setSourceType(value)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          {sourceType === 'git' ? (
            <>
              <label className="field">
                <span>Repository URL</span>
                <input
                  value={repoUrl}
                  onChange={(event) => setRepoUrl(event.target.value)}
                  placeholder="https://github.com/you/app.git"
                  autoComplete="off"
                  spellCheck={false}
                />
                <span className="field-hint">
                  Cloned on the server with its own git credentials; private repos need a
                  deploy key or token already configured there.
                </span>
              </label>
              <div className="field-row">
                <label className="field field-grow">
                  <span>Branch</span>
                  <input
                    value={branch}
                    onChange={(event) => setBranch(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="field field-grow">
                  <span>Directory on server</span>
                  <input
                    value={directory}
                    onChange={(event) => setDirectory(event.target.value)}
                    placeholder="/root/apps/my-app"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
              </div>
            </>
          ) : null}

          {sourceType === 'folder' ? (
            <label className="field">
              <span>Directory on server</span>
              <input
                value={directory}
                onChange={(event) => setDirectory(event.target.value)}
                placeholder="/root/my-app"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          ) : null}

          {sourceType === 'compose' ? (
            <label className="field">
              <span>Compose file on server</span>
              <input
                value={composeFile}
                onChange={(event) => setComposeFile(event.target.value)}
                placeholder="/root/my-app/docker-compose.yml"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          ) : null}

          <label className="field">
            <span>Build command (optional)</span>
            <input
              value={buildCommand}
              onChange={(event) => setBuildCommand(event.target.value)}
              placeholder="npm ci && npm run build"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="field-hint">
              Runs in the app directory with the env file loaded, 10 minute timeout.
            </span>
          </label>

          {sourceType !== 'compose' ? (
            <label className="field">
              <span>Start command</span>
              <input
                value={startCommand}
                onChange={(event) => setStartCommand(event.target.value)}
                placeholder="node server.js"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="field-hint">
                Runs under systemd from the app directory. The configured port is passed
                as the PORT env var unless you set PORT yourself.
              </span>
            </label>
          ) : null}

          <div className="field-row">
            <label className="field field-grow">
              <span>Local port</span>
              <input
                value={port}
                onChange={(event) => setPort(event.target.value)}
                placeholder="3000"
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
            <label className="field field-grow">
              <span>Health check path</span>
              <input
                value={healthPath}
                onChange={(event) => setHealthPath(event.target.value)}
                placeholder="/"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field field-grow">
              <span>Domain (optional)</span>
              <input
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                placeholder="app.example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
          </div>

          <div className="field-row">
            <label className="field field-grow">
              <span>Build memory limit (MB)</span>
              <input
                value={buildMemory}
                onChange={(event) => setBuildMemory(event.target.value)}
                placeholder="768"
                inputMode="numeric"
                autoComplete="off"
              />
              <span className="field-hint">
                {buildMemory.trim()
                  ? 'Enforced with a systemd scope when available.'
                  : 'Warning: empty means the build can take all RAM on a small box.'}
              </span>
            </label>
            <label className="field field-grow">
              <span>Runtime memory limit (MB)</span>
              <input
                value={runtimeMemory}
                onChange={(event) => setRuntimeMemory(event.target.value)}
                placeholder="512"
                inputMode="numeric"
                autoComplete="off"
              />
              <span className="field-hint">
                {runtimeMemory.trim()
                  ? 'systemd MemoryMax for the app unit.'
                  : 'Warning: empty means no runtime memory limit.'}
              </span>
            </label>
          </div>

          <fieldset className="field">
            <legend>Environment variables</legend>
            <p className="field-hint app-env-hint">
              Values are stored encrypted, written to the server as a mode 600 env file,
              and never shown again. Leave an existing value blank to keep it; remove the
              row to delete the variable.
            </p>
            {envRows.map((row, index) => (
              <div className="field-row app-env-row" key={index}>
                <input
                  className="app-env-key"
                  value={row.key}
                  onChange={(event) => updateEnvRow(index, { key: event.target.value })}
                  placeholder="KEY"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Environment key"
                />
                <input
                  className="field-grow"
                  type="password"
                  value={row.value}
                  onChange={(event) => updateEnvRow(index, { value: event.target.value })}
                  placeholder={row.existing ? 'Configured — blank keeps it' : 'Value'}
                  autoComplete="new-password"
                  aria-label="Environment value"
                />
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setEnvRows((rows) => rows.filter((_, i) => i !== index))}
                >
                  Remove
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn btn-small"
              onClick={() =>
                setEnvRows((rows) => [...rows, { key: '', value: '', existing: false }])
              }
            >
              <PlusIcon />
              Add variable
            </button>
          </fieldset>

          {error ? (
            <p className="form-note form-note-error" role="alert">
              {error}
            </p>
          ) : null}
          </div>

          <div className="form-page-actions">
            <button type="button" className="btn" onClick={guard.requestClose} disabled={saving}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : app ? 'Save app' : 'Create app'}
            </button>
          </div>
        </form>
      {guard.discardDialog}
    </FormPage>
  );
}
