import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { LogSkeleton, TableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage } from '../format';
import type { NginxOverview, NginxSite } from '../types';

export function Nginx({ serverId }: { serverId: string }) {
  const [overview, setOverview] = useState<NginxOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'test' | 'reload' | string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [testOutput, setTestOutput] = useState<string | null>(null);
  const [confirmReload, setConfirmReload] = useState(false);
  const [configSite, setConfigSite] = useState<NginxSite | null>(null);
  const [configText, setConfigText] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.nginx(serverId);
      setOverview(result);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleTest() {
    setBusy('test');
    setNotice(null);
    setTestOutput(null);
    try {
      const result = await api.nginxTest(serverId);
      setTestOutput(result.output || (result.ok ? 'Configuration test passed.' : 'Configuration test failed.'));
      setNotice({
        ok: result.ok,
        text: result.ok ? 'Nginx configuration test passed.' : 'Nginx configuration test failed.',
      });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  async function handleReload() {
    setBusy('reload');
    setNotice(null);
    try {
      await api.nginxReload(serverId);
      setNotice({ ok: true, text: 'Nginx reloaded.' });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(null);
      setConfirmReload(false);
    }
  }

  async function handleView(site: NginxSite) {
    setConfigSite(site);
    setConfigText(null);
    setConfigError(null);
    setBusy(`view:${site.path}`);
    try {
      const result = await api.nginxSite(serverId, site.path);
      setConfigText(result.text);
    } catch (err) {
      setConfigError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  if (overview === null && !loadError) return <TableSkeleton label="Loading Nginx…" columns={[75, 85, 55, 80, 70]} rows={5} toolbarActions={3} />;
  if (loadError && overview === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }
  if (!overview) return null;

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">
          {overview.available
            ? `${overview.sites.length} site files${overview.version ? ` · ${overview.version}` : ''}`
            : 'Nginx unavailable'}
        </p>
        <div className="toolbar-actions">
          {overview.available ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => void handleTest()}
              >
                {busy === 'test' ? 'Testing…' : 'Test config'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => setConfirmReload(true)}
              >
                {busy === 'reload' ? 'Reloading…' : 'Reload'}
              </button>
            </>
          ) : null}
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
      {testOutput ? <pre className="log-output output-block">{testOutput}</pre> : null}

      {!overview.available ? (
        <EmptyState title="Nginx is not available">
          <p>{overview.reason ?? 'Nginx could not be inspected on this server.'}</p>
        </EmptyState>
      ) : overview.sites.length === 0 ? (
        <EmptyState title="No Nginx site files">
          <p>No files were found in sites-enabled or conf.d.</p>
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Site file</th>
                <th>Server names</th>
                <th>Listen</th>
                <th>Root</th>
                <th className="table-actions-head">Actions</th>
              </tr>
            </thead>
            <tbody>
              {overview.sites.map((site) => (
                <tr key={site.path}>
                  <td className="cell-title">
                    <span className="mono">{site.name}</span>
                    <span className="cell-sub mono">{site.path}</span>
                    {site.error ? <span className="cell-sub">{site.error}</span> : null}
                  </td>
                  <td className="mono command-cell" data-label="Server names">
                    {site.serverNames.length ? site.serverNames.join(', ') : '—'}
                  </td>
                  <td className="mono command-cell" data-label="Listen">
                    {site.listen.length ? site.listen.join(', ') : '—'}
                  </td>
                  <td className="mono command-cell" data-label="Root">
                    {site.root ?? '—'}
                  </td>
                  <td className="cell-actions">
                    <div className="row-actions">
                      <KebabMenu
                        label={`Actions for site ${site.name}`}
                        items={[
                          {
                            label: busy === `view:${site.path}` ? 'Loading…' : 'View config',
                            disabled: busy !== null,
                            onSelect: () => void handleView(site),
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

      {configSite ? (
        <section className="output-panel" aria-label={`Config for ${configSite.name}`}>
          <div className="output-panel-head">
            <h3 className="mono">{configSite.path}</h3>
            <button
              type="button"
              className="btn btn-small"
              onClick={() => {
                setConfigSite(null);
                setConfigText(null);
                setConfigError(null);
              }}
            >
              Close
            </button>
          </div>
          {configError ? (
            <p className="notice notice-error" role="alert">{configError}</p>
          ) : configText === null ? (
            <LogSkeleton label="Loading site config…" />
          ) : configText.trim() === '' ? (
            <EmptyState title="Config file is empty" />
          ) : (
            <pre className="log-output">{configText}</pre>
          )}
        </section>
      ) : null}

      {confirmReload ? (
        <ConfirmDialog
          title="Reload Nginx?"
          body="Nginx will reload its configuration on the server. Test the config first if you changed it by hand."
          confirmLabel="Reload Nginx"
          busy={busy === 'reload'}
          onConfirm={() => void handleReload()}
          onCancel={() => setConfirmReload(false)}
        />
      ) : null}
    </div>
  );
}
