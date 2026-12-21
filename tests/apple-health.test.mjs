import test from 'node:test';
import assert from 'node:assert/strict';
import { previewAppleHealth, effectiveMeasurements } from '../lib/apple-health.mjs';
import { applyHealthMutation, healthSummary, healthContext, readHealthRecords } from '../lib/health.mjs';
import { mealPlanningHealthContext } from '../lib/meal-planning-context.mjs';
import { weightStats } from '../lib/weight-stats.mjs';

// Synthetic independent health histories. No seed records or inventory writes.
const day = '2026-06-14';
const now = '2026-06-15T02:00:00.000Z';
const capture = '2026-06-14T09:00:00-04:00';
const initial = () => ({ schemaVersion: 1, revision: 0, updatedAt: day, sessions: [], measurements: [], events: [], operationIds: [] });
const snapshot = (fields = {}) => ({ date: day, capturedAt: capture, weightKg: 70.4, activeKcal: 238.8, steps: 2189, sleepMinutes: 425, exerciseMinutes: 20, ...fields });
const apply = (s, action, patch) => applyHealthMutation(s, { action, operationId: 'op-' + s.revision, expectedRevision: s.revision, ...patch }, now);
const ingest = (s, ...snapshots) => apply(s, 'import_apple_health', { snapshots });
const manual = (s, weightKg) => apply(s, 'upsert_measurement', { measurement: {
  id: 'my-entry', source: 'chat', date: day, weightKg, waistCm: 80, notes: 'Manual record',
} });
const train = s => apply(s, 'upsert_session', { session: {
  id: 'my-session', date: day, title: 'Gym', status: 'completed', durationMinutes: 42,
  exercises: [{ name: 'Lift', sets: [{ setId: 'real-set', reps: 8 }] }],
} });

test('older health state imports daily metrics without creating a workout, body measurement or inventory operation', () => {
  const state = initial(), before = structuredClone(state), row = snapshot();
  const preview = previewAppleHealth(state, [row], now);
  assert.equal(preview.changedCount, 1);
  const saved = ingest(state, row);
  assert.deepEqual(saved.appleHealth, preview.days);
  assert.equal(saved.appleHealth[0].capturedAt, '2026-06-14T13:00:00.000Z');
  assert.equal(saved.appleHealth[0].updatedAt, now);
  assert.equal(saved.revision, 1);
  assert.equal(saved.events.length, 1);
  assert.equal(saved.events[0].action, 'import_apple_health');
  assert.deepEqual(saved.sessions, []);
  assert.deepEqual(saved.measurements, []);
  assert.equal(healthSummary(saved).completedSessionCount, 0);
  assert.equal('items' in saved || 'plans' in saved, false);
  assert.deepEqual(state, before);
  row.steps = 999;
  assert.equal(saved.appleHealth[0].steps, 2189);
});

test('same operation and independent replays are idempotent, stale revisions cannot change health', () => {
  const saved = ingest(initial(), snapshot()), before = structuredClone(saved);
  assert.strictEqual(applyHealthMutation(saved, { operationId: 'op-0', action: 'import_apple_health', snapshots: [snapshot()], expectedRevision: 0 }, now), saved);
  assert.strictEqual(ingest(saved, snapshot({ capturedAt: '2026-06-14T13:00:00Z' })), saved);
  assert.equal(previewAppleHealth(saved, [snapshot()], now).changedCount, 0);
  assert.throws(() => applyHealthMutation(saved, { operationId: 'new', action: 'import_apple_health', snapshots: [snapshot()], expectedRevision: 0 }, now),
    { code: 'HEALTH_REVISION_CONFLICT' });
  for (const capturedAt of [capture, '2026-06-14T12:59:59Z']) {
    assert.throws(() => ingest(saved, snapshot({ date: '2026-06-13' }), snapshot({ capturedAt, steps: 2290 })), { code: 'STALE_APPLE_HEALTH' });
  }
  assert.deepEqual(saved, before);
});

