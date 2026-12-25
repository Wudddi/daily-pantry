import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalLocalDate } from '../lib/calendar-date.mjs';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { readPlanningInventory } from '../lib/inventory-planning-read.mjs';
import { mealExecutionView, readFoodPlanEditContext } from '../lib/diet-edit-read.mjs';
import { planNutritionTotals } from '../lib/diet-nutrition.mjs';
import { mealNutritionView } from '../lib/meal-nutrition-view.mjs';
import { resolveDietDays } from '../lib/diet-day-summary.mjs';
import { dailyFoodRollup } from '../lib/daily-food-rollup.mjs';
import { buildChecklistAction } from '../lib/checklist-actions.mjs';
import { intakeDraftView } from '../lib/intake-draft.mjs';
import { previewMenu, reviewMenu } from '../lib/menu-review.mjs';
import { projectEarlierMeals, remainingMenuRequirements } from '../lib/menu-stock.mjs';
import { previewFoodPlanSync, applyFoodPlanSync } from '../lib/sync-food-plan.mjs';

const day = canonicalLocalDate();
const tomorrow = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
const at = day + 'T17:00:00Z';
const stock = (id, quantity, kcal) => validateItem({
  id, name: id, category: 'other', quantity, unit: 'g',
  nutrition: { basisAmount: 100, basisUnit: 'g', kcal, protein: 3, fat: 2, carbs: 4, source: 'label' },
}, at);
const line = (id, itemId, quantity) => ({ id, itemId, quantity, unit: 'g' });
const dinner = quantity => ({ id: 'dinner', title: 'Dinner', slot: 'dinner', plannedItems: [
  line('butter-one', 'butter', quantity), line('rice-one', 'rice', 100),
] });
const nextMenu = { id: 'next', date: tomorrow, title: 'Next menu', meals: [{
  id: 'breakfast', title: 'Breakfast', slot: 'breakfast', plannedItems: [line('toast', 'butter', 4)],
}] };
function mutate(state, action, fields, when = at) {
  return applyMutation(state, { action, expectedRevision: state.revision, operationId: 'run-' + state.revision,
    ...fields }, when);
}
function fixture(meal = dinner(10)) {
  return mutate({ schemaVersion: 1, revision: 0, updatedAt: at, plans: [], items: [stock('butter', 5, 700), stock('rice', 400, 100)],
    preferences: [], events: [], operationIds: [],
    dailyMenuSettlementPolicy: { version: 1, enabled: true, timeZone: 'America/Toronto', startsOn: day, updatedAt: at, sourceText: 'Test policy' },
  }, 'save_meal_plan_draft', { plan: { id: 'today', title: 'Today', date: day, meals: [meal] } });
}
const report = (state, quantity, mode = 'append', id = 'report-1', itemId = 'butter') =>
  mutate(state, 'record_meal_intake', { planId: 'today', mealId: 'dinner', mode, sourceText: 'Test meal report',
    entries: [{ ...line(id, itemId, quantity), sourceText: 'Reported amount' }] });
const settle = state => mutate(state, 'settle_daily_menu', {
  planId: 'today', effectiveDate: day, policyStartDate: day, confirmed: true,
}, tomorrow + 'T07:00:00Z');
const kcal = totals => totals.find(total => total.key === 'kcal').value;

for (const amount of [0, 4]) test('in-progress final ' + amount + ' g agrees across menu, intake, nutrition, forecast and settlement', () => {
  const checked = mutate(fixture(), 'set_food_personal_check', { planId: 'today', mealId: 'dinner', wholeMeal: true, checked: true });
  const state = amount ? report(report(checked, 5), amount, 'correct') : report(checked, 0);
  const original = structuredClone(state);
  const plan = state.plans[0], meal = plan.meals[0], expected = 100 + amount * 7;
  assert.equal(meal.state, 'in_progress');
  assert.equal(meal.plannedItems[0].quantity, 10);
  assert.deepEqual(mealExecutionView(meal).remainingItems.map(line => line.itemId), ['rice']);
  assert.equal(kcal(planNutritionTotals(plan)), expected);
  const mealView = mealNutritionView(meal);
  assert.equal(kcal(mealView.totals), expected);
  assert.deepEqual(mealView.remainingRows.map(row => row.itemId), ['rice']);
  assert.equal(kcal(resolveDietDays([plan], [], state.items)[0].totals), expected);
  const rollup = dailyFoodRollup(plan);
  assert.equal(kcal(rollup.totals), expected);
  assert.equal(rollup.rows.find(row => row.itemId === 'butter').quantity, amount);
  const edit = readFoodPlanEditContext(state, { planId: plan.id });
  assert.equal(edit.meals[0].plannedItems[0].actualOverridesPlan, true);
  assert.equal(edit.meals[0].plannedItems[0].remainingQuantity, 0);
  assert.equal(kcal(edit.dailyNutritionSummary.totals), expected);
  const review = reviewMenu(state, plan);
  assert.deepEqual(review.issues, []);
  assert.equal(kcal(review.totals), expected);
  const draft = intakeDraftView(plan, state.items);
  assert.equal(draft.meals[0].rows[0].remainingQuantity, 0);
  assert.equal(draft.meals[0].rows[0].transferableQuantity, 10 - amount);
  assert.equal(kcal(draft.totals.remaining), 100);
  assert.equal(projectEarlierMeals(state, tomorrow).has('butter'), false);
  assert.deepEqual(state, original);
  const settled = settle(state);
  assert.equal(settled.items[0].quantity, 5 - amount);
  assert.equal(settled.items[1].quantity, 300);
  assert.equal(kcal(planNutritionTotals(settled.plans[0])), expected);
  assert.equal(projectEarlierMeals(settled, tomorrow).size, 0);
  assert.deepEqual(state, original);
});

