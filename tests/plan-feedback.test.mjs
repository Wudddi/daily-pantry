import test from 'node:test';
import assert from 'node:assert/strict';
import { clearPurposeFeedback, readPlanFeedback, recordPlanFeedback, reviewPlanFeedback } from '../lib/plan-feedback.mjs';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { reviewMenu } from '../lib/menu-review.mjs';

const DATE = '2026-05-01';
const NOW = DATE + 'T12:00:00.000Z';
const items = ['oats', 'pear', 'apple', 'sugar'].map(id => ({ id, name: id.toUpperCase(), category: 'other', unit: 'g' }));
const line = (itemId, quantity, id = itemId) => ({ id, itemId, quantity, unit: 'g' });
function menu(date = DATE) {
  return {
    id: 'plan-' + date, format: 'meals_v1', date, status: 'draft',
    meals: [
      { id: 'am', slot: 'breakfast', plannedTime: '09:00', plannedItems: [line('oats', 80), line('pear', 100)] },
      { id: 'pm', slot: 'lunch', plannedItems: [line('apple', 100)] },
    ],
  };
}
function modify(before, update, memory, options = {}) {
  const after = structuredClone(before);
  update(after);
  const revision = options.revision ?? Number(memory?.feedbackEntries?.[0]?.key.split('-')[1] ?? 0);
  const payload = { operationId: 'op-' + revision, planId: before.id, action: 'patch_meal_plan', ...options };
  return recordPlanFeedback({ revision, plans: [before], planningMemory: memory, items }, [after], payload, NOW);
}
function oats(memory, day = DATE, options, quantity = 60) {
  return modify(menu(day), plan => { plan.meals[0].plannedItems[0].quantity = quantity; }, memory, options);
}

test('menu observations capture serving, replacement, time, addition and partial move without inferring a reason', () => {
  const original = menu();
  const copy = structuredClone(original);
  const memory = modify(original, ({ meals: [am, pm] }) => {
    am.plannedTime = '08:30';
    am.plannedItems[0].quantity = 60;
    am.plannedItems[1] = line('sugar', 5, 'pear');
    am.plannedItems.push(line('apple', 30));
    pm.plannedItems[0].quantity = 70;
    pm.plannedItems.push({ itemId: null, name: 'Soup', quantity: 1, unit: 'ml', id: 'soup' });
  });
  assert.deepEqual(original, copy);
  const { recent, active, suggestions } = readPlanFeedback(memory, DATE);
  assert.deepEqual(active, []);
  assert.deepEqual(suggestions, []);
  assert.equal(recent[0].scope, 'observation');
  assert.equal(recent[0].reason, undefined);
  assert.deepEqual(recent[0].changes.map(row => row.kind), ['time', 'move', 'swap', 'amount', 'add']);
  assert.equal(recent[0].changes[1].before.quantity, 30);
  assert.equal(recent[0].changes[1].toSlot, 'breakfast');
  assert.equal(recent[0].changes[2].before.name, 'PEAR');
  assert.equal(recent[0].changes[2].after.itemId, 'sugar');
  assert.equal(recent[0].changes[3].after.quantity, 60);
  assert.equal(recent[0].changes[4].after.name, 'Soup');
  assert.equal(modify(original, plan => plan.meals.pop()).feedbackEntries[0].changes[0].kind, 'remove');
});

