import { effectiveMeasurements } from './apple-health.mjs';
import { canonicalLocalDate } from './calendar-date.mjs';
import { resolveDietDays } from './diet-day-summary.mjs';
import { planNutritionLines } from './diet-nutrition.mjs';
import { weightStats } from './weight-stats.mjs';

const rows = value => Array.isArray(value) ? value : [];
const mean = (values, scale = 1) => values.length
  ? Math.round(values.reduce((sum, n) => sum + n, 0) / values.length * scale) / scale : null;
const reported = source => source === 'reported' || source === 'confirmed_plan_portion';
const amount = value => Number.isFinite(value) && value >= 0;
const primary = ['breakfast', 'lunch', 'dinner'];

function completedFood(day) {
  if (day.plan) {
    const { plan } = day;
    // The outer status can still be draft after real check-ins. Neither the
    // draft nor a settlement is evidence of what was eaten.
    return !plan.draft && !plan.intakeDraft && !plan.supplementOnly && plan.status !== 'cancelled'
      && !rows(plan.dailySettlement?.assumedMealIds).length
      && primary.every(slot => plan.meals.some(meal => meal.slot === slot))
      && plan.meals.every(meal => meal.state === 'completed' && rows(meal.actualEntries).length
        && meal.actualEntries.every(entry => reported(entry.quantitySource) && amount(entry.quantity)))
      && planNutritionLines(plan).every(line => line.origin === 'reported');
  }
  // Historical imports have no structured meal slot. Require a reported
  // whole day and at least three complete meals with actual portion evidence.
  const { history } = day;
  return history.confirmation === 'reported_completed' && history.meals.length >= primary.length
    && history.meals.every(meal => meal.status === 'reported_completed' && rows(meal.items).length
      && meal.items.every(entry => reported(entry.quantitySource) && amount(entry.actualQuantity)));
}

function foodDays(inventory, inRange) {
  // Keep a single denominator across days. Unknown supplement labels should
  // neither erase a day of food nor turn into zero-calorie supplement reports.
  const plans = rows(inventory?.plans).filter(p => p?.format === 'meals_v1' && inRange(p))
    .map(plan => ({ ...plan, supplementDoses: [] }));
  const history = rows(inventory?.dietHistory).filter(inRange).map(record => {
    // Removing doses changes the evidence for a saved total. Use only
    // per-food values in that case. Never reuse an unreported menu total.
    if (!rows(record.supplements).length && record.confirmation === 'reported_completed'
      && rows(record.meals).every(meal => meal.status === 'reported_completed')) return record;
    return { ...record, supplements: [], nutrition: undefined, nutritionSignatures: undefined };
  });
  const days = new Map();
  for (const day of resolveDietDays(plans, history, rows(inventory?.items))) {
    const kcal = day.totals.find(total => total.key === 'kcal');
    if (!completedFood(day)) days.set(day.date, 'incomplete');
    else if (!Number.isFinite(kcal?.completeValue) || kcal.completeValue <= 0) days.set(day.date, 'missingKcal');
    else days.set(day.date, { kcal: kcal.completeValue, estimated: kcal.estimated });
  }
  return days;
}

function fullDayValues(days, key) {
  const values = [];
  for (const row of days) {
    // A later weight-only import cannot make a same-day step snapshot final.
    const captured = row.earlierAsOf?.[key] ?? row.capturedAt;
    if (amount(row[key]) && Number.isFinite(Date.parse(captured)) && canonicalLocalDate(captured) > row.date) {
      values.push(row[key]);
    }
  }
  return values;
}

/** Completed Toronto calendar days. This review never estimates energy needs
 * or interprets free-text preferences as a structured target. */
