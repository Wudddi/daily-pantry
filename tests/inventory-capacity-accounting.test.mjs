import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { inventoryCapacity } from '../lib/inventory-capacity.mjs';
import { checkAllMeals } from './fixtures/checked-menu.mjs';

const date = '2026-03-10', planId = 'fixture-' + date;
const initial = '2026-03-09T13:00:00.000Z';
const morning = date + 'T13:00:00.000Z';
const afternoon = date + 'T19:00:00.000Z';
const midnight = '2026-03-11T04:00:00.000Z';
const item = (state, id) => state.items.find(row => row.id === id);
const credit = (state, id) => state.plans[0].accountedDebits.find(row => row.itemId === id);
const mutate = (state, action, data, at = morning) => applyMutation(state, {
  action, expectedRevision: state.revision, operationId: 'fixture-' + state.revision, ...data,
}, at);

function fixture(count = 2) {
  const food = (id, quantity, extra) => validateItem({
    id, quantity, name: 'Example ' + id, unit: 'g', category: 'staple', ...extra,
  }, initial);
  return {
    schemaVersion: 1, revision: 0, updatedAt: initial, preferences: [], plans: [], events: [], operationIds: [],
    items: [food('oats', 100), food('rice', 800),
      ...Array.from({ length: count - 2 }, (_, i) => food('old-' + i, i % 2 ? 20 : 0, {
        ...(i % 2 ? { status: 'archived' } : {}), notes: 'Original lot ' + i,
      }))],
    dailyMenuSettlementPolicy: {
      version: 1, enabled: true, timeZone: 'America/Toronto', startsOn: date,
      updatedAt: initial, sourceText: 'Fixture authorization for end-of-day settlement',
    },
  };
}

function withEarlyReport() {
  const plan = {
    id: planId, date, title: 'Example menu',
    meals: ['breakfast', 'lunch', 'dinner'].map((slot, index) => ({
      id: slot, slot, title: slot,
      plannedItems: [{ id: slot + '-line', itemId: index ? 'rice' : 'oats', quantity: 100, unit: 'g' }],
    })),
  };
  const state = checkAllMeals(mutate(fixture(400), 'save_meal_plan_draft', { plan }));
  return mutate(state, 'record_meal_intake', { planId, meals: [
    { mealId: 'breakfast', mode: 'complete', entries: [entry('oats', 100)] },
    { mealId: 'lunch', mode: 'append', entries: [entry('rice', 60)] },
  ] });
}

const entry = (itemId, quantity) => ({
  id: itemId + '-report', itemId, quantity, unit: 'g', sourceText: 'Explicit fixture portion ' + quantity,
});
const batch = id => ({ id, name: 'Example fresh batch', quantity: 80, category: 'prepared', unit: 'g' });
const settle = state => mutate(state, 'settle_daily_menu', {
  planId, effectiveDate: date, policyStartDate: date, confirmed: true,
}, midnight);