test('ignore initial creation, checkmarks, actuals, synchronization, stock, notes, reordering and equivalent line splits', () => {
  const before = menu();
  const state = { revision: 1, plans: [], items };
  assert.equal(recordPlanFeedback(state, [before], { action: 'save_meal_plan_draft', plan: before }, NOW), undefined);
  for (const action of ['commit_meal_plan', 'record_meal_intake', 'set_food_layout', 'sync_food_plan', 'set_actual_recipe_groups',
    'settle_daily_menu', 'settle_current_daily_menu', 'set_food_personal_check', 'submit_intake_draft', 'upsert']) {
    assert.equal(oats(undefined, DATE, { action }), undefined);
  }
  const memory = { mealChoices: { sample: 'favorite' } };
  assert.equal(modify(before, plan => {
    plan.notes = 'Translated';
    plan.meals[0].actualEntries = [line('oats', 35)];
    plan.meals[0].plannedItems = [line('pear', 100), line('oats', 40), line('oats', 40, 'oats-2')];
  }, memory), memory);
  const legacy = { ...before, draft: menu() };
  legacy.draft.meals[0].plannedItems[0].quantity = 60;
  assert.equal(modify(legacy, plan => {
    plan.meals[0].actualEntries = [line('oats', 40)];
  }, memory), memory, 'editing actuals cannot revert a still-nested draft');
  const nested = modify(legacy, plan => { plan.draft.meals[0].plannedItems[0].quantity = 50; });
  assert.equal(nested.feedbackEntries[0].changes[0].before.quantity, 60);
  assert.equal(nested.feedbackEntries[0].changes[0].after.quantity, 50);
  assert.equal(modify(legacy, plan => {
    plan.meals = plan.draft.meals;
    delete plan.draft;
  }, memory), memory);
});

test('recipe portions are one adjustment even when the entire ingredient list is scaled or transferred', () => {
  const before = menu();
  const group = { id: 'cake', name: 'Oat cake', portion: 1, lineIds: ['oats', 'pear'] };
  before.meals[0].recipeGroups = [group];
  const scaled = modify(before, ({ meals: [am] }) => {
    am.recipeGroups[0].portion = 0.5;
    am.plannedItems.forEach(item => { item.quantity /= 2; });
  }, undefined, { action: 'scale_recipe_group' });
  const { changes } = scaled.feedbackEntries[0];
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'recipe');
  assert.equal(changes[0].after.quantity, 0.5);
  const moved = modify(before, ({ meals: [am, pm] }) => {
    am.recipeGroups = [];
    pm.recipeGroups = [group];
    pm.plannedItems.push(...am.plannedItems);
    am.plannedItems = [];
  }, scaled, { action: 'move_recipe_group', fromMealId: 'am', toMealId: 'pm' });
  assert.equal(moved.feedbackEntries[0].changes.length, 1);
  assert.equal(moved.feedbackEntries[0].changes[0].toSlot, 'lunch');
});

test('saving half a dish via a menu edit learns the portion once and retains independent edits', () => {
  const before = menu();
  before.meals[0].recipeGroups = [{ id: 'cake', name: 'Oat cake', lineIds: ['oats', 'pear'] }];
  before.meals[0].plannedItems.push(line('oats', 20, 'side'));
  const halve = ({ meals: [am] }) => {
    am.recipeGroups[0].portion = 0.5;
    am.recipeGroups[0].lineIds = ['new-oats', 'pear'];
    am.plannedItems[0] = line('oats', 40, 'new-oats');
    am.plannedItems[1].quantity = 50;
  };
  for (const action of ['patch_meal_plan', 'save_meal_plan_draft', 'revise_unconsumed_meals']) {
    const memory = modify(before, plan => {
      halve(plan);
      plan.meals[0].plannedItems[2].quantity = 10;
    }, undefined, { action, plan: before });
    const { changes } = memory.feedbackEntries[0];
    assert.deepEqual(changes.map(row => row.kind), ['recipe', 'amount']);
    assert.equal(changes[0].after.quantity, 0.5);
    assert.equal(changes[1].before.quantity, 20);
    assert.equal(changes[1].after.quantity, 10);
  }
  const explicit = modify(before, halve, undefined, {
    feedback: { scope: 'purpose', itemId: 'pear', reason: 'Keep pears for baking.' },
  });
  assert.equal(explicit.feedbackRules[0].change.after.itemId, 'pear');
  assert.equal(explicit.feedbackRules[0].change.after.quantity, 50);
  const extra = modify(before, plan => {
    halve(plan);
    plan.meals[0].plannedItems[1].quantity = 65;
  });
  assert.deepEqual(extra.feedbackEntries[0].changes.map(row => row.after.quantity), [0.5, 65]);
});

