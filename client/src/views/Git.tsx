import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, api } from '../api';
import { FormPage, useDirtySnapshot, useFormPageGuard } from '../components/formpage';
import { ArrowLeftIcon, PlusIcon, RefreshIcon } from '../components/icons';
import { KebabMenu } from '../components/menu';
import { GitDetailSkeleton, GitListSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage, formatDateTime } from '../format';
import type {
  GitActionInput,
  GitDiff,
  GitFileStatus,
  GitRepo,
  GitRepoDetail,
  GitScanResult,
} from '../types';

type Notice = { ok: boolean; text: string } | null;

interface PendingConfirm {
  title: string;
  body: string;
  confirmLabel: string;
  run: () => Promise<void>;
}

function statusBadge(repo: GitRepo) {
  if (repo.error || !repo.status) {
    return <span className="state-badge state-badge-bad">Error</span>;
  }
  if (repo.status.conflictedCount > 0) {
    return <span className="state-badge state-badge-bad">Conflicts</span>;
  }
  if (repo.status.clean) {
    return <span className="state-badge state-badge-ok">Clean</span>;
  }
  return <span className="state-badge state-badge-warn">Dirty</span>;
}

function branchLabel(repo: GitRepo): string {
  if (!repo.status) return 'Unknown branch';
  if (repo.status.detached) {
    return `Detached at ${repo.status.head?.shortHash ?? 'HEAD'}`;
  }
  return repo.status.branch ?? 'No branch yet';
}

function aheadBehind(repo: GitRepo): string | null {
  if (!repo.status || repo.status.ahead === null || repo.status.behind === null) {
    return null;
  }
  const parts: string[] = [];
  if (repo.status.ahead > 0) parts.push(`${repo.status.ahead} ahead`);
  if (repo.status.behind > 0) parts.push(`${repo.status.behind} behind`);
  return parts.length > 0 ? parts.join(' · ') : 'Up to date with upstream';
}

function countsLine(repo: GitRepo): string | null {
  if (!repo.status || repo.status.clean) return null;
  const parts: string[] = [];
  if (repo.status.changedCount > 0) parts.push(`${repo.status.changedCount} changed`);
  if (repo.status.stagedCount > 0) parts.push(`${repo.status.stagedCount} staged`);
  if (repo.status.untrackedCount > 0) parts.push(`${repo.status.untrackedCount} untracked`);
  if (repo.status.conflictedCount > 0) {
    parts.push(`${repo.status.conflictedCount} conflicted`);
  }
  return parts.join(' · ');
}

