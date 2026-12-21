import test from 'node:test';
import assert from 'node:assert/strict';
import { trainingInsights } from '../lib/training-insights.mjs';

// Synthetic calendar keys around a Toronto daylight-saving transition.
const date = age => new Date(Date.UTC(2026, 2, 10 - age)).toISOString().slice(0, 10);
const set = (extra = {}) => ({ kind: 'working', weight: 40, reps: 8, loadBasis: 'total', unit: 'kg', ...extra });
const lift = (extra = {}, name = 'Bench press', equipment = 'Barbell') => ({ name, equipment, sets: [set(extra)] });
const session = (age, ...exercises) => ({ date: date(age), status: 'completed', exercises });
const read = (sessions, appleHealth = [], filter) => trainingInsights({ sessions, appleHealth }, date(0), filter);
const compare = (a, b) => read([session(1, lift(a)), session(0, lift(b))]).strength.comparisons[0];
const sleep = (age, sleepMinutes) => ({ date: date(age), sleepMinutes });

test('latest two distinct training days use one actual top working set and preserve effort without free text', () => {
  const original = [
    session(0, lift({ weight: 45.36, reps: 10, rir: 1, rpe: 9, notes: 'private' }, ' BENCH   Press ')),
    session(5, lift({ weight: 100, unit: 'lb', reps: 8, rir: 1, rpe: 9 })),
    session(0, { ...lift(), sets: [set({ weight: 44, reps: 14 }), set({ kind: 'warmup', weight: 90 })] }),
    session(7, lift({ weight: 50 })),
  ];
  const copy = structuredClone(original);
  const { strength } = read(original);
  assert.deepEqual(original, copy);
  assert.deepEqual(strength, read([...original].reverse()).strength);
  assert.deepEqual(strength.comparisons, [{
    name: 'BENCH Press', equipment: 'Barbell', loadBasis: 'total', trend: 'up',
    previous: { date: date(5), kg: 45.36, reps: 8, rir: 1, rpe: 9 },
    latest: { date: date(0), kg: 45.36, reps: 10, rir: 1, rpe: 9 },
  }]);
});

test('opposing changes are mixed and absent effort remains unknown', () => {
  assert.equal(compare({}, { weight: 45 }).trend, 'up');
  assert.equal(compare({}, { weight: 42, reps: 7 }).trend, 'mixed');
  assert.equal(compare({ rpe: 7 }, { rpe: 9, reps: 10 }).trend, 'mixed');
  assert.equal(compare({ rir: 0 }, { rir: 2, reps: 6 }).trend, 'mixed');
  assert.equal(compare({ rir: 0, rpe: 8 }, { rir: 2, rpe: 9 }).trend, 'mixed');
  assert.equal(compare({ rir: 1 }, { rir: 3 }).trend, 'steady');
  assert.equal(compare({ unit: 'lb', weight: 88 }, {}).trend, 'steady');
  assert.equal(compare({}, { reps: 6, rir: 0 }).trend, 'down');
  assert.equal(compare({}, { reps: 6, rir: 0 }).latest.rir, 0);
  assert.equal(compare({}, { reps: 6 }).previous.rpe, null);
});

test('ambiguous loads, equipment changes and unclassified sets do not create comparisons', () => {
  for (const invalid of [{ unit: null }, { weight: null }, { weight: 0 }, { reps: null }, { reps: 0 },
    { kind: 'unknown' }, { kind: 'drop' }, { kind: 'warmup' }, { loadBasis: 'single_hand' }, { loadBasis: 'unknown' }]) {
    assert.equal(compare({}, invalid), undefined);
  }
  for (const movement of [lift({}, 'Bench press', 'Dumbbell'), lift({}, 'Incline press')]) {
    assert.equal(read([session(0, lift()), session(1, movement)]).strength.comparisons.length, 0);
  }
  for (const movement of [lift({ loadBasis: 'machine' }, 'Row', ''), lift({}, 'Assisted dips')]) {
    assert.equal(read([session(0, movement), session(1, movement)]).strength.comparisons.length, 0);
  }
  const body = { weight: null, unit: null, loadBasis: 'bodyweight' };
  assert.equal(compare(body, { ...body, reps: 9 }).latest.kg, null);
  assert.equal(compare(body, { ...body, reps: 9 }).trend, 'up');
  assert.equal(compare(body, { ...body, weight: 12 }), undefined);
});