test('distinct dates produce a pending suggestion, retries and same-day reversals do not', () => {
  const first = oats();
  assert.equal(oats(first, DATE, { operationId: first.feedbackEntries[0].operationId }), first);
  const second = oats(first, '2026-05-02');
  assert.deepEqual(readPlanFeedback(second, DATE).suggestions[0].dates, ['2026-05-02', DATE]);
  assert.deepEqual(readPlanFeedback(second, DATE).active, []);
  const prior = menu('2026-05-02');
  prior.meals[0].plannedItems[0].quantity = 60;
  const reversed = modify(prior, plan => { plan.meals[0].plannedItems[0].quantity = 80; }, second);
  assert.deepEqual(readPlanFeedback(reversed, DATE).suggestions, []);
  assert.deepEqual(readPlanFeedback(oats(second, '2026-05-03', {}, 70)).suggestions, []);
  assert.deepEqual(readPlanFeedback(oats(first, '2026-05-02', { allocationOnly: true })).suggestions, []);
});

test('same wording preserves other foods and slots; the latest explicit portion replaces only its subject', () => {
  const feedback = { scope: 'lasting', reason: 'I like smaller portions.' };
  const first = oats(undefined, DATE, { feedback });
  const second = modify(menu(), plan => { plan.meals[0].plannedItems[1].quantity = 50; }, first, { feedback });
  const lunch = menu();
  lunch.meals[1].plannedItems = [line('oats', 90)];
  const third = modify(lunch, plan => { plan.meals[1].plannedItems[0].quantity = 65; }, second, { feedback });
  assert.equal(readPlanFeedback(third, DATE).active.length, 3);
  const final = oats(third, '2026-05-02', { feedback: { ...feedback, itemId: 'oats', reason: 'Larger bowl.' } }, 85);
  const { recent, active } = readPlanFeedback(final, DATE);
  assert.equal(recent.length, 4);
  assert.deepEqual(active.map(rule => [rule.change.slot, rule.change.after.itemId, rule.change.after.quantity]),
    [['breakfast', 'oats', 85], ['lunch', 'oats', 65], ['breakfast', 'pear', 50]]);
});

test('explicit corrections suppress conflicting suggestions only while applicable and preserve distinct rule windows', () => {
  const observed = oats(oats(), '2026-05-02');
  const third = menu('2026-05-03');
  third.meals[0].plannedItems[0].quantity = 60;
  const update = (memory, scope, until, quantity) => modify(third, plan => {
    plan.meals[0].plannedItems[0].quantity = quantity;
  }, memory, { feedback: { scope, reason: 'Use the larger bowl.', until } });
  const day = update(observed, 'day', undefined, 80);
  assert.equal(readPlanFeedback(day, '2026-05-03').suggestions.length, 0);
  assert.equal(readPlanFeedback(day, '2026-05-04').suggestions.length, 1);
  const phase = update(update(day, 'phase', '2026-05-05', 75), 'phase', '2026-05-09', 70);
  assert.equal(phase.feedbackRules.length, 3);
  assert.equal(readPlanFeedback(phase, '2026-05-08').suggestions.length, 0);
  assert.equal(readPlanFeedback(phase, '2026-05-10').suggestions.length, 1);
  const permanent = update(phase, 'lasting', undefined, 80);
  assert.equal(permanent.feedbackRules.length, 4);
  assert.equal(readPlanFeedback(permanent, '2026-05-10').suggestions.length, 0);
  assert.equal(readPlanFeedback(permanent, '2026-05-10').recent.length, 6);
});