export function Git({ serverId }: { serverId: string }) {
  const [repos, setRepos] = useState<GitRepo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [view, setView] = useState<
    | { kind: 'list' }
    | { kind: 'add' }
    | { kind: 'clone' }
    | { kind: 'detail'; repoId: string }
  >({ kind: 'list' });
  const [scanOpen, setScanOpen] = useState(false);
  const [scanPath, setScanPath] = useState('/root');
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<GitScanResult | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await api.gitRepos(serverId);
      setRepos(result.repos);
      setLoadError(null);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runListAction(repo: GitRepo, input: GitActionInput, label: string) {
    setBusyId(repo.id);
    setNotice(null);
    setOutput(null);
    try {
      const result = await api.gitAction(serverId, repo.id, input);
      setOutput(result.output || null);
      setNotice({ ok: true, text: `${label} finished for ${repo.name}.` });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  }

  async function handleScan(event: FormEvent) {
    event.preventDefault();
    if (!scanPath.trim()) {
      setNotice({ ok: false, text: 'Enter a folder to scan.' });
      return;
    }
    setScanning(true);
    setNotice(null);
    try {
      setScanResult(await api.scanGitRepos(serverId, scanPath.trim()));
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setScanning(false);
    }
  }

  async function addScanned(name: string, path: string) {
    setBusyId(path);
    setNotice(null);
    try {
      await api.createGitRepo(serverId, name, path);
      setNotice({ ok: true, text: `Repository ${name} added.` });
      setScanResult((current) =>
        current
          ? {
              ...current,
              repos: current.repos.map((repo) =>
                repo.path === path ? { ...repo, registered: true } : repo,
              ),
            }
          : current,
      );
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusyId(null);
    }
  }

  if (view.kind === 'add') {
    return (
      <AddRepoForm
        serverId={serverId}
        onClose={() => setView({ kind: 'list' })}
        onSaved={async (name) => {
          setView({ kind: 'list' });
          setNotice({ ok: true, text: `Repository ${name} added.` });
          await load();
        }}
      />
    );
  }
  if (view.kind === 'clone') {
    return (
      <CloneRepoForm
        serverId={serverId}
        onClose={() => setView({ kind: 'list' })}
        onSaved={async (name, cloneOutput) => {
          setView({ kind: 'list' });
          setNotice({ ok: true, text: `Repository ${name} cloned and added.` });
          setOutput(cloneOutput || null);
          await load();
        }}
      />
    );
  }
  if (view.kind === 'detail') {
    return (
      <RepoDetail
        serverId={serverId}
        repoId={view.repoId}
        onBack={() => {
          setView({ kind: 'list' });
          void load();
        }}
      />
    );
  }

  if (repos === null && !loadError) return <GitListSkeleton />;
  if (loadError && repos === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }

  return (
    <div>
      <div className="toolbar">
        <p className="toolbar-summary">
          {repos?.length ?? 0} {repos?.length === 1 ? 'repository' : 'repositories'}
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()}>
            <RefreshIcon />
            Refresh
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => setScanOpen((open) => !open)}
          >
            Scan folder
          </button>
          <button type="button" className="btn" onClick={() => setView({ kind: 'clone' })}>
            Clone
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setView({ kind: 'add' })}
          >
            <PlusIcon />
            Add repository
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
      {output ? (
        <div className="output-panel">
          <div className="output-panel-head">
            <h3>Git output</h3>
            <button type="button" className="btn btn-small" onClick={() => setOutput(null)}>
              Hide
            </button>
          </div>
          <pre className="log-output output-block">{output}</pre>
        </div>
      ) : null}

      {scanOpen ? (
        <section className="settings-panel" aria-labelledby="git-scan-title">
          <h2 id="git-scan-title" className="section-title">
            Scan a folder for repositories
          </h2>
          <form className="cron-form" onSubmit={handleScan} noValidate>
            <label className="field field-grow">
              <span>Folder on the server</span>
              <input
                value={scanPath}
                onChange={(event) => setScanPath(event.target.value)}
                placeholder="/root"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="field-hint">
                Repositories one level below this folder are listed for adding.
              </span>
            </label>
            <button type="submit" className="btn btn-primary" disabled={scanning}>
              {scanning ? 'Scanning…' : 'Scan'}
            </button>
          </form>
          {scanResult ? (
            scanResult.repos.length === 0 ? (
              <p className="settings-hint">
                No git repositories found directly under {scanResult.parentPath}.
              </p>
            ) : (
              <ul className="git-scan-list">
                {scanResult.repos.map((found) => (
                  <li key={found.path} className="git-scan-row">
                    <span className="git-scan-main">
                      <span className="db-connection-name">{found.name}</span>
                      <span className="cell-sub mono">{found.path}</span>
                    </span>
                    {found.registered ? (
                      <span className="cell-sub">Already added</span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={busyId !== null}
                        onClick={() => void addScanned(found.name, found.path)}
                      >
                        {busyId === found.path ? 'Adding…' : 'Add'}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </section>
      ) : null}

      {repos !== null && repos.length === 0 ? (
        <EmptyState title="No repositories registered">
          <p>
            Add a repository that already exists on this server, scan a folder for
            repositories, or clone a new one. Remote credentials stay on the server;
            Fleetdeck never stores them.
          </p>
        </EmptyState>
      ) : (
        <div className="app-list">
          {repos?.map((repo) => (
            <article key={repo.id} className="app-card">
              <div className="app-card-title">
                <h3>{repo.name}</h3>
                {statusBadge(repo)}
                <span className="git-card-spacer" />
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => setView({ kind: 'detail', repoId: repo.id })}
                >
                  Open
                </button>
                <KebabMenu
                  label={`Actions for repository ${repo.name}`}
                  disabled={busyId !== null}
                  items={[
                    {
                      label: busyId === repo.id ? 'Working…' : 'Fetch',
                      disabled: busyId !== null || Boolean(repo.error),
                      onSelect: () =>
                        void runListAction(repo, { action: 'fetch' }, 'Fetch'),
                    },
                    {
                      label: 'Pull (fast-forward only)',
                      disabled: busyId !== null || Boolean(repo.error),
                      onSelect: () => void runListAction(repo, { action: 'pull' }, 'Pull'),
                    },
                    {
                      label: 'Push',
                      disabled: busyId !== null || Boolean(repo.error),
                      onSelect: () => void runListAction(repo, { action: 'push' }, 'Push'),
                    },
                    {
                      label: 'Remove from list',
                      danger: true,
                      disabled: busyId !== null,
                      onSelect: () =>
                        setConfirm({
                          title: `Remove ${repo.name} from the list?`,
                          body: `The folder ${repo.path} stays on the server; only the registration is removed.`,
                          confirmLabel: 'Remove',
                          run: async () => {
                            await api.deleteGitRepo(serverId, repo.id);
                            setNotice({
                              ok: true,
                              text: `Repository ${repo.name} removed from the list.`,
                            });
                            await load();
                          },
                        }),
                    },
                  ]}
                />
              </div>
              <p className="app-card-meta mono">{repo.path}</p>
              {repo.error ? (
                <p className="server-error">{repo.error}</p>
              ) : repo.status ? (
                <>
                  <p className="app-card-meta">
                    {branchLabel(repo)}
                    {aheadBehind(repo) ? ` · ${aheadBehind(repo)}` : ''}
                    {countsLine(repo) ? ` · ${countsLine(repo)}` : ''}
                  </p>
                  {repo.status.head ? (
                    <p className="app-card-meta">
                      <span className="mono">{repo.status.head.shortHash}</span>{' '}
                      {repo.status.head.subject} · {formatDateTime(repo.status.head.at)}
                    </p>
                  ) : (
                    <p className="app-card-meta">No commits yet.</p>
                  )}
                  {repo.status.remoteUrl ? (
                    <p className="app-card-meta mono">{repo.status.remoteUrl}</p>
                  ) : null}
                </>
              ) : null}
            </article>
          ))}
        </div>
      )}

      {confirm ? (
        <ConfirmDialog
          title={confirm.title}
          body={confirm.body}
          confirmLabel={confirm.confirmLabel}
          busy={confirmBusy}
          onConfirm={() => {
            setConfirmBusy(true);
            confirm
              .run()
              .catch((err) => setNotice({ ok: false, text: errorMessage(err) }))
              .finally(() => {
                setConfirmBusy(false);
                setConfirm(null);
              });
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}

function AddRepoForm({
  serverId,
  onClose,
  onSaved,
}: {
  serverId: string;
  onClose: () => void;
  onSaved: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = useDirtySnapshot(JSON.stringify({ name, path }));
  const guard = useFormPageGuard({ dirty, busy: saving, onClose });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || !path.trim()) {
      setError('Enter both a name and the repository path.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await api.createGitRepo(serverId, name.trim(), path.trim());
      await onSaved(result.repo.name);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormPage title="Add repository" backLabel="Back to repositories" onBack={guard.requestClose}>
      <form onSubmit={handleSubmit} noValidate>
        <div className="form-page-card">
          <label className="field">
            <span>Name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="botauto"
              autoComplete="off"
            />
          </label>
          <label className="field">
            <span>Repository path on the server</span>
            <input
              value={path}
              onChange={(event) => setPath(event.target.value)}
              placeholder="/root/botauto"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="field-hint">
              Must be an existing git working tree. A subdirectory is accepted and
              stored as the repository root.
            </span>
          </label>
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
            {saving ? 'Checking…' : 'Add repository'}
          </button>
        </div>
      </form>
      {guard.discardDialog}
    </FormPage>
  );
}

function CloneRepoForm({
  serverId,
  onClose,
  onSaved,
}: {
  serverId: string;
  onClose: () => void;
  onSaved: (name: string, output: string) => Promise<void>;
}) {
  const [url, setUrl] = useState('');
  const [directory, setDirectory] = useState('');
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = useDirtySnapshot(JSON.stringify({ url, directory, name }));
  const guard = useFormPageGuard({ dirty, busy: saving, onClose });

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!url.trim() || !directory.trim()) {
      setError('Enter both the repository URL and the target directory.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await api.cloneGitRepo(
        serverId,
        url.trim(),
        directory.trim(),
        name.trim(),
      );
      await onSaved(result.repo.name, result.output);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormPage title="Clone repository" backLabel="Back to repositories" onBack={guard.requestClose}>
      <form onSubmit={handleSubmit} noValidate>
        <div className="form-page-card">
          <label className="field">
            <span>Repository URL</span>
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://github.com/you/app.git"
              autoComplete="off"
              spellCheck={false}
            />
            <span className="field-hint">
              Cloned on the server with its own git credentials; private repos need a
              deploy key or token already configured there. Fleetdeck does not store
              git credentials.
            </span>
          </label>
          <label className="field">
            <span>Directory on the server</span>
            <input
              value={directory}
              onChange={(event) => setDirectory(event.target.value)}
              placeholder="/root/app"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>Name (optional)</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Defaults to the directory name"
              autoComplete="off"
            />
          </label>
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
            {saving ? 'Cloning…' : 'Clone repository'}
          </button>
        </div>
      </form>
      {guard.discardDialog}
    </FormPage>
  );
}

const KIND_LABEL: Record<GitFileStatus['kind'], string> = {
  modified: 'Modified',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  untracked: 'Untracked',
  conflicted: 'Conflicted',
  typechange: 'Type change',
};

function kindBadgeClass(kind: GitFileStatus['kind']): string {
  if (kind === 'added') return 'state-badge state-badge-ok';
  if (kind === 'deleted' || kind === 'conflicted') return 'state-badge state-badge-bad';
  if (kind === 'untracked') return 'state-badge';
  return 'state-badge state-badge-warn';
}

function DiffView({ diff }: { diff: GitDiff }) {
  const sections: Array<{ title: string; text: string }> = [
    { title: 'Staged', text: diff.staged },
    { title: 'Unstaged', text: diff.worktree },
    { title: 'Untracked', text: diff.untracked },
  ].filter((section) => section.text.trim().length > 0);
  if (sections.length === 0) {
    return <p className="settings-hint">No diff for this file.</p>;
  }
  return (
    <div>
      {sections.map((section) => (
        <div key={section.title} className="git-diff-section">
          <h4 className="git-diff-title">{section.title}</h4>
          <pre className="git-diff" aria-label={`${section.title} diff for ${diff.path}`}>
            {section.text.split('\n').map((line, index) => {
              let className = 'git-diff-line';
              if (line.startsWith('+') && !line.startsWith('+++')) {
                className += ' git-diff-add';
              } else if (line.startsWith('-') && !line.startsWith('---')) {
                className += ' git-diff-del';
              } else if (line.startsWith('@@')) {
                className += ' git-diff-hunk';
              } else if (
                line.startsWith('diff ') ||
                line.startsWith('index ') ||
                line.startsWith('---') ||
                line.startsWith('+++') ||
                line.startsWith('Binary ')
              ) {
                className += ' git-diff-meta';
              }
              return (
                <span key={index} className={className}>
                  {line || ' '}
                </span>
              );
            })}
          </pre>
        </div>
      ))}
      {diff.truncated ? (
        <p className="settings-hint">
          Diff truncated at 200 KB. Open the terminal for the full diff.
        </p>
      ) : null}
    </div>
  );
}

function RepoDetail({
  serverId,
  repoId,
  onBack,
}: {
  serverId: string;
  repoId: string;
  onBack: () => void;
}) {
  const [repo, setRepo] = useState<GitRepo | null>(null);
  const [detail, setDetail] = useState<GitRepoDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [commitMessage, setCommitMessage] = useState('');
  const [diffPath, setDiffPath] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [newBranch, setNewBranch] = useState('');
  const [startPoint, setStartPoint] = useState('');
  const [stashMessage, setStashMessage] = useState('');
  const [resetTarget, setResetTarget] = useState('');

  const load = useCallback(async () => {
    try {
      const result = await api.gitRepoDetail(serverId, repoId);
      setRepo({ ...result.repo, status: result.detail.status, error: null });
      setDetail(result.detail);
      setLoadError(null);
      setSelected((current) => {
        const existing = new Set(result.detail.files.map((file) => file.path));
        return new Set([...current].filter((path) => existing.has(path)));
      });
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [serverId, repoId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAction(input: GitActionInput, label: string): Promise<boolean> {
    setBusy(true);
    setNotice(null);
    setOutput(null);
    try {
      const result = await api.gitAction(serverId, repoId, input);
      setOutput(result.output || null);
      setNotice({ ok: true, text: `${label} finished.` });
      setDiffPath(null);
      setDiff(null);
      await load();
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.needsConfirm) {
        setConfirm({
          title: `${label}?`,
          body: err.message,
          confirmLabel: label,
          run: async () => {
            await runAction({ ...input, confirm: true }, label);
          },
        });
        return false;
      }
      setNotice({ ok: false, text: errorMessage(err) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function confirmAction(
    title: string,
    body: string,
    confirmLabel: string,
    input: GitActionInput,
    label: string,
  ) {
    setConfirm({
      title,
      body,
      confirmLabel,
      run: async () => {
        await runAction({ ...input, confirm: true }, label);
      },
    });
  }

  async function showDiff(path: string) {
    if (diffPath === path) {
      setDiffPath(null);
      setDiff(null);
      return;
    }
    setDiffPath(path);
    setDiff(null);
    setDiffLoading(true);
    try {
      setDiff(await api.gitDiff(serverId, repoId, path));
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      setDiffPath(null);
    } finally {
      setDiffLoading(false);
    }
  }

  async function handleCommit(all: boolean) {
    if (!commitMessage.trim()) {
      setNotice({ ok: false, text: 'Enter a commit message first.' });
      return;
    }
    let files: string[] | undefined;
    if (!all) {
      files = [];
      for (const file of detail?.files ?? []) {
        if (selected.has(file.path)) {
          files.push(file.path);
          if (file.origPath) files.push(file.origPath);
        }
      }
      if (files.length === 0) {
        setNotice({ ok: false, text: 'Select at least one changed file, or commit all changes.' });
        return;
      }
    }
    const ok = await runAction(
      { action: 'commit', message: commitMessage.trim(), files },
      'Commit',
    );
    if (ok) {
      setCommitMessage('');
      setSelected(new Set());
    }
  }

  if (detail === null && !loadError) return <GitDetailSkeleton />;
  if (loadError && detail === null) {
    return (
      <div>
        <button type="button" className="btn btn-ghost back-button" onClick={onBack}>
          <ArrowLeftIcon />
          Back to repositories
        </button>
        <ErrorState message={loadError} onRetry={() => void load()} />
      </div>
    );
  }
  if (!repo || !detail) return null;

  const { status, files, branches, commits, stashes } = detail;
  const localBranches = branches.filter((branch) => !branch.remote);
  const remoteBranches = branches.filter((branch) => branch.remote);

  return (
    <div>
      <button type="button" className="btn btn-ghost back-button" onClick={onBack}>
        <ArrowLeftIcon />
        Back to repositories
      </button>

      <div className="detail-header">
        <div className="detail-title">
          <h2>{repo.name}</h2>
          {statusBadge(repo)}
        </div>
        <p className="server-host">{repo.path}</p>
        <p className="app-card-meta">
          {branchLabel(repo)}
          {aheadBehind(repo) ? ` · ${aheadBehind(repo)}` : ''}
          {countsLine(repo) ? ` · ${countsLine(repo)}` : ' · Working tree clean'}
        </p>
        {status.remoteUrl ? <p className="app-card-meta mono">{status.remoteUrl}</p> : null}
      </div>

      <div className="toolbar">
        <p className="toolbar-summary">
          {status.head
            ? `${status.head.shortHash} ${status.head.subject}`
            : 'No commits yet'}
        </p>
        <div className="toolbar-actions">
          <button type="button" className="btn" onClick={() => void load()} disabled={busy}>
            <RefreshIcon />
            Refresh
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void runAction({ action: 'fetch' }, 'Fetch')}
          >
            Fetch
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void runAction({ action: 'pull' }, 'Pull')}
          >
            Pull
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void runAction({ action: 'push' }, 'Push')}
          >
            Push
          </button>
          <KebabMenu
            label={`More actions for repository ${repo.name}`}
            disabled={busy}
            items={[
              {
                label: 'Stash changes',
                disabled: busy || status.clean,
                onSelect: () =>
                  void runAction(
                    { action: 'stash-push', message: stashMessage.trim() || undefined },
                    'Stash',
                  ),
              },
              {
                label: 'Force push (with lease)',
                danger: true,
                disabled: busy,
                onSelect: () =>
                  confirmAction(
                    'Force push?',
                    'This rewrites the remote branch with --force-with-lease. It refuses if the remote moved since your last fetch.',
                    'Force push',
                    { action: 'force-push' },
                    'Force push',
                  ),
              },
              {
                label: 'Reset --hard…',
                danger: true,
                disabled: busy,
                onSelect: () =>
                  confirmAction(
                    'Reset --hard?',
                    `All local changes in ${repo.name} are discarded and the working tree is reset to ${resetTarget.trim() || 'HEAD'}. This cannot be undone.`,
                    'Reset --hard',
                    { action: 'reset-hard', target: resetTarget.trim() || undefined },
                    'Reset --hard',
                  ),
              },
            ]}
          />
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
      {output ? (
        <div className="output-panel">
          <div className="output-panel-head">
            <h3>Git output</h3>
            <button type="button" className="btn btn-small" onClick={() => setOutput(null)}>
              Hide
            </button>
          </div>
          <pre className="log-output output-block">{output}</pre>
        </div>
      ) : null}

      <h3 className="section-title">Changes</h3>
      {files.length === 0 ? (
        <EmptyState title="Working tree clean">
          <p>No modified, staged, or untracked files.</p>
        </EmptyState>
      ) : (
        <>
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th aria-label="Select" />
                  <th>File</th>
                  <th>Status</th>
                  <th>Staged</th>
                  <th className="table-actions-head">Actions</th>
                </tr>
              </thead>
              <tbody>
                {files.map((file) => (
                  <tr key={`${file.origPath ?? ''}->${file.path}`}>
                    <td data-label="Select">
                      <input
                        type="checkbox"
                        aria-label={`Select ${file.path} for commit`}
                        checked={selected.has(file.path)}
                        onChange={(event) =>
                          setSelected((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(file.path);
                            else next.delete(file.path);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td className="mono command-cell cell-title">
                      <button
                        type="button"
                        className="file-name-link"
                        onClick={() => void showDiff(file.path)}
                      >
                        {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      </button>
                    </td>
                    <td data-label="Status">
                      <span className={kindBadgeClass(file.kind)}>{KIND_LABEL[file.kind]}</span>
                    </td>
                    <td data-label="Staged">
                      {file.kind === 'untracked'
                        ? '—'
                        : file.indexStatus !== ' '
                          ? 'Yes'
                          : 'No'}
                    </td>
                    <td className="cell-actions">
                      <div className="row-actions">
                        <KebabMenu
                          label={`Actions for ${file.path}`}
                          disabled={busy}
                          items={[
                            {
                              label: diffPath === file.path ? 'Hide diff' : 'View diff',
                              onSelect: () => void showDiff(file.path),
                            },
                            {
                              label:
                                file.kind === 'untracked'
                                  ? 'Delete untracked file'
                                  : 'Discard changes',
                              danger: true,
                              disabled: busy,
                              onSelect: () =>
                                confirmAction(
                                  file.kind === 'untracked'
                                    ? `Delete ${file.path}?`
                                    : `Discard changes to ${file.path}?`,
                                  file.kind === 'untracked'
                                    ? 'The untracked file is deleted from the server. This cannot be undone.'
                                    : 'Staged and unstaged changes to this file are thrown away. This cannot be undone.',
                                  file.kind === 'untracked' ? 'Delete file' : 'Discard',
                                  { action: 'discard-file', path: file.path },
                                  'Discard',
                                ),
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

          {diffPath ? (
            <section className="output-panel" aria-label={`Diff for ${diffPath}`}>
              <div className="output-panel-head">
                <h3 className="mono">{diffPath}</h3>
                <button
                  type="button"
                  className="btn btn-small"
                  onClick={() => {
                    setDiffPath(null);
                    setDiff(null);
                  }}
                >
                  Hide diff
                </button>
              </div>
              {diffLoading ? (
                <p className="settings-hint">Loading diff…</p>
              ) : diff ? (
                <DiffView diff={diff} />
              ) : null}
            </section>
          ) : null}

          <section className="settings-panel git-commit-panel" aria-labelledby="git-commit-title">
            <h3 id="git-commit-title" className="section-title">
              Commit
            </h3>
            <label className="field">
              <span>Commit message</span>
              <textarea
                value={commitMessage}
                onChange={(event) => setCommitMessage(event.target.value)}
                placeholder="Describe the change"
                rows={3}
              />
              <span className="field-hint">
                Committing selected files stages them first; anything already staged is
                committed too.
              </span>
            </label>
            <div className="alert-actions">
              <button
                type="button"
                className="btn"
                disabled={busy || selected.size === 0}
                onClick={() => void handleCommit(false)}
              >
                Commit selected ({selected.size})
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => void handleCommit(true)}
              >
                Commit all changes
              </button>
            </div>
          </section>
        </>
      )}

      <h3 className="section-title">Branches</h3>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Branch</th>
              <th>Commit</th>
              <th>Upstream</th>
              <th className="table-actions-head">Actions</th>
            </tr>
          </thead>
          <tbody>
            {[...localBranches, ...remoteBranches].map((branch) => (
              <tr key={`${branch.remote ? 'remote' : 'local'}-${branch.name}`}>
                <td className="mono command-cell cell-title">
                  {branch.name}
                  {branch.current ? (
                    <>
                      {' '}
                      <span className="state-badge state-badge-ok">Current</span>
                    </>
                  ) : branch.remote ? (
                    <>
                      {' '}
                      <span className="state-badge">Remote</span>
                    </>
                  ) : null}
                </td>
                <td className="mono" data-label="Commit">
                  {branch.shortHash}
                </td>
                <td className="mono" data-label="Upstream">
                  {branch.upstream ?? '—'}
                </td>
                <td className="cell-actions">
                  <div className="row-actions">
                    {branch.current ? (
                      <span className="cell-sub">Checked out</span>
                    ) : (
                      <KebabMenu
                        label={`Actions for branch ${branch.name}`}
                        disabled={busy}
                        items={[
                          {
                            label: branch.remote ? 'Check out tracking branch' : 'Check out',
                            disabled: busy,
                            onSelect: () =>
                              void runAction(
                                {
                                  action: 'checkout',
                                  branch: branch.name,
                                  remote: branch.remote,
                                },
                                'Checkout',
                              ),
                          },
                          ...(!branch.remote
                            ? [
                                {
                                  label: 'Delete branch',
                                  danger: true,
                                  disabled: busy,
                                  onSelect: () =>
                                    confirmAction(
                                      `Delete branch ${branch.name}?`,
                                      'The local branch is force-deleted, including commits that were never merged or pushed.',
                                      'Delete branch',
                                      { action: 'delete-branch', branch: branch.name },
                                      'Delete branch',
                                    ),
                                },
                              ]
                            : []),
                        ]}
                      />
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="settings-panel" aria-labelledby="git-branch-title">
        <h3 id="git-branch-title" className="section-title">
          New branch
        </h3>
        <form
          className="cron-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!newBranch.trim()) {
              setNotice({ ok: false, text: 'Enter a branch name.' });
              return;
            }
            void runAction(
              {
                action: 'create-branch',
                branch: newBranch.trim(),
                startPoint: startPoint.trim() || undefined,
              },
              'Create branch',
            ).then((ok) => {
              if (ok) {
                setNewBranch('');
                setStartPoint('');
              }
            });
          }}
          noValidate
        >
          <label className="field field-grow">
            <span>Branch name</span>
            <input
              value={newBranch}
              onChange={(event) => setNewBranch(event.target.value)}
              placeholder="feature/new-thing"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="field field-grow">
            <span>Start point (optional)</span>
            <input
              value={startPoint}
              onChange={(event) => setStartPoint(event.target.value)}
              placeholder="main, origin/main, or a commit hash"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Create and switch
          </button>
        </form>
        <label className="field git-reset-field">
          <span>Reset target (for Reset --hard in the menu above)</span>
          <input
            value={resetTarget}
            onChange={(event) => setResetTarget(event.target.value)}
            placeholder="HEAD"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      </section>

      <h3 className="section-title">Stashes</h3>
      <section className="settings-panel" aria-labelledby="git-stash-title">
        <h3 id="git-stash-title" className="sr-only">
          Stash actions
        </h3>
        <form
          className="cron-form"
          onSubmit={(event) => {
            event.preventDefault();
            void runAction(
              { action: 'stash-push', message: stashMessage.trim() || undefined },
              'Stash',
            ).then((ok) => {
              if (ok) setStashMessage('');
            });
          }}
          noValidate
        >
          <label className="field field-grow">
            <span>Stash message (optional)</span>
            <input
              value={stashMessage}
              onChange={(event) => setStashMessage(event.target.value)}
              placeholder="Work in progress"
              autoComplete="off"
            />
            <span className="field-hint">Includes untracked files.</span>
          </label>
          <button type="submit" className="btn" disabled={busy || status.clean}>
            Stash changes
          </button>
        </form>
      </section>
      {stashes.length === 0 ? (
        <p className="settings-hint">No stashes.</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Reference</th>
                <th>Message</th>
                <th>Created</th>
                <th className="table-actions-head">Actions</th>
              </tr>
            </thead>
            <tbody>
              {stashes.map((stash) => (
                <tr key={stash.ref}>
                  <td className="mono cell-title">{stash.ref}</td>
                  <td data-label="Message">{stash.subject}</td>
                  <td data-label="Created">{formatDateTime(stash.at)}</td>
                  <td className="cell-actions">
                    <div className="row-actions">
                      <KebabMenu
                        label={`Actions for ${stash.ref}`}
                        disabled={busy}
                        items={[
                          {
                            label: 'Pop stash',
                            disabled: busy,
                            onSelect: () =>
                              void runAction(
                                { action: 'stash-pop', ref: stash.ref },
                                'Stash pop',
                              ),
                          },
                          {
                            label: 'Drop stash',
                            danger: true,
                            disabled: busy,
                            onSelect: () =>
                              confirmAction(
                                `Drop ${stash.ref}?`,
                                'The stashed changes are deleted permanently.',
                                'Drop stash',
                                { action: 'stash-drop', ref: stash.ref },
                                'Stash drop',
                              ),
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

      <h3 className="section-title">Recent commits</h3>
      {commits.length === 0 ? (
        <p className="settings-hint">No commits yet.</p>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Commit</th>
                <th>Message</th>
                <th>Author</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>
              {commits.map((commit) => (
                <tr key={commit.hash}>
                  <td className="mono cell-title">{commit.shortHash}</td>
                  <td data-label="Message">{commit.subject}</td>
                  <td data-label="Author">{commit.author}</td>
                  <td data-label="Date">{formatDateTime(commit.at)}</td>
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
          onConfirm={() => {
            setConfirmBusy(true);
            confirm
              .run()
              .catch((err) => setNotice({ ok: false, text: errorMessage(err) }))
              .finally(() => {
                setConfirmBusy(false);
                setConfirm(null);
              });
          }}
          onCancel={() => setConfirm(null)}
        />
      ) : null}
    </div>
  );
}