test('a later progress report reopens only the relevant food and compatible zero is still distinct from unknown', () => {
  let state = report(report(fixture(), 0), 30, 'append', 'other', 'rice');
  assert.deepEqual([...remainingMenuRequirements(state.plans[0]).keys()], ['rice']);
  state = report(state, 2, 'append', 'new-butter');
  const outstanding = remainingMenuRequirements(state.plans[0]);
  assert.equal(outstanding.get('rice').quantity, 70);
  assert.equal(outstanding.get('butter').quantity, 8);
  assert.equal(kcal(planNutritionTotals(state.plans[0])), 170);
  const uncertain = report(fixture(), null);
  assert.equal(remainingMenuRequirements(uncertain.plans[0]).get('butter').quantity, null);
  assert.equal(projectEarlierMeals(uncertain, tomorrow).get('butter').projectedAvailable, null);
  assert.ok(reviewMenu(uncertain, uncertain.plans[0]).issues.some(issue => issue.code === 'check_balance'));
});

test('multiple actual amounts retain their own evidence and nutrition snapshots after a final correction', () => {
  let state = report(fixture(), 2);
  state.items[0].nutrition.kcal = 500;
  state = report(state, 2, 'append', 'extra');
  state = report(state, 1, 'correct', 'extra');
  const plan = state.plans[0], before = structuredClone(plan);
  assert.equal(kcal(planNutritionTotals(plan)), 119);
  const rows = mealNutritionView(plan.meals[0]).rows.filter(row => row.itemId === 'butter');
  assert.deepEqual(rows.map(row => row.actualEntryIds), [['report-1'], ['extra']]);
  const preview = previewFoodPlanSync(plan, state.items);
  assert.equal(preview.canApply, true);
  const sync = applyFoodPlanSync(plan, state.items, preview.fingerprint);
  assert.equal(kcal(planNutritionTotals(sync.plan)), 119);
  assert.deepEqual(plan, before);
});

test('unused food can still be moved explicitly without reviving its old planned intake', () => {
  const withLunch = fixture();
  withLunch.plans[0].meals.push({ ...structuredClone(withLunch.plans[0].meals[0]), id: 'lunch', slot: 'lunch',
    title: 'Lunch', plannedItems: [line('rice-two', 'rice', 100)] });
  const state = report(withLunch, 0);
  const plan = state.plans[0];
  const command = buildChecklistAction(plan, state.items, { type: 'move_remaining', fromMealId: 'dinner',
    lineIds: ['butter-one'], toMealId: 'lunch', quantity: 3 }, { draftId: 'move' });
  assert.equal(command.draft.transfers[0].quantity, 3);
  const moved = mutate(state, 'apply_checklist_intake', { planId: plan.id, draft: command.draft, expectedDraftVersion: null });
  assert.equal(remainingMenuRequirements(moved.plans[0]).get('butter').quantity, 3);
  assert.deepEqual(moved.items, state.items);
});

test('draft previews agree with submitted skips and corrections, while ordinary progress keeps the remaining plan', () => {
  for (const [previous, quantity, remaining] of [[null, 0, 0], [null, 2, 8], [4, 2, 0]]) {
    const state = previous === null ? fixture() : report(fixture(), previous);
    const plan = state.plans[0], before = structuredClone(state);
    const draft = { id: 'edit-amount', baseFingerprint: intakeDraftView(plan, state.items).baseFingerprint,
      consumed: [{ mealId: 'dinner', lineId: 'butter-one', quantity, unit: 'g', correctExistingActuals: previous !== null }],
      transfers: [], completedMealIds: [] };
    const preview = intakeDraftView(plan, state.items, draft);
    assert.equal(preview.meals[0].rows[0].remainingQuantity, remaining);
    assert.equal(kcal(preview.totals.remaining), 100 + remaining * 7);
    assert.deepEqual(state, before);
    const applied = mutate(state, 'apply_checklist_intake', { planId: plan.id, draft, expectedDraftVersion: null });
    assert.equal(applied.items[0].quantity, 5 - quantity);
    assert.equal(intakeDraftView(applied.plans[0], applied.items).meals[0].rows[0].remainingQuantity, remaining);
    assert.equal(kcal(planNutritionTotals(applied.plans[0])), 100 + (quantity + remaining) * 7);
  }
});

