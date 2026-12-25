import test from 'node:test';
import assert from 'node:assert/strict';
import { intakePlanFingerprint } from '../lib/intake-draft.mjs';
import { dailyMenuAccountingPlan } from '../lib/daily-menu-settlement.mjs';
import { DAY, ID, fixture, meal, mutate, plan } from './fixtures/food-layout.mjs';

const mealId = 'breakfast', lineId = 'square-oats', itemId = 'demo-oats';
const midnight = '2026-04-10T05:00:00.000Z', later = '2026-04-10T05:05:00.000Z';
const stock = state => state.items.find(item => item.id === itemId).quantity;
const debit = state => plan(state).accountedDebits.find(row => row.itemId === itemId).quantity;
const patch = (state, change, at) => mutate(state, 'patch_meal_plan', {
  planId: ID, mode: 'draft', mealPatches: [{ id: mealId, itemPatches: [{ id: lineId, ...change }] }],
}, at);
const settle = state => mutate(state, 'settle_daily_menu', {
  planId: ID, effectiveDate: DAY, policyStartDate: DAY, confirmed: true,
}, midnight);
const lateReport = state => mutate(state, 'record_meal_intake', {
  planId: ID, mealId: 'dinner', mode: 'append',
  entries: [{ id: 'late-rice', itemId: 'demo-rice', quantity: 10, unit: 'g', sourceText: 'Reported 10 g of rice' }],
}, later);

function checkedOats(originalChange) {
  let state = fixture();
  state.dailyMenuSettlementPolicy.enabled = true;
  state = mutate(state, 'apply_checklist_intake', {
    planId: ID, expectedDraftVersion: null, draft: {
      id: 'weighed-oats', baseFingerprint: intakePlanFingerprint(plan(state), state.items),
      consumed: [{ mealId, lineId, quantity: 20, unit: 'g' }], transfers: [], completedMealIds: [],
    },
  });
  assert.equal(stock(state), 980);
  assert.equal(meal(state, mealId).actualEntries[0].intakeLineId, lineId);
  if (originalChange) state = patch(state, originalChange);
  else state = mutate(state, 'set_food_personal_check', { planId: ID, mealId, lineIds: [lineId], checked: false });
  state = mutate(state, 'add_food_to_meal', { planId: ID, mealId, itemId, quantity: 40 });
  const added = meal(state, mealId).plannedItems.find(line => line.id !== lineId && line.itemId === itemId);
  return mutate(state, 'set_food_personal_check', { planId: ID, mealId, lineIds: [added.id], checked: true });
}

for (const [label, change] of [['deleted', { remove: true }], ['replaced', { itemId: 'demo-rice', quantity: 10 }]]) {
  test('a ' + label + ' source cannot cause a repeated debit for the same food added back to the meal', () => {
    const original = checkedOats(change);
    const facts = structuredClone(meal(original, mealId).actualEntries);
    const saved = settle(original);
    assert.deepEqual(plan(saved).dailySettlement.staleIntakeEntryIds, [facts[0].id]);
    assert.equal(stock(saved), 960);
    assert.equal(debit(saved), 40);
    assert.deepEqual(meal(saved, mealId).actualEntries, facts);
    assert.strictEqual(settle(saved), saved);
    const edited = patch(saved, { itemId, quantity: 20 }, later);
    const updated = lateReport(edited);
    assert.equal(stock(updated), 960, 'reusing the old line ID later cannot invalidate the earlier credit');
    assert.equal(debit(updated), 40);
    assert.deepEqual(meal(updated, mealId).actualEntries, facts);
  });
}

test('an actual belonging to an existing unchecked line stays distinct from another checked portion', () => {
  const saved = settle(checkedOats());
  assert.equal(stock(saved), 940);
  assert.equal(debit(saved), 60);
  const changed = lateReport(patch(saved, { remove: true }, later));
  assert.equal(stock(changed), 940, 'deleting the original line later cannot merge two distinct portions');
  assert.equal(debit(changed), 60);
});

test('previous receipts without frozen stale links are never retroactively reinterpreted', () => {
  const legacy = structuredClone(plan(settle(checkedOats({ remove: true }))));
  // Older receipts did not record whether a missing line had been removed
  // before or after the settlement. Keep their original accounting behavior.
  delete legacy.dailySettlement.staleIntakeEntryIds;
  const amounts = dailyMenuAccountingPlan(legacy).meals.flatMap(row =>
    row.actualEntries.filter(entry => entry.itemId === itemId).map(entry => entry.quantity));
  assert.deepEqual(amounts, [20, 40]);
  assert.equal(legacy.dailySettlement.staleIntakeEntryIds, undefined);
});