test('a one-day exception outranks recent temporary rules and falls back to the standing amount', () => {
  const change = (prior, next) => ({ kind: 'amount', slot: 'breakfast',
    before: { ...line('oats', prior), name: 'Oats' }, after: { ...line('oats', next), name: 'Oats' } });
  const today = { key: 'today', date: DATE, scope: 'day', reason: 'Today only', change: change(40, 80) };
  const permanent = { key: 'usual', date: DATE, scope: 'lasting', reason: 'Regular portion', change: change(80, 40) };
  const phase = { key: 'week', date: DATE, scope: 'phase', reason: 'This week', until: '2026-05-08', change: change(80, 50) };
  const shortPhase = { ...phase, key: 'weekend', until: '2026-05-02', change: change(80, 60) };
  const otherMeal = { ...permanent, key: 'lunch', change: { ...permanent.change, slot: 'lunch' } };
  const planningMemory = { feedbackRules: [otherMeal, permanent, shortPhase, phase, today] };
  const original = structuredClone(planningMemory);
  const keys = date => readPlanFeedback(planningMemory, date).active.map(rule => rule.key);
  assert.deepEqual(keys(DATE), ['today', 'lunch']);
  assert.deepEqual(keys('2026-05-02'), ['weekend', 'lunch']);
  assert.deepEqual(keys('2026-05-03'), ['week', 'lunch']);
  assert.deepEqual(keys('2026-05-09'), ['lunch', 'usual']);
  assert.deepEqual(readPlanFeedback(planningMemory, DATE).overridden.map(rule => rule.key), ['weekend', 'week', 'usual']);
  const warnings = date => reviewMenu({ items, planningMemory }, menu(date)).issues.filter(issue => issue.code === 'prior_edit');
  assert.equal(warnings(DATE).length, 0, 'the old portion cannot undo the explicit exception');
  assert.deepEqual(warnings('2026-05-03').map(row => row.key), ['week']);
  assert.deepEqual(planningMemory, original);
});

test('different food IDs, units, times and ingredient purposes remain independent on the same date', () => {
  const timing = { kind: 'time', slot: 'breakfast', before: { name: '09:00' }, after: { name: '08:00' } };
  const changes = [
    { kind: 'swap', slot: 'breakfast', before: line('oats', 50), after: line('pear', 50) },
    { kind: 'amount', slot: 'breakfast', before: line('pear', 50), after: line('pear', 100) },
    { kind: 'amount', slot: 'breakfast', before: { ...line('oats', 4), unit: 'ml' }, after: { ...line('oats', 2), unit: 'ml' } },
    timing, { ...timing, after: { name: '07:30' } },
  ];
  const rules = changes.map((change, index) => ({ key: 'rule-' + index, scope: [0, 3].includes(index) ? 'day' : 'lasting', date: DATE, change }));
  rules.push({ key: 'use', scope: 'purpose', date: DATE, itemId: 'oats', change: changes[0] });
  assert.deepEqual(readPlanFeedback({ feedbackRules: rules }, DATE).overridden.map(row => row.key), ['rule-4']);
});

test('short stock excludes scaled recipes from inferred preferences and preserves explicit choices', () => {
  const stock = items.map(item => ({ ...item, quantity: item.id === 'oats' ? 40 : 200, status: 'available' }));
  for (const action of ['scale_recipe_group', 'patch_meal_plan', 'save_meal_plan_draft']) {
    let memory;
    for (const [revision, date] of [DATE, '2026-05-02'].entries()) {
      const before = menu(date);
      before.meals[0].recipeGroups = [{ id: 'cake', name: 'Oat cake', portion: 1, lineIds: ['oats', 'pear'] }];
      const after = structuredClone(before);
      after.meals[0].recipeGroups[0].portion = 0.5;
      for (const line of after.meals[0].plannedItems) line.quantity /= 2;
      memory = recordPlanFeedback({ revision, plans: [before], items: stock, planningMemory: memory }, [after],
        { action, planId: before.id, plan: after, operationId: 'halve-' + revision }, NOW);
    }
    assert.equal(memory.feedbackEntries.length, 2);
    assert.equal(memory.feedbackEntries[0].changes[0].stockConstrained, true);
    assert.deepEqual(readPlanFeedback(memory, DATE).suggestions, []);
    const explicit = reviewPlanFeedback(memory, { key: 'edit-1', decision: 'accept', scope: 'lasting', wording: 'Half a cake' }, NOW);
    assert.equal(readPlanFeedback(explicit, DATE).active[0].reason, 'Half a cake');
  }
});