test('tomorrow sees only outstanding earlier menu needs, never an actual debit, reminder or duplicate hold', () => {
  let state = fixture(dinner(4));
  state = mutate(state, 'set_food_personal_check', { planId: 'today', mealId: 'dinner', lineIds: ['butter-one'], checked: true });
  const before = structuredClone(state);
  const issue = previewMenu(state, { expectedRevision: state.revision, plan: nextMenu }).issues.find(row => row.code === 'shortage');
  assert.deepEqual([issue.onHand, issue.earlierUse, issue.available, issue.quantity, issue.shortfall], [5, 4, 1, 4, 3]);
  assert.deepEqual(state, before);
  const after = report(state, 2);
  assert.equal(after.items[0].quantity, 3);
  assert.deepEqual(projectEarlierMeals(after, tomorrow).get('butter'), { earlierUse: 2, projectedAvailable: 1, unit: 'g' });
  state = mutate(after, 'save_meal_plan_draft', { plan: nextMenu });
  const edit = readFoodPlanEditContext(state, { planId: 'next' });
  assert.equal(edit.inventoryCandidates.items[0].quantity, 3);
  assert.equal(edit.inventoryCandidates.items[0].forecast.projectedAvailable, 1);
  assert.equal(projectEarlierMeals(state, day).size, 0);
  assert.equal(projectEarlierMeals(state, tomorrow, tomorrow).size, 0);
  const settled = settle(state);
  assert.equal(settled.items[0].quantity, 1);
  assert.equal(projectEarlierMeals(settled, tomorrow).size, 0);
  assert.equal(previewMenu(settled, { expectedRevision: settled.revision, planId: 'next' }).issues[0].shortfall, 3);
});

test('projection excludes completed and closed food, old dates and valid debit credits, preserving ambiguous balances', () => {
  const state = report(fixture(dinner(4)), 2);
  const plan = state.plans[0];
  const forecast = () => projectEarlierMeals(state, tomorrow).get('butter');
  plan.accountedDebits[0].quantity = 4;
  assert.equal(forecast(), undefined);
  plan.accountedDebits[0].shortfallQuantity = 1;
  assert.equal(forecast().earlierUse, 1);
  plan.accountedDebits[0].baselineToken = 'old-count';
  assert.equal(forecast().earlierUse, 2);
  state.plans.push({ ...plan, id: 'ambiguous' });
  assert.equal(forecast().projectedAvailable, null);
  state.plans.pop();
  plan.meals[0].state = 'completed';
  assert.equal(forecast(), undefined);
  plan.meals[0].state = 'reserved';
  for (const status of ['cancelled', 'closed_with_actuals']) {
    plan.status = status;
    assert.equal(forecast(), undefined);
  }
  plan.status = 'draft';
  plan.date = '2020-05-01';
  assert.equal(forecast(), undefined);
});

test('target-date inventory pages and the baking index preserve physical stock alongside one consistent forecast', () => {
  const state = report(fixture(dinner(4)), 2);
  const original = structuredClone(state);
  const read = options => readPlanningInventory(state, { targetDate: tomorrow, limit: 1, ...options }, at);
  const first = read();
  const second = read({ cursor: first.nextCursor, expectedRevision: first.revision });
  assert.equal(first.targetDate, tomorrow);
  assert.equal(second.targetDate, tomorrow);
  assert.match(first.instructions, /reuse targetDate/i);
  assert.match(second.instructions, /forecast.projectedAvailable/);
  for (const row of [...first.items, ...second.items, ...first.bakingIngredients.items]) {
    const item = state.items.find(entry => entry.id === row.id);
    assert.equal(row.quantity, item.quantity);
    assert.deepEqual(row.forecast, projectEarlierMeals(state, tomorrow).get(item.id));
  }
  const butter = first.bakingIngredients.items.find(row => row.id === 'butter');
  assert.equal(butter.quantity, 3);
  assert.equal(butter.forecast.projectedAvailable, 1);
  const todayRead = read({ targetDate: day });
  assert.equal(todayRead.bakingIngredients.items[0].forecast, undefined);
  assert.equal(todayRead.items[0].forecast, undefined);
  assert.deepEqual(state, original);
});