test('partial updates replace totals, preserve dates of carried readings, and support downward corrections', () => {
  const first = ingest(initial(), snapshot());
  const second = ingest(first, { date: day, capturedAt: '2026-06-14T15:00:00Z', steps: 4103, weightKg: null });
  assert.equal(second.appleHealth.length, 1);
  assert.equal(second.appleHealth[0].steps, 4103);
  assert.equal(second.appleHealth[0].weightKg, 70.4);
  assert.equal(second.appleHealth[0].earlierAsOf.weightKg, first.appleHealth[0].capturedAt);
  assert.equal(second.appleHealth[0].earlierAsOf.steps, undefined);
  assert.deepEqual(second.events.at(-1).previous, first.appleHealth);
  const third = ingest(second, { date: day, capturedAt: '2026-06-14T19:00:00Z', steps: 4000, exerciseMinutes: 0 });
  assert.equal(third.appleHealth[0].steps, 4000);
  assert.equal(third.appleHealth[0].exerciseMinutes, 0);
  assert.equal(third.appleHealth[0].earlierAsOf.sleepMinutes, first.appleHealth[0].capturedAt);
  const fourth = ingest(third, snapshot({ capturedAt: now, steps: 5100 }));
  assert.equal(fourth.appleHealth[0].earlierAsOf, undefined);
  assert.equal(fourth.appleHealth[0].steps, 5100);
  const partial = ingest(initial(), { date: day, capturedAt: capture, steps: 0 });
  assert.equal(partial.appleHealth[0].steps, 0);
  assert.equal(partial.appleHealth[0].activeKcal, null);
  assert.equal(healthSummary(partial).latest, null);
});

test('Toronto day boundaries are preserved across UTC midnight and daylight saving changes', () => {
  const imported = ingest(initial(), snapshot({ capturedAt: '2026-06-15T01:00:00Z' }));
  assert.equal(imported.appleHealth[0].date, day);
  assert.throws(() => ingest(initial(), snapshot({ date: '2026-06-15', capturedAt: now })), /Toronto/);
  assert.throws(() => ingest(initial(), snapshot({ date: '2026-03-08', capturedAt: '2026-03-08T04:59:59Z' })), /Toronto/);
  assert.equal(ingest(initial(), snapshot({ date: '2026-03-08', capturedAt: '2026-03-08T05:00:00Z' })).appleHealth[0].date, '2026-03-08');
});

test('invalid days, timestamps, metrics, duplicates, raw samples or unknown fields reject the whole batch', () => {
  const state = initial();
  for (const invalid of [
    { weightKg: -1 }, { weightKg: 0 }, { steps: 1.25 }, { steps: 300001 }, { steps: '123' }, { sleepMinutes: NaN },
    { activeKcal: Infinity }, { sleepMinutes: 1501 }, { exerciseMinutes: -5 }, { exerciseMinutes: 2500 },
    { date: '2026-02-29' }, { capturedAt: '2026-02-31T10:10:10Z' }, { capturedAt: '2026-06-15T02:05:01Z' },
    { capturedAt: '2026-06-14T09:00:00' }, { capturedAt: '2026-06-14' }, { capturedAt: 1234 },
    { routes: [] }, { notes: 'RAW' }, { source: 'manual' }, { updatedAt: now }, { id: 'manual' },
  ]) {
    assert.throws(() => ingest(state, snapshot({ date: '2026-06-10' }), snapshot(invalid)), { code: 'INVALID_APPLE_HEALTH' });
  }
  for (const batch of [[], [null], [snapshot(), snapshot()], Array(8).fill(snapshot()), [{ date: day, capturedAt: capture, steps: null }]]) {
    assert.throws(() => ingest(state, ...batch), { code: 'INVALID_APPLE_HEALTH' });
  }
  assert.throws(() => ingest({ ...state, appleHealth: 'bad' }, snapshot()), { code: 'INVALID_APPLE_HEALTH_STATE' });
  assert.throws(() => train({ ...state, appleHealth: [{}] }), { code: 'INVALID_APPLE_HEALTH_STATE' });
  assert.deepEqual(state, initial());
});

