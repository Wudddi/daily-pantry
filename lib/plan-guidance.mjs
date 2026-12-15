import { canonicalLocalDate } from './calendar-date.mjs';
import { buildMealLibrary } from './meal-library.mjs';
import { activePlanningIntent } from './planning-intent.mjs';
import { readPlanFeedback } from './plan-feedback.mjs';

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
  const items = new Map(state.items.map(item => [item.id, item]));
  const meals = buildMealLibrary(state, { date: date > today ? today : date, limit: 100 });
  return meals.map(meal => {
    const review = meal.foods.flatMap(food => {
      const item = items.get(food.itemId);
      const intent = item && activePlanningIntent(item, date);
      if (!intent || ['prioritize', 'use_first'].includes(intent.kind)) return [];
      return [{ itemId: item.id, ...intent }];
    });
    return review.length ? { ...meal, review } : meal;
  }).sort((a, b) => Number(!!a.review) - Number(!!b.review));
}

// Preserve evidence while separating confirmed instructions from observations.
// A single unexplained edit can help avoid undoing the user's work on that day.
function evidence(state, date) {
  const { recent, active, suggestions } = readPlanFeedback(state.planningMemory, date);
  const examples = recent.flatMap(entry => {
    if (entry.scope !== 'observation' || entry.observationOnly || entry.omittedChanges) return [];
    const changes = entry.changes.filter(change => !change.reviewed && !change.stockConstrained);
    return changes.length ? [{ key: entry.key, date: entry.date, changes }] : [];
  });
  return { active, suggestions, examples };
}

const guidance = 'Use current requests, saved preferences and active rules first. Adapt favorites and familiar meals to current stock, intent and labels. Repeated changes are soft suggestions only. Preserve recent edits on their date; never infer a permanent preference or reason. Preview via check_food_plan before presenting. Follow up via read_planning_memory for omitted details.';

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
  // Give each meal slot a chance before including more versions of one meal.
  const bySlot = new Map();
  for (const meal of meals) if (!bySlot.has(meal.slot)) bySlot.set(meal.slot, meal);
  const picks = [...new Set([...meals.filter(meal => meal.choice === 'favorite'), ...bySlot.values(), ...meals])];
  add(brief.familiarMeals, picks.map(({ foods, ...meal }) => ({ ...meal, foods: foods.map(food =>
    food.itemId ? { itemId: food.itemId, quantity: food.quantity, unit: food.unit, stock: food.stock } : food) })), 6, 5200);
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
    case 'hiddenMeals': rows = buildMealLibrary(state, { includeHidden: true, limit: 100 })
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
