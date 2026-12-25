import { intakeSourceAmounts, intakeTransferLineId } from './intake-draft.mjs';
import { finalFoodKeys, reportFoodKey } from './meal-execution.mjs';
import { inventoryMealChoices, mealAdditionQuantity, mealAdditionUnits } from './meal-inventory-addition.mjs';
import { foodLayoutTarget } from './food-layout.mjs';

const round = value => Math.round(value * 1e6) / 1e6;
const rows = value => Array.isArray(value) ? value : [];
const key = (mealId, group, id) => JSON.stringify([mealId, group, id]);
const positive = value => Number.isFinite(value) && value > 0 && value <= 1e9;
function fail(message) {
  throw Object.assign(new Error(message), { status: 400, code: 'INVALID_MENU_EDIT' });
}

// Both the card and the write use the same stable associations, in the
// original inventory units. The editable quantity is the uneaten portion.
export function overviewEdits(plan) {
  const entries = new Map();
  if (plan && ['draft', 'reserved'].includes(plan.status)) {
    const amounts = intakeSourceAmounts(plan);
    for (const meal of plan.meals) {
      if (meal.state === 'cancelled' || (!rows(meal.actualEntries).length &&
        (meal.state === 'completed' || meal.actualTime || meal.actualTimeText || meal.reportHistory?.length))) continue;
      const final = finalFoodKeys(meal), locked = new Set();
      for (const line of meal.plannedItems) {
        const info = amounts.get(meal.id)?.get(line.id);
        if (!info || info.blocked || !Number.isFinite(info.reported) || !positive(info.factor)) {
          locked.add(line.id);
          continue;
        }
        if (meal.state === 'completed' && !line.id.startsWith('ui-transfer-')) continue;
        if (final.has(reportFoodKey(line)) || !positive(line.quantity) || info.reported >= line.quantity) continue;
        const remaining = round(line.quantity - info.reported);
        if (remaining <= 0) continue;
        entries.set(key(meal.id, false, line.id), {
          kind: 'food', lineId: line.id, itemId: line.itemId, mealId: meal.id,
          name: line.name || line.nutritionSnapshot?.name || line.itemId,
          reported: info.reported, factor: info.factor, unit: info.unit,
          amount: round(remaining * info.factor), kept: round(info.reported * info.factor),
        });
      }
      for (const group of rows(meal.recipeGroups)) {
        const foods = group.lineIds.map(id => entries.get(key(meal.id, false, id))).filter(Boolean);
        if (!foods.length || group.lineIds.some(id => locked.has(id))) continue;
        entries.set(key(meal.id, true, group.id), {
          kind: 'recipe', mealId: meal.id, groupId: group.id, name: group.name, foods,
          partial: foods.length !== group.lineIds.length || foods.some(food => food.reported > 0),
        });
      }
    }
  }
  return target => entries.get('groupId' in target ? key(target.mealId, true, target.groupId) : key(target.mealId, false, target.lineId));
}

export function overviewAmount(food, value) {
  if (!positive(value)) return null;
  const quantity = round(food.reported + value / food.factor);
  return positive(quantity) && quantity > food.reported ? quantity : null;
}

