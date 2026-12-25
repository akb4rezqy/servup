import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import qrcode from 'qrcode-generator';
import { api } from '../api';
import { CopyButton } from '../components/markdown';
import { PanelSkeleton } from '../components/skeleton';
import { errorMessage, formatDateTime } from '../format';
import type { TwoFactorSetup, TwoFactorStatus } from '../types';

type Mode = 'idle' | 'password' | 'scan' | 'disable' | 'regenerate';

// Drawn in the browser: the secret never goes to a QR image service.
function QrCode({ text }: { text: string }) {
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) d += `M${col + 4} ${row + 4}h1v1h-1z`;
      }
    }
    return { path: d, size: count + 8 };
  }, [text]);
  return (
    <svg
      className="twofa-qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="QR code for your authenticator app"
      shapeRendering="crispEdges"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

export function TwoFactorSection() {
  const [status, setStatus] = useState<TwoFactorStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .twoFactor()
      .then((result) => {
        if (!cancelled) setStatus(result);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function switchTo(next: Mode) {
    setMode(next);
    setPassword('');
    setCode('');
    setError(null);
    if (next !== 'scan') setSetup(null);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'password') {
        const result = await api.setupTwoFactor(password);
        switchTo('scan');
        setSetup(result);
        return;
      }
      if (mode === 'scan') {
        setRecoveryCodes((await api.enableTwoFactor(code)).recoveryCodes);
      } else if (mode === 'regenerate') {
        setRecoveryCodes((await api.regenerateRecoveryCodes(password, code)).recoveryCodes);
      } else {
        await api.disableTwoFactor(password, code);
        setRecoveryCodes(null);
      }
      switchTo('idle');
      setStatus(await api.twoFactor());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const needsPassword = mode === 'password' || mode === 'disable' || mode === 'regenerate';
  const needsCode = mode === 'scan' || mode === 'disable' || mode === 'regenerate';
  const submitLabel = {
    idle: '',
    password: 'Continue',
    scan: 'Turn on',
    disable: 'Turn off',
    regenerate: 'Create new codes',
  }[mode];

  return (
    <>
      <h2 className="section-title">Two-factor sign-in</h2>
      {loadError ? (
        <p className="notice notice-error" role="alert">
          Could not load two-factor settings: {loadError}
        </p>
      ) : status === null ? (
        <PanelSkeleton label="Loading two-factor settings…" />
      ) : (
        <div className="settings-panel">
          {recoveryCodes ? (
            <div className="twofa-codes">
              <p className="settings-label">Save these recovery codes now</p>
              <p className="settings-hint">
                They are shown only once. Each code signs you in one time if you lose your
                phone. Keep them somewhere other than that phone.
              </p>
              <ul>
                {recoveryCodes.map((entry) => (
                  <li key={entry}>{entry}</li>
                ))}
              </ul>
              <div className="twofa-actions">
                <CopyButton text={recoveryCodes.join('\n')} label="Copy codes" />
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setRecoveryCodes(null)}
                >
                  I saved them
                </button>
              </div>
            </div>
          ) : mode === 'idle' ? (
            <>
              <p className="settings-label">{status.enabled ? 'On' : 'Off'}</p>
              <p className="settings-hint">
                {status.enabled
                  ? `Since ${formatDateTime(status.enabledAt ?? '')}. ${status.recoveryCodesLeft} recovery codes left.`
                  : 'Ask for a code from an authenticator app after the password, so a leaked password is not enough to get in.'}
              </p>
              <div className="twofa-actions">
                {status.enabled ? (
                  <>
                    <button type="button" className="btn" onClick={() => switchTo('regenerate')}>
                      New recovery codes
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger-ghost"
                      onClick={() => switchTo('disable')}
                    >
                      Turn off
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => switchTo('password')}
                  >
                    Set up
                  </button>
                )}
              </div>
            </>
          ) : (
            <form onSubmit={handleSubmit} noValidate>
              {mode === 'scan' && setup ? (
                <div className="twofa-scan">
                  <QrCode text={setup.uri} />
                  <div>
                    <p>
                      Scan this with Google Authenticator, Aegis, 1Password, or a similar app,
                      then enter the code it shows.
                    </p>
                    <p className="settings-hint">Cannot scan? Enter this key by hand:</p>
                    <p className="mono twofa-secret">
                      {setup.secret.replace(/(.{4})(?=.)/g, '$1 ')}
                    </p>
                    <CopyButton text={setup.secret} label="Copy key" />
                  </div>
                </div>
              ) : null}
              {mode === 'regenerate' ? (
                <p className="settings-hint twofa-lead">The old recovery codes stop working.</p>
              ) : null}
              {needsPassword ? (
                <label className="field">
                  <span>Current password</span>
                  <input
                    type="password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="current-password"
                    autoFocus
                  />
                </label>
              ) : null}
              {needsCode ? (
                <label className="field">
                  <span>{mode === 'scan' ? '6-digit code' : '6-digit code or recovery code'}</span>
                  <input
                    type="text"
                    inputMode={mode === 'scan' ? 'numeric' : 'text'}
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    autoComplete="one-time-code"
                    autoFocus={mode === 'scan'}
                  />
                </label>
              ) : null}
              {error ? (
                <p className="form-note form-note-error" role="alert">
                  {error}
                </p>
              ) : null}
              <div className="twofa-actions">
                <button
                  type="submit"
                  className={`btn ${mode === 'disable' ? 'btn-danger' : 'btn-primary'}`}
                  disabled={
                    busy || (needsPassword && !password) || (needsCode && !code.trim())
                  }
                >
                  {busy ? 'Please wait…' : submitLabel}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => switchTo('idle')}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </>
  );
}
