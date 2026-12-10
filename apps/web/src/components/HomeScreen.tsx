import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api';
import { useIntentKey } from '../hooks';
import { euro } from '../money';
import type { Balances, Debt, Group, Home, Invitation, Me } from '../types';
import { EntryList } from './EntryList';
import { ExpenseForm, type ExpensePrefill } from './ExpenseForm';
import { GroupSetup } from './GroupSetup';
import { HistoryView } from './HistoryView';
import { InsightsCard } from './InsightsCard';

type Panel = 'none' | 'expense' | 'setup' | 'invite';

export function HomeScreen({ me, onMeChange }: { me: Me; onMeChange: (me: Me) => void }) {
  const [home, setHome] = useState<Home | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>('none');
  const [view, setView] = useState<'overview' | 'history'>('overview');
  const [prefill, setPrefill] = useState<ExpensePrefill | null>(null);
  const inflight = useRef<AbortController | null>(null);

  // On a group switch, discard any pending response for the old group.
  const load = useCallback(async (groupId?: string) => {
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    try {
      const h = await api.home(groupId, controller.signal);
      if (!controller.signal.aborted) {
        setHome(h);
        setError(null);
      }
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      setError((err as ApiError).message);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => inflight.current?.abort();
  }, [load]);

  const refresh = useCallback(() => load(home?.activeGroupId ?? undefined), [load, home?.activeGroupId]);

  if (!home) {
    return error ? <p className="error">{error}</p> : <p className="muted center">Loading…</p>;
  }

  if (home.groups.length === 0) {
    return (
      <GroupSetup
        onDone={(g) => {
          onMeChange({ ...me, defaultGroupId: me.defaultGroupId ?? g.groupId });
          void load(g.groupId);
        }}
      />
    );
  }

  const group = home.groups.find((g) => g.groupId === home.activeGroupId) ?? null;
  const names = new Map((group?.members ?? []).map((m) => [m.userId, m.displayName]));
  const isOwner = group?.ownerId === me.userId;

  async function makeDefault() {
    if (!group) return;
    try {
      const updated = await api.setDefaultGroup(group.groupId);
      onMeChange(updated);
      setNotice(`${group.name} is now your default group.`);
      await refresh();
    } catch (err) {
      setError((err as ApiError).message);
    }
  }

  return (
    <div className="home">
      <div className="groupbar card">
        <label className="group-select">
          <span className="sr-only">Group</span>
          <select
            value={home.activeGroupId ?? ''}
            onChange={(e) => {
              setPanel('none');
              setView('overview');
              setNotice(null);
              void load(e.target.value);
            }}
          >
            {home.groups.map((g) => (
              <option key={g.groupId} value={g.groupId}>
                {g.name}
                {g.groupId === home.defaultGroupId ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </label>
        {group && group.groupId !== home.defaultGroupId && (
          <button className="link" onClick={makeDefault}>
            Make default
          </button>
        )}
        <div className="spacer" />
        {group && (
          <span className="members" title={group.members.map((m) => m.displayName).join(', ')}>
            {group.members.length} member{group.members.length === 1 ? '' : 's'}
          </span>
        )}
        <button className="secondary" onClick={() => setPanel(panel === 'setup' ? 'none' : 'setup')}>
          New / join group
        </button>
        {isOwner && (
          <button className="secondary" onClick={() => setPanel(panel === 'invite' ? 'none' : 'invite')}>
            Invite
          </button>
        )}
        {group && (
          <button
            className="primary"
            onClick={() => {
              setPrefill(null);
              setPanel(panel === 'expense' ? 'none' : 'expense');
            }}
          >
            + Expense
          </button>
        )}
      </div>

      {notice && (
        <p className="notice" role="status">
          {notice}
          <button className="link" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}
      {error && <p className="error">{error}</p>}

      {panel === 'setup' && (
        <GroupSetup
          compact
          onDone={(g) => {
            setPanel('none');
            setNotice(`You are now in ${g.name}.`);
            void load(g.groupId);
          }}
        />
      )}
      {panel === 'invite' && group && <InvitePanel group={group} onClose={() => setPanel('none')} />}
      {panel === 'expense' && group && (
        <ExpenseForm
          key={`${group.groupId}:${prefill?.recurringKey ?? ''}`}
          group={group}
          prefill={prefill}
          meId={me.userId}
          onCancel={() => setPanel('none')}
          onStale={refresh}
          onSaved={async (e) => {
            setPanel('none');
            setNotice(`Saved “${e.title}” for ${euro(e.amountMinor)}.`);
            await refresh();
          }}
        />
      )}

      {group && view === 'history' && <HistoryView key={group.groupId} group={group} meId={me.userId} onBack={() => setView('overview')} />}

      {group && home.balances && view === 'overview' && (
        <>
          <div className="summary">
            <div className="card stat">
              <div className="label">You owe</div>
              <div className={`value ${home.balances.myPayableMinor ? 'owe' : ''}`}>{euro(home.balances.myPayableMinor)}</div>
            </div>
            <div className="card stat">
              <div className="label">You are owed</div>
              <div className={`value ${home.balances.myReceivableMinor ? 'owed' : ''}`}>{euro(home.balances.myReceivableMinor)}</div>
            </div>
          </div>

          <InsightsCard
            groupId={group.groupId}
            version={group.version}
            onAddBill={(r, title) => {
              setPrefill({ title, category: 'UTILITIES', recurringKey: r.recurringKey });
              setPanel('expense');
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
          />

          <div className="grid-main">
            <BalancesCard
              balances={home.balances}
              group={group}
              meId={me.userId}
              names={names}
              onSettled={async (msg) => {
                setNotice(msg);
                await refresh();
              }}
              onConflict={async (msg) => {
                setNotice(msg);
                await refresh();
              }}
            />
            <section className="card">
              <div className="row between">
                <h2>Recent activity</h2>
                <button className="link" onClick={() => setView('history')}>
                  Full history →
                </button>
              </div>
              <EntryList entries={home.recent} names={names} meId={me.userId} />
            </section>
          </div>
        </>
      )}
    </div>
  );
}

function BalancesCard({
  balances,
  group,
  meId,
  names,
  onSettled,
  onConflict,
}: {
  balances: Balances;
  group: Group;
  meId: string;
  names: Map<string, string>;
  onSettled: (message: string) => Promise<void>;
  onConflict: (message: string) => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const intent = useIntentKey();
  const who = (id: string) => (id === meId ? 'You' : (names.get(id) ?? 'Former member'));

  async function settle(d: Debt) {
    const name = who(d.toUserId);
    const ok = window.confirm(
      `Confirm that you have paid ${name} ${euro(d.amountMinor)} in full, outside the app?\n\nThis records your declaration. No money moves and ${name} is not asked to confirm.`,
    );
    if (!ok) return;
    const body = { toUserId: d.toUserId, expectedVersion: balances.version, expectedAmountMinor: d.amountMinor };
    setBusy(d.toUserId);
    setError(null);
    try {
      await api.settle(group.groupId, body, intent.get(JSON.stringify(body)));
      intent.reset();
      await onSettled(`Recorded: you paid ${name} ${euro(d.amountMinor)}.`);
    } catch (err) {
      const e = err as ApiError;
      if (e.status !== 0) intent.reset();
      if (e.status === 409) await onConflict('Balances changed since you opened them. They are refreshed. Check the amount and confirm again.');
      else setError(e.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card">
      <h2>Who owes whom</h2>
      {balances.debts.length === 0 ? (
        <p className="muted">Everyone is settled up.</p>
      ) : (
        <ul className="debts">
          {balances.debts.map((d) => {
            const mine = d.fromUserId === meId;
            return (
              <li key={`${d.fromUserId}-${d.toUserId}`} className={mine ? 'mine' : d.toUserId === meId ? 'to-me' : ''}>
                <span>
                  <strong>{who(d.fromUserId)}</strong> {mine ? 'owe' : 'owes'} <strong>{d.toUserId === meId ? 'you' : who(d.toUserId)}</strong>
                </span>
                <span className="amount">{euro(d.amountMinor)}</span>
                {mine && (
                  <button className="primary small" disabled={busy !== null} onClick={() => void settle(d)}>
                    {busy === d.toUserId ? 'Recording…' : `Settle ${euro(d.amountMinor)} with ${who(d.toUserId)}`}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="hint">Only the person who owes can confirm a settlement. Debts are not combined across people.</p>
      {error && <p className="error">{error}</p>}
    </section>
  );
}

function InvitePanel({ group, onClose }: { group: Group; onClose: () => void }) {
  const [invite, setInvite] = useState<Invitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function create() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setInvite(await api.invite(group.groupId));
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack">
      <div className="row between">
        <h2>Invite to {group.name}</h2>
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="hint">
        Each code works once and expires after 24 hours. Share it privately (not in a public link). The new member will see the
        full history.
      </p>
      {invite ? (
        <>
          <div className="token-box">
            <code>{invite.inviteToken}</code>
            <button
              className="secondary small"
              onClick={async () => {
                await navigator.clipboard.writeText(invite.inviteToken);
                setCopied(true);
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <p className="hint">
            Shown only once. Expires {new Date(invite.expiresAt).toLocaleString('en-IE', { timeZone: 'Europe/Dublin' })}.
          </p>
          <button className="secondary" disabled={busy} onClick={create}>
            Create another code
          </button>
        </>
      ) : (
        <button className="primary" disabled={busy} onClick={create}>
          {busy ? 'Creating…' : 'Create invitation code'}
        </button>
      )}
      {error && <p className="error">{error}</p>}
    </section>
  );
}
