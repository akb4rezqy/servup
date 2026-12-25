import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { FormPageChromeContext } from '../components/formpage';
import { RefreshIcon } from '../components/icons';
import { Terminal } from '../components/Terminal';
import { OverviewSkeleton, TableSkeleton } from '../components/skeleton';
import { EmptyState, ErrorState, Meter, StatusBadge } from '../components/ui';
import {
  errorMessage,
  formatBytes,
  formatDateTime,
  formatPercent,
  formatUptime,
  percentOf,
} from '../format';
import type { ServerTab } from '../serverTabs';
import type { FleetEntry, PortInfo, ProcessInfo } from '../types';
import { Apps } from './Apps';
import { Cron } from './Cron';
import { Databases } from './Databases';
import { Disk } from './Disk';
import { Docker } from './Docker';
import { Files } from './Files';
import { Logs } from './Logs';
import { Monitoring } from './Monitoring';
import { Nginx } from './Nginx';
import { Services } from './Services';

interface ServerDetailProps {
  serverId: string;
  theme: 'dark' | 'light';
  tab: ServerTab;
  // Lets the sidebar show which server is open.
  onServerName: (name: string) => void;
}

export function ServerDetail({ serverId, theme, tab, onServerName }: ServerDetailProps) {
  const [entry, setEntry] = useState<FleetEntry | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // A form page inside a tab replaces the whole detail content, chrome
  // included; the tab view reports it through FormPageChromeContext.
  const [formPageOpen, setFormPageOpen] = useState(false);

  const loadOverview = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await api.overview(serverId);
      setEntry(result);
      onServerName(result.server.name);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  }, [serverId, onServerName]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  return (
    <section>
      {formPageOpen ? null : entry ? (
        <div className="detail-header">
          <div className="detail-title">
            <h2>{entry.server.name}</h2>
            <StatusBadge status={entry.status} />
          </div>
          <p className="server-host">
            {entry.server.username}@{entry.server.host}:{entry.server.port}
          </p>
        </div>
      ) : loadError ? (
        <ErrorState message={loadError} onRetry={() => void loadOverview()} />
      ) : (
        <OverviewSkeleton />
      )}

      {entry ? (
        <>
          {/* Keyed by tab so the enter animation runs on tab switch only,
              never on data refresh inside a tab. */}
          <FormPageChromeContext.Provider value={setFormPageOpen}>
          <div key={tab} className="view-enter">
            {tab === 'Overview' ? (
              <Overview
                entry={entry}
                refreshing={refreshing}
                refreshError={loadError}
                onRefresh={() => void loadOverview()}
              />
            ) : null}
            {tab === 'Monitoring' ? <Monitoring serverId={serverId} /> : null}
            {tab === 'Terminal' ? <Terminal serverId={serverId} theme={theme} /> : null}
            {tab === 'Services' ? <Services serverId={serverId} /> : null}
            {tab === 'Apps' ? <Apps serverId={serverId} /> : null}
            {tab === 'Docker' ? <Docker serverId={serverId} /> : null}
            {tab === 'Cron' ? <Cron serverId={serverId} /> : null}
            {tab === 'Disk' ? <Disk serverId={serverId} /> : null}
            {tab === 'Nginx' ? <Nginx serverId={serverId} /> : null}
            {tab === 'Files' ? <Files serverId={serverId} /> : null}
            {tab === 'Databases' ? <Databases serverId={serverId} /> : null}
            {tab === 'Processes' ? <Processes serverId={serverId} /> : null}
            {tab === 'Ports' ? <Ports serverId={serverId} /> : null}
            {tab === 'Logs' ? <Logs serverId={serverId} /> : null}
          </div>
          </FormPageChromeContext.Provider>
        </>
      ) : null}
    </section>
  );
}

