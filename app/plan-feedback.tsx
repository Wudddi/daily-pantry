"use client";

import { useRef, useState, type FormEvent } from 'react';
import { ChevronDown } from 'lucide-react';
import { canonicalLocalDate } from '@/lib/calendar-date.mjs';
import { foodDisplayAmount } from '@/lib/food-display-amount.mjs';
import { uiText } from '@/lib/ui-language.mjs';
import {
  readPlanFeedback, type FeedbackChange, type FeedbackItem, type FeedbackMemory,
  type FeedbackReview, type FeedbackScope,
} from '@/lib/plan-feedback.mjs';
import type { FoodItem } from '@/lib/inventory-types';
import './plan-feedback.css';

type Props = {
  state: { items?: FoodItem[]; planningMemory?: FeedbackMemory };
  date: string;
  busy: boolean;
  mutate: (action: string, payload: Record<string, unknown>, message: string) => Promise<boolean>;
};
type ReviewSource = { key: string; date: string; changes: FeedbackChange[]; reason?: string };
const slots = {
  breakfast: uiText("Breakfast"), lunch: uiText("Lunch"), dinner: uiText("Dinner"),
  snack: uiText("Snack"), other: uiText("Other"),
};
const scopes = {
  day: uiText("This menu date only"), phase: uiText("Temporary preference"),
  lasting: uiText("Ongoing preference"), purpose: uiText("Ingredient purpose"),
};

function describe(item?: FeedbackItem) {
  if (!item) return uiText("Unscheduled");
  return item.quantity == null ? item.name : item.name + ' ' + foodDisplayAmount(item).text;
}

function changeText(change: FeedbackChange) {
  const { kind, slot, toSlot, before, after } = change;
  const meal = slots[slot] + ' · ';
  if (kind === 'add') return meal + uiText("Add ") + describe(after);
  if (kind === 'remove') return meal + uiText("Remove ") + describe(before);
  if (kind === 'move' && toSlot) return meal + describe(before) + uiText(" moved to ") + slots[toSlot];
  if ((kind === 'amount' || kind === 'recipe') && after && before?.name === after.name) {
    return meal + describe(before) + ' → ' + foodDisplayAmount(after).text;
  }
  return meal + describe(before) + ' → ' + describe(after);
}

