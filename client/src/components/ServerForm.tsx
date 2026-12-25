import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { errorMessage } from '../format';
import type { AuthType, Server, ServerDraft } from '../types';
import { FormPage, useDirtySnapshot, useFormPageGuard } from './formpage';

interface ServerFormProps {
  // null means adding a new server.
  server: Server | null;
  onClose: () => void;
  onSaved: () => void;
}

export function ServerForm({ server, onClose, onSaved }: ServerFormProps) {
  const editing = server !== null;
  const [name, setName] = useState(server?.name ?? '');
  const [host, setHost] = useState(server?.host ?? '');
  const [port, setPort] = useState(String(server?.port ?? 22));
  const [username, setUsername] = useState(server?.username ?? 'root');
  const [authType, setAuthType] = useState<AuthType>(server?.authType ?? 'key');
  const [credential, setCredential] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [testNote, setTestNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const authTypeChanged = editing && authType !== server.authType;

  function readDraft(requireCredential: boolean): ServerDraft | null {
    const portNumber = Number(port);
    if (!name.trim()) return fail('Name is required.');
    if (!host.trim()) return fail('Host is required.');
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
      return fail('Port must be a number between 1 and 65535.');
    }
    if (!username.trim()) return fail('Username is required.');
    if (requireCredential && !credential) {
      return fail(authType === 'key' ? 'Private key is required.' : 'Password is required.');
    }
    setError(null);
    return {
      name: name.trim(),
      host: host.trim(),
      port: portNumber,
      username: username.trim(),
      authType,
      credential,
    };
  }

  function fail(message: string): null {
    setError(message);
    return null;
  }

  async function handleTest() {
    const draft = readDraft(!editing || authTypeChanged);
    if (!draft) return;
    setTesting(true);
    setTestNote(null);
    try {
      const result = await api.testServer({
        ...(editing ? { id: server.id } : {}),
        host: draft.host,
        port: draft.port,
        username: draft.username,
        authType: draft.authType,
        // Empty credential on edit means "use the stored one".
        ...(draft.credential ? { credential: draft.credential } : {}),
      });
      setTestNote({
        ok: result.ok,
        text: result.ok
          ? `Connection OK in ${result.latencyMs} ms.${result.fingerprint ? ` Host key ${result.fingerprint}` : ''}`
          : 'Connection test failed.',
      });
    } catch (err) {
      setTestNote({ ok: false, text: errorMessage(err) });
    } finally {
      setTesting(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const draft = readDraft(!editing || authTypeChanged);
    if (!draft) return;
    setSaving(true);
    try {
      if (editing) {
        await api.updateServer(server.id, draft);
      } else {
        await api.createServer(draft);
      }
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  const busy = saving || testing;
  const dirty = useDirtySnapshot(
    JSON.stringify({ name, host, port, username, authType, credential }),
  );
  const guard = useFormPageGuard({ dirty, busy, onClose });

  return (
    <FormPage
      title={editing ? 'Edit server' : 'Add server'}
      backLabel="Back to servers"
      onBack={guard.requestClose}
    >
        <form onSubmit={handleSubmit} noValidate>
          <div className="form-page-card">
          <label className="field">
            <span>Name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="vps-1"
              autoComplete="off"
              autoFocus
            />
          </label>
          <div className="field-row">
            <label className="field field-grow">
              <span>Host</span>
              <input
                value={host}
                onChange={(event) => setHost(event.target.value)}
                placeholder="203.0.113.10 or host.example.com"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <label className="field field-port">
              <span>Port</span>
              <input
                value={port}
                onChange={(event) => setPort(event.target.value)}
                inputMode="numeric"
                autoComplete="off"
              />
            </label>
          </div>
          <label className="field">
            <span>Username</span>
            <input
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <fieldset className="field">
            <legend>Authentication</legend>
            <div className="radio-row">
              <label className="radio-option">
                <input
                  type="radio"
                  name="authType"
                  checked={authType === 'key'}
                  onChange={() => setAuthType('key')}
                />
                SSH key
              </label>
              <label className="radio-option">
                <input
                  type="radio"
                  name="authType"
                  checked={authType === 'password'}
                  onChange={() => setAuthType('password')}
                />
                Password
              </label>
            </div>
          </fieldset>
          <label className="field">
            <span>{authType === 'key' ? 'Private key' : 'Password'}</span>
            {authType === 'key' ? (
              <textarea
                value={credential}
                onChange={(event) => setCredential(event.target.value)}
                rows={6}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                spellCheck={false}
                autoComplete="off"
              />
            ) : (
              <input
                type="password"
                value={credential}
                onChange={(event) => setCredential(event.target.value)}
                autoComplete="new-password"
              />
            )}
            {editing ? (
              <small className="field-hint">
                {authTypeChanged
                  ? 'Required: the stored credential belongs to the previous authentication type.'
                  : 'Leave empty to keep the stored credential.'}
              </small>
            ) : null}
          </label>

          {testNote ? (
            <p className={testNote.ok ? 'form-note form-note-ok' : 'form-note form-note-error'} role="status">
              {testNote.text}
            </p>
          ) : null}
          {error ? (
            <p className="form-note form-note-error" role="alert">
              {error}
            </p>
          ) : null}
          </div>

          <div className="form-page-actions form-page-actions-split">
            <button type="button" className="btn" onClick={handleTest} disabled={busy}>
              {testing ? 'Testing…' : 'Test connection'}
            </button>
            <div className="form-page-actions-right">
              <button type="button" className="btn" onClick={guard.requestClose} disabled={busy}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Add server'}
              </button>
            </div>
          </div>
        </form>
      {guard.discardDialog}
    </FormPage>
  );
}
