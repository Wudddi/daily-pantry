import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { previewMenu, reviewMenu } from '../lib/menu-review.mjs';
import { buildMealLibrary } from '../lib/meal-library.mjs';

const NOW = '2026-04-23T12:00:00.000Z';
function stock(id, quantity, extra = {}) {
  return validateItem({
    id, name: id, unit: 'g', category: 'other', quantity,
    nutrition: { basisUnit: 'g', basisAmount: 100, kcal: 200, protein: 10, carbs: 30, fat: 4, source: 'label' },
    ...extra,
  }, NOW);
}
function pantry() {
  return {
    schemaVersion: 1, plans: [], preferences: [], operationIds: [], events: [], revision: 0,
    items: [stock('oats', 120), stock('cream', 80, { planningIntent: { kind: 'reserve', note: 'For a tart.' } })],
  };
}
const line = (id, itemId, quantity) => ({ id, itemId, quantity });
function menu() {
  return { id: 'day', title: 'Test day', date: '2026-04-23', meals: [
    { id: 'snack', title: 'Oat cup', slot: 'snack', plannedTime: '17:15', plannedItems: [line('o1', 'oats', 50)] },
    { id: 'main', title: 'Porridge', slot: 'dinner', plannedTime: '17:45',
      plannedItems: [line('o2', 'oats', 40), line('o3', 'oats', 60), line('cream', 'cream', 10)] },
  ] };
}
function mutate(state, action, args) {
  return applyMutation(state, { expectedRevision: state.revision, operationId: 'op-' + state.revision, action, ...args }, NOW);
}
function saved() { return mutate(pantry(), 'save_meal_plan_draft', { plan: menu() }); }
const issues = review => review.issues.map(row => row.code);
const shortage = review => review.issues.find(row => row.code === 'shortage');
const options = { trainingTime: '18:00', targets: { kcal: [350, 420], protein: [12, 18] } };

test('preview checks every untouched proposed meal, shared stock, training time, intent and flexible targets, without writing', () => {
  const state = pantry();
  const before = structuredClone(state);
  const request = { expectedRevision: 0, plan: menu(), ...options };
  const review = previewMenu(state, request);
  assert.deepEqual(previewMenu(state, request), review);
  assert.deepEqual(state, before);
  assert.equal(review.saved, false);
  assert.equal(review.inventoryEffect, 'none');
  assert.equal(review.upcomingMeals, 2);
  assert.equal(shortage(review).quantity, 150);
  assert.equal(shortage(review).available, 120);
  assert.equal(review.issues.find(row => row.code === 'reserve').reason, 'For a tart.');
  assert.deepEqual(issues(review).sort(), ['close_meals', 'reference_range', 'reserve', 'shortage', 'training_gap']);
  assert.equal(review.issues.find(row => row.code === 'reference_range').value, 320);
  assert.equal(review.totals.find(total => total.key === 'protein').value, 16);
});

test('preview a patch or existing plan against the current revision and preserve actual records and feedback', () => {
  const state = saved();
  const before = structuredClone(state);
  assert.equal(shortage(previewMenu(state, { expectedRevision: 1, planId: 'day' })).quantity, 150);
  const patch = { planId: 'day', mealPatches: [{ id: 'main', plannedTime: '19:00', itemPatches: [
    { id: 'o3', quantity: 20 }, { id: 'cream', remove: true },
  ] }] };
  assert.deepEqual(issues(previewMenu(state, { expectedRevision: 1, patch, trainingTime: '18:00' })), []);
  assert.throws(() => previewMenu(state, { expectedRevision: 0, patch }), { status: 409 });
  assert.throws(() => previewMenu(state, { expectedRevision: 1, planId: 'day', patch }), { status: 400 });
  assert.throws(() => previewMenu(state, { expectedRevision: 1, planId: 'day', trainingTime: '24:01' }), /HH:mm/);
  assert.deepEqual(state, before);
});

