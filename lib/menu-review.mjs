import { applyDietAction, materializeDietPlanForEdit } from './diet.mjs';
import { nutritionTotalsFromLines, planNutritionTotals } from './diet-nutrition.mjs';
import { menuCredit, projectEarlierMeals, remainingMenuRequirements } from './menu-stock.mjs';
import { matchingHiddenMeal } from './meal-library.mjs';
import { inventoryAccountingContext } from './inventory-accounting-context.mjs';
import { activePlanningIntent } from './planning-intent.mjs';
import { readPlanFeedback } from './plan-feedback.mjs';

const minutes = time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null;
const round = n => Math.round(n * 1e6) / 1e6;
const invalid = (message, status = 400) => { throw Object.assign(new Error(message), { status, code: 'INVALID_MENU_REVIEW' }); };

function matchesCorrection(meal, change, remaining) {
  if (meal.slot !== change.slot) return false;
  if (change.kind === 'time') return !!change.before && (meal.plannedTime || meal.plannedTimeText) === change.before.name;
  if (change.kind === 'recipe') return (meal.recipeGroups ?? []).some(group =>
    group.name === change.before?.name && (group.portion ?? 1) === change.before.quantity
      && remaining.some(line => group.lineIds.includes(line.id)));
  if (!change.before?.itemId || !['swap', 'remove', 'amount'].includes(change.kind)) return false;
  if (!remaining.some(line => line.itemId === change.before.itemId)) return false;
  const lines = meal.plannedItems.filter(line => line.itemId === change.before.itemId && line.unit === change.before.unit);
  return lines.length > 0 && (change.kind !== 'amount'
    || round(lines.reduce((n, line) => n + line.quantity, 0)) === change.before.quantity);
}

function checkSchedule(meals, trainingTime, issues) {
  const start = trainingTime == null ? null : minutes(trainingTime);
  if (trainingTime != null && start === null) invalid('Use a local HH:mm training time.');
  const timed = meals.filter(meal => minutes(meal.plannedTime) !== null);
  for (const meal of timed) {
    const time = minutes(meal.plannedTime);
    if (meal.slot === 'snack' && timed.some(other => other.slot === 'dinner' && Math.abs(minutes(other.plannedTime) - time) < 60)) {
      issues.push({ code: 'close_meals', meal: meal.title, time: meal.plannedTime });
    }
    if (start !== null && meal.slot !== 'snack' && start >= time && start - time < 60) {
      issues.push({ code: 'training_gap', meal: meal.title, time: meal.plannedTime, trainingTime });
    }
  }
}

// Only explicit clock times place a remaining meal on either side of the
// start. A meal after the start may still be during the training session.
function trainingMeals(upcoming, trainingTime) {
  const start = minutes(trainingTime);
  const nearest = { before: null, afterStart: null };
  for (const { meal, lines } of upcoming) {
    const time = minutes(meal.plannedTime);
    if (time === null || time === start || ['completed', 'cancelled', 'skipped'].includes(meal.state)) continue;
    const side = time < start ? 'before' : 'afterStart';
    const gap = Math.abs(time - start);
    if (nearest[side] && nearest[side].gap <= gap) continue;
    const remaining = lines.filter(line => line.quantity !== 0);
    if (!remaining.length) continue;
    nearest[side] = { gap, meal, remaining };
  }
  function summary(candidate) {
    if (!candidate) return null;
    const { meal, remaining } = candidate;
    const totals = nutritionTotalsFromLines(remaining.map(line => ({
      snapshot: line.nutritionSnapshot, unit: line.unit, quantity: line.quantity,
    })));
    const grams = key => totals.find(total => total.key === key).completeValue;
    return { id: meal.id, time: meal.plannedTime, slot: meal.slot, carbsG: grams('carbs'), proteinG: grams('protein') };
  }
  return { trainingTime, before: summary(nearest.before), afterStart: summary(nearest.afterStart) };
}

function checkNutrition(totals, targets, issues) {
  if (targets != null && (typeof targets !== 'object' || Array.isArray(targets)
    || Object.keys(targets).some(key => !totals.some(total => total.key === key)))) {
    invalid('Provide a minimum and maximum for each supplied nutrition range.');
  }
  for (const total of totals) {
    const range = targets?.[total.key];
    if (range !== undefined && (!Array.isArray(range) || range.length !== 2
      || !range.every(n => Number.isFinite(n) && n >= 0) || range[0] > range[1])) {
      invalid('Provide a minimum and maximum for each supplied nutrition range.');
    }
    if (total.partial || total.value === null) {
      issues.push({ code: 'partial_nutrition', nutrient: total.key });
      continue;
    }
    if (range == null) continue;
    if (total.value < range[0] || total.value > range[1]) {
      issues.push({ code: 'reference_range', nutrient: total.key, value: total.value, range });
    }
  }
}

