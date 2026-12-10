import { type FormEvent, useState } from 'react';
import { ApiError, api, auth } from '../api';
import type { Me } from '../types';

export function AuthScreen({ notice, onSignedIn }: { notice: string | null; onSignedIn: (me: Me) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'register') {
        await api.register({ email, password, displayName });
      }
      // Registration and sign-in are separate calls; sign in right after registering.
      const session = await api.login({ email, password });
      auth.set(session.accessToken);
      onSignedIn(session.user);
    } catch (err) {
      const e = err as ApiError;
      if (e.code === 'ALREADY_EXISTS') setError('An account with this email already exists. Sign in instead.');
      else if (e.status === 400 && mode === 'register') setError('Check the email address and use a password of 15–128 characters.');
      else setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card auth">
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>
          Sign in
        </button>
        <button role="tab" aria-selected={mode === 'register'} className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>
          Create account
        </button>
      </div>
      {notice && <p className="notice">{notice}</p>}
      <form onSubmit={submit} className="stack">
        <label>
          Email
          <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode === 'register' && (
          <label>
            Display name
            <input required maxLength={60} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </label>
        )}
        <label>
          Password
          <input
            type="password"
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            required
            minLength={15}
            maxLength={128}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {mode === 'register' && <span className="hint">At least 15 characters. A short phrase works well.</span>}
        </label>
        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
        </button>
      </form>
      <p className="hint">Demo with synthetic data only. Reloading the page signs you out.</p>
    </section>
  );
}