test('stock checks account for eaten food, old credits and earlier menus without changing inventory', () => {
  const stock = items.map(item => ({ ...item, quantity: item.id === 'oats' ? 80 : 200, status: 'available' }));
  const before = menu('2026-05-02');
  before.meals[0].recipeGroups = [{ id: 'cake', name: 'Oat cake', portion: 1, lineIds: ['oats', 'pear'] }];
  before.meals[1].state = 'completed';
  before.meals[1].plannedItems.push(line('oats', 30, 'extra'));
  before.meals[1].actualEntries = [line('oats', 30)];
  function qualifies(previous = []) {
    const state = { items: stock, plans: [...previous, before], revision: 3 };
    const original = structuredClone(state);
    const after = structuredClone(before);
    after.meals[0].recipeGroups[0].portion = 0.5;
    after.meals[0].plannedItems.forEach(food => { food.quantity /= 2; });
    const memory = recordPlanFeedback(state, [after], { action: 'scale_recipe_group', planId: before.id, operationId: 'scale' }, NOW);
    assert.deepEqual(state, original);
    return !memory.feedbackEntries[0].changes[0].stockConstrained;
  }
  assert.equal(qualifies(), true, 'completed lunch no longer needs any oats');
  assert.equal(qualifies([menu(DATE)]), false, 'an earlier planned meal can use the remaining oats');
  stock[0].quantity = 40;
  before.accountedDebits = [{ itemId: 'oats', unit: 'g', baselineToken: 'initial', quantity: 70 }];
  assert.equal(qualifies(), true, 'the debit still covers 40 g after lunch');
  stock[0].quantityBaselineToken = 'new-count';
  assert.equal(qualifies(), false, 'an old credit cannot cover a new count');
});

test('short stock and repeatable one-off reallocation do not manufacture a taste preference', () => {
  const short = items.map(item => ({ ...item, quantity: item.id === 'oats' ? 30 : 200, status: 'available' }));
  let memory;
  for (const [revision, date] of [DATE, '2026-05-02'].entries()) {
    const before = menu(date);
    const after = menu(date);
    after.meals[0].plannedItems[0] = line('sugar', 20, 'oats');
    memory = recordPlanFeedback({ revision, plans: [before], planningMemory: memory, items: short }, [after], {
      action: 'save_meal_plan_draft', operationId: 'replace-' + revision, plan: after,
    }, NOW);
  }
  assert.equal(memory.feedbackEntries[0].changes[0].stockConstrained, true);
  assert.deepEqual(readPlanFeedback(memory).suggestions, []);
  const repeated = { feedback: { scope: 'lasting', reason: 'Usual breakfast.' } };
  const explicit = oats(oats(undefined, DATE, repeated), '2026-05-02', repeated);
  assert.equal(readPlanFeedback(explicit).active.length, 1);
  assert.equal(readPlanFeedback(explicit).recent.length, 2);
});

test('accept and forget or dismiss retire old evidence and do not change unrelated memory', () => {
  const previous = { mealChoices: { sample: 'favorite' } };
  const memory = oats(oats(previous), '2026-05-02');
  const { key } = readPlanFeedback(memory, DATE).suggestions[0];
  assert.throws(() => reviewPlanFeedback(memory, { key, decision: 'accept' }, NOW), /feedback/);
  const approved = reviewPlanFeedback(memory, { key, decision: 'accept', wording: 'I like this portion.' }, NOW);
  assert.equal(readPlanFeedback(approved, '2026-07-01').active[0].reason, 'I like this portion.');
  assert.equal(readPlanFeedback(approved, DATE).suggestions.length, 0);
  const forgotten = reviewPlanFeedback(approved, { key, decision: 'forget' }, NOW);
  assert.deepEqual(readPlanFeedback(forgotten).active, []);
  assert.deepEqual(readPlanFeedback(forgotten).suggestions, []);
  assert.deepEqual(forgotten.mealChoices, previous.mealChoices);
  const dismissed = reviewPlanFeedback(memory, { key, decision: 'dismiss' }, NOW);
  assert.throws(() => reviewPlanFeedback(approved, { key, decision: 'dismiss' }, NOW), /no longer available/);
  assert.throws(() => reviewPlanFeedback(memory, { key, decision: 'forget' }, NOW), /no longer available/);
  assert.deepEqual(readPlanFeedback(oats(dismissed, '2026-05-03')).suggestions, []);
  assert.equal(readPlanFeedback(oats(oats(dismissed, '2026-05-03'), '2026-05-04')).suggestions.length, 1);
});

