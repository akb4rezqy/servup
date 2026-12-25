import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { ListSkeleton } from '../components/skeleton';
import { ConfirmDialog, ErrorState, Meter } from '../components/ui';
import { errorMessage, formatBytes, percentOf } from '../format';
import type { DiskItem, DiskReport } from '../types';

const POLL_MS = 2000;

export function Disk({ serverId }: { serverId: string }) {
  const [report, setReport] = useState<DiskReport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [target, setTarget] = useState<DiskItem | null>(null);
  const [starting, setStarting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setReport(await api.disk(serverId));
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const job = report?.job ?? null;
  const running = job?.state === 'running';

  // Follow the job; a lost request is simply asked again.
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      api
        .diskJob(serverId)
        .then((result) => {
          if (result.job?.state === 'running') return;
          setReport((current) => (current ? { ...current, job: result.job } : current));
          void load();
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, serverId, load]);

  async function handleClean(item: DiskItem) {
    setStarting(true);
    setActionError(null);
    try {
      const { job: started } = await api.cleanDisk(serverId, item);
      setReport((current) => (current ? { ...current, job: started } : current));
    } catch (err) {
      setActionError(errorMessage(err));
      void load();
    } finally {
      setStarting(false);
      setTarget(null);
    }
  }

  if (report === null) {
    return loadError ? (
      <ErrorState message={loadError} onRetry={() => void load()} />
    ) : (
      <ListSkeleton label="Measuring disk use…" />
    );
  }

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">Nothing is deleted until you confirm it</p>
        <div className="toolbar-actions">
          <button type="button" className="btn" disabled={loading} onClick={() => void load()}>
            <RefreshIcon />
            {loading ? 'Measuring…' : 'Refresh'}
          </button>
        </div>
      </div>

      {loadError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}
      {actionError ? (
        <p className="notice notice-error" role="alert">
          {actionError}
        </p>
      ) : null}
      {job?.state === 'done' ? (
        <p className="notice notice-ok" role="status">
          {job.label} cleaned. {formatBytes(job.freedBytes ?? 0)} freed.
        </p>
      ) : null}
      {job?.state === 'failed' ? (
        <p className="notice notice-error disk-error" role="alert">
          {job.label} could not be cleaned: {job.error}
        </p>
      ) : null}

      {report.filesystems.length > 0 ? (
        <div className="overview-meters disk-meters">
          {report.filesystems.map((entry) => (
            <Meter
              key={entry.mount}
              label={entry.mount}
              percent={percentOf(entry.usedBytes, entry.usedBytes + entry.freeBytes)}
              detail={`${formatBytes(entry.freeBytes)} free of ${formatBytes(entry.totalBytes)}`}
            />
          ))}
        </div>
      ) : null}

      <h2 className="section-title">Safe to clean</h2>
      <div className="settings-panel">
        <ul className="row-list">
          {report.items.map((item) => {
            const busy = running && job.itemId === item.id;
            return (
              <li key={item.id}>
                <div className="row-list-text">
                  <strong>{item.label}</strong>
                  <small>{item.description}</small>
                </div>
                <div className="row-list-side">
                  <span className="disk-size">{item.bytes > 0 ? formatBytes(item.bytes) : 'Empty'}</span>
                  <button
                    type="button"
                    className="btn btn-small"
                    aria-label={`Clean ${item.label}`}
                    disabled={running || starting || (item.bytes === 0 && !item.packages)}
                    onClick={() => {
                      setActionError(null);
                      setTarget(item);
                    }}
                  >
                    {busy ? 'Cleaning…' : 'Clean'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <LargestFolders serverId={serverId} />

      {target ? (
        <ConfirmDialog
          title={`Clean ${target.label}?`}
          body={`${target.description} ${
            target.packages ? `Removes: ${target.packages.join(', ')}.` : ''
          } Runs on the server: ${target.command}`}
          confirmLabel="Clean"
          busy={starting}
          onConfirm={() => void handleClean(target)}
          onCancel={() => setTarget(null)}
        />
      ) : null}
    </div>
  );
}

function LargestFolders({ serverId }: { serverId: string }) {
  const [folders, setFolders] = useState<{ path: string; bytes: number }[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleScan() {
    setScanning(true);
    setError(null);
    try {
      setFolders((await api.largestFolders(serverId)).folders);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setScanning(false);
    }
  }

  return (
    <>
      <h2 className="section-title">Largest folders</h2>
      <div className="settings-panel">
        <p className="settings-hint">
          Shows where the rest of the space goes. Servup does not delete these; use Files
          or Terminal once you know what a folder is for.
        </p>
        {folders ? (
          <ul className="row-list">
            {folders.map((folder) => (
              <li key={folder.path}>
                <span className="mono row-list-text">{folder.path}</span>
                <span className="disk-size">{formatBytes(folder.bytes)}</span>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <p className="form-note form-note-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="alert-actions">
          <button type="button" className="btn" disabled={scanning} onClick={() => void handleScan()}>
            {scanning ? 'Scanning…' : folders ? 'Scan again' : 'Scan folders'}
          </button>
        </div>
      </div>
    </>
  );
}
