import { canonicalLocalDate } from './calendar-date.mjs';

// Import only daily aggregates. Raw samples, routes and free text never enter
// health storage through this action, even if a caller sends them directly.
const ranges = { weightKg: 1_000, steps: 300_000, activeKcal: 30_000, sleepMinutes: 1_500, exerciseMinutes: 1_500 };
const metrics = Object.keys(ranges);
const allowed = new Set(['date', 'capturedAt', ...metrics]);
const stored = new Set([...allowed, 'id', 'updatedAt', 'earlierAsOf']);
const plainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validDate = s => typeof s === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const validInstant = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(s)
  && validDate(s.slice(0, 10)) && Number.isFinite(Date.parse(s));
const utc = s => validInstant(s) && new Date(s).toISOString() === s;
const validMetric = (key, value) => Number.isFinite(value) && value >= 0 && value <= ranges[key]
  && (key !== 'weightKg' || value > 0) && (key !== 'steps' || Number.isInteger(value));
const recordId = date => 'apple-health-' + date;
function fail(message, status = 400, code = 'INVALID_APPLE_HEALTH') {
  throw Object.assign(new Error(message), { status, code });
}

/** Prior versions have no Apple Health array. Never replace malformed saved data with an empty history. */
export function validateAppleHealthStore(days) {
  if (days === undefined) return;
  const invalid = () => fail('Saved Apple Health data could not be read. Existing records are unchanged.', 503, 'INVALID_APPLE_HEALTH_STATE');
  if (!Array.isArray(days) || days.length > 20_000) invalid();
  let previousDate = '';
  for (const row of days) {
    if (!plainObject(row) || Object.keys(row).some(key => !stored.has(key))
      || !validDate(row.date) || row.date <= previousDate || row.id !== recordId(row.date)
      || !utc(row.capturedAt) || !utc(row.updatedAt)
      || !metrics.some(key => row[key] !== null)
      || metrics.some(key => row[key] !== null && !validMetric(key, row[key]))) invalid();
    if (row.earlierAsOf !== undefined && (!plainObject(row.earlierAsOf)
      || Object.entries(row.earlierAsOf).some(([key, at]) => !metrics.includes(key) || row[key] === null || !utc(at) || at >= row.capturedAt))) invalid();
    previousDate = row.date;
  }
}

function normalize(raw, now) {
  if (!plainObject(raw) || Object.keys(raw).some(key => !allowed.has(key))) {
    fail('Import only daily Apple Health totals. Remove unrecognized fields.');
  }
  if (!validDate(raw.date) || !validInstant(raw.capturedAt)) {
    fail('Use a valid date and a capture time with a time zone.');
  }
  const capturedAt = new Date(raw.capturedAt).toISOString();
  if (Date.parse(capturedAt) > now.getTime() + 300_000 || raw.date > canonicalLocalDate(capturedAt) || raw.date > canonicalLocalDate(now)) {
    fail('Check the device clock and Toronto date. Future Apple Health data cannot be imported.');
  }
  if (metrics.some(key => raw[key] != null && !validMetric(key, raw[key]))) {
    fail('Check Apple Health values and units. Steps must be whole, weight in kg, energy in kcal and durations in minutes.');
  }
  if (!metrics.some(key => raw[key] != null)) {
    fail('No measurements found for this date. Check Apple Health permissions and try again.');
  }
  return { date: raw.date, capturedAt, ...Object.fromEntries(metrics.map(key => [key, raw[key] ?? null])) };
}

