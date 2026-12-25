import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { TableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage } from '../format';
import type { ScreenSession, SystemdUnit } from '../types';

type SystemdAction = 'start' | 'stop' | 'restart';

interface PendingConfirm {
  title: string;
  body: string;
  confirmLabel: string;
  run: () => Promise<void>;
}

function unitStateClass(unit: SystemdUnit): string {
  if (unit.active === 'active') return 'state-badge state-badge-ok';
  if (unit.active === 'failed') return 'state-badge state-badge-bad';
  if (unit.active === 'activating' || unit.active === 'deactivating') {
    return 'state-badge state-badge-warn';
  }
  return 'state-badge';
}

export function Services({ serverId }: { serverId: string }) {
  const [systemd, setSystemd] = useState<SystemdUnit[] | null>(null);
  const [screen, setScreen] = useState<ScreenSession[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.services(serverId);
      setSystemd(result.systemd);
      setScreen(result.screen);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleUnits = useMemo(() => {
    if (!systemd) return [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return systemd;
    return systemd.filter(
      (unit) =>
        unit.unit.toLowerCase().includes(needle) ||
        unit.description.toLowerCase().includes(needle) ||
        unit.active.toLowerCase().includes(needle),
    );
  }, [systemd, filter]);

  async function runAction(key: string, label: string, run: () => Promise<unknown>) {
    setBusyKey(key);
    setNotice(null);
    try {
      await run();
      setNotice({ ok: true, text: label });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusyKey(null);
    }
  }

  function handleSystemdAction(unit: SystemdUnit, action: SystemdAction) {
    const run = () =>
      runAction(`${unit.unit}:${action}`, `${action} sent to ${unit.unit}.`, () =>
        api.systemdAction(serverId, unit.unit, action),
      );
    if (action === 'stop') {
      setConfirm({
        title: `Stop ${unit.unit}?`,
        body: 'The service will be stopped on the server. Anything depending on it will go down with it.',
        confirmLabel: 'Stop service',
        run,
      });
    } else {
      void run();
    }
  }

  function handleKillScreen(session: ScreenSession) {
    setConfirm({
      title: `Kill screen session ${session.session}?`,
      body: 'The session and every process running inside it will be terminated.',
      confirmLabel: 'Kill session',
      run: () =>
        runAction(`screen:${session.session}`, `Screen session ${session.session} killed.`, () =>
          api.killScreen(serverId, session.session),
        ),
    });
  }

  async function handleConfirm() {
    if (!confirm) return;
    setConfirmBusy(true);
    try {
      await confirm.run();
    } finally {
      setConfirmBusy(false);
      setConfirm(null);
    }
  }

  if (systemd === null && !loadError) return (
      <TableSkeleton
        label="Loading services…"
        columns={[85, 45, 92, 70]}
        rows={7}
        sectionTitle
        secondTableRows={3}
      />
    );
  if (loadError && systemd === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }

  return (
    <div>
      <div className="toolbar">
        <label className="search-field">
          <span className="sr-only">Filter systemd units</span>
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter units by name, description, or state"
            autoComplete="off"
          />
        </label>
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

      <h2 className="section-title">systemd units</h2>
      {visibleUnits.length === 0 ? (
        <EmptyState title={filter ? 'No units match the filter' : 'No systemd units reported'}>
          {filter ? <p>Clear the filter to see every unit.</p> : null}
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Unit</th>
                <th>State</th>
                <th>Description</th>
                <th className="table-actions-head">Actions</th>
              </tr>
            </thead>
            <tbody>
              {visibleUnits.map((unit) => (
                <tr key={unit.unit}>
                  <td className="mono cell-title">{unit.unit}</td>
                  <td className="cell-state">
                    <span className={unitStateClass(unit)}>
                      <span className="badge-dot" aria-hidden="true" />
                      {unit.active}
                      {unit.sub ? ` (${unit.sub})` : ''}
                    </span>
                    <span className="cell-sub">{unit.load}</span>
                  </td>
                  <td className="cell-desc">{unit.description || '—'}</td>
                  <td className="cell-actions">
                    <div className="row-actions">
                      <KebabMenu
                        label={`Actions for ${unit.unit}`}
                        items={(['start', 'restart', 'stop'] as SystemdAction[]).map(
                          (action) => ({
                            label:
                              busyKey === `${unit.unit}:${action}`
                                ? 'Working…'
                                : action[0].toUpperCase() + action.slice(1),
                            danger: action === 'stop',
                            disabled: busyKey !== null,
                            onSelect: () => handleSystemdAction(unit, action),
                          }),
                        )}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="section-title">Screen sessions</h2>
      {screen.length === 0 ? (
        <EmptyState title="No screen sessions">
          <p>No GNU screen sessions are running on this server.</p>
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>PID</th>
                <th>Name</th>
                <th>Session</th>
                <th>State</th>
                <th className="table-actions-head">Actions</th>
              </tr>
            </thead>
            <tbody>
              {screen.map((session) => (
                <tr key={session.session}>
                  <td className="mono" data-label="PID">
                    {session.pid}
                  </td>
                  <td className="cell-title">{session.name}</td>
                  <td className="mono" data-label="Session">
                    {session.session}
                  </td>
                  <td data-label="State">{session.state}</td>
                  <td className="cell-actions">
                    <div className="row-actions">
                      <KebabMenu
                        label={`Actions for screen session ${session.session}`}
                        items={[
                          {
                            label:
                              busyKey === `screen:${session.session}` ? 'Working…' : 'Kill',
                            danger: true,
                            disabled: busyKey !== null,
                            onSelect: () => handleKillScreen(session),
                          },
                        ]}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirm ? (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          busy={confirmBusy}
          onConfirm={() => void handleConfirm()}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
