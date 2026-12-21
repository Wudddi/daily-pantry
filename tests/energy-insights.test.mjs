import test from 'node:test';
import assert from 'node:assert/strict';
import { energyInsights } from '../lib/energy-insights.mjs';
import { historyNutritionSignature } from '../lib/diet-history-nutrition.mjs';

const AS_OF = '2026-03-17';
const date = offset => new Date(Date.parse(AS_OF) - offset * 86400000).toISOString().slice(0, 10);
const series = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1));
const slots = ['breakfast', 'lunch', 'dinner'];
function entry(id, kcal) {
  return { id, name: id, unit: 'g', quantity: 100, quantitySource: 'reported',
    nutritionSnapshot: { nutrition: { basisAmount: 100, basisUnit: 'g', source: 'label', kcal } } };
}
function plan(i, kcal = 1800) {
  return { id: 'day-' + i, date: date(i), format: 'meals_v1', status: 'reserved',
    meals: slots.map(slot => ({ id: slot, slot, state: 'completed',
      actualEntries: [entry(slot + '-' + i, kcal / 3)], plannedItems: [entry('menu-' + slot, 999)] })) };
}
function history(i, kcal = 1500) {
  return { id: 'history-' + i, date: date(i), confirmation: 'reported_completed',
    meals: slots.map(id => ({ id, status: 'reported_completed', items: [{ id, name: id, unit: 'g',
      quantity: 100, actualQuantity: 100, quantitySource: 'reported', nutrition: { kcal: kcal / 3 } }] })) };
}
function health(n = 28) {
  return { measurements: [], appleHealth: series(n, i => ({ id: 'apple-' + i, date: date(i), weightKg: 70,
    capturedAt: date(i - 1) + 'T10:00:00.000Z', steps: 6000, activeKcal: 350 })) };
}

test('two fixed Toronto windows exclude today, future days and older records across DST', () => {
  const plans = series(28, i => plan(i, i > 14 ? 1800 : 2100));
  plans.push(plan(0, 10000), plan(-1, 10000), plan(29, 10000));
  const inventory = { plans, preferences: ['SECRET_GOAL 3500'], dietHistory: [history(1, 9999)] };
  const state = health();
  for (const row of state.appleHealth.slice(0, 14)) Object.assign(row, { steps: 8500, activeKcal: 550, weightKg: 69 });
  const before = structuredClone([inventory, state]);
  const result = energyInsights(inventory, state, AS_OF);
  assert.equal(result.status, 'review');
  assert.deepEqual(result.signals, ['weight', 'intake', 'steps', 'activeKcal']);
  assert.equal(result.current.from, '2026-03-03');
  assert.equal(result.current.to, '2026-03-16');
  assert.equal(result.previous.from, '2026-02-17');
  assert.equal(result.previous.to, '2026-03-02');
  assert.equal(result.intakeDays, 14);
  assert.equal(result.averageKcal, 2100);
  assert.equal(result.weightPeriodDays, 14);
  assert.equal(result.weightChangeKg, -1);
  assert.equal(result.intakeChangeKcal, 300);
  assert.equal(result.stepsChange, 2500);
  assert.equal(result.activeKcalChange, 200);
  assert.ok(JSON.stringify(result).length <= 1200);
  assert.doesNotMatch(JSON.stringify(result), /SECRET_GOAL|target|recommend/i);
  assert.deepEqual([inventory, state], before);
});

test('weekly averages use manual values once per day, excluding archived, duplicate and today records', () => {
  const state = health(14);
  state.measurements = series(7, i => ({ id: 'manual-' + i, date: date(i), weightKg: 70.2, updatedAt: AS_OF }));
  state.measurements.push({ id: 'old', date: date(1), weightKg: 99, updatedAt: date(1) },
    { id: 'gone', archived: true, date: date(10), weightKg: 99 }, { id: 'now', date: AS_OF, weightKg: 99 });
  const result = energyInsights({ plans: series(10, i => plan(i)) }, state, AS_OF);
  assert.equal(result.status, 'stable');
  assert.equal(result.current.weightDays, 14);
  assert.equal(result.weightPeriodDays, 7);
  assert.equal(result.weightChangeKg, 0.2);
  assert.deepEqual(result.weightComparison.previous, { from: date(14), to: date(8), weightDays: 7, averageKg: 70 });
  assert.deepEqual(result.weightComparison.current, { from: date(7), to: date(1), weightDays: 7, averageKg: 70.2 });
  assert.equal(result.intakeChangeKcal, null);
  assert.equal(result.stepsChange, null);
  assert.deepEqual(result.signals, []);
});

test('cross-midnight activity requires next-day Toronto capture for each metric independently', () => {
  const state = health();
  for (const row of state.appleHealth.slice(0, 5)) {
    row.earlierAsOf = { steps: new Date(Date.parse(row.date) + 27 * 3600000).toISOString() };
    row.activeKcal = 0;
  }
  state.appleHealth[7].capturedAt = '2026-03-10T03:59:00.000Z'; // March 9 local
  state.appleHealth[8].capturedAt = '2026-03-09T04:00:00.000Z'; // March 9 local
  const result = energyInsights({ plans: series(14, i => plan(i)) }, state, AS_OF);
  assert.equal(result.current.stepsDays, 8);
  assert.equal(result.stepsChange, null);
  assert.equal(result.current.activeKcalDays, 13);
  assert.equal(result.current.averageActiveKcal, 215);
  assert.equal(result.activeKcalChange, -135);
  assert.deepEqual(result.signals, ['activeKcal']);
});