function FeedbackEditor({ source, items, busy, onSave, onCancel }: {
  source: ReviewSource;
  items: FoodItem[];
  busy: boolean;
  onSave: (review: FeedbackReview) => void;
  onCancel: () => void;
}) {
  const [scope, setScope] = useState<FeedbackScope>('phase');
  const [wording, setWording] = useState(source.reason ?? source.changes.map(changeText).join(' · '));
  const [purpose, setPurpose] = useState('');
  const [until, setUntil] = useState('');
  const affected = new Set(source.changes.flatMap(change => [change.before?.itemId, change.after?.itemId]));
  const choices = items.filter(item => item.category !== 'supplement' && affected.has(item.id));
  const [itemId, setItemId] = useState(choices.length === 1 ? choices[0].id : '');
  const isPurpose = scope === 'purpose';
  const message = isPurpose ? purpose : wording;
  const limit = isPurpose ? 240 : 300;
  const canExpire = isPurpose || scope === 'phase';
  const today = canonicalLocalDate();
  const start = source.date > today ? source.date : today;
  const invalid = busy || !message.trim() || message.length > limit ||
    (isPurpose && !choices.some(item => item.id === itemId)) || (canExpire && !!until && until < start);
  function save(event: FormEvent) {
    event.preventDefault();
    if (invalid) return;
    onSave({
      key: source.key, decision: 'accept', scope, wording: message.trim(),
      ...(canExpire && until ? { until } : {}), ...(isPurpose ? { itemId } : {}),
    });
  }
  return <form className="feedback-editor" onSubmit={save}>
    <label>
      {uiText("When should Chat use this?")}
      <span className="feedback-select">
        <select value={scope} disabled={busy} onChange={event => setScope(event.target.value as FeedbackScope)}>
          <option value="phase">{scopes.phase}</option>
          <option value="lasting">{scopes.lasting}</option>
          <option value="day">{scopes.day} · {source.date}</option>
          {choices.length > 0 && <option value="purpose">{scopes.purpose}</option>}
        </select>
        <ChevronDown size={16} aria-hidden="true" />
      </span>
    </label>
    {canExpire && <label>
      {scope === 'phase' ? uiText("End date (14 days if blank)") : uiText("Apply through (optional)")}
      <input type="date" min={start} value={until} disabled={busy} onChange={event => setUntil(event.target.value)} />
    </label>}
    {isPurpose && <label className="feedback-wide">
      {uiText("Ingredient to set aside")}
      <span className="feedback-select">
        <select required value={itemId} disabled={busy} onChange={event => setItemId(event.target.value)}>
          <option value="">{uiText("Choose an ingredient")}</option>
          {choices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <ChevronDown size={16} aria-hidden="true" />
      </span>
    </label>}
    <label className="feedback-wide">
      {isPurpose ? uiText("Save this ingredient for") : uiText("What should Chat remember?")}
      <textarea rows={2} required value={message} maxLength={limit} disabled={busy}
        placeholder={isPurpose ? uiText("For example, save this for cheesecake") : uiText("Describe what works for you")}
        onChange={event => isPurpose ? setPurpose(event.target.value) : setWording(event.target.value)} />
    </label>
    {message.length > limit && <p role="alert" className="feedback-wide feedback-error">{uiText("Shorten this note to save it.")} {message.length}/{limit}</p>}
    <div className="feedback-actions feedback-wide">
      <button type="submit" className="feedback-confirm" disabled={invalid}>{uiText("Save preference")}</button>
      <button type="button" disabled={busy} onClick={onCancel}>{uiText("Cancel")}</button>
    </div>
  </form>;
}

export default function PlanFeedback({ state, date, busy, mutate }: Props) {
  const { recent, suggestions, active, overridden } = readPlanFeedback(state.planningMemory, date);
  const [editingKey, setEditing] = useState('');
  const [showAll, setShowAll] = useState(false);
  const visibleEntries = showAll ? recent : recent.slice(0, 5);
  const activeKeys = new Set([...active, ...overridden].map(rule => rule.key));
  const canReview = (row: typeof recent[number]) => row.scope === 'observation' && row.changes.some(change => !change.reviewed);
  const editing = suggestions.some(row => row.key === editingKey)
    || visibleEntries.some(row => row.key === editingKey && canReview(row)) ? editingKey : '';
  const [error, setError] = useState('');
  const writing = useRef(false);
  const items = state.items ?? [];
  async function review(input: FeedbackReview) {
    if (busy || writing.current) return;
    writing.current = true;
    setError('');
    try {
      const messages = {
        accept: uiText("Planning preference saved"), dismiss: uiText("Suggestion dismissed"),
        forget: uiText("Planning feedback removed"),
      };
      const saved = await mutate('review_plan_feedback', { ...input }, messages[input.decision]);
      if (saved) setEditing('');
      else setError(uiText("Save result is unconfirmed. Refresh to verify."));
    } catch (cause) {
      setError(cause instanceof Error ? uiText(cause.message) : uiText("Save result is unconfirmed. Refresh to verify."));
    } finally {
      writing.current = false;
    }
  }
  function actions(source: ReviewSource, suggestion = false) {
    if (editing === source.key) {
      return <FeedbackEditor key={source.key} source={source} items={items} busy={busy}
        onCancel={() => setEditing('')} onSave={review} />;
    }
    return <div className="feedback-actions">
      <button type="button" className={suggestion ? 'feedback-confirm' : ''} disabled={busy || !!editing}
        onClick={() => setEditing(source.key)}>{uiText("Set preference")}</button>
      <button type="button" disabled={busy || !!editing}
        onClick={() => void review({ decision: suggestion ? 'dismiss' : 'forget', key: source.key })}>
        {suggestion ? uiText("Dismiss suggestion") : uiText("Forget edit")}
      </button>
    </div>;
  }
  function recentActions(entry: typeof recent[number]) {
    if (activeKeys.has(entry.key)) return null;
    if (canReview(entry)) return actions({ ...entry, changes: entry.changes.filter(change => !change.reviewed) });
    return <button type="button" disabled={busy || !!editing}
      onClick={() => void review({ decision: 'forget', key: entry.key })}>{uiText("Forget edit")}</button>;
  }
  function ruleRow(rule: typeof active[number]) {
    return <div className="feedback-row" key={rule.key}>
      <div className="feedback-main">
        <p className="feedback-meta">
          <span>{scopes[rule.scope]}</span>
          {rule.until && <span>{uiText("Through ")}{rule.until}</span>}
          {rule.itemId && <span>{items.find(item => item.id === rule.itemId)?.name}</span>}
        </p>
        <p className="feedback-change">{rule.reason}</p>
        {rule.change && rule.reason !== changeText(rule.change) && <p className="feedback-note">{changeText(rule.change)}</p>}
      </div>
      <button type="button" disabled={busy || !!editing}
        onClick={() => void review({ decision: 'forget', key: rule.key })}>{uiText("Forget preference")}</button>
    </div>;
  }
  if (!recent.length && !suggestions.length && !active.length) {
    return <p className="plan-feedback">{uiText("After you adjust a saved menu, changes appear here. Repeated edits become suggestions you can review.")}</p>;
  }
  return <div className="plan-feedback">
    {suggestions.length > 0 && <section>
      <h3>{uiText("Repeated changes")}</h3>
      {suggestions.map(({ key, dates, change }) => <div className="feedback-row" key={key}>
        <div className="feedback-main">
          <p className="feedback-meta">{dates.length}{uiText(" menu days with this change")}</p>
          <p className="feedback-change">{changeText(change)}</p>
        </div>
        {actions({ key, date: dates[0], changes: [change] }, true)}
      </div>)}
    </section>}
    {active.length > 0 && <section>
      <h3>{uiText("Preferences in effect")} · {date}</h3>
      {active.map(ruleRow)}
      {overridden.length > 0 && <details>
        <summary>{uiText("Saved preferences overridden on this date")} · {overridden.length}</summary>
        {overridden.map(ruleRow)}
      </details>}
    </section>}
    {recent.length > 0 && <section>
      <h3>{uiText("Recent menu edits")}</h3>
      {visibleEntries.map(entry => <div className="feedback-row" key={entry.key}>
        <div className="feedback-main">
          <p className="feedback-meta"><span>{entry.date}</span>
            {entry.scope !== 'observation' && <span>{scopes[entry.scope]}</span>}
          </p>
          {entry.changes.map((change, index) => <p className="feedback-change" key={index}>{changeText(change)}</p>)}
          {entry.scope === 'observation' && entry.changes.some(change => change.stockConstrained) &&
            <p className="feedback-note">{uiText("Changes due to short stock do not count toward suggestions.")}</p>}
          {!!entry.omittedChanges && <p className="feedback-note">+{entry.omittedChanges}{uiText(" other changes")}</p>}
          {entry.reason && <p className="feedback-note">{entry.reason}</p>}
        </div>
        {recentActions(entry)}
      </div>)}
      {recent.length > 5 && <button type="button" disabled={!!editing} onClick={() => setShowAll(!showAll)}>
        {showAll ? uiText("Show fewer edits") : uiText("Show all edits")}
      </button>}
    </section>}
    {error && <p role="alert" className="feedback-error">{error}</p>}
  </div>;
}
