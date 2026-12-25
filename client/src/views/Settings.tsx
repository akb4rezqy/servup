import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { LogoutIcon } from '../components/icons';
import { DetailListSkeleton, PanelSkeleton } from '../components/skeleton';
import { errorMessage, formatDateTime } from '../format';
import type { AiSettings, AlertSettings, ApprovalMode } from '../types';
import { TwoFactorSection } from './TwoFactor';

interface SettingsProps {
  theme: 'dark' | 'light';
  onThemeChange: (theme: 'dark' | 'light') => void;
  onLogout: () => void;
}

function renderValue(value: unknown): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') {
    // Session timestamps arrive as ISO strings; show them readably.
    return /^\d{4}-\d{2}-\d{2}T/.test(value) ? formatDateTime(value) : value;
  }
  if (typeof value === 'number') return String(value);
  return JSON.stringify(value);
}

function labelFor(key: string): string {
  const spaced = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function Settings({ theme, onThemeChange, onLogout }: SettingsProps) {
  const [session, setSession] = useState<Record<string, unknown> | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordChanged, setPasswordChanged] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((result) => {
        if (!cancelled) setSession(result);
      })
      .catch((err) => {
        if (!cancelled) setSessionError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleChangePassword(event: FormEvent) {
    event.preventDefault();
    setPasswordChanged(false);
    if (!currentPassword) {
      setPasswordError('Enter your current password.');
      return;
    }
    if (newPassword.length < 10) {
      setPasswordError('New password must be at least 10 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }
    setChangingPassword(true);
    setPasswordError(null);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordChanged(true);
    } catch (err) {
      setPasswordError(errorMessage(err));
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await api.logout();
    } catch {
      // Even if the request fails, drop to the login screen locally.
    }
    onLogout();
  }

  const sessionRows = session
    ? Object.entries(session).filter(([, value]) => value !== null && value !== undefined)
    : [];

  return (
    <section className="settings">
      <h2 className="section-title">Appearance</h2>
      <div className="settings-row">
        <div>
          <p className="settings-label">Theme</p>
          <p className="settings-hint">Saved on this device.</p>
        </div>
        <div className="segmented" role="group" aria-label="Theme">
          <button
            type="button"
            className={`segmented-option${theme === 'dark' ? ' segmented-active' : ''}`}
            aria-pressed={theme === 'dark'}
            onClick={() => onThemeChange('dark')}
          >
            Dark
          </button>
          <button
            type="button"
            className={`segmented-option${theme === 'light' ? ' segmented-active' : ''}`}
            aria-pressed={theme === 'light'}
            onClick={() => onThemeChange('light')}
          >
            Light
          </button>
        </div>
      </div>

      <h2 className="section-title">Password</h2>
      <form className="settings-panel" onSubmit={handleChangePassword} noValidate>
        <label className="field">
          <span>Current password</span>
          <input
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoComplete="current-password"
          />
        </label>
        <label className="field">
          <span>New password</span>
          <input
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
          />
          <span className="field-hint">At least 10 characters.</span>
        </label>
        <label className="field">
          <span>Confirm new password</span>
          <input
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            autoComplete="new-password"
          />
        </label>
        {passwordError ? (
          <p className="form-note form-note-error" role="alert">
            {passwordError}
          </p>
        ) : null}
        {passwordChanged ? (
          <p className="form-note form-note-ok" role="status">
            Password changed. Other sessions have been signed out.
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary" disabled={changingPassword}>
          {changingPassword ? 'Changing…' : 'Change password'}
        </button>
      </form>

      <TwoFactorSection />

      <AlertsSection />

      <AiSection />

      <h2 className="section-title">Session</h2>      {sessionError ? (
        <p className="notice notice-error" role="alert">
          Could not load session info: {sessionError}
        </p>
      ) : session === null ? (
        <DetailListSkeleton label="Loading session info…" rows={4} />
      ) : sessionRows.length > 0 ? (
        <dl className="detail-list">
          {sessionRows.map(([key, value]) => (
            <div key={key}>
              <dt>{labelFor(key)}</dt>
              <dd>{renderValue(value)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="settings-hint">Signed in as admin.</p>
      )}

      <div className="settings-row">
        <div>
          <p className="settings-label">Sign out</p>
          <p className="settings-hint">Ends this browser session. Servers keep running.</p>
        </div>
        <button type="button" className="btn" onClick={() => void handleLogout()} disabled={loggingOut}>
          <LogoutIcon />
          {loggingOut ? 'Signing out…' : 'Log out'}
        </button>
      </div>
    </section>
  );
}

function AlertsSection() {
  const [settings, setSettings] = useState<AlertSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [offline, setOffline] = useState(true);
  const [cpuEnabled, setCpuEnabled] = useState(true);
  const [cpuThreshold, setCpuThreshold] = useState(90);
  const [memoryEnabled, setMemoryEnabled] = useState(true);
  const [memoryThreshold, setMemoryThreshold] = useState(90);
  const [diskEnabled, setDiskEnabled] = useState(true);
  const [diskThreshold, setDiskThreshold] = useState(90);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .alertSettings()
      .then((result) => {
        if (cancelled) return;
        setSettings(result);
        setChatId(result.chatId);
        setOffline(result.offline);
        setCpuEnabled(result.cpuEnabled);
        setCpuThreshold(result.cpuThreshold);
        setMemoryEnabled(result.memoryEnabled);
        setMemoryThreshold(result.memoryThreshold);
        setDiskEnabled(result.diskEnabled);
        setDiskThreshold(result.diskThreshold);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.saveAlertSettings({
        botToken: botToken.trim(),
        chatId: chatId.trim(),
        offline,
        cpuEnabled,
        cpuThreshold,
        memoryEnabled,
        memoryThreshold,
        diskEnabled,
        diskThreshold,
      });
      setSettings(result);
      setBotToken('');
      setNotice({ ok: true, text: 'Alert settings saved.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleTest() {
    setBusy(true);
    setNotice(null);
    try {
      await api.testAlert();
      setNotice({ ok: true, text: 'Test message sent. Check your Telegram chat.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveToken() {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.deleteAlertToken();
      setSettings(result);
      setNotice({ ok: true, text: 'Bot token removed. Alerts are paused.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  const thresholdRow = (
    label: string,
    enabled: boolean,
    setEnabled: (value: boolean) => void,
    threshold: number,
    setThreshold: (value: number) => void,
  ) => (
    <div className="alert-rule-row">
      <label className="alert-rule-toggle">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        <span>{label} at or above</span>
      </label>
      <span className="alert-threshold">
        <input
          type="number"
          min={1}
          max={100}
          value={threshold}
          disabled={!enabled}
          onChange={(event) => setThreshold(Number(event.target.value))}
          aria-label={`${label} threshold percent`}
        />
        %
      </span>
    </div>
  );

  return (
    <>
      <h2 className="section-title">Alerts</h2>
      <form className="settings-panel" onSubmit={handleSave} noValidate>
        <p className="settings-hint">
          Servup checks every server once a minute and sends a Telegram message when a
          server goes offline or crosses a threshold, plus a recovery message when it
          clears. Create a bot with @BotFather, send it a message, then find your chat ID
          (for example via @userinfobot). Group chat IDs are negative numbers.
        </p>
        {loadError ? (
          <p className="form-note form-note-error" role="alert">
            Could not load alert settings: {loadError}
          </p>
        ) : settings === null ? (
          <PanelSkeleton label="Loading alert settings…" />
        ) : (
          <>
            <label className="field">
              <span>Bot token</span>
              <input
                type="password"
                value={botToken}
                onChange={(event) => setBotToken(event.target.value)}
                placeholder={
                  settings.configured
                    ? 'Configured — enter a new token to replace it'
                    : 'Not configured'
                }
                autoComplete="off"
                spellCheck={false}
              />
              <span className="field-hint">
                Stored encrypted. It is never shown again after saving.
              </span>
            </label>
            <label className="field">
              <span>Chat ID</span>
              <input
                value={chatId}
                onChange={(event) => setChatId(event.target.value)}
                placeholder="123456789"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <div className="alert-rule-row">
              <label className="alert-rule-toggle">
                <input
                  type="checkbox"
                  checked={offline}
                  onChange={(event) => setOffline(event.target.checked)}
                />
                <span>Server offline</span>
              </label>
            </div>
            {thresholdRow('CPU', cpuEnabled, setCpuEnabled, cpuThreshold, setCpuThreshold)}
            {thresholdRow(
              'Memory',
              memoryEnabled,
              setMemoryEnabled,
              memoryThreshold,
              setMemoryThreshold,
            )}
            {thresholdRow('Disk', diskEnabled, setDiskEnabled, diskThreshold, setDiskThreshold)}
            {notice ? (
              <p
                className={notice.ok ? 'form-note form-note-ok' : 'form-note form-note-error'}
                role="status"
              >
                {notice.text}
              </p>
            ) : null}
            <div className="alert-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Working…' : 'Save alert settings'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !settings.configured || !settings.chatId}
                onClick={() => void handleTest()}
              >
                Send test message
              </button>
              {settings.configured ? (
                <button
                  type="button"
                  className="btn btn-danger-ghost"
                  disabled={busy}
                  onClick={() => void handleRemoveToken()}
                >
                  Remove bot token
                </button>
              ) : null}
            </div>
          </>
        )}
      </form>
    </>
  );
}

function AiSection() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [approvalMode, setApprovalMode] = useState<ApprovalMode>('auto-readonly');
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .aiSettings()
      .then((result) => {
        if (cancelled) return;
        setSettings(result);
        setBaseUrl(result.baseUrl);
        setModel(result.model);
        setApprovalMode(result.approvalMode);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSave(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.saveAiSettings({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim(),
        approvalMode,
      });
      setSettings(result);
      setBaseUrl(result.baseUrl);
      setModel(result.model);
      setApprovalMode(result.approvalMode);
      setApiKey('');
      setNotice({ ok: true, text: 'AI copilot settings saved.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleTest() {
    setBusy(true);
    setNotice(null);
    try {
      await api.testAi({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim(),
      });
      setNotice({
        ok: true,
        text: 'Provider reachable and the model answered. Save to keep these settings.',
      });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleLoadModels() {
    setLoadingModels(true);
    setNotice(null);
    try {
      const result = await api.listAiModels({
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKey.trim(),
      });
      setModels(result.models);
    } catch (err) {
      setModels([]);
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setLoadingModels(false);
    }
  }

  async function handleRemoveKey() {
    setBusy(true);
    setNotice(null);
    try {
      const result = await api.deleteAiKey();
      setSettings(result);
      setNotice({ ok: true, text: 'API key removed.' });
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h2 className="section-title">AI Copilot</h2>
      <form className="settings-panel" onSubmit={handleSave} noValidate>
        <p className="settings-hint">
          The Copilot panel on each server chats with an OpenAI-compatible provider about
          that server. Server context (metrics, failed services, top processes) is sent
          to the provider with each message; credentials never leave Servup. Which
          proposed commands run on their own depends on the approval mode below;
          destructive commands always need your confirmation.
        </p>
        {loadError ? (
          <p className="form-note form-note-error" role="alert">
            Could not load AI settings: {loadError}
          </p>
        ) : settings === null ? (
          <PanelSkeleton label="Loading AI settings…" />
        ) : (
          <>
            <label className="field">
              <span>Base URL</span>
              <input
                value={baseUrl}
                onChange={(event) => {
                  setBaseUrl(event.target.value);
                  // The loaded list belongs to the previous provider.
                  setModels([]);
                }}
                placeholder="https://api.openai.com/v1"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="field-hint">
                OpenAI, OpenRouter (https://openrouter.ai/api/v1), a local gateway, or
                Ollama (http://127.0.0.1:11434/v1).
              </span>
            </label>
            <label className="field">
              <span>Model</span>
              <input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="gpt-5-mini"
                autoComplete="off"
                spellCheck={false}
                list="ai-models"
              />
              <datalist id="ai-models">
                {models.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              {models.length > 0 ? (
                <span className="field-hint">
                  {models.length} models loaded from the provider. Start typing to pick
                  one, or type a name manually.
                </span>
              ) : null}
            </label>
            <label className="field">
              <span>API key</span>
              <input
                type="password"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={
                  settings.configured
                    ? 'Configured — enter a new key to replace it'
                    : 'Not configured'
                }
                autoComplete="off"
                spellCheck={false}
              />
              <span className="field-hint">
                Stored encrypted and never shown again. Local endpoints like Ollama can
                leave this empty. Switching to a different provider clears the saved key
                unless you enter a new one here.
              </span>
            </label>
            <div className="field">
              <span>Command approval</span>
              <div className="approval-options" role="radiogroup" aria-label="Command approval mode">
                <label className="approval-option">
                  <input
                    type="radio"
                    name="approval-mode"
                    value="auto-readonly"
                    checked={approvalMode === 'auto-readonly'}
                    onChange={() => setApprovalMode('auto-readonly')}
                  />
                  <span>
                    <strong>Read-only runs automatically</strong>
                    <small>
                      Diagnostics like df, free, systemctl status, and journalctl run
                      without a click. Anything that changes state still waits for your
                      approval. Recommended.
                    </small>
                  </span>
                </label>
                <label className="approval-option">
                  <input
                    type="radio"
                    name="approval-mode"
                    value="always-ask"
                    checked={approvalMode === 'always-ask'}
                    onChange={() => setApprovalMode('always-ask')}
                  />
                  <span>
                    <strong>Ask for every command</strong>
                    <small>
                      Every proposed command waits for Approve, including read-only
                      checks.
                    </small>
                  </span>
                </label>
                <label className="approval-option">
                  <input
                    type="radio"
                    name="approval-mode"
                    value="auto-except-destructive"
                    checked={approvalMode === 'auto-except-destructive'}
                    onChange={() => setApprovalMode('auto-except-destructive')}
                  />
                  <span>
                    <strong>Everything except destructive runs automatically</strong>
                    <small>
                      Warning: state-changing commands such as service restarts, package
                      installs, and file edits run without a click as soon as the model
                      proposes them. Only destructive commands still ask.
                    </small>
                  </span>
                </label>
              </div>
              <span className="field-hint">
                Servup classifies each proposed command in the backend. Commands it
                does not recognise as read-only, and chains with a state-changing
                segment, are never treated as read-only.
              </span>
            </div>
            {notice ? (
              <p
                className={notice.ok ? 'form-note form-note-ok' : 'form-note form-note-error'}
                role="status"
              >
                {notice.text}
              </p>
            ) : null}
            <div className="alert-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? 'Working…' : 'Save AI settings'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={loadingModels}
                onClick={() => void handleLoadModels()}
              >
                {loadingModels ? 'Loading…' : 'Load models'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !model.trim()}
                onClick={() => void handleTest()}
              >
                Test connection
              </button>
              {settings.configured ? (
                <button
                  type="button"
                  className="btn btn-danger-ghost"
                  disabled={busy}
                  onClick={() => void handleRemoveKey()}
                >
                  Remove API key
                </button>
              ) : null}
            </div>
          </>
        )}
      </form>
    </>
  );
}
