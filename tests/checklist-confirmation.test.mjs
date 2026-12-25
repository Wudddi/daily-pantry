import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { previewChecklistConfirmation } from '../lib/checklist-confirmation.mjs';
import { intakeDraftView } from '../lib/intake-draft.mjs';
import { foodLayoutTarget } from '../lib/food-layout.mjs';
import { planNutritionTotals } from '../lib/diet-nutrition.mjs';

const day = '2026-11-03', at = day + 'T17:00:00Z', midnight = '2026-11-04T05:01:00Z';
const checked = { scope: 'checked' }, meal = { scope: 'meal', mealId: 'lunch' };
const plan = state => state.plans[0], lunch = state => plan(state).meals[0];
const stock = (state, id = 'rice') => state.items.find(item => item.id === id).quantity;
const food = (id, itemId, quantity) => ({ id, itemId, quantity });
const inventory = (id, quantity, extra = {}) => validateItem({ id, name: id, category: 'other', unit: 'g', quantity,
  nutrition: { basisUnit: 'g', basisAmount: 100, kcal: 100, protein: 1, carbs: 10, fat: 1, source: 'label' }, ...extra }, at);
const change = (state, action, payload, time = at) => applyMutation(state,
  { action, planId: 'menu', operationId: 'op-' + state.revision, expectedRevision: state.revision, ...payload }, time);
function fixture() {
  return change({ schemaVersion: 1, revision: 0, updatedAt: at, plans: [], preferences: [], events: [], operationIds: [],
    dailyMenuSettlementPolicy: { version: 1, enabled: true, timeZone: 'America/Toronto', startsOn: day, updatedAt: at, sourceText: 'Test policy' },
    items: [inventory('rice', 400), inventory('butter', 40), inventory('bread', 8, { unit: '袋', gramsPerUnit: 60 }),
      inventory('extra', 90), inventory('vitamin', 15, { category: 'supplement' })],
  }, 'save_meal_plan_draft', { plan: { id: 'menu', title: 'Test menu', date: day, meals: [
    { id: 'lunch', slot: 'lunch', title: 'Lunch', plannedItems: [food('l1', 'rice', 120), food('l2', 'butter', 10)] },
    { id: 'dinner', slot: 'dinner', title: 'Dinner', plannedItems: [food('d1', 'rice', 100), food('d2', 'bread', 0.5)] },
  ], supplementDoses: [{ id: 'dose', itemId: 'vitamin', plannedQuantity: 1, unit: 'g' }] } });
}
const mark = (state, mealId = 'lunch', lineIds = ['l1'], checked = true) =>
  change(state, 'set_food_personal_check', { mealId, lineIds, checked });
const peek = (state, scope = checked) => previewChecklistConfirmation(plan(state), state.items, scope);
const request = (state, scope = checked) => ({ action: 'confirm_checklist_intake', ...scope, planId: 'menu',
  expectedRevision: state.revision, operationId: 'confirm-' + state.revision, confirmed: true, expectedFingerprint: peek(state, scope).fingerprint });
const confirm = (state, scope = checked) => applyMutation(state, request(state, scope), at);
const report = (state, itemId, quantity, mode = 'append', id = 'chat-' + itemId) =>
  change(state, 'record_meal_intake', { mealId: 'lunch', mode,
    entries: [{ id, itemId, quantity, unit: 'g', sourceText: 'Report ' + quantity }] });
const finish = state => change(state, 'record_meal_intake', { mealId: 'lunch', mode: 'complete', matchesPlannedFood: true, sourceText: 'Finished as planned' });
const settle = state => change(state, 'settle_daily_menu', { effectiveDate: day, policyStartDate: day, confirmed: true }, midnight);
const calories = state => planNutritionTotals(plan(state)).find(row => row.key === 'kcal').value;