// A repeated import can replace a daily value, never add another day's worth
// of steps or calories. A missing field also keeps its original capture time.
function mergeDay(previous, incoming, updatedAt) {
  const row = { id: recordId(incoming.date), ...incoming, updatedAt };
  if (!previous) return row;
  const older = incoming.capturedAt < previous.capturedAt;
  const earlier = {};
  let changed = false;
  for (const key of metrics) {
    const priorTime = previous.earlierAsOf?.[key] ?? previous.capturedAt;
    const value = incoming[key];
    if (value === null) {
      row[key] = previous[key];
      if (row[key] !== null && priorTime < incoming.capturedAt) earlier[key] = priorTime;
      continue;
    }
    if (older || (previous[key] !== null && incoming.capturedAt === priorTime && previous[key] !== value)) {
      fail('A newer or conflicting Apple Health reading is saved. Run the shortcut again.', 409, 'STALE_APPLE_HEALTH');
    }
    if (previous[key] !== value || priorTime !== incoming.capturedAt) changed = true;
  }
  if (Object.keys(earlier).length) row.earlierAsOf = earlier;
  return changed ? row : previous;
}

/** Same calculation for the authenticated save and the read-only browser preview. */
export function previewAppleHealth(state, snapshots, now = new Date()) {
  validateAppleHealthStore(state.appleHealth);
  if (!Array.isArray(snapshots) || !snapshots.length || snapshots.length > 7) {
    fail('Import one to seven Apple Health days at a time.');
  }
  const clock = new Date(now), updatedAt = clock.toISOString();
  const days = new Map((state.appleHealth ?? []).map(row => [row.date, row]));
  const seen = new Set(), manualWeightDates = [], manualTrainingDates = [];
  let changedCount = 0;
  for (const snapshot of snapshots) {
    const incoming = normalize(snapshot, clock);
    const { date } = incoming;
    if (seen.has(date)) fail('Only one Apple Health summary per date is allowed.');
    seen.add(date);
    const previous = days.get(date);
    const row = mergeDay(previous, incoming, updatedAt);
    if (row !== previous) { days.set(date, row); changedCount++; }
    if (row.weightKg !== null && state.measurements.some(m => !m.archived && m.date === date && m.weightKg != null)) manualWeightDates.push(date);
    if (row.exerciseMinutes !== null && state.sessions.some(s => !s.archived && s.date === date && s.status === 'completed')) manualTrainingDates.push(date);
  }
  if (days.size > 20_000) fail('Apple Health storage is full. Existing records are unchanged.');
  return { days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)), changedCount, manualWeightDates, manualTrainingDates };
}

/** A read-only chart projection. User and Chat records win on the same day. */
export function effectiveMeasurements(state) {
  const measurements = state?.measurements ?? [];
  if (!state?.appleHealth?.length) return measurements;
  const entered = new Set(measurements.filter(m => !m.archived && m.weightKg != null).map(m => m.date));
  const rows = [...measurements];
  for (const day of state.appleHealth) {
    if (day.weightKg === null || entered.has(day.date)) continue;
    const capturedAt = day.earlierAsOf?.weightKg ?? day.capturedAt;
    rows.push({
      id: day.id, date: day.date, weightKg: day.weightKg, source: 'apple_health', archived: false,
      waistCm: null, bodyFatPct: null, condition: '', notes: '', sourceText: '', createdAt: capturedAt, updatedAt: day.updatedAt,
    });
  }
  return rows;
}

/** Bounded, date-stamped data for meal planning. Health never implies consumption. */
export function appleHealthBrief(state) {
  const days = state.appleHealth;
  if (!days?.length) return null;
  const recentDays = structuredClone(days.slice(-7).reverse());
  const entered = new Map(state.measurements.filter(m => !m.archived && m.weightKg != null).map(m => [m.date, m.weightKg]));
  for (const day of recentDays) {
    if (entered.has(day.date)) day.manualWeightKg = entered.get(day.date);
  }
  return {
    recentDays, omittedDayCount: days.length - recentDays.length,
    lastImportAt: days.reduce((latest, day) => day.updatedAt > latest ? day.updatedAt : latest, ''),
    instructions: 'Toronto dates. Check the date and capturedAt or earlierAsOf for each reading. Today can be partial. Missing values are unknown. Use manualWeightKg when present. Exercise minutes are an activity metric and may overlap logged sessions. Never add steps or workout energy to activeKcal, infer completed sets, change intake, or settle stock from these readings.',
  };
}
