import { canonicalLocalDate } from './calendar-date.mjs';
import { projectCurrentDietPlan } from './diet-current-plan.mjs';
import { menuCredit, projectEarlierMeals, remainingMenuRequirements } from './menu-stock.mjs';

// Only deliberate changes to the menu belong here. Actual reports, synchronization
// from actuals, stock settlements, reminders and drag-only layouts are not choices.
const MENU_EDITS = new Set([
  'save_meal_plan_draft', 'patch_meal_plan', 'revise_unconsumed_meals',
  'add_food_to_meal', 'scale_recipe_group', 'move_recipe_group', 'edit_menu_portion',
]);
const SCOPES = new Set(['day', 'phase', 'lasting', 'purpose']);
const MAX_ENTRIES = 60;
const MAX_CHANGES = 12;
const MAX_RULES = 60;
const round = value => Math.round(value * 1e6) / 1e6;

function invalid(message, status = 400) {
  throw Object.assign(new Error(message), { status, code: 'INVALID_PLAN_FEEDBACK' });
}

function foodKey(item) {
  return JSON.stringify([item.itemId ?? null, item.itemId ? null : item.name.normalize('NFKC').trim().toLowerCase(), item.unit]);
}

// Compare physical portions per meal. Reordering, reissuing a line ID, changing
// a label, or splitting one quantity into several rows is not preference evidence.
function mealAmounts(plan, inventory, scaledLines) {
  const amounts = new Map();
  for (const meal of plan.meals) {
    for (const line of meal.plannedItems) {
      if (scaledLines?.has(line)) continue;
      const item = {
        ...(line.itemId ? { itemId: line.itemId } : {}),
        name: line.name || line.nutritionSnapshot?.name || inventory.get(line.itemId)?.name || line.itemId,
        quantity: line.quantity, unit: line.unit,
      };
      const food = foodKey(item);
      const key = JSON.stringify([meal.id, meal.slot, food]);
      const existing = amounts.get(key);
      if (existing) existing.item.quantity = round(existing.item.quantity + line.quantity);
      else amounts.set(key, { mealId: meal.id, slot: meal.slot, lineId: line.id, item, food });
    }
  }
  return amounts;
}

function portionChanges(before, after, inventory, scaledLines) {
  const original = mealAmounts(before, inventory, scaledLines);
  const updated = mealAmounts(after, inventory, scaledLines);
  const deltas = [];
  for (const key of new Set([...original.keys(), ...updated.keys()])) {
    const from = original.get(key)?.item;
    const to = updated.get(key)?.item;
    const difference = round((to?.quantity ?? 0) - (from?.quantity ?? 0));
    if (difference) deltas.push({ ...(original.get(key) ?? updated.get(key)), from, to, difference });
  }
  const changes = [];
  const removed = deltas.filter(row => row.difference < 0);
  const added = deltas.filter(row => row.difference > 0);
  for (const source of removed) {
    for (const destination of added) {
      if (source.food !== destination.food || destination.difference <= 0) continue;
      const quantity = Math.min(-source.difference, destination.difference);
      changes.push({ kind: 'move', slot: source.slot, toSlot: destination.slot,
        before: { ...source.from, quantity }, after: { ...destination.to, quantity } });
      source.difference = round(source.difference + quantity);
      destination.difference = round(destination.difference - quantity);
      if (!source.difference) break;
    }
  }
  // Pair replacements by retained line ID, or by a single unambiguous
  // removal and addition in the same meal. Never pair arbitrary lists.
  for (const source of removed) {
    if (!source.difference || source.to || source.difference !== -source.from.quantity) continue;
    const candidates = added.filter(row => row.mealId === source.mealId && !row.from && row.difference === row.to.quantity);
    const unique = candidates.length === 1 && removed.filter(row => row.mealId === source.mealId && row.difference && !row.to).length === 1;
    const target = candidates.find(row => row.lineId === source.lineId) ?? (unique ? candidates[0] : null);
    if (target) {
      changes.push({ kind: 'swap', slot: source.slot, before: source.from, after: target.to });
      source.difference = target.difference = 0;
    }
  }
  for (const { slot, difference, from, to } of deltas) {
    if (!difference) continue;
    if (!from) changes.push({ kind: 'add', slot, after: { ...to, quantity: difference } });
    else if (!to) changes.push({ kind: 'remove', slot, before: { ...from, quantity: -difference } });
    else changes.push({ kind: 'amount', slot, before: from, after: to });
  }
  return changes;
}

