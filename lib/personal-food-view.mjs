import { intakeDraftView } from './intake-draft.mjs';
import { foodDisplayAmount } from './food-display-amount.mjs';
import { nutritionTotalsFromLines, planNutritionTotals, transferredFoodRemainders } from './diet-nutrition.mjs';
import { isPersonalFoodChecked } from './personal-food-checklist.mjs';
import { foodLayoutTarget } from './food-layout.mjs';

const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const sum = (a, b) => finite(a) && finite(b) ? Math.round((a + b) * 1e6) / 1e6 : null;
const round = value => Math.round(value * 1e6) / 1e6;
const normalized = value => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
function sameFood(line, other) {
  if (line.itemId != null || other.itemId != null) return line.itemId === other.itemId;
  const name = normalized(line.name ?? line.nutritionSnapshot?.name);
  return !!name && name === normalized(other.name ?? other.nutritionSnapshot?.name);
}

/** Display-only rows. Neither checkbox totals nor the planned menu receive a copy. */
export function extraReportedFoods(plan) {
  const result = new Map();
  for (const meal of plan.meals) {
    for (const entry of meal.actualEntries ?? []) {
      if (entry.quantity !== null && (!finite(entry.quantity) || entry.quantity === 0)) continue;
      const represented = meal.plannedItems.some(line => line.quantity !== 0 && sameFood(line, entry)
        && (!entry.intakeLineId || entry.intakeLineId === line.id || line.syncActualEntryIds?.includes(entry.id)));
      if (represented) continue;
      const destination = foodLayoutTarget(plan, meal.id, 'actual', entry.id);
      const rows = result.get(destination) ?? [];
      const { quantity, unit } = foodDisplayAmount(entry);
      rows.push({ sourceMealId: meal.id, id: entry.id, itemId: entry.itemId, name: entry.name || entry.nutritionSnapshot?.name || entry.itemId, quantity, unit });
      result.set(destination, rows);
    }
  }
  return result;
}

/** Produce the smallest quantity patch for this exact set of visible lines.
 * The source meal can differ from the display meal. Consume no stock and
 * preserve the already reported portion of every line, even for a merged row. */
export function previewChecklistAmount(plan, mealId, group, requested) {
  const meal = plan.meals.find(row => row.id === mealId);
  if (!meal || plan.intakeDraft || !['draft', 'reserved'].includes(plan.status)
    || meal.state === 'cancelled' || !group.canEdit || !finite(group.plannedQuantity)) return null;
  const incoming = meal.state === 'completed' ? transferredFoodRemainders(plan.id, meal) : null;
  const parts = [];
  for (const row of group.rows) {
    const line = meal.plannedItems.find(line => line.id === row.lineId);
    if (!line || !finite(row.remainingQuantity) || !finite(line.quantity) || !finite(row.plannedQuantity)) return null;
    const displayed = foodDisplayAmount(line);
    if (displayed.quantity !== row.plannedQuantity || displayed.unit !== group.unit) return null;
    const factor = foodDisplayAmount({ ...line, quantity: 1 }).quantity;
    if (!finite(factor) || factor <= 0) return null;
    const remaining = incoming ? (incoming.find(entry => entry.id === line.id)?.quantity ?? 0) * factor : row.transferableQuantity != null ? 0 : row.remainingQuantity;
    const available = Math.min(row.plannedQuantity, row.remainingQuantity, remaining);
    if (available > 0) parts.push({ line, factor, available, original: row.plannedQuantity });
  }
  if (!parts.length) return null;
  const minimum = round(group.plannedQuantity - parts.reduce((sum, row) => sum + row.available, 0));
  const invalid = { minimum, patch: null, kcalDelta: null };
  if (!finite(requested) || requested < minimum || requested > 1e9) return invalid;
  let difference = round(requested - group.plannedQuantity);
  if (!difference) return invalid;
  const itemPatches = [];
  // Reduce later additions first, leaving the rest of the group untouched.
  for (const { line, factor, available, original } of parts.reverse()) {
    const delta = Math.max(-available, difference);
    const quantity = round((original + delta) / factor);
    if (quantity > 1e9 || quantity < 0 || !quantity && original > available) return invalid;
    if (quantity !== line.quantity) itemPatches.push(quantity ? { id: line.id, quantity } : { id: line.id, remove: true });
    difference = round(difference - delta);
    if (difference === 0) break;
  }
  if (difference !== 0 || !itemPatches.length) return invalid;
  const adjusted = meal.plannedItems.flatMap(line => {
    const change = itemPatches.find(patch => patch.id === line.id);
    return !change ? [line] : change.remove ? [] : [{ ...line, quantity: change.quantity }];
  });
  const updated = { ...plan, meals: plan.meals.map(row => row === meal ? { ...row, plannedItems: adjusted } : row) };
  const calories = menu => planNutritionTotals(menu).find(total => total.key === 'kcal');
  const before = calories(plan), after = calories(updated);
  const kcalDelta = before?.partial || after?.partial || !finite(before?.value) || !finite(after?.value)
    ? null : round(after.value - before.value);
  return { minimum, kcalDelta, patch: { planId: plan.id, mode: 'draft', mealPatches: [{ id: meal.id, itemPatches }] } };
}