export function energyInsights(inventoryState, healthState, asOfDate = canonicalLocalDate()) {
  if (typeof asOfDate !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(asOfDate)
    || !Number.isFinite(Date.parse(asOfDate)) || new Date(asOfDate).toISOString().slice(0, 10) !== asOfDate) {
    throw new RangeError('Use a valid Toronto calendar date for the energy review.');
  }
  // Offset calendar labels in UTC, never 24-hour durations from local midnight.
  const anchor = Date.parse(asOfDate);
  const dates = Array.from({ length: 28 }, (_, i) =>
    new Date(anchor - (28 - i) * 86_400_000).toISOString().slice(0, 10));
  const windowDates = new Set(dates);
  const inRange = row => windowDates.has(row?.date);
  const food = foodDays(inventoryState, inRange);
  const appleHealth = rows(healthState?.appleHealth).filter(inRange);
  const measurements = rows(healthState?.measurements).filter(inRange);
  const weights = weightStats(effectiveMeasurements({ appleHealth, measurements })).points;

  function weightWindow(keys) {
    const values = weights.filter(row => keys.includes(row.date)).map(row => row.weightKg);
    return { from: keys[0], to: keys.at(-1), weightDays: values.length, averageKg: mean(values, 100) };
  }
  function period(keys) {
    const days = keys.map(date => food.get(date));
    const recorded = days.filter(day => day?.kcal > 0);
    const activity = appleHealth.filter(row => keys.includes(row.date));
    const steps = fullDayValues(activity, 'steps'), energy = fullDayValues(activity, 'activeKcal');
    return {
      ...weightWindow(keys), intakeDays: recorded.length, averageKcal: mean(recorded.map(day => day.kcal)),
      estimatedDays: recorded.filter(day => day.estimated).length,
      excluded: { noRecord: days.filter(day => !day).length, incomplete: days.filter(day => day === 'incomplete').length,
        missingKcal: days.filter(day => day === 'missingKcal').length },
      stepsDays: steps.length, averageSteps: mean(steps),
      activeKcalDays: energy.length, averageActiveKcal: mean(energy),
    };
  }
  const previous = period(dates.slice(0, 14)), current = period(dates.slice(14));
  let weightPeriodDays = null, weightComparison = null;
  for (const [length, minimum] of [[14, 6], [7, 3]]) {
    const earlier = weightWindow(dates.slice(-2 * length, -length));
    const latest = weightWindow(dates.slice(-length));
    if (earlier.weightDays >= minimum && latest.weightDays >= minimum) {
      weightPeriodDays = length;
      weightComparison = { previous: earlier, current: latest };
      break;
    }
  }
  const weightChangeKg = weightComparison
    ? Math.round((weightComparison.current.averageKg - weightComparison.previous.averageKg) * 100) / 100 : null;
  const change = (key, count) => previous[count] >= 10 && current[count] >= 10
    ? current[key] - previous[key] : null;
  const intakeChangeKcal = change('averageKcal', 'intakeDays');
  const stepsChange = change('averageSteps', 'stepsDays');
  const activeKcalChange = change('averageActiveKcal', 'activeKcalDays');
  // Display filters for shifts worth comparing, not dietary prescriptions.
  const signals = [];
  const enough = current.intakeDays >= 10 && weightComparison !== null;
  function signal(key, delta, baseline, minimum, fraction) {
    if (enough && delta !== null && Math.abs(delta) >= Math.max(minimum, baseline * fraction)) signals.push(key);
  }
  signal('weight', weightChangeKg, weightComparison?.previous.averageKg, 0.5, 0.01);
  signal('intake', intakeChangeKcal, previous.averageKcal, 200, 0.1);
  signal('steps', stepsChange, previous.averageSteps, 1500, 0.2);
  signal('activeKcal', activeKcalChange, previous.averageActiveKcal, 100, 0.2);
  return {
    status: !enough ? 'insufficient' : signals.length ? 'review' : 'stable',
    asOfDate, basis: 'reported_food_only', intakeDays: current.intakeDays, averageKcal: current.averageKcal,
    weightChangeKg, weightPeriodDays, intakeChangeKcal, stepsChange, activeKcalChange, signals,
    current, previous, weightComparison,
  };
}
