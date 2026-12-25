import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { CloseIcon } from '../components/icons';
import { PanelSkeleton } from '../components/skeleton';
import { ConfirmDialog } from '../components/ui';
import { errorMessage } from '../format';
import type { AiConnection, AiProvider, AiSettings, ApprovalMode } from '../types';

const PROVIDERS: Record<AiProvider, { label: string; keyHint: string }> = {
  anthropic: { label: 'Claude', keyHint: 'From platform.claude.com, API keys.' },
  openai: { label: 'OpenAI', keyHint: 'From platform.openai.com, API keys.' },
  gemini: { label: 'Gemini', keyHint: 'From aistudio.google.com, API keys.' },
  custom: {
    label: 'Custom (OpenAI-compatible)',
    keyHint: 'Leave empty for local endpoints like Ollama.',
  },
};

const APPROVAL_OPTIONS: { value: ApprovalMode; title: string; text: string }[] = [
  {
    value: 'auto-readonly',
    title: 'Read-only runs automatically',
    text: 'Diagnostics like df, free, systemctl status, and journalctl run without a click. Anything that changes state still waits for your approval. Recommended.',
  },
  {
    value: 'always-ask',
    title: 'Ask for every command',
    text: 'Every proposed command waits for Approve, including read-only checks.',
  },
  {
    value: 'auto-except-destructive',
    title: 'Everything except destructive runs automatically',
    text: 'Warning: state-changing commands such as service restarts, package installs, and file edits run without a click as soon as the model proposes them. Only destructive commands still ask.',
  },
];