/** Personal reminders always describe planned portions, never inferred intake. */
export function personalFoodChecklistView(plan, items = [], isChecked = (mealId, lineId) => isPersonalFoodChecked(plan, mealId, lineId)) {
  const base = intakeDraftView(plan, items, null), day = new Map(), all = [], checked = [], unchecked = [], mealTotals = [], lineNutrients = new Map();
  const meals = base.meals.map(meal => {
    const source = plan.meals.find(value => value.id === meal.id), nutritionLines = [];
    const rows = (source?.plannedItems ?? []).filter(line => !finite(line.quantity) || line.quantity > 0).map(line => {
      const existing = meal.rows.find(row => row.lineId === line.id), display = foodDisplayAmount(line);
      const name = line.name || line.nutritionSnapshot?.name || existing?.name || line.itemId || "Unnamed food";
      const sameDisplayUnit = !existing || existing.unit.toLowerCase() === display.unit.toLowerCase();
      const row = { lineId: line.id, itemId: line.itemId ?? null, name, unit: display.unit, plannedQuantity: display.quantity,
        eatenQuantity: sameDisplayUnit ? existing?.eatenQuantity ?? null : null, reportedQuantity: sameDisplayUnit ? existing?.reportedQuantity ?? null : null,
        externalReportedQuantity: sameDisplayUnit ? existing?.externalReportedQuantity ?? null : null,
        remainingQuantity: sameDisplayUnit ? existing ? existing.transferableQuantity ?? existing.remainingQuantity : display.quantity : null,
        ...(existing?.transferableQuantity == null ? {} : { transferableQuantity: existing.transferableQuantity }),
        unknown: !sameDisplayUnit || (existing?.unknown ?? !finite(display.quantity)), canEdit: sameDisplayUnit && (existing?.canEdit ?? false),
        issue: !sameDisplayUnit ? "Actual weighed and planned units differ. Review them in advanced records before reallocating." : existing?.issue ?? "Review the specific quantity before reallocating this food." };
      const marked = isChecked(meal.id, line.id) === true;
      const key = JSON.stringify([line.itemId ?? null, line.itemId === null ? name : '', display.unit]);
      const daily = day.get(key) ?? { itemId: line.itemId ?? null, name, unit: display.unit, plannedQuantity: 0, checkedQuantity: 0, uncheckedQuantity: 0 };
      daily.plannedQuantity = sum(daily.plannedQuantity, display.quantity);
      daily.checkedQuantity = sum(daily.checkedQuantity, marked ? display.quantity : 0);
      daily.uncheckedQuantity = sum(daily.uncheckedQuantity, marked ? 0 : display.quantity);
      day.set(key, daily);
      const nutrient = { snapshot: line.nutritionSnapshot ?? null, quantity: line.quantity, unit: line.unit,
        itemId: line.itemId ?? null, name, entityId: meal.id, lineId: line.id, supplement: false, origin: 'planned' };
      all.push(nutrient); nutritionLines.push(nutrient); (marked ? checked : unchecked).push(nutrient);
      lineNutrients.set(JSON.stringify([meal.id,line.id]),nutrient);
      return row;
    });
    mealTotals.push({ mealId: meal.id, totals: nutritionTotalsFromLines(nutritionLines, 'personal_planned_food') });
    return { ...meal, rows };
  });
  const result = { ...base, meals, dayRows: [...day.values()], mealTotals, totals: {
    planned: nutritionTotalsFromLines(all, 'personal_planned_food'),
    checked: nutritionTotalsFromLines(checked, 'personal_checked_food'),
    unchecked: nutritionTotalsFromLines(unchecked, 'personal_unchecked_food'),
  } };
  if (!Array.isArray(plan.foodLayoutOverrides) || !plan.foodLayoutOverrides.length) return result;
  const byMeal = new Map(meals.map(meal => [meal.id,{ ...meal,rows:[] }]));
  const nutritionByMeal = new Map(meals.map(meal => [meal.id,[]]));
  for (const source of meals) for (const row of source.rows) {
    const targetId = foodLayoutTarget(plan,source.id,'planned',row.lineId);
    const target = byMeal.get(targetId) ?? byMeal.get(source.id);
    target.rows.push({ ...row,sourceMealId:source.id });
    const nutrient = lineNutrients.get(JSON.stringify([source.id,row.lineId]));
    if (nutrient) nutritionByMeal.get(target.id).push(nutrient);
  }
  return { ...result,sourceMeals:meals,meals:[...byMeal.values()],mealTotals:meals.map(meal => ({mealId:meal.id,
    totals:nutritionTotalsFromLines(nutritionByMeal.get(meal.id),'personal_planned_food')})) };
}