test('crossing 400 preserves old rows and credits, and midnight deducts only the outstanding portions', () => {
  const early = withEarlyReport(), before = structuredClone(early);
  assert.equal(item(early, 'oats').status, 'depleted');
  assert.equal(item(early, 'rice').quantity, 740);
  let state = mutate(early, 'upsert', { item: batch('batch-401') }, afternoon);
  assert.equal(state.items.length, 401);
  assert.deepEqual(inventoryCapacity(state.items), { limit: 10000, total: 401, current: 2, history: 399, remaining: 9599 });
  assert.deepEqual(state.items.slice(0, 400), before.items);
  assert.deepEqual(state.plans, before.plans);
  assert.deepEqual(state.events.slice(0, -1), before.events);
  assert.deepEqual(state.operationIds.slice(0, -1), before.operationIds);
  assert.deepEqual(early, before);
  // Products still match their historical ID even when planning hides them.
  for (const id of ['oats', 'old-1']) {
    const original = item(state, id);
    assert.throws(() => mutate(state, 'upsert', {
      item: { ...original, id: 'duplicate-' + id, quantity: 300, status: 'available' },
    }, afternoon), error => error.code === 'DUPLICATE_PRODUCT' && error.candidates.some(row => row.id === id));
  }
  state = mutate(state, 'restock', { itemId: 'oats', quantity: 450 }, afternoon);
  const physical = structuredClone(item(state, 'oats'));
  state = settle(state);
  assert.deepEqual(item(state, 'oats'), physical);
  assert.deepEqual(inventoryCapacity(state.items), { limit: 10000, total: 401, current: 3, history: 398, remaining: 9599 });
  assert.deepEqual(credit(state, 'oats'), credit(before, 'oats'));
  assert.equal(credit(state, 'rice').quantity, 200);
  assert.equal(item(state, 'rice').quantity, 600);
  assert.deepEqual(state.plans[0].meals, before.plans[0].meals);
  assert.deepEqual(state.items.slice(2, 400), before.items.slice(2));
  assert.deepEqual(state.dailyMenuSettlementPolicy, before.dailyMenuSettlementPolicy);
  assert.strictEqual(settle(state), state);
  assert.throws(() => mutate(state, 'consume', { id: 'rice', quantity: 60 }, midnight),
    { code: 'MEAL_INTAKE_REQUIRED' });
});

test('a full catalogue permits reactivation and real consumption but never evicts an older lot for a new ID', () => {
  let state = fixture(10000);
  const old = state.items.at(-1);
  assert.equal(old.status, 'archived');
  state = mutate(state, 'restock', { itemId: old.id, quantity: 220 });
  assert.equal(item(state, old.id).status, 'available');
  assert.equal(item(state, old.id).quantity, 220);
  assert.equal(item(state, old.id).notes, old.notes);
  state = mutate(state, 'consume', { id: old.id, quantity: 220 });
  assert.equal(item(state, old.id).status, 'depleted');
  const oldIds = state.items.map(row => row.id);
  assert.throws(() => mutate(state, 'upsert', { item: batch('over-limit') }));
  assert.deepEqual(state.items.map(row => row.id), oldIds);
  assert.deepEqual(inventoryCapacity(state.items), { limit: 10000, total: 10000, current: 2, history: 9998, remaining: 0 });
});

test('after an early debit, a new Chat request cannot complete with a duplicate portion or move the same actual to another meal', () => {
  const state = mutate(withEarlyReport(), 'upsert', { item: batch('example-third-batch') });
  const before = structuredClone(state);
  assert.throws(() => mutate(state, 'record_meal_intake', {
    planId, mealId: 'lunch', mode: 'complete', entries: [{ ...entry('rice', 60), id: 'another-id' }],
  }, afternoon), { code: 'ACTUAL_INTAKE_RECONCILIATION_REQUIRED' });
  assert.throws(() => mutate(state, 'record_meal_intake', {
    planId, mealId: 'dinner', mode: 'append', entries: [entry('rice', 60)],
  }, afternoon), { code: 'ACTUAL_ID_CONFLICT' });
  assert.deepEqual(state, before);
  const completed = mutate(state, 'record_meal_intake', {
    planId, mealId: 'lunch', mode: 'complete', entries: [entry('rice', 60)],
  }, afternoon);
  assert.equal(item(completed, 'rice').quantity, 740);
  const result = settle(completed);
  assert.equal(item(result, 'rice').quantity, 640);
  assert.equal(credit(result, 'rice').quantity, 160);
});

test('a historical correction keeps the original report and cannot recharge or refund a later stock count', () => {
  const early = withEarlyReport();
  let state = mutate(early, 'archive', { id: 'oats' }, afternoon);
  state = mutate(state, 'upsert', { item: batch('second-batch') }, afternoon);
  state = mutate(state, 'restock', { itemId: 'oats', quantity: 450 }, afternoon);
  const before = structuredClone(item(state, 'oats'));
  for (const quantity of [120, 80]) {
    state = mutate(state, 'record_meal_intake', {
      planId, mealId: 'breakfast', mode: 'correct', entries: [entry('oats', quantity)],
    }, midnight);
    assert.deepEqual(item(state, 'oats'), before);
    assert.deepEqual(credit(state, 'oats'), credit(early, 'oats'));
    const actual = state.plans[0].meals[0].actualEntries[0];
    assert.equal(actual.quantity, quantity);
    assert.equal(actual.correctionHistory[0].quantity, 100);
    assert.ok(state.plans[0].accountingIssues.some(issue => issue.itemId === 'oats'));
  }
});