interface Notice {
  ok: boolean;
  text: string;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function NoticeText({ notice }: { notice: Notice | null }) {
  if (!notice) return null;
  return (
    <p
      className={notice.ok ? 'form-note form-note-ok' : 'form-note form-note-error'}
      role="status"
    >
      {notice.text}
    </p>
  );
}

export function AiSection() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState<AiConnection | 'new' | null>(null);
  const [removing, setRemoving] = useState<AiConnection | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .aiSettings()
      .then((result) => {
        if (!cancelled) setSettings(result);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleRemove(connection: AiConnection) {
    setBusy(true);
    try {
      setSettings(await api.deleteAiConnection(connection.id));
      setNotice({ ok: true, text: `${connection.name} removed.` });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  }

  return (
    <>
      <h2 className="section-title">AI connections</h2>
      <div className="settings-panel">
        <p className="settings-hint">
          The Copilot panel on each server chats with the model you pick there. Server
          context (metrics, failed services, top processes) and the conversation are sent
          to that model's provider; SSH credentials never leave Servup.
        </p>
        {loadError ? (
          <p className="form-note form-note-error" role="alert">
            Could not load AI settings: {loadError}
          </p>
        ) : settings === null ? (
          <PanelSkeleton label="Loading AI settings…" />
        ) : editing ? (
          <ConnectionForm
            key={editing === 'new' ? 'new' : editing.id}
            saved={editing === 'new' ? null : editing}
            onCancel={() => setEditing(null)}
            onSaved={(result, name) => {
              setSettings(result);
              setEditing(null);
              setNotice({ ok: true, text: `${name} saved.` });
            }}
          />
        ) : (
          <>
            {settings.connections.length > 0 ? (
              <ul className="row-list">
                {settings.connections.map((connection) => (
                  <li key={connection.id}>
                    <div className="row-list-text">
                      <strong>{connection.name}</strong>
                      <small>
                        {hostOf(connection.baseUrl)} · {connection.models.length}{' '}
                        {connection.models.length === 1 ? 'model' : 'models'}
                        {connection.hasKey ? '' : ' · no API key'}
                      </small>
                      {settings.active?.connectionId === connection.id ? (
                        <small>In use: {settings.active.model}</small>
                      ) : null}
                    </div>
                    <div className="row-list-side">
                      <button
                        type="button"
                        className="btn btn-small"
                        aria-label={`Edit ${connection.name}`}
                        onClick={() => {
                          setNotice(null);
                          setEditing(connection);
                        }}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-small btn-danger-ghost"
                        aria-label={`Remove ${connection.name}`}
                        onClick={() => {
                          setNotice(null);
                          setRemoving(connection);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <NoticeText notice={notice} />
            <div className="alert-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setNotice(null);
                  setEditing('new');
                }}
              >
                Add connection
              </button>
            </div>
          </>
        )}
      </div>
      {settings ? <ApprovalForm settings={settings} onSaved={setSettings} /> : null}
      {removing ? (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          body="Its API key and model list are deleted from Servup. Conversations are kept."
          confirmLabel="Remove"
          busy={busy}
          onConfirm={() => void handleRemove(removing)}
          onCancel={() => setRemoving(null)}
        />
      ) : null}
    </>
  );
}

function ConnectionForm({
  saved,
  onCancel,
  onSaved,
}: {
  saved: AiConnection | null;
  onCancel: () => void;
  onSaved: (settings: AiSettings, name: string) => void;
}) {
  const [provider, setProvider] = useState<AiProvider>(saved?.provider ?? 'anthropic');
  const [name, setName] = useState(saved?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(saved?.provider === 'custom' ? saved.baseUrl : '');
  const [apiKey, setApiKey] = useState('');
  const [models, setModels] = useState<string[]>(saved?.models ?? []);
  const [modelInput, setModelInput] = useState('');
  const [available, setAvailable] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'load' | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const defaultName =
    provider === 'custom' ? hostOf(baseUrl.trim()) : PROVIDERS[provider].label;
  const typed = modelInput.trim();
  // Text still in the box counts, so forgetting Add does not lose it.
  const allModels = typed && !available && !models.includes(typed) ? [...models, typed] : models;
  const draft = {
    id: saved?.id,
    provider,
    name: name.trim() || defaultName,
    baseUrl: baseUrl.trim(),
    apiKey: apiKey.trim(),
    models: allModels,
  };
  const matches = (available ?? []).filter((model) =>
    model.toLowerCase().includes(typed.toLowerCase()),
  );

  async function run(kind: 'save' | 'test' | 'load', action: () => Promise<void>) {
    setBusy(kind);
    setNotice(null);
    try {
      await action();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
      setBusy(null);
      return;
    }
    // A successful save closes the form.
    if (kind !== 'save') setBusy(null);
  }

  function handleSave(event: FormEvent) {
    event.preventDefault();
    void run('save', async () => onSaved(await api.saveAiConnection(draft), draft.name));
  }

  function toggleModel(model: string) {
    setModels((current) =>
      current.includes(model) ? current.filter((entry) => entry !== model) : [...current, model],
    );
  }

  function addTyped() {
    if (!typed) return;
    if (!models.includes(typed)) setModels([...models, typed]);
    setModelInput('');
  }

  return (
    <form onSubmit={handleSave} noValidate>
      <h3 className="ai-form-title">{saved ? `Edit ${saved.name}` : 'New connection'}</h3>
      <label className="field">
        <span>Provider</span>
        <select
          value={provider}
          disabled={saved !== null || busy !== null}
          onChange={(event) => {
            setProvider(event.target.value as AiProvider);
            // Key and models belong to the provider they were entered for.
            setApiKey('');
            setModels([]);
            setAvailable(null);
            setNotice(null);
          }}
        >
          {(Object.keys(PROVIDERS) as AiProvider[]).map((value) => (
            <option key={value} value={value}>
              {PROVIDERS[value].label}
            </option>
          ))}
        </select>
      </label>
      {provider === 'custom' ? (
        <label className="field">
          <span>Base URL</span>
          <input
            value={baseUrl}
            onChange={(event) => {
              setBaseUrl(event.target.value);
              setAvailable(null);
            }}
            placeholder="https://openrouter.ai/api/v1"
            autoComplete="off"
            spellCheck={false}
          />
          <span className="field-hint">
            OpenRouter, a gateway, or Ollama (http://127.0.0.1:11434/v1). Changing the
            address to another host clears the saved key unless you enter a new one.
          </span>
        </label>
      ) : null}
      <label className="field">
        <span>API key</span>
        <input
          type="password"
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
          placeholder={saved?.hasKey ? 'Saved. Enter a new key to replace it' : ''}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="field-hint">
          {PROVIDERS[provider].keyHint} Stored encrypted and never shown again.
        </span>
      </label>
      <label className="field">
        <span>Name</span>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={defaultName || 'My provider'}
          maxLength={60}
          autoComplete="off"
        />
      </label>
      <div className="field">
        <span id="ai-models-label">Models</span>
        {models.length > 0 ? (
          <ul className="ai-models" aria-labelledby="ai-models-label">
            {models.map((model) => (
              <li key={model}>
                <span>{model}</span>
                <button
                  type="button"
                  aria-label={`Remove ${model}`}
                  onClick={() => toggleModel(model)}
                >
                  <CloseIcon size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="ai-model-row">
          <input
            value={modelInput}
            onChange={(event) => setModelInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              addTyped();
            }}
            placeholder={available ? 'Search, or type a name' : 'Model name'}
            aria-label="Model name"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="button" className="btn" disabled={!typed} onClick={addTyped}>
            Add
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() =>
              void run('load', async () => {
                setAvailable((await api.listAiModels(draft)).models);
              })
            }
          >
            {busy === 'load' ? 'Loading…' : 'Load models'}
          </button>
        </div>
        {available ? (
          <div className="ai-model-options" role="group" aria-label="Models from the provider">
            {matches.map((model) => (
              <label key={model}>
                <input
                  type="checkbox"
                  checked={models.includes(model)}
                  onChange={() => toggleModel(model)}
                />
                <span>{model}</span>
              </label>
            ))}
            {matches.length === 0 ? <p>No model matches.</p> : null}
          </div>
        ) : null}
        <span className="field-hint">These appear in the Copilot model menu.</span>
      </div>
      <NoticeText notice={notice} />
      <div className="alert-actions">
        <button type="submit" className="btn btn-primary" disabled={busy !== null}>
          {busy === 'save' ? 'Saving…' : 'Save connection'}
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy !== null || allModels.length === 0}
          onClick={() =>
            void run('test', async () => {
              await api.testAi({ ...draft, model: allModels[0] });
              setNotice({ ok: true, text: `Connected. ${allModels[0]} is available.` });
            })
          }
        >
          {busy === 'test' ? 'Testing…' : 'Test connection'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function ApprovalForm({
  settings,
  onSaved,
}: {
  settings: AiSettings;
  onSaved: (settings: AiSettings) => void;
}) {
  const [mode, setMode] = useState<ApprovalMode>(settings.approvalMode);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      onSaved(await api.saveAiSettings({ approvalMode: mode }));
      setNotice({ ok: true, text: 'Command approval saved.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2 className="section-title">Copilot command approval</h2>
      <form className="settings-panel" onSubmit={handleSave} noValidate>
        <div className="field">
          <div className="approval-options" role="radiogroup" aria-label="Command approval mode">
            {APPROVAL_OPTIONS.map((option) => (
              <label key={option.value} className="approval-option">
                <input
                  type="radio"
                  name="approval-mode"
                  value={option.value}
                  checked={mode === option.value}
                  onChange={() => setMode(option.value)}
                />
                <span>
                  <strong>{option.title}</strong>
                  <small>{option.text}</small>
                </span>
              </label>
            ))}
          </div>
          <span className="field-hint">
            Destructive commands always need your confirmation. Servup classifies each
            command itself; commands it does not recognise as read-only, and chains with a
            state-changing segment, are never treated as read-only.
          </span>
        </div>
        <NoticeText notice={notice} />
        <div className="alert-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save approval'}
          </button>
        </div>
      </form>
    </>
  );
}
