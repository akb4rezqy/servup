import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { PlusIcon, RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { ServerForm } from '../components/ServerForm';
import { FleetSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState, Meter, StatusBadge } from '../components/ui';
import { errorMessage, formatBytes, formatUptime, percentOf } from '../format';
import type { FleetEntry, Server } from '../types';

interface FleetProps {
  onOpenServer: (serverId: string) => void;
}

export function Fleet({ onOpenServer }: FleetProps) {
  const [entries, setEntries] = useState<FleetEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [formServer, setFormServer] = useState<Server | null | undefined>(undefined);
  const [deleteTarget, setDeleteTarget] = useState<Server | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await api.fleet();
      setEntries(result.servers);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleTest(server: Server) {
    setTestingId(server.id);
    setNotice(null);
    try {
      const result = await api.testServer({ id: server.id });
      setNotice({
        ok: result.ok,
        text: result.ok
          ? `${server.name}: connection OK in ${result.latencyMs} ms.${result.fingerprint ? ` Host key ${result.fingerprint}` : ''}`
          : `${server.name}: connection test failed.`,
      });
    } catch (err) {
      setNotice({ ok: false, text: `${server.name}: ${errorMessage(err)}` });
    } finally {
      setTestingId(null);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteServer(deleteTarget.id);
      setDeleteTarget(null);
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  if (formServer !== undefined) {
    return (
      <ServerForm
        server={formServer}
        onClose={() => setFormServer(undefined)}
        onSaved={() => {
          setFormServer(undefined);
          void load();
        }}
      />
    );
  }

  return (
    <section className="view-enter">
      <div className="toolbar">
        <p className="toolbar-summary">
          {entries === null
            ? 'Checking servers…'
            : entries.length === 0
              ? 'No servers yet.'
              : `${entries.filter((entry) => entry.status === 'online').length} of ${entries.length} online`}
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={refreshing}>
            <RefreshIcon />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => setFormServer(null)}>
            <PlusIcon />
            Add server
          </button>
        </div>
      </div>

      {notice ? (
        <p className={notice.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {notice.text}
        </p>
      ) : null}

      {entries === null && !loadError ? <FleetSkeleton /> : null}
      {loadError && entries === null ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : null}
      {loadError && entries !== null ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}

      {entries !== null && entries.length === 0 ? (
        <EmptyState title="No servers registered">
          <p>Add a server with its SSH host and credential to start monitoring it.</p>
          <button type="button" className="btn btn-primary" onClick={() => setFormServer(null)}>
            <PlusIcon />
            Add server
          </button>
        </EmptyState>
      ) : null}

      {entries !== null && entries.length > 0 ? (
        <div className="card-grid">
          {entries.map((entry) => (
            <ServerCard
              key={entry.server.id}
              entry={entry}
              testing={testingId === entry.server.id}
              onOpen={() => onOpenServer(entry.server.id)}
              onTest={() => void handleTest(entry.server)}
              onEdit={() => setFormServer(entry.server)}
              onDelete={() => setDeleteTarget(entry.server)}
            />
          ))}
        </div>
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.name}?`}
          body={`Servup will forget ${deleteTarget.username}@${deleteTarget.host}:${deleteTarget.port} and its stored credential. The server itself is not touched.`}
          confirmLabel="Delete server"
          busy={deleting}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </section>
  );
}

interface ServerCardProps {
  entry: FleetEntry;
  testing: boolean;
  onOpen: () => void;
  onTest: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

function ServerCard({ entry, testing, onOpen, onTest, onEdit, onDelete }: ServerCardProps) {
  const { server, metrics } = entry;
  return (
    <article className="server-card" onClick={onOpen}>
      <div className="server-card-main">
        <div className="server-card-head">
          <button
            type="button"
            className="server-name"
            onClick={(event) => {
              event.stopPropagation();
              onOpen();
            }}
          >
            {server.name}
          </button>
          <div className="server-card-head-actions" onClick={(event) => event.stopPropagation()}>
            <StatusBadge status={entry.status} />
            <KebabMenu
              label={`Actions for ${server.name}`}
              items={[
                {
                  label: testing ? 'Testing…' : 'Test connection',
                  disabled: testing,
                  onSelect: onTest,
                },
                { label: 'Edit', onSelect: onEdit },
                { label: 'Delete', danger: true, onSelect: onDelete },
              ]}
            />
          </div>
        </div>
        <p className="server-host">
          {server.username}@{server.host}:{server.port}
        </p>
        {metrics ? (
          <>
            <p className="server-meta">
              {metrics.os} · up {formatUptime(metrics.uptimeSeconds)} · load{' '}
              {metrics.load.map((value) => value.toFixed(2)).join(' / ')}
            </p>
            <div className="server-meters">
              <Meter label="CPU" percent={metrics.cpuPercent} detail={`${metrics.cpuCount} cores`} />
              <Meter
                label="Memory"
                percent={percentOf(metrics.memoryUsedBytes, metrics.memoryTotalBytes)}
                detail={`${formatBytes(metrics.memoryUsedBytes)} of ${formatBytes(metrics.memoryTotalBytes)}`}
              />
              <Meter
                label="Disk"
                percent={percentOf(metrics.diskUsedBytes, metrics.diskTotalBytes)}
                detail={`${formatBytes(metrics.diskUsedBytes)} of ${formatBytes(metrics.diskTotalBytes)}`}
              />
            </div>
          </>
        ) : (
          <p className="server-error">{entry.error ?? 'No metrics returned for this server.'}</p>
        )}
        <CpuSparkline values={entry.cpuSparkline ?? []} />
      </div>
    </article>
  );
}

// CPU per minute for the last hour. Null minutes (offline or not yet
// sampled) break the line instead of being drawn as zero.
function CpuSparkline({ values }: { values: Array<number | null> }) {
  const present = values.filter((value): value is number => value !== null);
  if (present.length < 2) return null;
  const width = 100;
  const height = 28;
  const stepX = width / Math.max(values.length - 1, 1);
  let path = '';
  let drawing = false;
  values.forEach((value, index) => {
    if (value === null) {
      drawing = false;
      return;
    }
    const px = (index * stepX).toFixed(1);
    const py = (height - 2 - (Math.min(value, 100) / 100) * (height - 4)).toFixed(1);
    path += `${drawing ? 'L' : 'M'}${px},${py}`;
    drawing = true;
  });
  return (
    <div className="sparkline-wrap">
      <span className="sparkline-label">CPU last hour</span>
      <svg
        className="sparkline"
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="CPU usage over the last hour"
      >
        <path
          d={path}
          fill="none"
          stroke="var(--chart-cpu)"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}