test('checking is inert, explicit confirmation applies only outstanding food and retry cannot charge twice', () => {
  const initial = fixture();
  assert.equal(peek(initial).canApply, false);
  const state = mark(mark(initial), 'dinner', ['d2']);
  const before = structuredClone(state);
  assert.equal(stock(state), 400);
  const preview = peek(state);
  assert.deepEqual(preview.issues, []);
  assert.equal(preview.canApply, true);
  assert.deepEqual(preview.rows.map(row => [row.itemId, row.quantity, row.unit]), [['rice', 120, 'g'], ['bread', 30, 'g']]);
  assert.deepEqual(preview.debits.map(row => [row.itemId, row.quantity, row.unit]), [['rice', 120, 'g'], ['bread', 0.5, '袋']]);
  assert.deepEqual(state, before);
  const input = request(state), next = applyMutation(state, input, at);
  assert.equal(next.revision, state.revision + 1);
  assert.equal(stock(next), 280);
  assert.equal(stock(next, 'bread'), 7.5);
  assert.equal(stock(next, 'butter'), 40);
  assert.equal(lunch(next).state, 'in_progress');
  assert.equal(peek(next).canApply, false);
  assert.equal(peek(next).retainedCount, 2);
  assert.deepEqual(plan(next).personalFoodChecks, plan(state).personalFoodChecks);
  assert.deepEqual(plan(next).supplementDoses, plan(state).supplementDoses);
  assert.strictEqual(applyMutation(next, input, midnight), next);
  assert.throws(() => applyMutation(next, { ...input, scope: 'meal', mealId: 'lunch' }), { code: 'OPERATION_ID_CONFLICT' });
  assert.throws(() => confirm(next), { code: 'CHECKLIST_CONFIRMATION_BLOCKED' });
  const unmarked = mark(next, 'lunch', ['l1'], false);
  assert.equal(stock(unmarked), 280);
  assert.equal(peek(mark(unmarked)).canApply, false);
  const finished = finish(next);
  assert.equal(stock(finished), 280);
  assert.equal(stock(finished, 'butter'), 30);
  assert.equal(lunch(finished).state, 'completed');
  assert.strictEqual(finish(finished), finished);
  assert.equal(peek(finished, meal).canApply, false);
});

test('confirmed food on a separate line of the same meal does not cover another checked serving', () => {
  let state = change(fixture(), 'patch_meal_plan', {mode:'draft',
    mealPatches:[{id:'lunch', itemPatches:[food('second-rice', 'rice', 50)]}]});
  state = confirm(mark(state));
  assert.equal(stock(state), 280);
  state = mark(mark(state, 'lunch', ['l1'], false), 'lunch', ['second-rice']);
  const result = settle(state);
  assert.equal(stock(result), 230);
  assert.strictEqual(settle(result), result);
});

test('prior Chat reports, a tasting and a later full-meal confirmation count each portion once', () => {
  const state = mark(report(report(fixture(), 'rice', 45), 'extra', 15));
  assert.equal(peek(state).extraCount, 1);
  assert.deepEqual(peek(state).rows.map(row => [row.reported, row.quantity, row.additional]), [[45, 120, 75]]);
  assert.equal(peek(state).debits[0].quantity, 75);
  const next = confirm(state);
  assert.equal(stock(next), 280);
  assert.equal(stock(next, 'extra'), 75);
  assert.deepEqual(lunch(next).actualEntries.slice(0, 2), lunch(state).actualEntries);
  assert.deepEqual(peek(next, meal).rows.map(row => row.itemId), ['butter']);
  for (const finished of [finish(next), confirm(next, meal)]) {
    assert.equal(lunch(finished).state, 'completed');
    assert.equal(stock(finished), 280);
    assert.equal(stock(finished, 'extra'), 75);
    assert.equal(stock(finished, 'butter'), 30);
    assert.equal(peek(finished, meal).canApply, false);
    assert.deepEqual(lunch(finished).actualEntries.map(row => row.quantity), [45, 15, 75, 10]);
    assert.equal(calories(finished), calories(state));
  }
});

test('skipped and corrected foods never get topped up by checks, finishing a meal or automatic settlement', () => {
  for (const amount of [0, 4]) {
    const original = amount ? report(report(fixture(), 'butter', 8), 'butter', amount, 'correct') : report(fixture(), 'butter', 0);
    const state = mark(original, 'lunch', ['l1', 'l2']);
    assert.equal(peek(state).skippedCount, 1);
    assert.equal(peek(state, meal).skippedCount, 1);
    const checkedFood = confirm(state);
    assert.equal(stock(checkedFood, 'butter'), 40 - amount);
    assert.equal(peek(checkedFood, meal).rows.length, 0);
    assert.deepEqual(peek(checkedFood, meal).completedMealIds, ['lunch']);
    for (const finished of [finish(checkedFood), confirm(checkedFood, meal), confirm(state, meal), settle(checkedFood)]) {
      assert.equal(stock(finished, 'butter'), 40 - amount);
      assert.equal(calories(finished), calories(state));
    }
  }
});