test('confirming a single repeated observation retires older copies even after forgetting that preference', () => {
  const previous = oats(oats(oats(), '2026-05-02'), '2026-05-03');
  const key = previous.feedbackEntries[0].key;
  const accepted = reviewPlanFeedback(previous, { key, decision: 'accept', wording: 'Keep the usual portion.' }, NOW);
  assert.deepEqual(readPlanFeedback(accepted).suggestions, []);
  const forgotten = reviewPlanFeedback(accepted, { key, decision: 'forget' }, NOW);
  assert.deepEqual(readPlanFeedback(forgotten).suggestions, []);
  assert.equal(readPlanFeedback(forgotten).recent.length, 2);
});

test('explicit one-day exceptions never suggest a habit, temporary rules expire, lasting rules survive history rollover', () => {
  const day = { feedback: { scope: 'day', reason: 'Early bus.' } };
  const oneOff = oats(oats(undefined, DATE, day), '2026-05-02', day);
  assert.equal(readPlanFeedback(oneOff, DATE).active.length, 1);
  assert.deepEqual(readPlanFeedback(oneOff, '2026-05-03').active, []);
  assert.deepEqual(readPlanFeedback(oneOff).suggestions, []);
  const phase = oats(undefined, DATE, { feedback: { scope: 'phase', reason: 'Busy mornings.' } });
  assert.equal(readPlanFeedback(phase, '2026-05-14').active.length, 1);
  assert.deepEqual(readPlanFeedback(phase, '2026-05-15').active, []);
  assert.deepEqual(readPlanFeedback(phase, '2026-04-30').active, []);
  assert.throws(() => oats(undefined, DATE, { feedback: { scope: 'phase', reason: 'Test', until: '2026-06-31' } }), /end date/);
  let memory = oats(undefined, DATE, { feedback: { scope: 'lasting', reason: 'Keep my regular breakfast.' } });
  for (let i = 0; i < 70; i++) memory = oats(memory);
  assert.equal(memory.feedbackEntries.length, 60);
  assert.equal(readPlanFeedback(memory, '2028-06-01').active[0].reason, 'Keep my regular breakfast.');
});

test('an edit can be annotated by the user and its ingredient purpose can be replaced or cleared', () => {
  const memory = oats();
  const key = memory.feedbackEntries[0].key;
  const review = { key, decision: 'accept', wording: 'Keep for baking.', itemId: 'oats', scope: 'purpose' };
  assert.throws(() => reviewPlanFeedback(memory, { ...review, itemId: 'pear' }, NOW), /in this edit/);
  const approved = reviewPlanFeedback(memory, review, NOW);
  assert.equal(approved.feedbackEntries[0].scope, 'purpose');
  assert.equal(readPlanFeedback(approved).active[0].itemId, 'oats');
  const adjusted = oats(approved, DATE, { feedback: { scope: 'purpose', reason: 'For cookies.', itemId: 'oats' } });
  assert.equal(adjusted.feedbackRules.length, 1);
  assert.equal(readPlanFeedback(adjusted).active[0].reason, 'For cookies.');
  assert.deepEqual(clearPurposeFeedback(adjusted, 'oats').feedbackRules, []);
  const forgotten = reviewPlanFeedback(approved, { key, decision: 'forget' }, NOW);
  assert.deepEqual(readPlanFeedback(forgotten).recent, []);
  assert.throws(() => reviewPlanFeedback(forgotten, review, NOW), /no longer available/);
});

