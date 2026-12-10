import { categoryLabel, euro, formatDate } from '../money';
import type { Entry } from '../types';

export function EntryList({ entries, names, meId }: { entries: Entry[]; names: Map<string, string>; meId: string }) {
  const who = (id: string) => (id === meId ? 'You' : (names.get(id) ?? 'Former member'));

  if (entries.length === 0) return <p className="muted">No entries yet. Add the first expense.</p>;

  return (
    <ul className="entries">
      {entries.map((e) =>
        e.type === 'SETTLEMENT' ? (
          <li key={e.entryId} className="entry settlement">
            <div className="badge" aria-hidden>
              ⇄
            </div>
            <div className="body">
              <div className="title">
                {who(e.fromUserId)} paid {e.toUserId === meId ? 'you' : who(e.toUserId)}
              </div>
              <div className="meta">Settlement · declared {formatDate(e.createdAt)} · no money moved in the app</div>
            </div>
            <div className="amount">{euro(e.amountMinor)}</div>
          </li>
        ) : (
          <li key={e.entryId} className="entry">
            <div className={`badge cat-${e.category.toLowerCase()}`} aria-hidden>
              {e.category.charAt(0)}
            </div>
            <div className="body">
              <div className="title">
                {e.title}
                {e.recurringKey && <span className="tag">↻ {e.recurringKey}</span>}
              </div>
              <div className="meta">
                {who(e.paidBy)} paid · {formatDate(e.occurredOn)} · {categoryLabel(e.category)}
              </div>
              <div className="shares">
                {e.shares.map((s) => `${who(s.userId)} ${euro(s.amountMinor)}`).join(' · ')}
              </div>
            </div>
            <div className="amount">
              {euro(e.amountMinor)}
              <span className="mine">{myShareText(e.shares, e.paidBy, meId)}</span>
            </div>
          </li>
        ),
      )}
    </ul>
  );
}

function myShareText(shares: { userId: string; amountMinor: number }[], paidBy: string, meId: string): string {
  const mine = shares.find((s) => s.userId === meId);
  if (!mine) return paidBy === meId ? 'you paid, not sharing' : 'not shared with you';
  return `your share ${euro(mine.amountMinor)}`;
}