test('midnight charges only the checked remainder, preserves late corrections and cancellation releases only uneaten assumptions', () => {
  const state = mark(fixture());
  const before = mark(mark(confirm(state), 'lunch', ['l2']), 'dinner', ['d1', 'd2']);
  const midnightReceipt = settle(before);
  const settled = mark(mark(midnightReceipt, 'lunch', ['l2'], false), 'dinner', ['d1', 'd2'], false);
  assert.deepEqual(settled.items, midnightReceipt.items);
  assert.equal(stock(settled), 180);
  assert.equal(stock(settled, 'butter'), 30);
  assert.strictEqual(settle(settled), settled);
  assert.equal(peek(settled).canApply, false);
  const id = lunch(settled).actualEntries[0].id;
  const corrected = report(settled, 'rice', 80, 'correct', id);
  assert.equal(stock(corrected), 220);
  assert.equal(peek(corrected).canApply, false);
  const cancelled = change(corrected, 'cancel_remaining_meals', { confirmed: true }, midnight);
  assert.equal(stock(cancelled), 320);
  assert.equal(stock(cancelled, 'butter'), 40);
  assert.equal(stock(cancelled, 'bread'), 8);
  assert.equal(peek(cancelled).canApply, false);
  const after = settle(state);
  assert.deepEqual(peek(after).debits, []);
  const delayed = confirm(after);
  assert.deepEqual(delayed.items, after.items);
  assert.equal(peek(delayed).canApply, false);
  assert.strictEqual(settle(delayed), delayed);
});

test('meal confirmation follows displayed food while keeping existing reports under the source meal', () => {
  const state = change(fixture(), 'set_food_layout', { moves: [
    { sourceMealId: 'lunch', sourceKind: 'planned', sourceId: 'l2', targetMealId: 'dinner' },
    { sourceMealId: 'dinner', sourceKind: 'planned', sourceId: 'd2', targetMealId: 'lunch' },
  ] });
  const preview = peek(state, meal);
  assert.deepEqual(preview.rows.map(row => [row.sourceMealId, row.displayMealId, row.lineId]),
    [['lunch', 'lunch', 'l1'], ['dinner', 'lunch', 'd2']]);
  assert.deepEqual(preview.completedMealIds, []);
  const next = confirm(state, meal), dinner = plan(next).meals[1];
  assert.equal(lunch(next).state, 'in_progress');
  assert.equal(dinner.state, 'in_progress');
  assert.equal(foodLayoutTarget(plan(next), 'dinner', 'actual', dinner.actualEntries[0].id), 'lunch');
  assert.equal(peek(next, meal).canApply, false);
  const finished = confirm(next, { scope: 'meal', mealId: 'dinner' });
  assert.deepEqual(plan(finished).meals.map(row => row.state), ['completed', 'completed']);
  assert.equal(stock(finished), 180);
  assert.equal(stock(finished, 'bread'), 7.5);
  assert.equal(stock(finished, 'butter'), 30);
});

test('the server rejects stale evidence, unsupported inputs, pending intake drafts and unknown portions atomically', () => {
  const state = mark(fixture()), input = request(state), original = structuredClone(state);
  assert.throws(() => applyMutation(state, { ...input, confirmed: false }), { code: 'CHECKLIST_CONFIRMATION_REQUIRED' });
  assert.throws(() => applyMutation(state, { ...input, entries: [] }), { code: 'UNKNOWN_PATCH_FIELD' });
  assert.throws(() => applyMutation(state, { ...input, scope: 'other' }), { code: 'CHECKLIST_CONFIRMATION_BLOCKED' });
  for (const next of [mark(state, 'lunch', ['l2']), report(state, 'rice', 8), settle(state)]) {
    assert.throws(() => applyMutation(next, input), { code: 'REVISION_CONFLICT' });
    assert.throws(() => applyMutation(next, { ...input, expectedRevision: next.revision }), { code: 'CHECKLIST_CONFIRMATION_STALE' });
  }
  const pending = change(state, 'save_intake_draft', { expectedDraftVersion: null, draft: {
    id: 'hold', baseFingerprint: intakeDraftView(plan(state), state.items).baseFingerprint,
    consumed: [{ mealId: 'lunch', lineId: 'l1', quantity: 12, unit: 'g' }],
  } });
  for (const next of [pending, report(state, 'rice', null)]) {
    assert.equal(peek(next).canApply, false);
    assert.throws(() => confirm(next), { code: 'CHECKLIST_CONFIRMATION_BLOCKED' });
  }
  assert.deepEqual(state, original);
});

test('manual package counts and shortages accurately predict the physical inventory delta', () => {
  const state = mark(mark(fixture()), 'dinner', ['d2']);
  state.items[0].quantity = 30;
  state.items[2].manualPackageCount = true;
  const preview = peek(state);
  assert.deepEqual(preview.debits.map(row => [row.itemId, row.quantity]), [['rice', 30]]);
  assert.ok(preview.warnings.some(text => text.includes('shortfall')));
  assert.ok(preview.warnings.some(text => text.includes('packages')));
  const next = confirm(state);
  assert.equal(stock(next), 0);
  assert.equal(stock(next, 'bread'), 8);
  assert.equal(plan(next).meals[1].actualEntries[0].inventoryEffect, 'manual_package_count');
  assert.equal(calories(next), calories(state));
  assert.equal(stock(settle(next), 'bread'), 8);
});