// Construct a single narrow change against the server's current plan. Nothing
// from the browser can replace a meal, write actuals or move a stock balance.
export function prepareOverviewEdit(plan, items, input) {
  if (plan.intakeDraft) fail("Review the pending intake draft before editing the menu.");
  const target = overviewEdits(plan)(input);
  if (!target || typeof input.mealId !== 'string' || (input.lineId !== undefined) === (input.groupId !== undefined)) {
    fail("This portion cannot be edited. Refresh the menu and review recorded amounts.");
  }
  const meal = plan.meals.find(row => row.id === target.mealId);
  const foods = target.kind === 'recipe' ? target.foods : [target];
  const retired = new Set();
  const itemPatches = [];
  let replacementId;
  if (input.edit === 'amount' && target.kind === 'food') {
    const quantity = overviewAmount(target, input.quantity);
    if (!quantity || input.unit !== target.unit) fail("Review the food and amount.");
    if (target.amount === input.quantity || quantity === meal.plannedItems.find(line => line.id === target.lineId).quantity) return null;
    itemPatches.push({ id: target.lineId, quantity });
  } else if (input.edit === 'remove' || (input.edit === 'replace' && target.kind === 'food')) {
    for (const food of foods) {
      if (food.reported > 0) itemPatches.push({ id: food.lineId, quantity: food.reported });
      else {
        retired.add(food.lineId);
        itemPatches.push({ id: food.lineId, remove: true });
      }
    }
    if (input.edit === 'replace') {
      const item = items.find(value => value.id === input.itemId);
      if (!item || item.id === target.itemId || !inventoryMealChoices([item]).length) {
        fail("This food is currently unavailable. Choose another inventory item.");
      }
      if (rows(meal.actualEntries).some(entry => entry.itemId === item.id)) {
        fail("This meal already has a report for that food. Review it before adding another serving.");
      }
      if (!mealAdditionUnits(item).includes(input.unit)) fail("Review the food and amount.");
      const quantity = mealAdditionQuantity(item, input.quantity, input.unit);
      // Intake IDs derive from the source line. Never recycle the original
      // line for a new ingredient, even if the original report was zero.
      const hash = intakeTransferLineId(plan.id, input.operationId).slice('ui-transfer-'.length);
      replacementId = (meal.state === 'completed' ? 'ui-transfer-' : 'menu-swap-') + hash;
      if (meal.plannedItems.some(line => line.id === replacementId)) fail("Refresh the menu before replacing this food.");
      itemPatches.push({ id: replacementId, itemId: item.id, quantity, unit: item.unit });
    }
  } else fail("Unsupported menu edit.");
  const patch = { id: meal.id, itemPatches };
  // A partially reported source stays on the meal at its recorded amount.
  // Detach it from the editable recipe so scaling cannot revive that portion.
  if (input.edit !== 'amount' && meal.recipeGroups?.some(group =>
    group.id === target.groupId || group.lineIds.includes(target.lineId))) {
    patch.recipeGroups = meal.recipeGroups.filter(group => group.id !== target.groupId)
      .map(({id, name, portion, lineIds}) => ({id, name, ...(portion === undefined ? {} : {portion}),
        lineIds: lineIds.flatMap(lineId => lineId !== target.lineId ? [lineId] : replacementId ? [replacementId] : [])}))
      .filter(group => group.lineIds.length);
  }
  const display = replacementId ? foodLayoutTarget(plan, meal.id, 'planned', target.lineId) : meal.id;
  const position = replacementId ? meal.plannedItems.findIndex(line => line.id === target.lineId)
    + (retired.has(target.lineId) ? 0 : 1) : undefined;
  return { patch, retired, replacementId, display, position };
}

export function finishOverviewEdit(plan, edit) {
  const { patch, retired, replacementId, display } = edit;
  if (replacementId) {
    const meal = plan.meals.find(row => row.id === patch.id);
    const index = meal.plannedItems.findIndex(line => line.id === replacementId);
    const original = edit.position;
    if (original !== undefined && index > original) meal.plannedItems.splice(original, 0, ...meal.plannedItems.splice(index, 1));
  }
  if (plan.personalFoodChecks?.checks && retired.size) {
    plan.personalFoodChecks.checks = plan.personalFoodChecks.checks.filter(row =>
      row.mealId !== patch.id || !retired.has(row.lineId));
  }
  if (plan.foodLayoutOverrides) {
    plan.foodLayoutOverrides = plan.foodLayoutOverrides.filter(move =>
      move.sourceKind !== 'planned' || move.sourceMealId !== patch.id || !retired.has(move.sourceId));
    if (replacementId && display !== patch.id) plan.foodLayoutOverrides.push({
      sourceKind:'planned', sourceMealId:patch.id, sourceId:replacementId, targetMealId:display,
    });
  }
}
