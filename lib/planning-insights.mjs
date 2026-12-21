import { validateAppleHealthStore } from './apple-health.mjs';
import { canonicalLocalDate } from './calendar-date.mjs';
import { energyInsights } from './energy-insights.mjs';
import { planningDate } from './plan-guidance.mjs';
import { trainingInsights } from './training-insights.mjs';

function energyReview(inventory, health, asOf) {
  if (inventory && Array.isArray(inventory.items)
    && (inventory.plans === undefined || Array.isArray(inventory.plans))
    && (inventory.dietHistory === undefined || Array.isArray(inventory.dietHistory))) {
    try { return { available: true, ...energyInsights(inventory, health, asOf) }; }
    catch { /* Keep working-set comparisons available during a diet read failure. */ }
  }
  return {
    available: false, status: 'insufficient', asOfDate: asOf, basis: 'reported_food_only',
    intakeDays: null, averageKcal: null, weightChangeKg: null, weightPeriodDays: null,
    intakeChangeKcal: null, stepsChange: null, activeKcalChange: null, signals: [],
    current: null, previous: null, weightComparison: null,
  };
}

function goalReview(energy, { weightGoal, foodKcalRange }) {
  if (weightGoal === undefined && foodKcalRange === undefined) return null;
  const enough = energy.status !== 'insufficient';
  const shift = !enough ? null : !energy.signals.includes('weight') ? 'no_clear_shift'
    : energy.weightChangeKg > 0 ? 'gain' : 'lose';
  const food = !foodKcalRange || !(energy.intakeDays >= 10) ? null : energy.averageKcal < foodKcalRange[0]
    ? 'below' : energy.averageKcal > foodKcalRange[1] ? 'above' : 'within';
  const direction = !weightGoal || !shift ? null : shift === 'no_clear_shift' ? 'no_clear_shift'
    : weightGoal === shift ? 'same_direction' : 'review';
  return { weightGoal: weightGoal ?? null, direction, foodKcalRange: foodKcalRange ?? null, food };
}

function guidanceFor({ strength, recovery, energy }, trainingStatus, options) {
  const { trainingTime } = options;
  const goal = goalReview(energy, options);
  const active = trainingStatus !== 'none' || trainingTime != null;
  const meal = active ? 'training' : recovery.status === 'review' ? 'recovery'
    : recovery.status === 'insufficient' && energy.status === 'insufficient' ? 'insufficient' : 'routine';
  const training = recovery.status === 'review' ? 'review' : strength.comparisons.length ? 'compare' : 'baseline';
  const mealAdvice = trainingStatus === 'completed'
    ? 'Use the completed session and reported food to plan only remaining meals. Check carbohydrate and protein coverage within the existing daily ranges.'
    : active
      ? 'Fit carbohydrates and protein into existing meals around the workout. Check remaining portions with check_food_plan and trainingTime when known. Never invent a session time.'
      : meal === 'recovery' ? 'Check how the user feels and offer easy familiar meals before changing targets.'
        : 'Use the usual meal preferences. An unlogged session does not establish a rest day.';
  const trainingAdvice = training === 'review'
    ? 'Check current fatigue and soreness first. Offer an easier option and avoid automatic progression.'
    : training === 'baseline' ? 'Read recent sets for the intended exercises. Establish a comparable baseline before suggesting progression.'
      : 'Start from the last comparable working set for each lift. Check reps and effort before progressing. Reassess mixed or lower results.';
  const energyAdvice = !energy.available ? 'Diet history unavailable. Do not infer intake.'
    : energy.status === 'insufficient' ? 'Insufficient completed days or weigh-ins. Preserve existing targets and flag gaps.'
      : goal?.direction === 'review' || goal?.food === 'below' || goal?.food === 'above'
        ? 'Check the reported food average and weight direction against the supplied goal. Review missing days and activity before discussing any adjustment.'
      : energy.status === 'review'
        ? 'Review the flagged shifts against the stated goal, actual intake, activity coverage and weight trend before proposing any target change.'
        : 'No large shift in comparable records. Keep the current target unless the goal or circumstances changed.';
  return { meal, training, trainingStatus, trainingTime: trainingTime ?? null, mealAdvice, trainingAdvice, energyAdvice,
    ...(goal ? { goal } : {}) };
}

/** Derive fresh context from the two actor-scoped snapshots. There is no write path or cached decision. */
export function planningInsights(inventory, health, options = {}) {
  const today = options.today ?? canonicalLocalDate();
  const targetDate = planningDate(options.targetDate, today);
  const { foodKcalRange: range, weightGoal } = options;
  if ((weightGoal !== undefined && !['maintain', 'lose', 'gain'].includes(weightGoal))
    || (range !== undefined && (!Array.isArray(range) || range.length !== 2
      || !range.every(value => Number.isFinite(value) && value >= 0) || range[0] > range[1]))) {
    throw Object.assign(new Error('Provide a stated weight goal and/or an ordered food-only calorie range.'), { status: 400 });
  }
  const asOf = targetDate < today ? targetDate : today;
  try {
    if (!Array.isArray(health?.sessions) || !Array.isArray(health.measurements)) throw new Error();
    validateAppleHealthStore(health.appleHealth);
    const sessions = health.sessions.filter(row => row?.date === targetDate && !row.archived);
    const trainingStatus = targetDate <= today && sessions.some(row => row.status === 'completed') ? 'completed'
      : sessions.some(row => row.status === 'planned') ? 'planned' : 'none';
    const planned = sessions.filter(row => row.status === 'planned')
      .flatMap(row => (row.exercises ?? []).map(exercise => exercise.name));
    const { strength, recovery } = trainingInsights(health, asOf, options.exercise, planned);
    const energy = energyReview(inventory, health, asOf);
    return {
      available: true, targetDate, asOf, healthRevision: health.revision, inventoryRevision: inventory?.revision ?? null,
      strength, recovery, energy,
      guidance: guidanceFor({ strength, recovery, energy }, trainingStatus, options),
    };
  } catch {
    return { available: false, targetDate, asOf, reason: 'Health analysis unavailable. Do not infer missing values.' };
  }
}