/** Check remaining food against current balances; reported meals are already accounted for. */
export function reviewMenu(state, plan, options = {}) {
  const items = new Map(state.items.map(item => [item.id, item]));
  const { active, suggestions } = readPlanFeedback(state.planningMemory, plan.date);
  const issues = [], upcoming = [], sharedStock = [];
  const forecasts = projectEarlierMeals(state, plan.date);
  const requirements = remainingMenuRequirements(plan, (meal, lines) => {
    upcoming.push({ meal, lines });
    if (matchingHiddenMeal(meal, state.planningMemory?.mealChoices)) issues.push({ code: 'hidden_meal', meal: meal.title });
    for (const rule of [...active, ...suggestions]) {
      if (rule.change && matchesCorrection(meal, rule.change, lines)) {
        issues.push({ code: rule.dates ? 'repeated_edit' : 'prior_edit', meal: meal.title, key: rule.key,
          reason: rule.reason, before: rule.change.before, after: rule.change.after });
      }
    }
  });
  const pending = inventoryAccountingContext(state).byItemId;
  for (const [itemId, row] of requirements) {
    const item = items.get(itemId);
    const context = { itemId, name: item?.name ?? itemId, meal: [...row.meals].join(' / ') };
    if (!item || ['archived', 'pending'].includes(item.status)) {
      issues.push({ code: 'unavailable', ...context });
      continue;
    }
    const intent = activePlanningIntent(item, plan.date);
    if (intent && !['prioritize', 'use_first'].includes(intent.kind)) {
      issues.push({ code: intent.kind, ...context, reason: intent.note });
    }
    const forecast = forecasts.get(itemId);
    if (row.quantity === null || item.unit !== row.unit || Object.hasOwn(pending, itemId)
      || forecast?.projectedAvailable === null) {
      issues.push({ code: 'check_balance', ...context });
      continue;
    }
    const onHand = item.status === 'depleted' ? 0 : item.quantity;
    const balance = forecast ? forecast.projectedAvailable : onHand;
    const available = balance == null ? null : round(balance + menuCredit(plan, item));
    if (available != null && available < row.quantity) {
      issues.push({ code: 'shortage', ...context, quantity: row.quantity, available, unit: row.unit,
        shortfall: round(row.quantity - available), ...(forecast ? { onHand, earlierUse: forecast.earlierUse } : {}) });
    } else if (forecast) {
      sharedStock.push({ itemId, name: context.name, unit: row.unit, onHand, earlierUse: forecast.earlierUse, available });
    }
  }
  const totals = planNutritionTotals(plan);
  checkSchedule(upcoming.map(({ meal }) => meal), options.trainingTime, issues);
  checkNutrition(totals, options.targets, issues);
  return { date: plan.date, planId: plan.id, upcomingMeals: upcoming.length, totals, issues: issues.slice(0, 32),
    ...(options.trainingTime != null ? { trainingMeals: trainingMeals(upcoming, options.trainingTime) } : {}),
    ...(sharedStock.length ? { sharedStock: sharedStock.slice(0, 32), sharedStockCount: sharedStock.length } : {}),
    issueCount: issues.length, truncated: issues.length > 32, activeRuleCount: active.length,
    instructions: 'Resolve stock issues and review reserved uses, hidden meals and repeated edits before presenting. Check taste, portions, packing, prep effort, training time and complete user preferences. Nutrition ranges are flexible references only. Missing labels remain unknown. No need to add food just to hit numbers.' };
}

/** Validate the proposed plan using the real draft path, without persisting a revision or feedback. */
export function previewMenu(state, input = {}) {
  if (input.expectedRevision !== state.revision) invalid('Refresh inventory before checking a proposed menu.', 409);
  const modes = ['plan', 'patch', 'planId'].filter(key => input[key] != null);
  if (modes.length !== 1) invalid('Supply one proposed plan, targeted patch or existing plan ID.');
  const id = input.plan?.id ?? input.patch?.planId ?? input.planId;
  if ((state.dietHistory ?? []).some(record => record.id === id)) {
    invalid('Historical archives cannot be used as daily menus.', 409);
  }
  let candidate = state;
  if (input.plan || input.patch) {
    const action = input.plan ? { action: 'save_meal_plan_draft', plan: input.plan }
      : { ...input.patch, action: 'patch_meal_plan', mode: 'draft' };
    const result = applyDietAction(state, action);
    candidate = { ...state, plans: result.plans };
  }
  const plan = materializeDietPlanForEdit(candidate, id);
  return { revision: state.revision, inventoryEffect: 'none', saved: false, ...reviewMenu(state, plan, input) };
}