test('manual/Chat weights take precedence in charts and Chat, manual training details and later edits survive', () => {
  const s = train(manual(initial(), 71));
  const preview = previewAppleHealth(s, [snapshot()], now);
  assert.deepEqual(preview.manualWeightDates, [day]);
  assert.deepEqual(preview.manualTrainingDates, [day]);
  const imported = ingest(s, snapshot(), snapshot({ date: '2026-06-13', weightKg: 70 }));
  assert.deepEqual(imported.measurements, s.measurements);
  assert.deepEqual(imported.sessions, s.sessions);
  assert.equal(healthSummary(imported).weightCount, 2);
  assert.equal(healthSummary(imported).latest.weightKg, 71);
  assert.equal(healthSummary(imported).first.source, 'apple_health');
  assert.equal(weightStats(effectiveMeasurements(imported)).weeks.current.averageKg, 70.5);
  const context = mealPlanningHealthContext(imported);
  assert.equal(context.summary.latest7Days.averageKg, 70.5);
  assert.equal(context.summary.completedSessionCount, 1);
  assert.equal(context.recentCompletedSessions[0].durationMinutes, 42);
  assert.equal(context.recentCompletedSessions[0].setCount, 1);
  assert.equal(context.appleHealth.recentDays[0].exerciseMinutes, 20);
  assert.equal(context.appleHealth.recentDays[0].manualWeightKg, 71);
  assert.equal(context.appleHealth.recentDays[0].weightKg, 70.4);
  assert.equal(imported.appleHealth.at(-1).manualWeightKg, undefined);
  assert.match(context.appleHealth.instructions, /Never add steps/);
  assert.doesNotMatch(JSON.stringify(context), /Manual record|real-set/);
  const updated = manual(imported, 71.1);
  assert.deepEqual(updated.appleHealth, imported.appleHealth);
  const appended = apply(updated, 'append_training_sets', { sessionId: 'my-session', exerciseName: 'Lift', sets: [{ setId: 'more', reps: 5 }] });
  assert.deepEqual(appended.appleHealth, imported.appleHealth);
  assert.equal(appended.sessions[0].exercises[0].sets.length, 2);
  assert.equal(healthSummary(appended).latest.weightKg, 71.1);
  assert.equal(healthSummary(ingest(manual(initial(), null), snapshot())).weightCount, 1);
});

test('filtered reads paginate days, preserve lossless detail and never expose a training session for activity alone', () => {
  const state = ingest(train(initial()), snapshot(), snapshot({ date: '2026-06-12' }));
  const before = structuredClone(state);
  const first = readHealthRecords(state, { limit: 2 });
  assert.equal(first.returnedCount, 2);
  assert.equal(first.totalMatching, 3);
  assert.equal(first.appleHealth.length, 1);
  assert.equal(first.measurements.length, 0);
  first.appleHealth[0].steps = -1;
  const next = readHealthRecords(state, { cursor: first.nextCursor });
  assert.equal(next.appleHealth[0].date, '2026-06-12');
  assert.equal(readHealthRecords(state, { exercise: 'Lift' }).appleHealth.length, 0);
  const filtered = readHealthRecords(state, { to: '2026-06-13' });
  assert.equal(filtered.returnedCount, 1);
  assert.equal(filtered.sessions.length, 0);
  const detail = readHealthRecords(state, { recordId: filtered.appleHealth[0].id, recordType: 'apple_health' });
  assert.deepEqual(detail.record, state.appleHealth[0]);
  assert.equal(detail.recordType, 'apple_health');
  assert.deepEqual(state, before);
});

test('meal planning returns the latest seven imported dates within its budget and reports earlier omissions', () => {
  const seven = Array.from({ length: 7 }, (_, i) => snapshot({ date: '2026-06-' + String(14 - i).padStart(2, '0') }));
  const state = ingest(ingest(initial(), ...seven), snapshot({ date: '2026-06-07' }));
  const brief = mealPlanningHealthContext(state);
  assert.equal(brief.appleHealth.recentDays.length, 7);
  assert.equal(brief.appleHealth.recentDays[0].date, day);
  assert.equal(brief.appleHealth.omittedDayCount, 1);
  assert.equal(brief.appleHealth.lastImportAt, now);
  assert.equal(healthContext(state).appleHealth.recentDays.length, 7);
  assert.equal(brief.summary.latest7Days.count, 7);
  assert.equal(brief.summary.latest30Days.coverageDays, 8);
  brief.appleHealth.recentDays[0].steps = -1;
  assert.equal(state.appleHealth.at(-1).steps, 2189);
  const crowded = train(state);
  crowded.sessions[0].exercises = Array.from({ length: 30 }, () => ({ name: 'X'.repeat(160), sets: [] }));
  const compact = mealPlanningHealthContext(crowded);
  assert.equal(compact.truncated, true);
  assert.equal(compact.appleHealth.recentDays[0].steps, 2189);
  assert.ok(JSON.stringify(compact).length <= compact.charBudget);
});
