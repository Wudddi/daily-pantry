import { canonicalLocalDate } from './calendar-date.mjs';
import { inventoryAccountingContext } from './inventory-accounting-context.mjs';
import { inventoryItemAvailable } from './inventory-planning-priority.mjs';

const rows = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' ? value.trim() : '';
const slots = new Set(['breakfast', 'lunch', 'dinner', 'snack', 'other']);
const stockRank = { available: 0, check: 1, missing: 2 };
const recentDays = 90;

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

// Keep choices stable across portion changes, line order, renaming and restocks.
// Different SKUs and units never become interchangeable based on a similar name.
function foodKey(food) {
  const external = food.itemId == null ? text(food.name).normalize('NFKC').toLowerCase() : null;
  return JSON.stringify([food.itemId, external, food.unit]);
}

function mealKey(slot, kind, keys) {
  const signature = JSON.stringify([slot, kind, [...keys].sort()]);
  let first = 0x811c9dc5, second = 0x9e3779b9;
  for (let index = 0; index < signature.length; index++) {
    const code = signature.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return 'meal-' + (first >>> 0).toString(16).padStart(8, '0') + (second >>> 0).toString(16).padStart(8, '0');
}

/** Compare the proposed meal and each independently grouped dish. Removing
 * a grouping label must not bring back the same previously hidden foods. */
export function matchingHiddenMeal(meal, choices = {}) {
  const lines = rows(meal?.plannedItems);
  if (!lines.length || !slots.has(meal.slot) || !Object.values(choices).includes('hidden')) return false;
  function hidden(ingredients) {
    if (!ingredients.length || ingredients.some(line => !line?.unit)) return false;
    const keys = new Set(ingredients.map(foodKey));
    return choices[mealKey(meal.slot, 'meal', keys)] === 'hidden'
      || choices[mealKey(meal.slot, 'recipe', keys)] === 'hidden';
  }
  if (hidden(lines)) return true;
  const byId = new Map(lines.map(line => [line?.id, line]));
  return rows(meal.recipeGroups).some(group => hidden(rows(group?.lineIds).map(id => byId.get(id))));
}

function stockFor(food, item, pending) {
  if (!food.itemId) return 'check';
  if (item?.status === 'available' && (!pending || Object.hasOwn(pending, item.id))) return 'check';
  if (!item || !inventoryItemAvailable(item)) return 'missing';
  if (!food.unit || item.unit !== food.unit || !Number.isFinite(item.quantity) || food.quantity === null) return 'check';
  return item.quantity < food.quantity ? 'missing' : 'available';
}

function combinePortions(entries, items, pending) {
  const portions = new Map();
  for (const entry of entries) {
    const itemId = text(entry.itemId) || null;
    const item = items.get(itemId);
    const name = text(entry.name) || text(entry.nutritionSnapshot?.name) || text(item?.name) || itemId;
    if (!name || item?.category === 'supplement') return null;
    const food = { itemId, name, quantity: entry.quantity, unit: text(entry.unit) };
    const key = foodKey(food);
    const prior = portions.get(key);
    if (prior) {
      food.quantity = prior.quantity === null || food.quantity === null
        ? null : Math.round((prior.quantity + food.quantity) * 1e6) / 1e6;
    }
    portions.set(key, { ...food, stock: stockFor(food, item, pending) });
  }
  return portions;
}

function reportedDishes(meal) {
  const entries = rows(meal.actualEntries).filter(entry => entry && (entry.quantity === null
    || Number.isFinite(entry.quantity) && entry.quantity > 0));
  if (!entries.length) return [];
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const recipes = [];
  for (const group of rows(meal.actualRecipeGroups)) {
    const ids = rows(group?.actualEntryIds);
    if (!ids.length || !ids.every(id => byId.has(id)) || new Set(ids).size !== ids.length) continue;
    recipes.push({ kind: 'recipe', title: text(group.name), entries: ids.map(id => byId.get(id)), portion: group.portion });
  }
  // Keep independent recipes separate, without attaching fruit or drinks to them.
  if (recipes.length) return recipes;
  const planned = rows(meal.plannedItems).filter(Boolean);
  const plannedKeys = new Set(planned.map(foodKey));
  const actualKeys = new Set(entries.map(foodKey));
  const matches = !planned.length || (plannedKeys.size === actualKeys.size && [...plannedKeys].every(key => actualKeys.has(key)));
  return [{ kind: 'meal', entries, title: matches ? text(meal.title) : '' }];
}

function rank(left, right) {
  return Number(right.choice === 'favorite') - Number(left.choice === 'favorite')
    || Number(right.choice === 'hidden') - Number(left.choice === 'hidden')
    || Number(right.foods.length > 1) - Number(left.foods.length > 1)
    || Number(right.count > 1) - Number(left.count > 1)
    || stockRank[left.stock] - stockRank[right.stock]
    || right.count - left.count
    || right.lastDate.localeCompare(left.lastDate)
    || left.key.localeCompare(right.key);
}

function mealTitle(dish, foods) {
  if (dish.title) return dish.title;
  return foods.slice(0, 3).map(food => {
    const name = Array.from(food.name);
    return name.length > 30 ? name.slice(0, 29).join('') + '…' : food.name;
  }).join(' + ');
}

/** Reference portions come from a single actual meal, never from planned or assumed intake. */
export function buildMealLibrary(state, { includeHidden = false, limit = 24, date = canonicalLocalDate() } = {}) {
  if (!validDate(date) || !Number.isSafeInteger(limit) || limit < 1) return [];
  const since = Date.parse(date) - (recentDays - 1) * 86_400_000;
  const items = new Map(rows(state.items).filter(Boolean).map(item => [item.id, item]));
  let pending;
  try {
    pending = inventoryAccountingContext(state).byItemId;
  } catch {
    // Older incomplete accounting records must not imply that amounts are reliable.
    pending = null;
  }
  const choices = state.planningMemory?.mealChoices ?? {};
  const hasSavedChoices = Object.keys(choices).length > 0;
  const byDate = new Map();
  for (const plan of rows(state.plans)) {
    if (plan?.format !== 'meals_v1' || plan.supplementOnly || plan.status === 'cancelled'
      || !validDate(plan.date) || plan.date > date) continue;
    // An ambiguous day cannot safely count twice or establish a menu identity.
    byDate.set(plan.date, byDate.has(plan.date) ? null : plan);
  }

  const library = new Map();
  for (const day of [...byDate.keys()].sort().reverse()) {
    const recent = Date.parse(day) >= since;
    if (!recent && !hasSavedChoices) break;
    const seen = new Set();
    for (const meal of rows(byDate.get(day)?.meals)) {
      if (meal?.state !== 'completed' || !slots.has(meal.slot)) continue;
      for (const dish of reportedDishes(meal)) {
        const portions = combinePortions(dish.entries, items, pending);
        if (!portions?.size || portions.size > 40) continue;
        const foods = [...portions.values()];
        if (!foods.some(food => food.itemId)) continue;
        const key = mealKey(meal.slot, dish.kind, portions.keys());
        if (seen.has(key)) continue;
        seen.add(key);
        const choice = choices[key] === 'favorite' || choices[key] === 'hidden' ? choices[key] : null;
        if ((!choice && !recent) || (choice === 'hidden' && !includeHidden)) continue;
        const previous = library.get(key);
        if (previous) {
          previous.count++;
          continue;
        }
        const stock = foods.reduce((status, food) => stockRank[food.stock] > stockRank[status] ? food.stock : status, 'available');
        library.set(key, {
          key, kind: dish.kind, title: mealTitle(dish, foods), slot: meal.slot, count: 1, lastDate: day, choice, foods, stock,
          ...(Number.isFinite(dish.portion) && dish.portion > 0 ? { portion: dish.portion } : {}),
        });
      }
    }
  }
  return [...library.values()]
    .filter(meal => meal.choice || meal.kind === 'recipe' || meal.foods.length > 1 || meal.count > 1)
    .sort(rank).slice(0, Math.min(100, limit));
}