function savedMenu() {
  const initial = {
    schemaVersion: 1, revision: 0, preferences: [], events: [], plans: [], operationIds: [],
    items: items.map(item => validateItem({ ...item, quantity: 200 }, NOW)),
  };
  const plan = menu();
  plan.title = 'Planned day';
  for (const meal of plan.meals) meal.title = meal.slot;
  return applyMutation(initial, { action: 'save_meal_plan_draft', operationId: 'new', expectedRevision: 0, plan }, NOW);
}

test('normal edit path persists feedback and a matching item purpose in the same revision, with idempotent retry', () => {
  const initial = savedMenu();
  assert.equal(initial.planningMemory, undefined);
  const edit = {
    action: 'patch_meal_plan', operationId: 'edit', expectedRevision: 1, planId: initial.plans[0].id, mode: 'draft',
    mealPatches: [{ id: 'am', itemPatches: [{ id: 'oats', remove: true }] }],
    feedback: { scope: 'purpose', reason: 'Oat cookies on the weekend', itemId: 'oats' },
  };
  const updated = applyMutation(initial, edit, NOW);
  assert.strictEqual(applyMutation(updated, edit, NOW), updated);
  assert.equal(updated.planningMemory.feedbackEntries[0].operationId, edit.operationId);
  assert.equal(updated.revision, 2);
  assert.deepEqual(updated.preferences, []);
  assert.deepEqual(updated.items.map(item => item.quantity), initial.items.map(item => item.quantity));
  assert.equal(updated.items[0].planningIntent.kind, 'reserve');
  assert.equal(updated.items[0].planningIntent.note, edit.feedback.reason);
  const forget = applyMutation(updated, {
    action: 'review_plan_feedback', decision: 'forget', key: updated.planningMemory.feedbackRules[0].key,
    operationId: 'forget', expectedRevision: 2,
  }, NOW);
  assert.deepEqual(readPlanFeedback(forget.planningMemory).active, []);
  assert.equal(forget.items[0].planningIntent, undefined);
  const manual = applyMutation(updated, {
    action: 'upsert', operationId: 'manual', expectedRevision: 2, item: { id: 'oats', planningIntent: { kind: 'use_first' } },
  }, NOW);
  assert.deepEqual(readPlanFeedback(manual.planningMemory).active, []);
  assert.equal(manual.items[0].planningIntent.kind, 'use_first');
});

test('invalid feedback prevents the whole write, while omitted feedback creates a reviewable observation', () => {
  const initial = savedMenu();
  const prior = structuredClone(initial);
  const edit = {
    action: 'patch_meal_plan', operationId: 'edit', expectedRevision: 1, planId: initial.plans[0].id, mode: 'draft',
    mealPatches: [{ id: 'am', itemPatches: [{ id: 'oats', quantity: 50 }] }],
  };
  assert.throws(() => applyMutation(initial, { ...edit, feedback: { scope: 'purpose', reason: 'Save for baking' } }, NOW), /item/);
  assert.throws(() => applyMutation(initial, { ...edit, feedback: {
    scope: 'purpose', reason: 'Save for baking', itemId: 'pear',
  } }, NOW), /in this edit/);
  assert.deepEqual(initial, prior);
  const updated = applyMutation(initial, edit, NOW);
  const { recent, active } = readPlanFeedback(updated.planningMemory);
  assert.equal(recent[0].scope, 'observation');
  assert.deepEqual(active, []);
  const accepted = applyMutation(updated, {
    action: 'review_plan_feedback', decision: 'accept', key: recent[0].key, wording: 'Use 50 g in my cereal.',
    scope: 'lasting', operationId: 'accept', expectedRevision: 2,
  }, NOW);
  assert.equal(readPlanFeedback(accepted.planningMemory).active[0].reason, 'Use 50 g in my cereal.');
  assert.deepEqual(accepted.plans, updated.plans);
  assert.deepEqual(accepted.items, updated.items);
});
