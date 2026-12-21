const WINDOW = 84;
const DAY = 86_400_000;
const list = value => Array.isArray(value) ? value : [];
const key = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ') : '';
const bounded = (n, max) => Number.isFinite(n) && n >= 0 && n <= max ? n : null;

// Compare the calendar keys already assigned in Toronto, independent of DST.
function ordinal(date) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const ms = Date.parse(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date ? ms / DAY : null;
}

function label(value, limit) {
  if (typeof value !== 'string') return '';
  const chars = Array.from(value.replace(/[\s\p{Cc}\p{Cs}]+/gu, ' ').trim());
  return chars.length <= limit ? chars.join('') : chars.slice(0, limit - 1).join('') + '…';
}

function observation(set, date, equipment) {
  if (set?.kind !== 'working' || !Number.isInteger(set.reps) || set.reps < 1 || set.reps > 2000) return null;
  let kg = null;
  if (set.loadBasis === 'bodyweight') {
    // A number here could mean body mass, additional resistance or assistance.
    if (set.weight != null && set.weight !== 0) return null;
  } else {
    if (!['total', 'single_hand', 'machine'].includes(set.loadBasis)
      || (set.loadBasis === 'machine' && !equipment) || !['kg', 'lb'].includes(set.unit)
      || !bounded(set.weight, 5000)) return null;
    kg = Math.round(set.weight * (set.unit === 'lb' ? 0.45359237 : 1) * 100) / 100;
    if (!kg) return null;
  }
  return { date, kg, reps: set.reps, rir: bounded(set.rir, 100), rpe: bounded(set.rpe, 10) };
}

// One actual working set per movement and date. Never combine the load of
// one set with repetitions or effort from a different one.
function preferred(next, prior) {
  if (!prior) return true;
  if (next.kg !== prior.kg) return next.kg > prior.kg;
  if (next.reps !== prior.reps) return next.reps > prior.reps;
  // Break ties consistently even when session order changes.
  const detail = row => Number(row.rir !== null) + Number(row.rpe !== null);
  if (detail(next) !== detail(prior)) return detail(next) > detail(prior);
  if (next.rir !== prior.rir) return (next.rir ?? Infinity) < (prior.rir ?? Infinity);
  return next.rpe > prior.rpe;
}

function direction(a, b) {
  // Suppress small differences from plate labels rounded across kg and lb.
  const change = b.kg === null ? 0 : b.kg - a.kg;
  const load = Math.abs(change) <= Math.max(0.05, a.kg * 0.0025) + 1e-9 ? 0 : change;
  const reps = b.reps - a.reps;
  if (load * reps < 0) return 'mixed';
  const rir = a.rir !== null && b.rir !== null ? b.rir - a.rir : 0;
  const rpe = a.rpe !== null && b.rpe !== null ? a.rpe - b.rpe : 0;
  if (rir * rpe < 0) return 'mixed';
  // More work at higher effort (or less work at lower effort) is ambiguous.
  // Subjective ratings on their own do not establish a change in output.
  const output = load || reps;
  if (output * (rir || rpe) < 0) return 'mixed';
  return output > 0 ? 'up' : output < 0 ? 'down' : 'steady';
}

function recoverySummary(days, sleep, comparisons, lastTrainingDate) {
  const signals = [];
  let consecutiveDays = 0;
  const start = days.has(0) ? 0 : 1;
  while (days.has(start + consecutiveDays)) consecutiveDays++;
  const sleepMinutes = sleep.get(0)?.minutes ?? null;
  const history = [...sleep].filter(([age]) => age > 0).map(([, row]) => row.minutes).sort((a, b) => a - b);
  const n = history.length;
  const baselineSleepMinutes = n >= 4 ? (history[Math.floor((n - 1) / 2)] + history[Math.floor(n / 2)]) / 2 : null;
  // Descriptive review cues, never a medical assessment or training prescription.
  if (sleepMinutes !== null && baselineSleepMinutes !== null && baselineSleepMinutes - sleepMinutes >= 60) signals.push('shorter_sleep');
  if (consecutiveDays >= 3) signals.push('training_streak');
  const recent = comparisons.filter(row => row.age < 7 && row.previousAge < 28);
  const declines = recent.filter(row => row.trend === 'down').length;
  if (declines >= 2 && declines > recent.length / 2) signals.push('lower_performance');
  const sufficient = sleepMinutes !== null && baselineSleepMinutes !== null && [...days].some(age => age < 7);
  return {
    status: signals.length >= 2 ? 'review' : sufficient ? 'no_flag' : 'insufficient',
    consecutiveDays, lastTrainingDate, sleepMinutes, sleepDate: sleep.get(0)?.date ?? null,
    baselineSleepMinutes, baselineDays: n, signals,
  };
}

