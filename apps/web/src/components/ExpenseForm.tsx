import { type FormEvent, useMemo, useState } from 'react';
import { ApiError, api } from '../api';
import { useIntentKey } from '../hooks';
import { categoryLabel, euro, parseEuro, splitEqually, todayDublin } from '../money';
import { CATEGORIES, type Category, type Expense, type Group } from '../types';

export interface ExpensePrefill {
  title: string;
  category: Category;
  recurringKey: string;
}

interface Props {
  group: Group;
  prefill?: ExpensePrefill | null;
  meId: string;
  onSaved: (expense: Expense) => void;
  onStale: () => Promise<void>;
  onCancel: () => void;
}

export function ExpenseForm({ group, prefill, meId, onSaved, onStale, onCancel }: Props) {
  const today = todayDublin();
  const [title, setTitle] = useState(prefill?.title ?? '');
  const [category, setCategory] = useState<Category>(prefill?.category ?? 'GROCERIES');
  const [amount, setAmount] = useState('');
  const [occurredOn, setOccurredOn] = useState(today);
  const [everyone, setEveryone] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(group.members.map((m) => m.userId)));
  const [recurringKey, setRecurringKey] = useState(prefill?.recurringKey ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intent = useIntentKey();

  const names = useMemo(() => new Map(group.members.map((m) => [m.userId, m.displayName])), [group.members]);
  const amountMinor = parseEuro(amount);
  const participants = everyone ? group.members.map((m) => m.userId) : group.members.map((m) => m.userId).filter((id) => selected.has(id));
  const preview = amountMinor ? splitEqually(amountMinor, participants) : [];
  const keyValid = recurringKey === '' || /^[a-z0-9_-]{1,40}$/.test(recurringKey);
  const canSave =
    !busy && title.trim() !== '' && amountMinor !== null && amountMinor >= 1 && amountMinor <= 100_000_000 && participants.length > 0 && keyValid && occurredOn <= today;

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!canSave || amountMinor === null) return;
    const body = {
      title: title.trim(),
      category,
      amountMinor,
      occurredOn,
      expectedVersion: group.version,
      ...(everyone ? {} : { participantIds: participants }),
      ...(recurringKey ? { recurringKey } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      const expense = await api.createExpense(group.groupId, body, intent.get(JSON.stringify(body)));
      intent.reset();
      onSaved(expense);
    } catch (err) {
      const e = err as ApiError;
      if (e.status !== 0) intent.reset();
      if (e.code === 'STALE_VERSION') {
        await onStale();
        setError('The group changed while you were typing (a new entry or member). Check the preview and save again.');
      } else {
        setError(e.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack expense-form" onSubmit={submit}>
      <div className="row between">
        <h2>Add an expense</h2>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <p className="hint">You are the payer. Everyone in the group can read this entry.</p>

      <div className="grid2">
        <label>
          What for
          <input required maxLength={100} placeholder="Groceries" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Amount (€)
          <input inputMode="decimal" required placeholder="10.00" value={amount} onChange={(e) => setAmount(e.target.value)} />
          {amount && amountMinor === null && <span className="error-inline">Use a number like 10 or 10.50</span>}
        </label>
        <label>
          Category
          <select value={category} onChange={(e) => setCategory(e.target.value as Category)}>
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Date
          <input type="date" required max={today} value={occurredOn} onChange={(e) => setOccurredOn(e.target.value)} />
        </label>
      </div>

      <fieldset className="participants">
        <legend>Split between</legend>
        <label className="check">
          <input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />
          Everyone ({group.members.length})
        </label>
        {!everyone && (
          <div className="chips">
            {group.members.map((m) => (
              <label key={m.userId} className={`chip ${selected.has(m.userId) ? 'on' : ''}`}>
                <input type="checkbox" checked={selected.has(m.userId)} onChange={() => toggle(m.userId)} />
                {m.userId === meId ? `${m.displayName} (you)` : m.displayName}
              </label>
            ))}
          </div>
        )}
        {!everyone && participants.length === 0 && <span className="error-inline">Select at least one person.</span>}
      </fieldset>

      <label>
        Recurring bill key <span className="muted">(optional)</span>
        <input placeholder="internet" maxLength={40} value={recurringKey} onChange={(e) => setRecurringKey(e.target.value.toLowerCase())} />
        <span className={keyValid ? 'hint' : 'error-inline'}>
          Use the same key every month (lowercase letters, digits, - or _) so missing bills can be spotted.
        </span>
      </label>

      <div className="preview">
        <div className="preview-title">Preview</div>
        {preview.length === 0 ? (
          <p className="muted">Enter an amount to see each share.</p>
        ) : (
          <ul>
            {preview.map((s) => (
              <li key={s.userId}>
                <span>{s.userId === meId ? 'You' : names.get(s.userId)}</span>
                <span>{euro(s.amountMinor)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error && <p className="error">{error}</p>}
      <button className="primary" disabled={!canSave}>
        {busy ? 'Saving…' : amountMinor ? `Save ${euro(amountMinor)}` : 'Save'}
      </button>
    </form>
  );
}
