import { canonicalLocalDate } from './calendar-date.mjs';
import { mealLibraryEntries, mealReadiness } from './meal-library.mjs';
import { activePlanningIntent } from './planning-intent.mjs';
import { hasPlanningDecision, readPlanFeedback } from './plan-feedback.mjs';

const size = value => JSON.stringify(value).length;

export function planningDate(value, fallback = canonicalLocalDate()) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw Object.assign(new Error('Provide a valid planning date in YYYY-MM-DD format.'), { status: 400 });
  }
  return value;
}

function references(state, date, today) {
  return mealLibraryEntries(state, { date: date > today ? today : date, targetDate: date });
}

// Balance meal slots among equally usable options. An unavailable favorite or
// the only entry in a slot must not crowd an available dish out of the brief.
function firstMeals(meals) {
  const tiers = new Map();
  for (const meal of meals) {
    const rank = mealReadiness(meal);
    if (!tiers.has(rank)) tiers.set(rank, { bySlot: new Map(), others: [] });
    const { bySlot, others } = tiers.get(rank);
    if (bySlot.has(meal.slot)) others.push(meal);
    else bySlot.set(meal.slot, meal);
  }
  return [...tiers.values()].flatMap(({ bySlot, others }) => [...bySlot.values(), ...others]);
}

// Preserve evidence while separating confirmed instructions from observations.
// A single unexplained edit can help avoid undoing the user's work on that day.
function evidence(state, date) {
  const { recent, active, suggestions } = readPlanFeedback(state.planningMemory, date);
  const examples = recent.flatMap(entry => {
    if (entry.scope !== 'observation' || entry.observationOnly || entry.omittedChanges) return [];
    const changes = entry.changes.filter(change => !change.reviewed && !change.stockConstrained
      && (entry.date === date || !hasPlanningDecision(active, change)));
    return changes.length ? [{ key: entry.key, date: entry.date, changes }] : [];
  });
  return { active, suggestions, examples };
}

const guidance = 'Apply current requests, saved preferences and active rules. Day exceptions override temporary and ongoing preferences for the same food and meal. Preserve edits on their date. Repeated changes are hints only. Prefer available favorites and previously eaten alternatives. Check stock, ingredient use and labels. Earlier meal use is a forecast only. Preview via check_food_plan. Use read_planning_memory for omitted details.';

export function planningBrief(state, date, today, { focused = false } = {}) {
  const { active, suggestions, examples } = evidence(state, date);
  const meals = focused ? [] : references(state, date, today);
  const items = state.items.flatMap(item => {
    const intent = activePlanningIntent(item, date);
    return intent && item.status === 'available' && item.quantity !== 0 ? [{ itemId: item.id, name: item.name, ...intent }] : [];
  });
  if (!(active.length || suggestions.length || examples.length || meals.length || items.length)) return;
  const brief = { date, active: [], suggestions: [], recentEdits: [], itemUses: [], familiarMeals: [], instructions: guidance };
  const add = (list, values, max, budget) => {
    let chars = 0;
    for (const row of values) {
      const length = size(row) + 1;
      if (list.length >= max) break;
      if (chars + length > budget) continue;
      list.push(row);
      chars += length;
    }
  };
  // A reason such as "a lighter breakfast" is not useful without the exact
  // portion and meal that the user changed. Keep the before/after evidence.
  add(brief.active, active, 60, 5500);
  add(brief.suggestions, suggestions, 6, 1800);
  const sorted = examples.sort((a, b) => Number(b.date === date) - Number(a.date === date));
  add(brief.recentEdits, sorted.map(row => ({ ...row, changes: row.changes.slice(0, 3),
    ...(row.changes.length > 3 ? { omitted: row.changes.length - 3 } : {}) })), 4, 1600);
  add(brief.itemUses, items, 12, 2400);
  add(brief.familiarMeals, firstMeals(meals).map(({ foods, ...meal }) => ({ ...meal, foods: foods.map(food =>
    food.itemId ? { itemId: food.itemId, quantity: food.quantity, unit: food.unit, stock: food.stock,
      ...(food.earlierUse !== undefined ? { earlierUse: food.earlierUse } : {}) } : food) })), 6, 5200);
  brief.omitted = { active: active.length - brief.active.length, suggestions: suggestions.length - brief.suggestions.length,
    itemUses: items.length - brief.itemUses.length, familiarMeals: meals.length - brief.familiarMeals.length,
    recentEdits: examples.length - brief.recentEdits.length };
  return brief;
}

export function readPlanningMemory(state, input = {}) {
  const date = planningDate(input.date);
  const { section = 'active', cursor = 0, expectedRevision } = input;
  if ((cursor || expectedRevision !== undefined) && expectedRevision !== state.revision) {
    throw Object.assign(new Error('The planning revision changed. Read the first page again.'), { status: 409, code: 'REVISION_CONFLICT' });
  }
  const feedback = readPlanFeedback(state.planningMemory, date);
  let rows;
  switch (section) {
    case 'active': rows = feedback.active; break;
    case 'suggestions': rows = feedback.suggestions; break;
    case 'recentEdits': rows = feedback.recent.map(({ operationId, ...entry }) => entry); break;
    case 'familiarMeals': rows = references(state, date, canonicalLocalDate()); break;
    case 'hiddenMeals': rows = mealLibraryEntries(state, { includeHidden: true })
      .filter(meal => meal.choice === 'hidden').map(({ key, title, slot, lastDate }) => ({ key, title, slot, lastDate })); break;
    case 'itemUses': rows = state.items.flatMap(item => {
      const intent = activePlanningIntent(item, date);
      return intent ? [{ itemId: item.id, name: item.name, status: item.status, ...intent }] : [];
    }); break;
    default: throw Object.assign(new Error('Select a planning memory section.'), { status: 400 });
  }
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > rows.length) {
    throw Object.assign(new Error('Use a valid planning memory cursor.'), { status: 400 });
  }
  const entries = [];
  let length = 0;
  for (const row of rows.slice(cursor, cursor + 12)) {
    const cost = size(row) + 1;
    if (entries.length && length + cost > 16000) break;
    entries.push(row);
    length += cost;
  }
  const next = cursor + entries.length;
  return { revision: state.revision, date, section, entries, total: rows.length,
    nextCursor: next < rows.length ? next : null, instructions: guidance };
}
