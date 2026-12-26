import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import { LogoMark } from '../components/icons';
import { errorMessage } from '../format';

interface AuthProps {
  setupRequired: boolean;
  onAuthenticated: () => void;
}

export function Auth({ setupRequired, onAuthenticated }: AuthProps) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  // Set once the password was accepted and only the second factor is missing.
  const [codeStep, setCodeStep] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!password) {
      setError('Enter a password.');
      return;
    }
    if (setupRequired && password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    if (codeStep && !code.trim()) {
      setError('Enter a code.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (setupRequired) {
        await api.setup(password);
      } else {
        const result = await api.login(password, codeStep ? code : undefined);
        if (result.twoFactorRequired) {
          setCodeStep(true);
          setBusy(false);
          return;
        }
      }
      onAuthenticated();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-box">
        <div className="auth-brand">
          <LogoMark size={16} />
          <span>Servup</span>
        </div>
        <h1>
          {setupRequired ? 'Set the admin password' : codeStep ? 'Enter your code' : 'Sign in'}
        </h1>
        <p className="auth-sub">
          {setupRequired
            ? 'This password guards the dashboard and every stored server credential. There is no recovery flow, so keep it somewhere safe.'
            : codeStep
              ? 'Open your authenticator app and enter the 6-digit code. A recovery code works too.'
              : 'Enter the admin password to open the dashboard.'}
        </p>
        <form onSubmit={handleSubmit} noValidate>
          {codeStep ? (
            <label key="code" className="field">
              <span>Code</span>
              <input
                type="text"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                autoFocus
              />
            </label>
          ) : (
            <label key="password" className="field">
              <span>Password</span>
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete={setupRequired ? 'new-password' : 'current-password'}
                autoFocus
              />
            </label>
          )}
          {setupRequired ? (
            <label className="field">
              <span>Confirm password</span>
              <input
                type="password"
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                autoComplete="new-password"
              />
            </label>
          ) : null}
          {error ? (
            <p className="form-note form-note-error" role="alert">
              {error}
            </p>
          ) : null}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? 'Please wait…' : setupRequired ? 'Set password and continue' : 'Sign in'}
          </button>
          {codeStep ? (
            <button
              type="button"
              className="btn btn-ghost btn-block"
              disabled={busy}
              onClick={() => {
                setCodeStep(false);
                setCode('');
                setPassword('');
                setError(null);
              }}
            >
              Back
            </button>
          ) : null}
        </form>
      </div>
    </main>
  );
}