function recipePortion(group) {
  return { name: group.name, quantity: group.portion ?? 1, unit: '份' };
}

// Match ingredients within this dish only, even if a full draft save reissued
// line IDs. A separate serving of the same food still counts as its own edit.
function recipeIngredients(meal, group) {
  const members = new Set(group.lineIds);
  const ingredients = new Map();
  for (const line of meal.plannedItems) {
    if (!members.has(line.id)) continue;
    const key = foodKey(line);
    if (!ingredients.has(key)) ingredients.set(key, { quantity: 0, lines: [] });
    const item = ingredients.get(key);
    item.quantity += line.quantity;
    item.lines.push(line);
  }
  return ingredients;
}

// A shortage can force a portion change just as it can force a substitution.
// Compare only the uneaten part of this plan with the same balances as the
// menu check. Credits cover stock already debited, never a second serving.
function shortageItems(state, plan, inventory, today) {
  const earlier = projectEarlierMeals(state, plan.date, today);
  const short = new Set();
  for (const [itemId, need] of remainingMenuRequirements(plan)) {
    const item = inventory.get(itemId);
    if (!item || item.status === 'pending' || item.status === 'archived') {
      short.add(itemId);
      continue;
    }
    const previous = earlier.get(itemId);
    const available = previous ? previous.projectedAvailable : item.status === 'depleted' ? 0 : item.quantity;
    if (available != null && need.quantity != null && item.unit === need.unit
      && round(available + menuCredit(plan, item)) < need.quantity) short.add(itemId);
  }
  return short;
}

function menuChanges(before, after, payload, state, today) {
  // A recipe action is a single serving decision, not a dozen independent
  // ingredient preferences (especially when only the remainder is moved).
  if (payload.action === 'move_recipe_group') {
    const source = before.meals.find(meal => meal.id === payload.fromMealId);
    const target = after.meals.find(meal => meal.id === payload.toMealId);
    const prior = before.meals.find(meal => meal.id === payload.toMealId)?.recipeGroups ?? [];
    const transferred = target?.recipeGroups?.find(group => !prior.some(previous => previous.id === group.id));
    if (source && transferred) return [{ kind: 'move', slot: source.slot, toSlot: target.slot,
      before: recipePortion(transferred), after: recipePortion(transferred) }];
  }
  const changes = [];
  const scaledLines = new Set();
  const inventory = new Map(state.items.map(item => [item.id, item]));
  const short = shortageItems(state, before, inventory, today);
  for (const meal of after.meals) {
    const previous = before.meals.find(row => row.id === meal.id);
    if (!previous) continue;
    const from = previous.plannedTime || previous.plannedTimeText;
    const to = meal.plannedTime || meal.plannedTimeText;
    if ((from || '') !== (to || '')) changes.push({ kind: 'time', slot: meal.slot,
      ...(from ? { before: { name: from } } : {}), ...(to ? { after: { name: to } } : {}) });
    for (const group of meal.recipeGroups ?? []) {
      const old = previous.recipeGroups?.find(row => row.id === group.id);
      if (old && (old.portion ?? 1) !== (group.portion ?? 1)) {
        const change = { kind: 'recipe', slot: meal.slot, before: recipePortion(old), after: recipePortion(group) };
        changes.push(change);
        const ratio = (group.portion ?? 1) / (old.portion ?? 1);
        const prior = recipeIngredients(previous, old);
        const updated = recipeIngredients(meal, group);
        for (const [key, item] of prior) {
          if (short.has(item.lines[0].itemId) && (updated.get(key)?.quantity ?? 0) < item.quantity) {
            change.stockConstrained = true;
          }
        }
        for (const [key, current] of updated) {
          const ingredient = prior.get(key);
          if (!ingredient || Math.abs(round(ingredient.quantity * ratio - current.quantity)) > 1e-6) continue;
          for (const line of [...ingredient.lines, ...current.lines]) scaledLines.add(line);
        }
      }
    }
  }
  if (payload.action === 'scale_recipe_group' && changes.length) return changes;
  for (const change of portionChanges(before, after, inventory, scaledLines)) {
    // A forced substitution says little about taste. Preserve the edit so
    // the user can still explain it, without ranking it as a recurring habit.
    if (short.has(change.before?.itemId)) change.stockConstrained = true;
    changes.push(change);
  }
  return changes;
}

