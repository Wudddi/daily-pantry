import test from 'node:test';
import assert from 'node:assert/strict';
import { planningInsights } from '../lib/planning-insights.mjs';

const today = '2026-06-10', tomorrow = '2026-06-11';
const inventory = { revision: 7, items: [], plans: [] };
const health = { revision: 8, measurements: [], sessions: [] };
const session = (date, status = 'completed', names = ['Row']) => ({
  date, status, sourceText: 'PRIVATE_SOURCE', exercises: names.map(name => ({
    name, equipment: 'barbell', sets: [{ weight: 30, unit: 'kg', loadBasis: 'total', kind: 'working', reps: 8 }],
  })),
});
const read = (sessions, options = {}) => planningInsights(inventory, { ...health, sessions }, { today, ...options });

test('a missing workout is unknown, an explicit start is useful, and future completions never count', () => {
  const sessions = [session(tomorrow), { ...session(today, 'planned'), archived: true }];
  const before = structuredClone(sessions);
  const empty = read(sessions);
  assert.equal(empty.guidance.meal, 'insufficient');
  assert.equal(empty.guidance.training, 'baseline');
  assert.equal(empty.guidance.trainingStatus, 'none');
  assert.equal(empty.recovery.lastTrainingDate, null);
  const future = read(sessions, { targetDate: tomorrow, trainingTime: '13:30' });
  assert.equal(future.asOf, today);
  assert.equal(future.guidance.meal, 'training');
  assert.equal(future.guidance.trainingStatus, 'none');
  assert.equal(future.guidance.trainingTime, '13:30');
  assert.equal(future.recovery.lastTrainingDate, null);
  assert.deepEqual(sessions, before);
  assert.throws(() => read([], { targetDate: '2026-06-31' }), { status: 400 });
});

test('future plans prioritize relevant lifts without creating new observations or revealing notes', () => {
  const names = ['Press', 'Row', 'Curl', 'Squat', 'Triceps'];
  const sessions = [session(today, 'completed', names), session('2026-06-05', 'completed', names),
    session(today, 'planned'), session(tomorrow, 'planned', ['Triceps'])];
  const result = read(sessions, { targetDate: tomorrow });
  assert.equal(result.guidance.trainingStatus, 'planned');
  assert.equal(result.guidance.training, 'compare');
  assert.equal(result.strength.comparisons[0].name, 'Triceps');
  assert.equal(result.strength.comparisons[0].latest.date, today);
  assert.equal(result.strength.omittedCount, 2);
  assert.equal(read(sessions, { exercise: 'missing' }).strength.comparisons.length, 0);
  assert.equal(read(sessions).guidance.trainingStatus, 'completed');
  assert.equal(read(sessions, { targetDate: '2026-06-05' }).strength.comparisons.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SOURCE/);
  assert.ok(JSON.stringify(result).length < 5000);
});

test('failures are distinct from no records and never turn into zero intake', () => {
  const unavailable = planningInsights(null, health, { today });
  assert.equal(unavailable.energy.available, false);
  assert.equal(unavailable.energy.intakeDays, null);
  assert.equal(unavailable.energy.averageKcal, null);
  assert.equal(unavailable.available, true);
  assert.equal(planningInsights(inventory, null, { today }).available, false);
  assert.equal(planningInsights(inventory, { ...health, appleHealth: [{}] }, { today }).available, false);
  assert.deepEqual(read([]).energy.current.excluded, { noRecord: 14, incomplete: 0, missingKcal: 0 });
});

test('only explicit food ranges and goals are compared, with no attempt to infer targets', () => {
  const options = { today, weightGoal: 'lose', foodKcalRange: [1500, 1700] };
  const empty = read([], options);
  assert.equal(empty.guidance.goal.direction, null);
  assert.equal(empty.guidance.goal.food, null);
  assert.equal(read([]).guidance.goal, undefined);
  assert.throws(() => read([], { weightGoal: 'some' }), { status: 400 });
  assert.throws(() => read([], { foodKcalRange: [2, 1] }), { status: 400 });
  const dates = Array.from({ length: 28 }, (_, i) => new Date(Date.parse(today) - (i + 1) * 86400000).toISOString().slice(0, 10));
  const measurements = dates.map((date, i) => ({ id: date, date, weightKg: i < 14 ? 75 : 72 }));
  const plans = dates.map(date => ({ id: date, date, status: 'draft', format: 'meals_v1',
    meals: ['breakfast', 'lunch', 'dinner'].map(slot => ({ slot, state: 'completed', actualEntries: [{
      quantity: 100, unit: 'g', quantitySource: 'reported',
      nutritionSnapshot: { nutrition: { kcal: 600, basisAmount: 100, basisUnit: 'g' } },
    }] })) }));
  const state = { ...inventory, plans }, records = { ...health, measurements };
  const before = structuredClone([state, records]);
  const { guidance } = planningInsights(state, records, options);
  assert.equal(guidance.goal.food, 'above');
  assert.equal(guidance.goal.direction, 'review');
  const matched = planningInsights(state, records, { today, weightGoal: 'gain', foodKcalRange: [1800, 1900] });
  assert.equal(matched.guidance.goal.food, 'within');
  assert.equal(matched.guidance.goal.direction, 'same_direction');
  assert.deepEqual([state, records], before);
});
