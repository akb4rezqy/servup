import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { KebabMenu } from '../components/menu';
import { FormTableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage, formatDateTime, formatUptime } from '../format';
import type { Site, SiteList } from '../types';

const REFRESH_MS = 30_000;
// A new site is checked right away; look sooner until the result is in.
const PENDING_REFRESH_MS = 2_000;

const STATUS: Record<Site['status'], { label: string; badge: string }> = {
  up: { label: 'Up', badge: 'badge badge-online' },
  down: { label: 'Down', badge: 'badge badge-offline' },
  pending: { label: 'Checking', badge: 'badge' },
  paused: { label: 'Paused', badge: 'badge' },
};

function formatShare(value: number | null): string {
  if (value === null) return '—';
  // Never round a real outage up to 100%.
  return `${value === 100 ? 100 : Math.min(99.99, value).toFixed(2)}%`;
}

function duration(from: string, to: string | null): string {
  const end = to ? Date.parse(to) : Date.now();
  return formatUptime(Math.max(60, (end - Date.parse(from)) / 1000));
}

export function Uptime() {
  const [data, setData] = useState<SiteList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [editing, setEditing] = useState<Site | null>(null);
  const [removing, setRemoving] = useState<Site | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.sites());
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, []);

  const pending = data?.sites.some((site) => site.status === 'pending') ?? false;
  useEffect(() => {
    void load();
    const timer = window.setInterval(
      () => void load(),
      pending ? PENDING_REFRESH_MS : REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  }, [load, pending]);

  async function run(key: string, action: () => Promise<SiteList>, done?: string) {
    setBusy(key);
    setNotice(null);
    try {
      setData(await action());
      if (done) setNotice({ ok: true, text: done });
      return true;
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      return false;
    } finally {
      setBusy(null);
    }
  }

  function closeForm() {
    setEditing(null);
    setName('');
    setUrl('');
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!url.trim()) {
      setNotice({ ok: false, text: 'Enter the address of the website.' });
      return;
    }
    const saved = await run('form', () =>
      editing ? api.updateSite(editing.id, { name, url }) : api.addSite(name, url),
    );
    if (saved) closeForm();
  }

  if (data === null) {
    return loadError ? (
      <ErrorState message={loadError} onRetry={() => void load()} />
    ) : (
      <FormTableSkeleton label="Loading websites…" />
    );
  }

  const down = data.sites.filter((site) => site.status === 'down').length;

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">
          {data.sites.length === 0
            ? 'Checked every minute from the Servup machine'
            : `${data.sites.length} ${data.sites.length === 1 ? 'website' : 'websites'} · ${
                down === 0 ? 'none down' : `${down} down`
              }`}
        </p>
      </div>

      {!data.telegram ? (
        <p className="notice">
          Telegram alerts are not set up, so nothing is sent when a site goes down. Add a bot
          under Settings, Alerts.
        </p>
      ) : null}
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

      {data.sites.length === 0 ? (
        <EmptyState title="No websites yet">
          <p>Add one below to see whether it is up and when its SSL certificate expires.</p>
        </EmptyState>
      ) : (
        <ul className="site-list">
          {data.sites.map((site) => (
            <SiteCard
              key={site.id}
              site={site}
              busy={busy !== null}
              checking={busy === site.id}
              onCheck={() => void run(site.id, () => api.checkSite(site.id))}
              onPause={() =>
                void run(site.id, () =>
                  api.updateSite(site.id, { paused: site.status !== 'paused' }),
                )
              }
              onEdit={() => {
                setNotice(null);
                setEditing(site);
                setName(site.name);
                setUrl(site.url);
              }}
              onRemove={() => setRemoving(site)}
            />
          ))}
        </ul>
      )}

      <section className="settings-panel" aria-labelledby="site-form-title">
        <h2 id="site-form-title" className="section-title">
          {editing ? `Edit ${editing.name}` : 'Add website'}
        </h2>
        <form key={editing?.id ?? 'new'} className="site-form" onSubmit={handleSubmit} noValidate>
          <label className="field">
            <span>Address</span>
            <input
              value={url}
              autoFocus={editing !== null}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com"
              inputMode="url"
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>Name (optional)</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={80}
              autoComplete="off"
            />
          </label>
          <div className="site-form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy !== null}>
              {busy === 'form' ? 'Saving…' : editing ? 'Save changes' : 'Add website'}
            </button>
            {editing ? (
              <button type="button" className="btn btn-ghost" onClick={closeForm}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>
        <p className="settings-hint">
          Checks run from this machine, so they cannot report that this machine itself is
          off.{editing ? ' Changing the address clears the recorded history.' : ''}
        </p>
      </section>

      {removing ? (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          body="Checks stop and the recorded uptime is deleted. The website itself is not touched."
          confirmLabel="Remove"
          busy={busy === removing.id}
          onConfirm={() => {
            const site = removing;
            if (editing?.id === site.id) closeForm();
            void run(site.id, () => api.deleteSite(site.id), `${site.name} removed.`).then(() =>
              setRemoving(null),
            );
          }}
          onCancel={() => setRemoving(null)}
        />
      ) : null}
    </div>
  );
}