test('incomplete, automatic, draft and unquantified meals cannot stand in for actual daily intake', () => {
  const plans = series(14, i => plan(i));
  plans[0].status = 'draft'; // completed reports can still have this outer status
  plans[0].meals[0].actualEntries[0].quantitySource = 'confirmed_plan_portion';
  plans[0].supplementDoses = [{ state: 'completed', actualEntries: [entry('dose', null), entry('extra', 100)] }];
  plans[1].intakeDraft = { id: 'pending' };
  plans[2].draft = { meals: [] };
  plans[3].meals.pop();
  plans[4].meals[1].state = 'in_progress';
  plans[5].meals.push({ slot: 'snack', state: 'reserved', plannedItems: [entry('snack', 200)] });
  plans[6].dailySettlement = { source: 'automatic_menu', assumedMealIds: ['lunch'] };
  plans[7].meals[0].actualEntries = [];
  plans[8].meals[0].actualEntries[0].quantitySource = 'unknown';
  plans[9].meals[0].actualEntries[0].quantity = null;
  plans[10].meals[0].actualEntries[0].nutritionSnapshot.nutrition.kcal = null;
  plans[11].meals[0].plannedItems.push(entry('ui-transfer-101', 100));
  plans[12].status = 'cancelled';
  plans[13].meals[0].actualEntries[0].nutritionSnapshot.nutrition.source = 'estimate';
  const result = energyInsights({ plans }, health(), AS_OF);
  assert.equal(result.status, 'insufficient');
  assert.equal(result.intakeDays, 2);
  assert.equal(result.current.estimatedDays, 1);
  assert.equal(result.averageKcal, 1800);
  assert.equal(result.basis, 'reported_food_only');
  assert.deepEqual(result.current.excluded, { noRecord: 0, incomplete: 11, missingKcal: 1 });
});

test('history requires completed reports and current calorie evidence without supplements or stale copied totals', () => {
  const records = series(8, i => history(i));
  records[0].meals[0].items[0].actualQuantity = 150;
  records[0].nutrition = { kcal: 5000 }; // obsolete after portion change, 1750 from items
  records[1].confirmation = 'final_plan';
  records[2].meals[0].status = 'partial_report';
  records[3].meals[1].items[0].quantitySource = 'unknown';
  records[4].supplements = [{ status: 'reported_completed', quantity: 1, nutrition: { kcal: 250 } }];
  records[4].nutrition = { kcal: 1750 }; // 1500 from food
  records[5].meals[2].items[0].nutrition = {};
  records[5].nutrition = { kcal: 1700 };
  records[5].nutritionSignatures = { kcal: historyNutritionSignature(records[5]) };
  records[6].meals[2].items[0].nutrition = {};
  records[6].nutrition = { kcal: 1700 };
  records[6].nutritionSignatures = { kcal: 'obsolete' };
  records[7].meals.pop();
  const result = energyInsights({ dietHistory: records }, {}, AS_OF);
  assert.equal(result.intakeDays, 3);
  assert.equal(result.averageKcal, 1650);
  assert.equal(result.status, 'insufficient');
  assert.deepEqual(result.current.excluded, { noRecord: 6, incomplete: 4, missingKcal: 1 });
});

test('missing data stays unknown, and sparse weight coverage or food coverage defers a verdict', () => {
  const empty = energyInsights({}, {}, AS_OF);
  assert.equal(empty.status, 'insufficient');
  assert.equal(empty.averageKcal, null);
  assert.equal(empty.current.averageSteps, null);
  assert.equal(empty.weightChangeKg, null);
  assert.equal(empty.weightPeriodDays, null);
  assert.equal(empty.weightComparison, null);
  assert.equal(energyInsights({ plans: series(14, i => plan(i)) }, health(9), AS_OF).status, 'insufficient');
  assert.equal(energyInsights({ plans: series(9, i => plan(i)) }, health(14), AS_OF).status, 'insufficient');
  assert.throws(() => energyInsights({}, {}, '2026-02-30'), RangeError);
});

test('the canonical daily record wins once and a newer partial report cannot borrow an older full day', () => {
  const older = { ...plan(1), id: 'old', updatedAt: date(1) };
  const latest = { ...plan(1, 1950), id: 'new', updatedAt: AS_OF };
  const data = { plans: [latest, older], dietHistory: [history(1, 1600)] };
  const result = energyInsights(data, {}, AS_OF);
  assert.equal(result.intakeDays, 1);
  assert.equal(result.averageKcal, 1950);
  latest.meals[0].state = 'in_progress';
  const partial = energyInsights(data, {}, AS_OF);
  assert.equal(partial.intakeDays, 0);
  assert.equal(partial.current.excluded.incomplete, 1);
  assert.equal(partial.averageKcal, null);
});