test('partial reports shared by two lines count once and earlier paid amounts cannot cover future food twice', () => {
  let state = saved();
  state = mutate(state, 'record_meal_intake', {
    planId: 'day', mealId: 'main', mode: 'append', sourceText: 'I ate part of dinner.',
    entries: [{ id: 'eaten', itemId: 'oats', quantity: 75, unit: 'g', sourceText: 'Ate 75 g.' }],
  });
  const before = structuredClone(state);
  const review = previewMenu(state, { expectedRevision: 2, planId: 'day' });
  assert.equal(shortage(review).quantity, 75);
  assert.equal(shortage(review).available, 45);
  assert.equal(review.totals[0].value, 320);
  assert.deepEqual(state, before);
  const plan = state.plans[0];
  const debit = plan.accountedDebits[0];
  debit.quantity = 105; // Includes 30 g already covered by a historical reservation.
  assert.equal(shortage(reviewMenu(state, plan)), undefined);
  debit.shortfallQuantity = 10;
  assert.equal(shortage(reviewMenu(state, plan)).available, 65);
  debit.baselineToken = 'before-recount';
  assert.equal(shortage(reviewMenu(state, plan)).available, 45);
  plan.meals[1].actualEntries[0].quantity = null;
  assert.ok(issues(reviewMenu(state, plan)).includes('check_balance'));
});

test('completed meals, missing labels, unknown quantities and unresolved inventory accounts stay distinct', () => {
  const state = saved();
  const plan = state.plans[0];
  plan.meals[1].state = 'completed';
  state.items[0].quantity = null;
  const first = reviewMenu(state, plan);
  assert.equal(first.upcomingMeals, 1);
  assert.deepEqual(issues(first), []);
  plan.meals[0].plannedItems[0].nutritionSnapshot.nutrition.kcal = null;
  const partial = reviewMenu(state, plan, options);
  assert.ok(issues(partial).includes('partial_nutrition'));
  assert.ok(!issues(partial).includes('reference_range'));
  assert.throws(() => reviewMenu(state, plan, { targets: { kcal: [2000, 500] } }), /minimum/);
  plan.inventoryAccounting = 'pending_reconciliation';
  plan.accountingIssues = [{ code: 'BASELINE_REQUIRES_REVIEW', itemId: 'oats' }];
  assert.ok(issues(reviewMenu(state, plan)).includes('check_balance'));
  state.items[0].status = 'archived';
  assert.ok(issues(reviewMenu(state, plan)).includes('unavailable'));
  plan.status = 'closed_with_actuals';
  assert.equal(reviewMenu(state, plan).upcomingMeals, 0);
});

test('hidden meals and prior edits are reviewed against the proposed meal date and current amount', () => {
  const state = saved();
  const plan = state.plans[0];
  const historical = structuredClone(plan);
  historical.id = 'previous';
  historical.date = '2026-04-22';
  const meal = historical.meals[1];
  meal.state = 'completed';
  meal.actualEntries = meal.plannedItems.map(line => ({ ...line, name: line.itemId }));
  state.plans.push(historical);
  const library = buildMealLibrary(state, { date: plan.date });
  assert.equal(library.length, 1);
  const change = { kind: 'amount', slot: 'dinner', before: { itemId: 'oats', name: 'Oats', quantity: 100, unit: 'g' },
    after: { itemId: 'oats', name: 'Oats', quantity: 80, unit: 'g' } };
  state.planningMemory = {
    mealChoices: { [library[0].key]: 'hidden' },
    feedbackRules: [{ key: 'confirmed', date: plan.date, reason: 'Preferred bowl size.', scope: 'day', change }],
    feedbackEntries: ['2026-04-10', '2026-04-11'].map(date => ({ key: 'edit-' + date, date, scope: 'observation', changes: [change] })),
  };
  const active = issues(reviewMenu(state, plan));
  assert.ok(active.includes('hidden_meal'));
  assert.ok(active.includes('prior_edit'));
  assert.ok(!active.includes('repeated_edit'), 'the confirmed day rule already covers this warning');
  plan.date = '2026-04-24';
  state.items[1].planningIntent.until = '2026-04-23';
  const tomorrow = issues(reviewMenu(state, plan));
  assert.ok(!tomorrow.includes('prior_edit'));
  assert.ok(tomorrow.includes('repeated_edit'));
  assert.ok(!tomorrow.includes('reserve'));
  plan.meals[1].state = 'in_progress';
  plan.meals[1].actualEntries = [{ itemId: 'oats', quantity: 100, unit: 'g' }];
  assert.ok(!issues(reviewMenu(state, plan)).includes('repeated_edit'), 'completed part is no longer editable');
  plan.meals[1].state = 'reserved';
  plan.meals[1].actualEntries = [];
  plan.meals[1].plannedItems[1].quantity = 40;
  assert.ok(!issues(reviewMenu(state, plan)).includes('repeated_edit'));
});
