import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { LogSkeleton, TableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage } from '../format';
import type { DockerContainer, DockerOverview } from '../types';

type DockerAction = 'start' | 'stop' | 'restart';

function containerStateClass(container: DockerContainer): string {
  if (container.state === 'running') return 'state-badge state-badge-ok';
  if (container.state === 'exited' || container.state === 'dead') {
    return 'state-badge state-badge-bad';
  }
  if (container.state === 'restarting' || container.state === 'paused') {
    return 'state-badge state-badge-warn';
  }
  return 'state-badge';
}

export function Docker({ serverId }: { serverId: string }) {
  const [overview, setOverview] = useState<DockerOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmStop, setConfirmStop] = useState<DockerContainer | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [logContainer, setLogContainer] = useState<DockerContainer | null>(null);
  const [logText, setLogText] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.docker(serverId);
      setOverview(result);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(container: DockerContainer, action: DockerAction) {
    const key = `${container.id || container.name}:${action}`;
    setBusyKey(key);
    setNotice(null);
    try {
      await api.dockerAction(serverId, container.name || container.id, action);
      setNotice({ ok: true, text: `${action} sent to container ${container.name}.` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleConfirmStop() {
    if (!confirmStop) return;
    setConfirmBusy(true);
    try {
      await runAction(confirmStop, 'stop');
    } finally {
      setConfirmBusy(false);
      setConfirmStop(null);
    }
  }

  async function handleLogs(container: DockerContainer) {
    setLogContainer(container);
    setLogText(null);
    setLogError(null);
    setBusyKey(`${container.id || container.name}:logs`);
    try {
      const result = await api.dockerLogs(serverId, container.name || container.id);
      setLogText(result.text);
    } catch (err) {
      setLogError(errorMessage(err));
    } finally {
      setBusyKey(null);
    }
  }

  if (overview === null && !loadError) return (
      <TableSkeleton
        label="Loading Docker…"
        columns={[70, 85, 60, 70, 75]}
        rows={5}
        sectionTitle
        secondTableRows={4}
      />
    );
  if (loadError && overview === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }
  if (!overview) return null;

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">
          {overview.available
            ? `${overview.containers.length} containers · ${overview.images.length} images${overview.version ? ` · Docker ${overview.version}` : ''}`
            : 'Docker unavailable'}
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            <RefreshIcon />
            Refresh
          </button>
        </div>
      </div>

      {notice ? (
        <p className={notice.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {notice.text}
        </p>
      ) : null}
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}

      {!overview.available ? (
        <EmptyState title="Docker is not available">
          <p>{overview.reason ?? 'Docker could not be inspected on this server.'}</p>
        </EmptyState>
      ) : (
        <>
          <h2 className="section-title">Containers</h2>
          {overview.containers.length === 0 ? (
            <EmptyState title="No containers">
              <p>Docker is running, but this server has no containers yet.</p>
            </EmptyState>
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Image</th>
                    <th>Status</th>
                    <th>Ports</th>
                    <th className="table-actions-head">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.containers.map((container) => {
                    const key = container.id || container.name;
                    return (
                      <tr key={key}>
                        <td className="cell-title">
                          <span className="mono">{container.name || container.id}</span>
                          {container.id ? <span className="cell-sub mono">{container.id}</span> : null}
                        </td>
                        <td className="mono command-cell" data-label="Image">
                          {container.image || '—'}
                        </td>
                        <td className="cell-state">
                          <span className={containerStateClass(container)}>
                            <span className="badge-dot" aria-hidden="true" />
                            {container.status || container.state || 'unknown'}
                          </span>
                          {container.runningFor ? (
                            <span className="cell-sub">Created {container.runningFor} ago</span>
                          ) : null}
                        </td>
                        <td className="mono command-cell" data-label="Ports">
                          {container.ports || '—'}
                        </td>
                        <td className="cell-actions">
                          <div className="row-actions">
                            <KebabMenu
                              label={`Actions for container ${container.name || container.id}`}
                              items={[
                                {
                                  label: busyKey === `${key}:logs` ? 'Loading…' : 'Logs',
                                  disabled: busyKey !== null,
                                  onSelect: () => void handleLogs(container),
                                },
                                ...(['start', 'restart', 'stop'] as DockerAction[]).map(
                                  (action) => ({
                                    label:
                                      busyKey === `${key}:${action}`
                                        ? 'Working…'
                                        : action[0].toUpperCase() + action.slice(1),
                                    danger: action === 'stop',
                                    disabled: busyKey !== null,
                                    onSelect: () =>
                                      action === 'stop'
                                        ? setConfirmStop(container)
                                        : void runAction(container, action),
                                  }),
                                ),
                              ]}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {logContainer ? (
            <section className="output-panel" aria-label={`Logs for ${logContainer.name}`}>
              <div className="output-panel-head">
                <h3>Logs · {logContainer.name}</h3>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    setLogContainer(null);
                    setLogText(null);
                    setLogError(null);
                  }}
                >
                  Close
                </button>
              </div>
              {logError ? (
                <p className="notice notice-error" role="alert">{logError}</p>
              ) : logText === null ? (
                <LogSkeleton label="Loading container logs…" />
              ) : logText.trim() === '' ? (
                <EmptyState title="Container log is empty" />
              ) : (
                <pre className="log-output">{logText}</pre>
              )}
            </section>
          ) : null}

          <h2 className="section-title">Images</h2>
          {overview.images.length === 0 ? (
            <EmptyState title="No images" />
          ) : (
            <div className="table-scroll">
              <table className="table">
                <thead>
                  <tr>
                    <th>Repository</th>
                    <th>Tag</th>
                    <th>Size</th>
                    <th>Age</th>
                    <th>Image ID</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.images.map((image, index) => (
                    <tr key={`${image.id}-${image.repository}-${image.tag}-${index}`}>
                      <td className="mono command-cell cell-title">{image.repository || '—'}</td>
                      <td className="mono" data-label="Tag">
                        {image.tag || '—'}
                      </td>
                      <td data-label="Size">{image.size || '—'}</td>
                      <td data-label="Age">{image.createdSince || '—'}</td>
                      <td className="mono" data-label="Image ID">
                        {image.id || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {confirmStop ? (
        <ConfirmDialog
          title={`Stop container ${confirmStop.name}?`}
          body="The container will be stopped on the server. Anything depending on it will go down with it."
          confirmLabel="Stop container"
          busy={confirmBusy}
          onConfirm={() => void handleConfirmStop()}
          onCancel={() => setConfirmStop(null)}
        />
      ) : null}
    </div>
  );
}