function normalizeFeedback(input, date) {
  if (!SCOPES.has(input?.scope)) invalid('Choose how long this feedback should apply.');
  const { scope, itemId } = input;
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  const limit = scope === 'purpose' ? 240 : 300;
  if (!reason || reason.length > limit) invalid(`Enter your own feedback in 1 to ${limit} characters.`);
  if (scope === 'purpose' && !itemId) invalid('Choose the inventory item this purpose belongs to.');
  let until = input.until;
  if (scope === 'phase' && until === undefined) {
    const end = new Date(date + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() + 13);
    until = end.toISOString().slice(0, 10);
  }
  if (until !== undefined) {
    const end = new Date(String(until) + 'T00:00:00Z');
    if (typeof until !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(until) || !Number.isFinite(end.valueOf())
      || end.toISOString().slice(0, 10) !== until || until < date) invalid('The end date must be a valid date on or after the start date.');
    if (scope !== 'phase' && scope !== 'purpose') invalid('Only temporary preferences and ingredient uses can have an end date.');
  }
  return { scope, reason, ...(until ? { until } : {}), ...(itemId ? { itemId } : {}) };
}

export function clearPurposeFeedback(memory, itemId) {
  const rules = memory?.feedbackRules ?? [];
  const remaining = rules.filter(rule => rule.scope !== 'purpose' || rule.itemId !== itemId);
  return remaining.length === rules.length ? memory : { ...memory, feedbackRules: remaining };
}

function addRule(memory, rule, at) {
  const current = rule.scope === 'purpose' ? clearPurposeFeedback(memory, rule.itemId) : memory;
  const today = canonicalLocalDate(at);
  const rules = (current.feedbackRules ?? []).filter(existing => {
    if (existing.key === rule.key) return false;
    if (existing.scope === 'day' ? existing.date < today : existing.until && existing.until < today) return false;
    if (existing.scope !== rule.scope || rule.scope === 'purpose') return true;
    if (rule.scope !== 'lasting' && (existing.date !== rule.date || existing.until !== rule.until)) return true;
    // Supersede the earlier decision for this slot and subject. The same
    // wording on a different food or meal is an independent instruction.
    if (existing.change && rule.change) return subjects(existing.change)[0] !== subjects(rule.change)[0];
    return !!existing.change !== !!rule.change || existing.reason !== rule.reason || existing.itemId !== rule.itemId;
  });
  if (rules.length >= MAX_RULES) invalid('Review your saved planning rules before adding more.', 409);
  return { ...current, feedbackRules: [rule, ...rules] };
}

function related(change, itemId) {
  return change.before?.itemId === itemId || change.after?.itemId === itemId;
}

