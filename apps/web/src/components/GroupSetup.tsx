import { type FormEvent, useRef, useState } from 'react';
import { ApiError, api, newKey } from '../api';
import type { Group } from '../types';

/** Create a group or join one with an invitation. */
export function GroupSetup({ onDone, compact = false }: { onDone: (group: Group) => void; compact?: boolean }) {
  const [name, setName] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [busy, setBusy] = useState<'create' | 'join' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One key per intended creation; reused only if the same request is retried.
  const createKey = useRef<string | null>(null);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy('create');
    setError(null);
    createKey.current ??= newKey();
    try {
      const group = await api.createGroup(name.trim(), createKey.current);
      createKey.current = null;
      setName('');
      onDone(group);
    } catch (err) {
      const e = err as ApiError;
      if (e.status !== 0) createKey.current = null;
      setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  async function join(e: FormEvent) {
    e.preventDefault();
    setBusy('join');
    setError(null);
    try {
      const group = await api.join(inviteToken.trim());
      setInviteToken('');
      onDone(group);
    } catch (err) {
      const e = err as ApiError;
      if (e.status === 404) setError('This invitation is unknown, expired or already used. Ask for a new one.');
      else if (e.code === 'ALREADY_EXISTS') setError('You are already a member of that group.');
      else setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className={compact ? 'setup compact' : 'setup'}>
      {!compact && (
        <div className="empty-hero">
          <h1>Create or join a group</h1>
          <p>Start a group for your flat, or paste an invitation from a flatmate.</p>
        </div>
      )}
      <div className="grid2">
        <form className="card stack" onSubmit={create}>
          <h2>New group</h2>
          <label>
            Name
            <input required maxLength={60} placeholder="Dublin Flat" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <p className="hint">You become the owner and can invite others. Amounts are in EUR.</p>
          <button className="primary" disabled={busy !== null || !name.trim()}>
            {busy === 'create' ? 'Creating…' : 'Create group'}
          </button>
        </form>
        <form className="card stack" onSubmit={join}>
          <h2>Join with an invitation</h2>
          <label>
            Invitation code
            <input required minLength={20} maxLength={256} value={inviteToken} onChange={(e) => setInviteToken(e.target.value)} />
          </label>
          <p className="hint">
            All current members can read the group’s full history, including entries from before you joined and expenses you
            didn’t share. Your email address stays private.
          </p>
          <button className="primary" disabled={busy !== null || inviteToken.trim().length < 20}>
            {busy === 'join' ? 'Joining…' : 'Join group'}
          </button>
        </form>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
