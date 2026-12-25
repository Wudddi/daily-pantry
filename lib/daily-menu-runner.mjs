import { readDailyMenuSettlementPolicy } from './daily-menu-policy.mjs';
import { projectCurrentDietPlan } from './diet-current-plan.mjs';

const currentDayClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', hourCycle: 'h23',
});
const currentDayCutoffHour = 19;

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

/** Preview one explicitly named Toronto calendar day. Never return a backlog. */
export function currentDaySettlementCandidate(state, date, at = new Date().toISOString()) {
  const instant = new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new RangeError('Settlement requires a valid timestamp.');
  const { year, month, day, hour } = Object.fromEntries(currentDayClock.formatToParts(instant).map(part => [part.type, part.value]));
  const localDate = [year, month, day].join('-');
  const policy = readDailyMenuSettlementPolicy(state);
  const result = (reason, planId = null) => ({
    date, localDate, ready: reason === 'ready', reason, planId, policyStartDate: policy?.startsOn ?? null,
  });

  if (!validDate(date)) return result('invalid_date');
  if (date !== localDate) return result('different_local_date');
  if (!policy?.enabled) return result('policy_disabled');
  if (date < policy.startsOn) return result('before_policy');
  if (Number(hour) < currentDayCutoffHour) return result('before_cutoff');

  const plans = state.plans ?? [];
  const datedPlans = plans.filter(plan => plan.format === 'meals_v1' && plan.date === date);
  if (!datedPlans.length) return result('no_plan');
  if (datedPlans.length !== 1) return result('ambiguous_plan');
  const [plan] = datedPlans;
  if (!plan.id || plans.filter(record => record.id === plan.id).length !== 1) return result('ambiguous_plan');
  if (plan.dailySettlement?.source === 'automatic_menu' && plan.dailySettlement.date === date) {
    return result('already_processed', plan.id);
  }
  if (plan.dailySettlement != null) return result('settlement_conflict', plan.id);
  if (['cancelled', 'closed_with_actuals'].includes(plan.status)) return result('closed_plan', plan.id);
  if (plan.intakeDraft != null) return result('pending_intake_draft', plan.id);
  const current = projectCurrentDietPlan(plan, state.items ?? []);
  if (current.supplementOnly === true || !current.meals?.some(meal =>
    meal.state !== 'cancelled' && meal.plannedItems?.some(line => line.quantity > 0))) {
    return result('no_food_menu', plan.id);
  }
  return result('ready', plan.id);
}

export function dailyMenuSettlementCandidates(state, now = new Date().toISOString()) {
  const policy = readDailyMenuSettlementPolicy(state);
  const localDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  if (!policy?.enabled) return { enabled: false, localDate, policy, candidates: [], ambiguousDates: [], total: 0, hasMore: false };
  const byDate = new Map(), alreadyProcessed = [], dateCounts = new Map(), idCounts = new Map();
  for (const plan of state.plans ?? []) {
    idCounts.set(plan.id, (idCounts.get(plan.id) ?? 0) + 1);
    if (plan.format === 'meals_v1') dateCounts.set(plan.date, (dateCounts.get(plan.date) ?? 0) + 1);
    if (plan.format !== 'meals_v1' || plan.date < policy.startsOn || plan.date >= localDate || ['cancelled', 'closed_with_actuals'].includes(plan.status)) continue;
    // Old supplement-only records may still hold the saved food menu in draft.
    // Match the writer's canonical projection without modifying those records.
    const current = projectCurrentDietPlan(plan, state.items ?? []);
    if (current.supplementOnly === true || !current.meals?.length) continue;
    if (!byDate.has(plan.date)) byDate.set(plan.date, []);
    byDate.get(plan.date).push(plan);
  }
  const ambiguousDates = [], candidates = [];
  for (const [date, plans] of byDate) {
    if (dateCounts.get(date) !== 1 || !plans[0].id || idCounts.get(plans[0].id) !== 1) { ambiguousDates.push(date); continue; }
    const plan = plans[0];
    if (plan.dailySettlement?.source === 'automatic_menu' && plan.dailySettlement.date === date) {
      alreadyProcessed.push({ date, planId: plan.id, accounting: plan.dailySettlement.accounting }); continue;
    }
    if (plan.intakeDraft != null || plan.dailySettlement != null) continue;
    candidates.push({ date, planId: plan.id, inventoryAccounting: plan.inventoryAccounting, dailySettlement: plan.dailySettlement ?? null });
  }
  candidates.sort((a, b) => a.date.localeCompare(b.date));
  return { enabled: true, localDate, policy, candidates: candidates.slice(0, 7), total: candidates.length, hasMore: candidates.length > 7, ambiguousDates,
    alreadyProcessedCount: alreadyProcessed.length, pendingPreviousCount: alreadyProcessed.filter(p => p.accounting === 'pending_reconciliation').length };
}
