import { useEffect, useState } from 'react';
import { ApiError, api } from '../api';
import { categoryLabel, euro, todayDublin } from '../money';
import type { Insight, Reminder } from '../types';

const REASONS: Record<NonNullable<Insight['reason']>, string> = {
  UNAVAILABLE: 'The reminder model is offline.',
  TIMEOUT: 'The reminder model took too long to answer.',
  INVALID_OUTPUT: 'The reminder model gave an answer that failed validation.',
  PROBE_FAILED: 'The reminder model failed its latest quality check, so reminders are paused until it passes again.',
};

const humanKey = (key: string) => {
  const words = key.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const longDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString('en-IE', { day: 'numeric', month: 'long', timeZone: 'UTC' });
};

interface Props {
  groupId: string;
  /** Group version; a new version reloads the report. */
  version: number;
  onAddBill: (reminder: Reminder, title: string) => void;
}

export function InsightsCard({ groupId, version, onAddBill }: Props) {
  const [insight, setInsight] = useState<Insight | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asOf, setAsOf] = useState<string>('');

  useEffect(() => {
    let current = true;
    setError(null);
    api
      .insights(groupId, asOf || undefined)
      .then((i) => current && setInsight(i))
      .catch((err) => current && setError((err as ApiError).message));
    return () => {
      current = false;
    };
  }, [groupId, version, asOf]);

  return (
    <section className="card insights">
      <div className="row between">
        <h2>Last 30 days</h2>
        <label className="asof">
          <span className="muted">Report date</span>
          <input type="date" value={asOf || insight?.asOf || ''} max={todayDublin()} onChange={(e) => setAsOf(e.target.value)} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      {!insight && !error && <p className="muted">Loading…</p>}
      {insight && (
        <>
          <p className="narrative">{insight.narrative}</p>
          {insight.totals.categories.length > 0 && (
            <ul className="cats">
              {insight.totals.categories.map((c) => (
                <li key={c.category}>
                  <span className={`dot cat-${c.category.toLowerCase()}`} aria-hidden />
                  {categoryLabel(c.category)} <strong>{euro(c.totalMinor)}</strong>
                </li>
              ))}
            </ul>
          )}

          {insight.mode === 'TOTALS_ONLY' ? (
            <div className="warn">
              <strong>Reminders unavailable.</strong> {insight.reason ? REASONS[insight.reason] : ''} Totals above come straight from the
              ledger and are unaffected. No assessment was made, so missing bills may not be shown.
            </div>
          ) : insight.reminders.length === 0 ? (
            <p className="muted">
              No missing recurring bills found.
              {insight.insufficientSeries ? ` ${insight.insufficientSeries} recurring bill${insight.insufficientSeries === 1 ? '' : 's'} need more history (3 consecutive months).` : ''}
            </p>
          ) : (
            <ul className="reminders">
              {insight.reminders.map((r) => (
                <li key={r.recurringKey}>
                  <div>
                    <strong>{humanKey(r.recurringKey)}</strong> usually appears around {longDate(r.expectedOn)}. No entry was found by{' '}
                    {longDate(insight.asOf)}. Check before adding it.
                    <div className="hint">
                      Based on {r.historyMonths} months of history · {r.graceDays}-day grace period · {insight.modelVersion}
                    </div>
                  </div>
                  <button className="secondary small" onClick={() => onAddBill(r, humanKey(r.recurringKey))}>
                    Add it
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="hint">Reminders are suggestions for people to check. The app never adds an expense by itself.</p>
        </>
      )}
    </section>
  );
}
