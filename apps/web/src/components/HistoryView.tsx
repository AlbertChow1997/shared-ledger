import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../api';
import type { Entry, Group } from '../types';
import { EntryList } from './EntryList';

/** Full history, newest first. The cursor keeps pages stable while others add entries. */
export function HistoryView({ group, meId, onBack }: { group: Group; meId: string; onBack: () => void }) {
  const [items, setItems] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = new Map(group.members.map((m) => [m.userId, m.displayName]));

  const loadMore = useCallback(
    async (from: string | null) => {
      setBusy(true);
      setError(null);
      try {
        const page = await api.entries(group.groupId, from ?? undefined, 20);
        setItems((prev) => (from ? [...prev, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setDone(page.nextCursor === null);
      } catch (err) {
        setError((err as ApiError).message);
      } finally {
        setBusy(false);
      }
    },
    [group.groupId],
  );

  useEffect(() => {
    void loadMore(null);
  }, [loadMore]);

  return (
    <section className="card">
      <div className="row between">
        <h2>History · {group.name}</h2>
        <div className="row">
          <button className="link" onClick={() => void loadMore(null)}>
            Refresh
          </button>
          <button className="link" onClick={onBack}>
            Back
          </button>
        </div>
      </div>
      <EntryList entries={items} names={names} meId={meId} />
      {error && <p className="error">{error}</p>}
      {!done && (
        <button className="secondary" disabled={busy} onClick={() => void loadMore(cursor)}>
          {busy ? 'Loading…' : 'Load older entries'}
        </button>
      )}
      {done && items.length > 0 && <p className="muted center">Start of history · {items.length} entries</p>}
    </section>
  );
}