test('an old consumption retry after more than 1000 changes cannot charge a replenished product twice', () => {
  const command = { action: 'consume', operationId: 'once', expectedRevision: 0, id: 'oats', quantity: 100 };
  let state = applyMutation(fixture(), command, morning);
  assert.equal(item(state, 'oats').status, 'depleted');
  state = mutate(state, 'restock', { itemId: 'oats', quantity: 300 }, afternoon);
  for (let i = 0; i < 1001; i++) state = mutate(state, 'set_quantity', { id: 'rice', quantity: 800 + i % 2 }, afternoon);
  state = JSON.parse(JSON.stringify(state));
  assert.ok(state.eventHistory.some(event => event.id === 'once'));
  assert.ok(state.operationHistory.some(receipt => receipt.id === 'once'));
  assert.equal(state.operationIds.length, 1000);
  const before = structuredClone(state);
  for (const expectedRevision of [0, state.revision]) {
    assert.strictEqual(applyMutation(state, { ...command, expectedRevision }, midnight), state);
    assert.throws(() => applyMutation(state, { ...command, expectedRevision, quantity: 50 }, midnight),
      { status: 409, code: 'OPERATION_ID_CONFLICT' });
  }
  assert.deepEqual(state, before);
  assert.equal(item(state, 'oats').quantity, 300);
  assert.equal(state.events.length + state.eventHistory.length, 1003);
});

test('a preference-only receipt cannot evict the sole surviving proof of an old withdrawal', () => {
  const command = { action: 'consume', operationId: 'previous', expectedRevision: 0, id: 'rice', quantity: 100 };
  const state = applyMutation(fixture(), command, morning);
  // Earlier versions may only have the most recent display events, even
  // though their retry cache still contains the original receipt.
  state.events = [];
  state.preferences = ['Example preference'];
  state.revision = 1000;
  state.operationIds.push(...Array.from({ length: 999 }, (_, i) => ({ id: 'previous-' + i, at: morning })));
  const rolled = mutate(state, 'patch_preferences', {
    confirmed: true, sourceText: 'Keep this preference', sourceDate: date, add: state.preferences,
  }, afternoon);
  assert.equal(rolled.operationIds.length, 1000);
  assert.deepEqual(rolled.operationHistory, [state.operationIds[0]]);
  assert.strictEqual(applyMutation(rolled, { ...command, expectedRevision: rolled.revision }, midnight), rolled);
  assert.equal(item(rolled, 'rice').quantity, 700);
});

for (const key of ['events', 'eventHistory']) {
  test('a legacy ' + key + ' ID with no verifiable payload cannot authorize a new debit', () => {
    const state = fixture();
    state.revision = 1200;
    state[key] = [{ id: 'legacy', at: initial, action: 'consume', itemId: 'rice', detail: 'Legacy fixture debit' }];
    const before = structuredClone(state);
    assert.throws(() => mutate(state, 'consume', { operationId: 'legacy', id: 'rice', quantity: 100 }),
      { status: 409, code: 'OPERATION_HISTORY_REVIEW' });
    assert.deepEqual(state, before);
  });
}

test('a restore cannot erase or replace historical lots or overwrite a draft with real debits', () => {
  const early = withEarlyReport();
  const historical = fixture(400);
  const edited = structuredClone(historical.items);
  edited.at(-1).notes = 'Unverified replacement';
  for (const [state, items] of [[historical, historical.items.slice(0, 2)], [historical, edited], [early, fixture(400).items]]) {
    const before = structuredClone(state);
    assert.throws(() => mutate(state, 'restore', { items, preferences: [] }, afternoon),
      { status: 409, code: 'RESTORE_REQUIRES_REVIEW' });
    assert.deepEqual(state, before);
  }
});
