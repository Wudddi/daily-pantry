import { canonicalLocalDate } from './calendar-date.mjs';
import { projectCurrentDietPlan } from './diet-current-plan.mjs';
import { transferredFoodRemainders } from './diet-nutrition.mjs';
import { inventoryAccountingContext } from './inventory-accounting-context.mjs';
import { mealExecutionView } from './meal-execution.mjs';

const round = n => Math.round(n * 1e6) / 1e6;
const rows = value => Array.isArray(value) ? value : [];

export function futureLines(plan, meal) {
  if (['cancelled', 'closed_with_actuals'].includes(plan.status) || meal.state === 'cancelled') return [];
  if (meal.state === 'completed') return transferredFoodRemainders(plan.id, meal);
  const view = mealExecutionView(meal);
  return view.mode === 'planned' ? view.plannedItems : view.remainingItems;
}

/** Sum only outstanding quantities, in the original physical inventory unit.
 * The optional visitor keeps meal-level checks on exactly the same rows. */
export function remainingMenuRequirements(plan, visit) {
  const requirements = new Map();
  for (const meal of rows(plan.meals)) {
    const lines = futureLines(plan, meal);
    if (!lines.length) continue;
    visit?.(meal, lines);
    for (const line of lines) {
      if (!line.itemId) continue;
      const row = requirements.get(line.itemId) ?? { quantity: 0, unit: line.unit, meals: new Set() };
      row.quantity = row.quantity == null || !Number.isFinite(line.quantity) || line.unit !== row.unit
        ? null : round(row.quantity + line.quantity);
      row.meals.add(meal.title);
      requirements.set(line.itemId, row);
    }
  }
  return requirements;
}

/** A valid debit can cover only its own plan and only after actual intake
 * and historic shortfalls have been removed. A recount voids the old basis. */
export function menuCredit(plan, item) {
  const debit = rows(plan.accountedDebits).find(entry => entry.itemId === item.id);
  if (!debit || debit.unknownBalance || !Number.isFinite(debit.quantity) || debit.unit !== item.unit
    || debit.baselineToken !== (item.quantityBaselineToken ?? item.confirmedAt ?? 'initial')) return 0;
  const eaten = rows(plan.meals).flatMap(meal => rows(meal.actualEntries)).filter(line => line.itemId === item.id);
  if (!eaten.every(line => Number.isFinite(line.quantity) && line.unit === debit.unit)) return 0;
  return Math.max(0, round(debit.quantity - (debit.shortfallQuantity ?? 0) - eaten.reduce((n, line) => n + line.quantity, 0)));
}

/** Advisory preview only. Ignore older days, the target day itself, finished
 * meals, accounted menus, reminder checks and unsubmitted intake drafts. */
export function projectEarlierMeals(state, targetDate, today = canonicalLocalDate()) {
  const result = new Map();
  if (!targetDate || targetDate <= today) return result;
  const items = new Map(rows(state.items).map(item => [item.id, item]));
  const pending = inventoryAccountingContext(state).byItemId;
  const prior = rows(state.plans).filter(plan => plan?.format === 'meals_v1' && plan.date >= today
    && plan.date < targetDate && ['draft', 'reserved'].includes(plan.status) && !plan.dailySettlement);
  const counts = new Map();
  for (const plan of prior) counts.set(plan.date, (counts.get(plan.date) ?? 0) + 1);
  for (const source of prior) {
    const plan = projectCurrentDietPlan(source, state.items);
    for (const [id, row] of remainingMenuRequirements(plan)) {
      const item = items.get(id);
      if (!item || item.category === 'supplement') continue;
      const old = result.get(id);
      const uncertain = counts.get(plan.date) > 1 || row.quantity === null || row.unit !== item.unit
        || old?.earlierUse === null || Object.hasOwn(pending, id);
      const use = uncertain ? null : Math.max(0, round(row.quantity - menuCredit(plan, item)));
      if (use === 0) continue;
      const earlierUse = use === null ? null : round((old?.earlierUse ?? 0) + use);
      const onHand = item.status === 'depleted' ? 0 : item.status === 'available' ? item.quantity : null;
      const projectedAvailable = earlierUse === null || !Number.isFinite(onHand)
        ? null : Math.max(0, round(onHand - earlierUse));
      result.set(id, { earlierUse, projectedAvailable, unit: item.unit });
    }
  }
  return result;
}