interface SiteCardProps {
  site: Site;
  busy: boolean;
  checking: boolean;
  onCheck: () => void;
  onPause: () => void;
  onEdit: () => void;
  onRemove: () => void;
}

function SiteCard({ site, busy, checking, onCheck, onPause, onEdit, onRemove }: SiteCardProps) {
  const status = STATUS[site.status];
  const certDays = site.certExpiresAt
    ? Math.ceil((Date.parse(site.certExpiresAt) - Date.now()) / 86_400_000)
    : null;
  return (
    <li className="settings-panel site-card">
      <div className="site-head">
        <div className="site-title">
          <strong>{site.name}</strong>
          <a href={site.url} target="_blank" rel="noreferrer">
            {site.url}
          </a>
        </div>
        <span className={status.badge}>
          {site.status === 'up' || site.status === 'down' ? (
            <span className="badge-dot" aria-hidden="true" />
          ) : null}
          {checking ? 'Checking' : status.label}
        </span>
        <KebabMenu
          label={`Actions for ${site.name}`}
          items={[
            { label: 'Check now', disabled: busy || site.status === 'paused', onSelect: onCheck },
            { label: 'Edit', disabled: busy, onSelect: onEdit },
            {
              label: site.status === 'paused' ? 'Resume' : 'Pause',
              disabled: busy,
              onSelect: onPause,
            },
            { label: 'Remove', danger: true, disabled: busy, onSelect: onRemove },
          ]}
        />
      </div>

      {site.status === 'down' && site.last?.error ? (
        <p className="site-problem">
          {site.last.error}
          {site.incidents[0] ? ` · down for ${duration(site.incidents[0].from, null)}` : ''}
        </p>
      ) : null}

      <div className="site-hours" role="img" aria-label={`Last 24 hours: ${formatShare(site.uptime.day)} up`}>
        {site.hours.map((hour) => {
          const state =
            hour.ok + hour.fail === 0 ? '' : hour.fail === 0 ? ' site-hour-up' : hour.ok === 0 ? ' site-hour-down' : ' site-hour-mixed';
          const detail =
            hour.ok + hour.fail === 0
              ? 'not checked'
              : `${hour.fail} of ${hour.ok + hour.fail} checks failed${
                  hour.averageMs === null ? '' : `, ${hour.averageMs} ms`
                }`;
          return (
            <span
              key={hour.at}
              className={`site-hour${state}`}
              title={`${formatDateTime(hour.at)}: ${detail}`}
            />
          );
        })}
      </div>

      <dl className="site-stats">
        <div>
          <dt>24 hours</dt>
          <dd>{formatShare(site.uptime.day)}</dd>
        </div>
        <div>
          <dt>7 days</dt>
          <dd>{formatShare(site.uptime.week)}</dd>
        </div>
        <div>
          <dt>30 days</dt>
          <dd>{formatShare(site.uptime.month)}</dd>
        </div>
        <div>
          <dt>Response</dt>
          <dd>{site.last?.ok ? `${site.last.ms} ms` : '—'}</dd>
        </div>
        <div>
          <dt>SSL</dt>
          <dd className={site.certWarning ? 'site-warn' : undefined}>
            {certDays === null ? '—' : certDays > 0 ? `${certDays} days left` : 'Expired'}
          </dd>
        </div>
      </dl>

      {site.incidents.length > 0 ? (
        <details className="site-incidents">
          <summary>Recent outages</summary>
          <ul>
            {site.incidents.map((incident) => (
              <li key={incident.from}>
                {formatDateTime(incident.from)} · {duration(incident.from, incident.to)}
                {incident.to ? '' : ' so far'} · {incident.error}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </li>
  );
}