/** Called inside the same revision-checked write as the successful menu edit. */
export function recordPlanFeedback(state, plans, payload, at) {
  const memory = state.planningMemory;
  if (!MENU_EDITS.has(payload.action)) return memory;
  const id = (payload.action === 'save_meal_plan_draft' ? payload.plan.id : payload.planId).trim();
  const original = projectCurrentDietPlan(state.plans?.find(plan => plan.id === id), state.items);
  const updated = projectCurrentDietPlan(plans.find(plan => plan.id === id), state.items);
  if (original?.format !== 'meals_v1' || original.date !== updated?.date
    || !original.meals.some(meal => meal.plannedItems.length)) return memory;
  const entries = memory?.feedbackEntries ?? [];
  if (entries.some(entry => entry.operationId === payload.operationId)) return memory;
  const changes = menuChanges(original, updated, payload, state, canonicalLocalDate(at));
  if (!changes.length) return memory;
  const date = updated.date;
  const info = payload.feedback === undefined ? { scope: 'observation' } : normalizeFeedback(payload.feedback, date);
  if (info.itemId && !state.items.some(item => item.id === info.itemId && item.category !== 'supplement')) {
    invalid('Choose an existing food item for this feedback.');
  }
  const key = 'edit-' + (state.revision + 1);
  const entry = {
    key, operationId: payload.operationId, date, at, ...info, changes: changes.slice(0, MAX_CHANGES),
    ...(changes.length > MAX_CHANGES ? { omittedChanges: changes.length - MAX_CHANGES } : {}),
    ...(payload.allocationOnly ? { observationOnly: true } : {}),
  };
  const next = { ...memory, feedbackEntries: [entry, ...entries].slice(0, MAX_ENTRIES) };
  if (info.scope === 'observation') return next;
  let change = info.itemId ? changes.find(row => related(row, info.itemId)) : changes.length === 1 ? changes[0] : null;
  if (info.itemId && !change) {
    // A dish change normally hides individual ingredient deltas. Check those
    // only when the user explicitly names a food in the same edit.
    const inventory = new Map(state.items.map(item => [item.id, item]));
    change = portionChanges(original, updated, inventory).find(row => related(row, info.itemId));
    if (!change) invalid('Choose a food in this edit.');
  }
  return addRule(next, { key, date, ...info, ...(change ? { change } : {}) }, at);
}

function subjects(change) {
  if (change.kind === 'time') return ['time:' + change.slot];
  const type = change.kind === 'recipe' ? 'recipe:' : 'food:';
  return [...new Set([change.before, change.after].filter(Boolean).map(item => type + change.slot + ':' + foodKey(item)))];
}

export function hasPlanningDecision(active, change) {
  const topics = subjects(change);
  return active.some(rule => rule.change && subjects(rule.change).some(topic => topics.includes(topic)));
}

function pattern(change) {
  // Match the outcome, e.g. returning to 60 g from 70 or 80 g. A stable
  // inventory ID makes a renamed item match while keeping separate SKUs apart.
  const from = change.before;
  const to = change.after;
  return JSON.stringify([change.kind, change.slot, from && change.kind !== 'time' ? foodKey(from) : null,
    to ? foodKey(to) : null, to?.quantity ?? null]);
}

