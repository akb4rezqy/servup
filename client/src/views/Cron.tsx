import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { FormTableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage } from '../format';
import type { CronEntry } from '../types';

export function Cron({ serverId }: { serverId: string }) {
  const [entries, setEntries] = useState<CronEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [schedule, setSchedule] = useState('');
  const [command, setCommand] = useState('');
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<CronEntry | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api.cron(serverId);
      setEntries(result.entries);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleAdd(event: FormEvent) {
    event.preventDefault();
    if (!schedule.trim() || !command.trim()) {
      setNotice({ ok: false, text: 'Enter both a schedule and a command.' });
      return;
    }
    setAdding(true);
    setNotice(null);
    try {
      const result = await api.addCron(serverId, schedule.trim(), command.trim());
      setEntries(result.entries);
      setSchedule('');
      setCommand('');
      setNotice({ ok: true, text: 'Cron job added to the user crontab.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setAdding(false);
    }
  }

  async function handleDelete() {
    if (!confirmDelete) return;
    setConfirmBusy(true);
    setBusyId(confirmDelete.id);
    setNotice(null);
    try {
      const result = await api.deleteCron(serverId, confirmDelete.id);
      setEntries(result.entries);
      setNotice({ ok: true, text: 'Cron job deleted from the user crontab.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setConfirmBusy(false);
      setBusyId(null);
      setConfirmDelete(null);
    }
  }

  if (entries === null && !loadError) return <FormTableSkeleton label="Loading cron jobs…" />;
  if (loadError && entries === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }

  const userCount = entries?.filter((entry) => entry.editable).length ?? 0;
  const systemCount = (entries?.length ?? 0) - userCount;

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">
          {userCount} user jobs · {systemCount} system jobs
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

      <section className="settings-panel" aria-labelledby="cron-add-title">
        <h2 id="cron-add-title" className="section-title">Add user cron job</h2>
        <form className="cron-form" onSubmit={handleAdd} noValidate>
          <label className="field">
            <span>Schedule</span>
            <input
              value={schedule}
              onChange={(event) => setSchedule(event.target.value)}
              placeholder="*/5 * * * *"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="field-hint">Five cron fields, or an alias such as @daily.</span>
          </label>
          <label className="field field-grow">
            <span>Command</span>
            <input
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="/usr/local/bin/backup.sh"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={adding}>
            {adding ? 'Adding…' : 'Add job'}
          </button>
        </form>
      </section>

      <h2 className="section-title">Scheduled jobs</h2>
      {entries !== null && entries.length === 0 ? (
        <EmptyState title="No cron jobs">
          <p>No entries were found in the user or system crontabs.</p>
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Schedule</th>
                <th>User</th>
                <th>Command</th>
                <th>Source</th>
                <th className="table-actions-head">Actions</th>
              </tr>
            </thead>
            <tbody>
              {entries?.map((entry) => (
                <tr key={entry.id}>
                  <td className="mono" data-label="Schedule">
                    {entry.schedule}
                  </td>
                  <td data-label="User">{entry.user ?? 'SSH user'}</td>
                  <td className="mono command-cell cell-title">{entry.command}</td>
                  <td className="mono command-cell" data-label="Source">
                    {entry.source}
                  </td>
                  <td className="cell-actions">
                    <div className="row-actions">
                      {entry.editable ? (
                        <KebabMenu
                          label={`Actions for cron job ${entry.command}`}
                          items={[
                            {
                              label: busyId === entry.id ? 'Deleting…' : 'Delete',
                              danger: true,
                              disabled: busyId !== null,
                              onSelect: () => setConfirmDelete(entry),
                            },
                          ]}
                        />
                      ) : (
                        <span className="cell-sub">Read-only</span>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {confirmDelete ? (
        <ConfirmDialog
          title="Delete this cron job?"
          body={`${confirmDelete.schedule}  ${confirmDelete.command}`}
          confirmLabel="Delete job"
          busy={confirmBusy}
          onConfirm={() => void handleDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      ) : null}
    </div>
  );
}
