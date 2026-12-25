import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { FormPage, useFormPageGuard } from '../components/formpage';
import {
  ArrowUpIcon,
  FileIcon,
  FolderIcon,
  LinkIcon,
  PlusIcon,
  RefreshIcon,
  UploadIcon,
} from '../components/icons';
import { KebabMenu } from '../components/menu';
import { TableSkeleton } from '../components/skeleton';
import { ConfirmDialog, EmptyState, ErrorState } from '../components/ui';
import { errorMessage, formatBytes, formatDateTime } from '../format';
import type { FileEntry, FileListing } from '../types';

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

function isNavigable(entry: FileEntry): boolean {
  return entry.type === 'directory' || entry.targetIsDirectory;
}

function EntryIcon({ entry }: { entry: FileEntry }) {
  if (entry.type === 'symlink') return <LinkIcon />;
  if (entry.type === 'directory') return <FolderIcon />;
  return <FileIcon />;
}

export function Files({ serverId }: { serverId: string }) {
  const [listing, setListing] = useState<FileListing | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<FileEntry | null>(null);
  const [renameName, setRenameName] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<FileEntry | null>(null);
  const [editor, setEditor] = useState<{ path: string; content: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (path?: string) => {
      try {
        const result = await api.files(serverId, path);
        setListing(result);
        setLoadError(null);
      } catch (err) {
        setLoadError(errorMessage(err));
      }
    },
    [serverId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const currentPath = listing?.path ?? null;

  async function refresh() {
    if (currentPath) await load(currentPath);
  }

  async function handleUpload(file: File) {
    if (!currentPath) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      setNotice({
        ok: false,
        text: `${file.name} is ${formatBytes(file.size)}; uploads are limited to 100 MB.`,
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    setUploadPercent(0);
    try {
      const result = await api.fileUpload(serverId, currentPath, file, setUploadPercent);
      setNotice({ ok: true, text: `Uploaded ${result.path} (${formatBytes(result.size)}).` });
      await refresh();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
      setUploadPercent(null);
    }
  }

  async function handleMkdir(event: FormEvent) {
    event.preventDefault();
    if (!currentPath || !newFolderName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.fileMkdir(serverId, currentPath, newFolderName.trim());
      setMkdirOpen(false);
      setNewFolderName('');
      setNotice({ ok: true, text: `Created folder ${result.path}.` });
      await refresh();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleRename(event: FormEvent) {
    event.preventDefault();
    if (!renameTarget || !renameName.trim()) return;
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.fileRename(serverId, renameTarget.path, renameName.trim());
      setRenameTarget(null);
      setNotice({ ok: true, text: `Renamed to ${result.path}.` });
      await refresh();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setBusy(true);
    setNotice(null);
    try {
      await api.fileDelete(serverId, deleteTarget.path);
      setNotice({ ok: true, text: `Deleted ${deleteTarget.path}.` });
      setDeleteTarget(null);
      await refresh();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  }

  async function openEditor(entry: FileEntry) {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.fileContent(serverId, entry.path);
      setEditor({ path: result.path, content: result.content });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  if (listing === null && !loadError) return <TableSkeleton label="Loading files…" columns={[80, 45, 65, 60, 75]} rows={7} toolbarActions={3} />;
  if (loadError && listing === null) {
    return <ErrorState message={loadError} onRetry={() => void load()} />;
  }
  if (!listing) return null;

  if (editor) {
    return (
      <FileEditor
        serverId={serverId}
        path={editor.path}
        initialContent={editor.content}
        onClose={() => setEditor(null)}
        onSaved={(path, size) => {
          setEditor(null);
          setNotice({ ok: true, text: `Saved ${path} (${formatBytes(size)}).` });
          void refresh();
        }}
      />
    );
  }

  const segments = listing.path.split('/').filter(Boolean);

  return (
    <div className="view-enter">
      <div className="toolbar">
        <nav className="breadcrumb mono" aria-label="Current directory">
          <button
            type="button"
            className="breadcrumb-part"
            onClick={() => void load('/')}
            disabled={busy}
          >
            /
          </button>
          {segments.map((segment, index) => {
            const target = `/${segments.slice(0, index + 1).join('/')}`;
            return (
              <span key={target} className="breadcrumb-item">
                <span className="breadcrumb-sep" aria-hidden="true">
                  /
                </span>
                <button
                  type="button"
                  className="breadcrumb-part"
                  onClick={() => void load(target)}
                  disabled={busy}
                >
                  {segment}
                </button>
              </span>
            );
          })}
        </nav>
        <div className="toolbar-actions">
          <button
            type="button"
            className="btn"
            disabled={busy || listing.parent === null}
            onClick={() => listing.parent && void load(listing.parent)}
          >
            <ArrowUpIcon />
            Up
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => setMkdirOpen(true)}
          >
            <PlusIcon />
            New folder
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadIcon />
            Upload
          </button>
          <input
            ref={fileInputRef}
            type="file"
            className="sr-only"
            aria-label="Choose a file to upload"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleUpload(file);
            }}
          />
          <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
            <RefreshIcon />
            Refresh
          </button>
        </div>
      </div>

      {uploadPercent !== null ? (
        <div className="upload-progress" role="status">
          <div className="meter-track">
            <div className="meter-fill" style={{ width: `${uploadPercent}%` }} />
          </div>
          <span>Uploading… {uploadPercent}%</span>
        </div>
      ) : null}

      {notice ? (
        <p className={notice.ok ? 'notice notice-ok' : 'notice notice-error'} role="status">
          {notice.text}
        </p>
      ) : null}
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Could not load {listing.path}: {loadError}
        </p>
      ) : null}
      {listing.truncated ? (
        <p className="notice notice-error" role="status">
          This directory has more than {listing.entries.length} entries; only the first{' '}
          {listing.entries.length} are shown.
        </p>
      ) : null}

      {listing.entries.length === 0 ? (
        <EmptyState title="Empty directory">
          <p>{listing.path} contains no files or folders.</p>
        </EmptyState>
      ) : (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Size</th>
                <th>Modified</th>
                <th>Permissions</th>
                <th className="table-actions-head">Actions</th>
              </tr>
            </thead>
            <tbody>
              {listing.entries.map((entry) => (
                <tr key={entry.path}>
                  <td className="cell-title">
                    {isNavigable(entry) ? (
                      <button
                        type="button"
                        className="file-name file-name-link"
                        disabled={busy}
                        onClick={() => void load(entry.path)}
                      >
                        <EntryIcon entry={entry} />
                        <span className="mono">{entry.name}</span>
                      </button>
                    ) : (
                      <span className="file-name">
                        <EntryIcon entry={entry} />
                        <span className="mono">{entry.name}</span>
                      </span>
                    )}
                  </td>
                  <td className="num" data-label="Size">
                    {entry.type === 'directory' ? '—' : formatBytes(entry.size)}
                  </td>
                  <td data-label="Modified">{formatDateTime(entry.modifiedAt)}</td>
                  <td className="mono" data-label="Permissions">
                    {entry.permissions}
                  </td>
                  <td className="cell-actions">
                    <div className="row-actions">
                      <KebabMenu
                        label={`Actions for ${entry.name}`}
                        items={[
                          ...(entry.type === 'file' ||
                          (entry.type === 'symlink' && !entry.targetIsDirectory)
                            ? [
                                {
                                  label: 'Download',
                                  href: api.fileDownloadUrl(serverId, entry.path),
                                  download: true,
                                  disabled: busy,
                                },
                                {
                                  label: 'Edit',
                                  disabled: busy,
                                  onSelect: () => void openEditor(entry),
                                },
                              ]
                            : []),
                          {
                            label: 'Rename',
                            disabled: busy,
                            onSelect: () => {
                              setRenameTarget(entry);
                              setRenameName(entry.name);
                            },
                          },
                          {
                            label: 'Delete',
                            danger: true,
                            disabled: busy,
                            onSelect: () => setDeleteTarget(entry),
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

      {mkdirOpen ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setMkdirOpen(false)}>
          <div
            className="modal modal-small"
            role="dialog"
            aria-modal="true"
            aria-label="New folder"
            onClick={(event) => event.stopPropagation()}
          >
            <h2>New folder</h2>
            <form onSubmit={handleMkdir} noValidate>
              <label className="field">
                <span>Folder name</span>
                <input
                  value={newFolderName}
                  onChange={(event) => setNewFolderName(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                />
                <span className="field-hint mono">In {listing.path}</span>
              </label>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => setMkdirOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !newFolderName.trim()}
                >
                  {busy ? 'Creating…' : 'Create folder'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {renameTarget ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setRenameTarget(null)}
        >
          <div
            className="modal modal-small"
            role="dialog"
            aria-modal="true"
            aria-label="Rename"
            onClick={(event) => event.stopPropagation()}
          >
            <h2>Rename</h2>
            <form onSubmit={handleRename} noValidate>
              <label className="field">
                <span>New name</span>
                <input
                  value={renameName}
                  onChange={(event) => setRenameName(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                />
                <span className="field-hint mono">{renameTarget.path}</span>
              </label>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => setRenameTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !renameName.trim()}
                >
                  {busy ? 'Renaming…' : 'Rename'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={isNavigable(deleteTarget) && deleteTarget.type === 'directory'
            ? 'Delete this folder and everything in it?'
            : 'Delete this entry?'}
          body={`${deleteTarget.path} will be permanently deleted from the server. This cannot be undone.`}
          confirmLabel="Delete"
          busy={busy}
          onConfirm={() => void handleDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}

    </div>
  );
}

interface FileEditorProps {
  serverId: string;
  path: string;
  initialContent: string;
  onClose: () => void;
  onSaved: (path: string, size: number) => void;
}

function FileEditor({ serverId, path, initialContent, onClose, onSaved }: FileEditorProps) {
  const [content, setContent] = useState(initialContent);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const guard = useFormPageGuard({
    dirty: content !== initialContent,
    busy: saving,
    onClose,
  });

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const result = await api.fileSaveContent(serverId, path, content);
      onSaved(result.path, result.size);
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <FormPage
      title={<span className="mono editor-title">{path}</span>}
      backLabel="Back to files"
      onBack={guard.requestClose}
      wide
    >
      <div className="form-page-card">
        <textarea
          className="editor-textarea mono"
          value={content}
          onChange={(event) => setContent(event.target.value)}
          spellCheck={false}
          aria-label="File content"
          autoFocus
        />
        {error ? (
          <p className="form-note form-note-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <div className="form-page-actions">
        <button type="button" className="btn" disabled={saving} onClick={guard.requestClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving}
          onClick={() => void save()}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {guard.discardDialog}
    </FormPage>
  );
}