function repeatedChanges(entries) {
  const groups = new Map();
  const latest = new Map();
  const counts = new Map();
  for (const entry of entries) {
    for (const change of entry.changes) {
      for (const subject of subjects(change)) {
        const key = entry.date + subject;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  for (const entry of entries) {
    if (entry.scope !== 'observation' || entry.observationOnly || entry.omittedChanges) continue;
    entry.changes.forEach((change, index) => {
      if (change.kind === 'move' || change.stockConstrained || change.reviewed) return;
      const topics = subjects(change);
      // Edits undone or repeatedly revised within a date are ambiguous.
      if (topics.some(subject => counts.get(entry.date + subject) > 1)) return;
      const outcome = pattern(change);
      const conflicts = topics.some(subject => latest.has(subject) && latest.get(subject) !== outcome);
      // Once a later edit conflicts, do not use still older matches to
      // manufacture a recurring choice out of alternating preferences.
      for (const subject of topics) latest.set(subject, conflicts ? null : outcome);
      if (conflicts) return;
      if (!groups.has(outcome)) groups.set(outcome, { key: `pattern-${entry.key}-${index}`, dates: [], change });
      groups.get(outcome).dates.push(entry.date);
    });
  }
  const repeated = [...groups.values()].filter(group => group.dates.length > 1);
  for (const group of repeated) group.dates.sort().reverse();
  return repeated;
}

export function readPlanFeedback(memory, date = canonicalLocalDate()) {
  const recent = memory?.feedbackEntries ?? [];
  const applicable = (memory?.feedbackRules ?? []).filter(rule => {
    if (rule.scope === 'day') return rule.date === date;
    if (rule.scope === 'phase' && date < rule.date) return false;
    return !rule.until || date <= rule.until;
  });
  // Resolve only the same meal and decision. A swap's destination is not a
  // separate portion rule, and an ingredient purpose remains independent.
  // Writes prepend rules, so stable priority order breaks ties by latest edit.
  const priority = { day: 0, phase: 1, lasting: 2, purpose: 3 };
  const active = [], overridden = [], decided = new Set();
  for (const rule of applicable.sort((a, b) => priority[a.scope] - priority[b.scope])) {
    const subject = rule.change && rule.scope !== 'purpose' ? subjects(rule.change)[0] : undefined;
    if (subject && decided.has(subject)) overridden.push(rule);
    else {
      active.push(rule);
      if (subject) decided.add(subject);
    }
  }
  // A decision already in effect needs neither a contradictory suggestion nor
  // a second prompt to confirm the same choice. Keep the original observations
  // available in history and allow them to resurface when an exception ends.
  const suggestions = repeatedChanges(recent).filter(({ change }) => !hasPlanningDecision(active, change));
  return { recent, active, suggestions, overridden };
}

export function reviewPlanFeedback(memory, review, at) {
  const { key, decision } = review;
  const entries = memory?.feedbackEntries ?? [];
  const rules = memory?.feedbackRules ?? [];
  const entry = entries.find(row => row.key === key);
  const expired = 'This edit or suggestion is no longer available. Refresh and try again.';
  if (decision === 'forget') {
    if (!entry && !rules.some(rule => rule.key === key)) invalid(expired, 409);
    return { ...memory, feedbackEntries: entries.filter(row => row.key !== key), feedbackRules: rules.filter(rule => rule.key !== key) };
  }
  if (decision !== 'accept' && decision !== 'dismiss') invalid('Choose whether to accept, dismiss or forget this feedback.');
  const suggestion = repeatedChanges(entries).find(row => row.key === key);
  const reviewable = entry?.scope === 'observation' && entry.changes.some(change => !change.reviewed);
  if (!suggestion && (decision === 'dismiss' || !reviewable)) invalid(expired, 409);
  const changes = entry?.changes ?? [suggestion.change];
  const scope = review.scope ?? 'lasting';
  // Retire the exact evidence, not the pattern forever. After dismissal or
  // forgetting, two fresh days of evidence are needed to suggest it again.
  const reviewed = new Set(changes.map(pattern));
  const next = { ...memory, feedbackEntries: entries.map(row => ({
    ...row, changes: row.changes.map(change => reviewed.has(pattern(change)) ? { ...change, reviewed: true } : change),
  })) };
  if (decision === 'dismiss') return next;
  const sourceDate = entry?.date ?? suggestion.dates[0];
  const today = canonicalLocalDate(at);
  const date = scope === 'day' || sourceDate > today ? sourceDate : today;
  const info = normalizeFeedback({ scope, reason: review.wording ?? entry?.reason, until: review.until, itemId: review.itemId }, date);
  const change = info.itemId ? changes.find(row => related(row, info.itemId)) : changes.length === 1 ? changes[0] : null;
  if (info.itemId && !change) invalid('Choose a food in this edit.');
  if (entry) {
    next.feedbackEntries = next.feedbackEntries.map(row => {
      if (row.key !== key) return row;
      const { until, itemId, ...prior } = row;
      return { ...prior, ...info };
    });
  }
  return addRule(next, { key, date, ...info, ...(change ? { change } : {}) }, at);
}
