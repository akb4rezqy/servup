import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { TableSkeleton } from '../components/skeleton';
import { EmptyState, ErrorState } from '../components/ui';
import { errorMessage, formatDateTime } from '../format';
import type { AuditEntry } from '../types';

export function Audit() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.audit();
      setEntries(result.entries);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (entries === null && !loadError) return <TableSkeleton label="Loading audit log…" columns={[65, 70, 92]} rows={8} />;
  if (loadError && entries === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }

  return (
    <section>
      <div className="toolbar">
        <p className="toolbar-summary">
          {entries?.length ?? 0} entries, newest first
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
      {entries !== null && entries.length === 0 ? (
        <EmptyState title="No audit entries yet">
          <p>Logins, server changes, and service actions will be recorded here.</p>
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Action</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {entries?.map((entry) => (
                <tr key={entry.id}>
                  <td className="audit-time" data-label="Time">
                    {formatDateTime(entry.at)}
                  </td>
                  <td className="mono cell-title">{entry.action}</td>
                  <td className="cell-desc">{entry.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