/** Compare the two latest distinct training days for each like-for-like lift.
 * Prioritize the requested lift, then planned exercises. Filters never change the recovery evidence. */
export function trainingInsights(healthState, asOfDate, exerciseFilter = '', plannedExercises = []) {
  const anchor = ordinal(asOfDate);
  if (anchor === null) throw new RangeError('Use a valid Toronto calendar date.');
  const filter = key(exerciseFilter);
  const priority = new Set(plannedExercises.map(key).filter(Boolean));
  const days = new Set(), sleep = new Map(), groups = new Map();
  let lastTrainingDate = null;
  for (const session of list(healthState?.sessions)) {
    const day = ordinal(session?.date);
    if (day === null || day > anchor || anchor - day >= WINDOW || session.archived || session.status !== 'completed') continue;
    const age = anchor - day;
    days.add(age);
    if (!lastTrainingDate || session.date > lastTrainingDate) lastTrainingDate = session.date;
    for (const movement of list(session.exercises)) {
      const name = key(movement?.name), equipment = key(movement?.equipment);
      // A higher counterweight can reduce resistance. Its direction is unknown.
      if (!name || /\b(?:assist(?:ed|ance)?|counterweight)\b|辅助|輔助|助力/.test(name + ' ' + equipment)) continue;
      for (const set of list(movement.sets)) {
        const point = observation(set, session.date, equipment);
        if (!point) continue;
        const id = JSON.stringify([name, equipment, set.loadBasis]);
        if (!groups.has(id)) groups.set(id, new Map());
        const group = groups.get(id);
        if (preferred(point, group.get(age)?.point)) group.set(age, { point, movement, loadBasis: set.loadBasis });
      }
    }
  }
  for (const row of list(healthState?.appleHealth)) {
    const day = ordinal(row?.date);
    if (day === null || day > anchor || anchor - day > 14 || bounded(row.sleepMinutes, 1500) === null) continue;
    sleep.set(anchor - day, { date: row.date, minutes: row.sleepMinutes });
  }
  const comparisons = [];
  for (const [id, group] of groups) {
    if (group.size < 2) continue;
    const [age, previousAge] = [...group.keys()].sort((a, b) => a - b);
    const { point: latest, movement, loadBasis } = group.get(age);
    const previous = group.get(previousAge).point;
    const match = filter && key(movement.name).includes(filter) ? 2 : priority.has(key(movement.name)) ? 1 : 0;
    comparisons.push({
      id, match, age, previousAge,
      name: label(movement.name, 56), equipment: label(movement.equipment, 36),
      loadBasis, trend: direction(previous, latest), previous, latest,
    });
  }
  comparisons.sort((a, b) => b.match - a.match || a.age - b.age || a.previousAge - b.previousAge || a.id.localeCompare(b.id, 'en'));
  const shown = comparisons.filter(row => !filter || row.match === 2).slice(0, 3).map(({ name, equipment, loadBasis, trend, previous, latest }) =>
    ({ name, equipment, loadBasis, trend, previous, latest }));
  const result = {
    strength: { windowDays: WINDOW, comparisons: shown, omittedCount: comparisons.length - shown.length },
    recovery: recoverySummary(days, sleep, comparisons, lastTrainingDate),
  };
  // Keep the surrounding health context intact even for heavily escaped labels.
  while (shown.length && JSON.stringify(result).length > 2000) {
    shown.pop();
    result.strength.omittedCount++;
  }
  return result;
}
