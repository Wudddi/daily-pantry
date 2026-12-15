import test from 'node:test';
import assert from 'node:assert/strict';
import { planningBrief, planningDate, readPlanningMemory } from '../lib/plan-guidance.mjs';

const date = '2026-04-24';
const change = {
  kind: 'amount', slot: 'lunch',
  before: { itemId: 'bread', name: 'Bread', quantity: 100, unit: 'g' },
  after: { itemId: 'bread', name: 'Bread', quantity: 60, unit: 'g' },
};
const state = () => ({
  revision: 5, items: [{ id: 'bread', name: 'Bread', status: 'available', quantity: 400,
    planningIntent: { kind: 'reserve', note: 'For toast', until: date } }],
  planningMemory: {
    feedbackEntries: [
      { key: 'edit-3', date, scope: 'observation', changes: [change] },
      { key: 'edit-2', date: '2026-04-23', scope: 'observation', changes: [{ ...change, stockConstrained: true }] },
      { key: 'edit-1', date: '2026-04-22', scope: 'observation', changes: [change] },
    ],
    feedbackRules: [{ key: 'specific', scope: 'day', date, reason: 'Smaller lunch', change }],
  },
});

test('planning guidance retains exact portions, dates and scope without promoting observation history', () => {
  const original = state();
  const today = planningBrief(original, date, date);
  assert.deepEqual(today.active[0].change, change);
  assert.deepEqual(today.suggestions, [], 'an active rule covers this suggestion');
  assert.deepEqual(today.recentEdits.map(row => row.key), ['edit-3']);
  assert.equal(today.itemUses[0].note, 'For toast');
  const tomorrow = planningBrief(original, '2026-04-25', date);
  assert.equal(tomorrow.active.length, 0);
  assert.equal(tomorrow.itemUses.length, 0);
  assert.equal(tomorrow.suggestions[0].dates.length, 2);
  assert.deepEqual(tomorrow.recentEdits.map(row => row.key), ['edit-3', 'edit-1']);
  assert.deepEqual(original, state());
});

test('the compact brief flags omissions and full reads page through a single revision', () => {
  const data = state();
  data.planningMemory.feedbackRules = Array.from({ length: 24 }, (_, index) =>
    ({ key: 'rule-' + index, date, scope: 'lasting', reason: 'x'.repeat(280),
      change: { ...change, before: { ...change.before, itemId: 'bread-' + index }, after: { ...change.after, itemId: 'bread-' + index } } }));
  const brief = planningBrief(data, date, date);
  assert.ok(brief.omitted.active > 0);
  assert.equal(brief.active.length + brief.omitted.active, 24);
  const first = readPlanningMemory(data, { date, section: 'active' });
  const continuation = { date, section: 'active', cursor: first.nextCursor, expectedRevision: first.revision };
  const next = readPlanningMemory(data, continuation);
  assert.deepEqual(first.entries.concat(next.entries), data.planningMemory.feedbackRules);
  assert.equal(next.nextCursor, null);
  data.revision++;
  assert.throws(() => readPlanningMemory(data, continuation), { code: 'REVISION_CONFLICT' });
  assert.throws(() => planningDate('2026-02-29'), { status: 400 });
});