test('inclusive 84-day boundary, no duplicate dates, archived, incomplete or future training', () => {
  const rows = [session(0, lift()), session(0, lift()), session(84, lift()), session(-1, lift()),
    { ...session(3, lift()), archived: true }, { ...session(4, lift()), status: 'planned' }];
  assert.equal(read(rows).strength.comparisons.length, 0);
  assert.equal(read([...rows, session(83, lift())]).strength.comparisons.length, 1);
  assert.equal(read(Array.from({ length: 90 }, (_, i) => session(i))).recovery.consecutiveDays, 84);
  assert.throws(() => trainingInsights({}, '2026-02-29'), RangeError);
});

test('display filter prioritizes bilingual names and full identities stay distinct before clipping', () => {
  const names = ['Row', 'Press', 'Curl', '深蹲 Squat', 'a'.repeat(100) + '1', 'a'.repeat(100) + '2'];
  const rows = [0, 3].map(age => session(age, ...names.map(name => lift({ weight: age ? 45 : 40 }, name, 'x'.repeat(300)))));
  const result = read(rows, [], '深蹲');
  assert.equal(result.strength.comparisons[0].name, '深蹲 Squat');
  assert.equal(result.strength.comparisons.length, 1);
  assert.equal(result.strength.omittedCount, 5);
  assert.equal(read(rows).strength.comparisons.length, 3);
  assert.equal(read(rows).strength.omittedCount, 3);
  assert.deepEqual(result.recovery, read(rows).recovery);
  assert.ok(JSON.stringify(result).length <= 2000);
});

test('sleep compares only the requested date to the previous 14 days and excludes unknowns', () => {
  const history = [sleep(14, 400), sleep(3, 440), sleep(2, 460), sleep(1, 500), sleep(4, null), sleep(15, 900), sleep(-1, 800)];
  const sessions = [session(1), session(1), session(2), session(3), session(5)];
  assert.deepEqual(read(sessions, [...history, sleep(0, 390)]).recovery, {
    status: 'review', consecutiveDays: 3, lastTrainingDate: date(1), sleepMinutes: 390,
    sleepDate: date(0), baselineSleepMinutes: 450, baselineDays: 4, signals: ['shorter_sleep', 'training_streak'],
  });
  assert.equal(read(sessions, [...history, sleep(0, 391)]).recovery.status, 'no_flag');
  assert.equal(read(sessions, [...history.slice(1), sleep(0, 365)]).recovery.baselineSleepMinutes, null);
  assert.equal(read(sessions, history).recovery.sleepMinutes, null);
  assert.equal(read(sessions, history).recovery.status, 'insufficient');
  assert.equal(read([session(7)], [...history, sleep(0, 445)]).recovery.status, 'insufficient');
  assert.equal(read([session(6)], [...history, sleep(0, 445)]).recovery.status, 'no_flag');
  assert.equal(read([], [sleep(0, 0)]).recovery.sleepMinutes, 0);
  assert.equal(read([], [{ ...sleep(0, 400), exerciseMinutes: 60 }]).recovery.consecutiveDays, 0);
});

test('only a recent majority of at least two lower performances contributes to review', () => {
  const score = (age, previousAge, reps) => read([
    session(age, ...reps.map((n, i) => lift({ reps: n }, 'Lift ' + i))),
    session(previousAge, ...reps.map((_, i) => lift({}, 'Lift ' + i))),
  ]).recovery.signals;
  assert.deepEqual(score(6, 27, [7, 7, 9]), ['lower_performance']);
  assert.deepEqual(score(6, 28, [7, 7]), []);
  assert.deepEqual(score(7, 27, [7, 7]), []);
  assert.deepEqual(score(0, 3, [7]), []);
  assert.deepEqual(score(0, 3, [7, 7, 8, 8]), []);
});