function Overview({
  entry,
  refreshing,
  refreshError,
  onRefresh,
}: {
  entry: FleetEntry;
  refreshing: boolean;
  refreshError: string | null;
  onRefresh: () => void;
}) {
  const { server, metrics } = entry;
  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">Checked {formatDateTime(entry.checkedAt)}</p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={onRefresh} disabled={refreshing}>
            <RefreshIcon />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {refreshError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {refreshError}
        </p>
      ) : null}

      {metrics ? (
        <>
          <div className="overview-meters">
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
          <dl className="detail-list">
            <div>
              <dt>Hostname</dt>
              <dd className="mono">{metrics.hostname}</dd>
            </div>
            <div>
              <dt>Operating system</dt>
              <dd>{metrics.os}</dd>
            </div>
            <div>
              <dt>Kernel</dt>
              <dd className="mono">{metrics.kernel}</dd>
            </div>
            <div>
              <dt>Uptime</dt>
              <dd>{formatUptime(metrics.uptimeSeconds)}</dd>
            </div>
            <div>
              <dt>Load average</dt>
              <dd className="mono">
                {metrics.load.map((value) => value.toFixed(2)).join(' / ')} (1 / 5 / 15 min)
              </dd>
            </div>
            <div>
              <dt>CPU cores</dt>
              <dd>{metrics.cpuCount}</dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>
                {formatBytes(metrics.memoryUsedBytes)} used of {formatBytes(metrics.memoryTotalBytes)} (
                {formatPercent(percentOf(metrics.memoryUsedBytes, metrics.memoryTotalBytes))})
              </dd>
            </div>
            <div>
              <dt>Disk</dt>
              <dd>
                {formatBytes(metrics.diskUsedBytes)} used of {formatBytes(metrics.diskTotalBytes)} (
                {formatPercent(percentOf(metrics.diskUsedBytes, metrics.diskTotalBytes))})
              </dd>
            </div>
          </dl>
        </>
      ) : (
        <EmptyState title="Server unreachable">
          <p>{entry.error ?? 'The server did not return metrics.'}</p>
        </EmptyState>
      )}

      <h3 className="section-title">Connection</h3>
      <dl className="detail-list">
        <div>
          <dt>SSH endpoint</dt>
          <dd className="mono">
            {server.username}@{server.host}:{server.port}
          </dd>
        </div>
        <div>
          <dt>Authentication</dt>
          <dd>{server.authType === 'key' ? 'SSH key' : 'Password'}</dd>
        </div>
        <div>
          <dt>Host key fingerprint</dt>
          <dd className="mono fingerprint">{server.hostFingerprint ?? 'Not recorded yet'}</dd>
        </div>
        <div>
          <dt>Added</dt>
          <dd>{formatDateTime(server.createdAt)}</dd>
        </div>
        <div>
          <dt>Last updated</dt>
          <dd>{formatDateTime(server.updatedAt)}</dd>
        </div>
      </dl>
    </div>
  );
}

function Processes({ serverId }: { serverId: string }) {
  const [processes, setProcesses] = useState<ProcessInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.processes(serverId);
      setProcesses(result.processes);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (processes === null && !loadError) return <TableSkeleton label="Loading processes…" columns={[40, 60, 50, 60, 92]} rows={8} />;
  if (loadError && processes === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">
          {processes?.length ?? 0} processes, highest CPU first
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            <RefreshIcon />
            Refresh
          </button>
        </div>
      </div>
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}
      {processes !== null && processes.length === 0 ? (
        <EmptyState title="No processes reported" />
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>PID</th>
                <th>User</th>
                <th className="num">CPU</th>
                <th className="num">Memory</th>
                <th>Command</th>
              </tr>
            </thead>
            <tbody>
              {processes?.map((process) => (
                <tr key={process.pid}>
                  <td className="mono" data-label="PID">
                    {process.pid}
                  </td>
                  <td data-label="User">{process.user}</td>
                  <td className="num" data-label="CPU">
                    {formatPercent(process.cpuPercent)}
                  </td>
                  <td className="num" data-label="Memory">
                    {formatPercent(process.memoryPercent)}
                  </td>
                  <td className="mono command-cell cell-title">{process.command}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Ports({ serverId }: { serverId: string }) {
  const [ports, setPorts] = useState<PortInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.ports(serverId);
      setPorts(result.ports);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (ports === null && !loadError) return <TableSkeleton label="Loading listening ports…" columns={[55, 82, 45, 55, 75]} rows={6} />;
  if (loadError && ports === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">{ports?.length ?? 0} listening sockets</p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            <RefreshIcon />
            Refresh
          </button>
        </div>
      </div>
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Refresh failed: {loadError}
        </p>
      ) : null}
      {ports !== null && ports.length === 0 ? (
        <EmptyState title="No listening ports reported" />
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Protocol</th>
                <th>Address</th>
                <th className="num">Port</th>
                <th>State</th>
                <th>Process</th>
              </tr>
            </thead>
            <tbody>
              {ports?.map((port, index) => (
                <tr key={`${port.protocol}-${port.address}-${port.port}-${index}`}>
                  <td className="mono" data-label="Protocol">
                    {port.protocol}
                  </td>
                  <td className="mono cell-title">{port.address}</td>
                  <td className="num mono" data-label="Port">
                    {port.port}
                  </td>
                  <td data-label="State">{port.state}</td>
                  <td className="mono" data-label="Process">
                    {port.process || '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
