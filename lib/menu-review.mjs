import { applyDietAction, materializeDietPlanForEdit } from './diet.mjs';
import { planNutritionTotals, transferredFoodRemainders } from './diet-nutrition.mjs';
import { mealExecutionView } from './diet-edit-read.mjs';
import { matchingHiddenMeal } from './meal-library.mjs';
import { inventoryAccountingContext } from './inventory-accounting-context.mjs';
import { activePlanningIntent } from './planning-intent.mjs';
import { readPlanFeedback } from './plan-feedback.mjs';

const minutes = time => typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : null;
const round = n => Math.round(n * 1e6) / 1e6;
const invalid = (message, status = 400) => { throw Object.assign(new Error(message), { status, code: 'INVALID_MENU_REVIEW' }); };

function futureLines(plan, meal) {
  if (['cancelled', 'closed_with_actuals'].includes(plan.status) || meal.state === 'cancelled') return [];
  if (meal.state === 'completed') return transferredFoodRemainders(plan.id, meal);
  const view = mealExecutionView(meal);
  return view.mode === 'planned' ? view.plannedItems : view.remainingItems;
}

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
  const issues = [], requirements = new Map(), upcoming = [];
  for (const meal of plan.meals) {
    const lines = futureLines(plan, meal);
    if (!lines.length) continue;
    upcoming.push(meal);
    if (matchingHiddenMeal(meal, state.planningMemory?.mealChoices)) issues.push({ code: 'hidden_meal', meal: meal.title });
    for (const rule of [...active, ...suggestions]) {
      if (rule.change && matchesCorrection(meal, rule.change, lines)) {
        issues.push({ code: rule.dates ? 'repeated_edit' : 'prior_edit', meal: meal.title, key: rule.key,
          reason: rule.reason, before: rule.change.before, after: rule.change.after });
      }
    }
    for (const line of lines) {
      if (!line.itemId) continue;
      const row = requirements.get(line.itemId) ?? { quantity: 0, unit: line.unit, meals: new Set() };
      row.quantity = row.quantity == null || line.quantity == null || line.unit !== row.unit
        ? null : round(row.quantity + line.quantity);
      row.meals.add(meal.title);
      requirements.set(line.itemId, row);
    }
  }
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
    if (row.quantity === null || item.unit !== row.unit || Object.hasOwn(pending, itemId)) {
      issues.push({ code: 'check_balance', ...context });
      continue;
    }
    // A prior automatic or legacy debit can cover the pending part of this
    // plan only after subtracting its actuals and checking the same baseline.
    const debit = plan.accountedDebits?.find(entry => entry.itemId === itemId);
    let credit = 0;
    if (debit && !debit.unknownBalance && debit.unit === row.unit &&
      debit.baselineToken === (item.quantityBaselineToken ?? item.confirmedAt ?? 'initial')) {
      const eaten = plan.meals.flatMap(m => m.actualEntries ?? []).filter(line => line.itemId === itemId);
      if (eaten.every(line => line.quantity != null && line.unit === row.unit)) {
        credit = Math.max(0, debit.quantity - (debit.shortfallQuantity ?? 0) - eaten.reduce((n, line) => n + line.quantity, 0));
      }
    }
    const available = item.status === 'depleted' ? 0 : item.quantity;
    if (available != null && round(available + credit) < row.quantity) {
      issues.push({ code: 'shortage', ...context, quantity: row.quantity, available: round(available + credit), unit: row.unit });
    }
  }
  const totals = planNutritionTotals(plan);
  checkSchedule(upcoming, options.trainingTime, issues);
  checkNutrition(totals, options.targets, issues);
  return { date: plan.date, planId: plan.id, upcomingMeals: upcoming.length, totals, issues: issues.slice(0, 32),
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
