import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMealLibrary, mealLibraryEntries, matchingHiddenMeal } from '../lib/meal-library.mjs';
import { applyMutation } from '../lib/inventory.mjs';
import { planningBrief, readPlanningMemory } from '../lib/plan-guidance.mjs';
import { canonicalLocalDate } from '../lib/calendar-date.mjs';

const date = '2026-07-12';
const item = (id, quantity = 200) => ({ id, name: id, unit: 'g', quantity, status: 'available' });
const food = (itemId, quantity = 20, id = itemId) => ({ id, itemId, name: itemId, quantity, unit: 'g', sourceText: 'private report' });
const meal = (actualEntries, extra = {}) => ({
  id: 'morning', slot: 'breakfast', title: 'Morning bowl', state: 'completed', actualEntries, ...extra,
});
const day = (date, ...meals) => ({ id: date, date, format: 'meals_v1', status: 'draft', meals });
const state = (...plans) => ({ items: [item('oats'), item('yogurt'), item('peach')], plans });

test('combines repeated home meals by slot and food identity using only the latest actual portions', () => {
  const source = state(
    day('2026-07-04', meal([food('oats', 50), food('yogurt', 100)])),
    day(date,
      meal([food('yogurt', 125), food('oats', 20), food('oats', 40, 'extra')]),
      meal([food('oats', 10), food('yogurt', 15)], { id: 'second' }),
      meal([food('oats'), food('yogurt')], { id: 'evening', slot: 'snack' })),
  );
  const before = structuredClone(source);
  const result = buildMealLibrary(source, { date });
  assert.equal(result.length, 2);
  assert.deepEqual(result.map(row => [row.slot, row.count, row.lastDate]), [['breakfast', 2, date], ['snack', 1, date]]);
  assert.deepEqual(result[0].foods.map(row => [row.itemId, row.quantity]), [['yogurt', 125], ['oats', 60]]);
  assert.equal(result[0].choice, null);
  assert.equal(result[0].stock, 'available');
  assert.match(result[0].key, /^meal-[0-9a-f]{16}$/);
  assert.notEqual(result[0].key, result[1].key);
  assert.doesNotMatch(JSON.stringify(result), /private report/);
  assert.deepEqual(buildMealLibrary({ ...source, plans: [...source.plans].reverse() }, { date }), result);
  assert.deepEqual(source, before);
});

test('skips automatic assumptions, unfinished meals, outside-only food, invalid dates and isolated trials', () => {
  const combo = [food('oats'), food('peach')];
  const automated = day(date, meal([], { plannedItems: combo, personalChecked: true }));
  automated.dailySettlement = { source: 'automatic_menu', accounting: 'settled', plannedMeals: [{ plannedItems: combo }] };
  const external = { itemId: null, name: 'Restaurant dish', quantity: 1, unit: 'portion' };
  const source = state(automated,
    day('2026-07-11', meal(combo, { state: 'in_progress' }), meal(combo, { state: 'cancelled' })),
    day('2026-07-10', meal([external, { ...external, name: 'Restaurant side dish' }])),
    day('2026-07-09', meal([food('oats'), food('peach', 0), food('yogurt', -1)])),
    day('2026-07-13', meal(combo)), day('2026-06-31', meal(combo)),
    day('2026-07-08', meal(combo)), day('2026-07-08', meal(combo)),
    { ...day('2026-07-07', meal(combo)), supplementOnly: true },
    { ...day('2026-07-06', meal(combo)), format: 'legacy' },
  );
  assert.deepEqual(buildMealLibrary(source, { date }), []);
});

test('uses reported dishes and their actual portions without changing amounts or attaching side dishes', () => {
  const source = state(day(date, meal([
    food('oats', 25), food('yogurt', 125), food('peach'), food('flour', 30), food('cocoa', 6),
  ], {
    actualRecipeGroups: [
      { name: 'Muffin', actualEntryIds: ['oats', 'yogurt'], portion: 0.5 },
      { name: 'Brownie', actualEntryIds: ['flour', 'cocoa'], portion: 0.25 },
    ],
  })));
  const recipes = buildMealLibrary(source, { date });
  assert.deepEqual(recipes.map(row => [row.kind, row.title, row.portion, row.foods.map(f => f.quantity)]),
    [['recipe', 'Muffin', 0.5, [25, 125]], ['recipe', 'Brownie', 0.25, [30, 6]]]);
  assert.deepEqual(recipes.map(row => row.stock), ['available', 'missing']);
});

test('depleted, pending, missing, insufficient, unknown or incompatible stock cannot masquerade as ready', () => {
  const source = state(day(date, meal([food('oats', null), food('yogurt', 25), food('peach'), food('honey'),
    food('milk'), food('berry'), food('sugar'), { itemId: null, name: 'Cinnamon', unit: 'g', quantity: 1 },
  ], { plannedItems: [food('bread')], title: 'Superseded toast' })));
  source.items = [item('oats'), item('yogurt', 24), item('peach', null), { ...item('honey'), status: 'pending' },
    { ...item('milk'), unit: 'ml' }, { ...item('sugar'), status: 'depleted' }, { ...item('other-berry'), name: 'berry' }];
  const [combo] = buildMealLibrary(source, { date });
  assert.equal(combo.stock, 'missing');
  assert.deepEqual(combo.foods.map(food => food.stock), ['check', 'missing', 'check', 'missing', 'check', 'missing', 'missing', 'check']);
  assert.equal(combo.foods[0].quantity, null);
  assert.doesNotMatch(combo.title, /Superseded/);
  source.items = [item('oats'), item('yogurt'), item('peach'), item('honey'), item('milk'), item('berry'), item('sugar')];
  assert.equal(buildMealLibrary(source, { date })[0].stock, 'check');
});

test('favorites and hidden choices follow their stable keys beyond the recent window and override ranking', () => {
  const source = state(
    day('2026-01-01', meal([food('oats'), food('peach')])),
    day('2026-01-02', meal([food('oats'), food('yogurt')])),
    day(date, meal([food('yogurt'), food('peach')])),
    day('2026-07-11', meal([food('peach'), food('yogurt')])),
  );
  const [favorite, hidden] = buildMealLibrary(source, { date: '2026-01-02' });
  assert.equal(buildMealLibrary(source, { date }).length, 1);
  source.planningMemory = { mealChoices: { [favorite.key]: 'favorite', [hidden.key]: 'hidden' } };
  const choices = buildMealLibrary(source, { date });
  assert.deepEqual(choices.map(row => row.choice), ['favorite', null]);
  assert.equal(choices[0].key, favorite.key);
  assert.deepEqual(buildMealLibrary(source, { date, limit: 1 }), [choices[0]]);
  assert.deepEqual(buildMealLibrary(source, { date, includeHidden: true }).map(row => row.choice), ['favorite', 'hidden', null]);
  source.plans.push(day('2026-07-10', meal([food('peach', 50), food('oats', 15)])));
  assert.equal(buildMealLibrary(source, { date }).length, 2, 'hidden combinations remain hidden after a portion change');
  assert.deepEqual(buildMealLibrary(source, { date, limit: 0 }), []);
});

test('pending book balances are marked for checking even if the recorded amount appears sufficient', () => {
  const source = state(day(date, meal([food('oats'), food('yogurt')])));
  source.plans.push({ ...day('2026-07-10'), inventoryAccounting: 'pending_reconciliation',
    accountingIssues: [{ code: 'ACTUAL_QUANTITY_UNKNOWN', itemId: 'oats' }] });
  const [combo] = buildMealLibrary(source, { date });
  assert.equal(combo.stock, 'check');
  assert.deepEqual(combo.foods.map(food => food.stock), ['check', 'available']);
  delete source.plans[1].accountingIssues;
  assert.deepEqual(buildMealLibrary(source, { date })[0].foods.map(food => food.stock), ['check', 'check']);
});

test('ready favorites and close reported alternatives precede unavailable favorites, repeated meals and unsuitable slots', () => {
  const source = state(day(date,
    meal([food('oats'), food('yogurt')], { title: 'Out of yogurt' }),
    meal([food('oats'), food('peach')], { title: 'Available alternative' }),
    meal([food('oats'), food('peach')], { title: 'Another slot', slot: 'lunch' }),
    meal([food('oats'), food('apple')], { title: 'Ready favorite', slot: 'dinner' }),
    meal([food('peach'), food('apple')], { title: 'Other' }),
    meal([food('oats'), food('cocoa')], { title: 'Set aside' }),
  ), day('2026-07-10', meal([food('peach'), food('apple')], { title: 'Other' })));
  source.items.push(item('apple'), { ...item('cocoa'), planningIntent: { kind: 'reserve', note: 'Cake', until: date } });
  source.items[1].quantity = 5;
  const favoriteTitles = ['Out of yogurt', 'Ready favorite', 'Set aside'];
  source.planningMemory = { mealChoices: Object.fromEntries(buildMealLibrary(source, { date })
    .filter(row => favoriteTitles.includes(row.title)).map(row => [row.key, 'favorite'])) };
  const before = structuredClone(source);
  const library = buildMealLibrary(source, { date });
  assert.deepEqual(library.map(row => row.title), ['Ready favorite', 'Available alternative', 'Other', 'Another slot', 'Out of yogurt', 'Set aside']);
  assert.equal(library[1].similarToFavorite.title, 'Out of yogurt');
  assert.equal(library[3].similarToFavorite, undefined);
  assert.equal(library.at(-1).review[0].note, 'Cake');
  const tomorrow = buildMealLibrary(source, { date, targetDate: '2026-07-13' });
  assert.equal(tomorrow.find(row => row.title === 'Set aside').review, undefined);
  assert.equal(tomorrow[1].choice, 'favorite');
  assert.deepEqual(source, before);
});

test('a missing slot favorite never displaces ready dishes and earlier plans lower projected availability only', () => {
  const alternatives = Array.from({ length: 7 }, (_, n) => 'fruit-' + n);
  const source = state(
    day('2026-07-10', meal([food('oats'), food('peach')], { slot: 'snack', title: 'Snack' }),
      ...alternatives.map(id => meal([food('yogurt'), food(id)], { title: id }))),
    day(date, { id: 'dinner', slot: 'dinner', state: 'reserved', plannedItems: [food('oats', 190)] }),
  );
  source.items.push(...alternatives.map(id => item(id)));
  const key = buildMealLibrary(source, { date }).find(row => row.title === 'Snack').key;
  source.planningMemory = { mealChoices: { [key]: 'favorite' } };
  const today = planningBrief(source, date, date);
  assert.equal(today.familiarMeals[0].key, key);
  const tomorrow = planningBrief(source, '2026-07-13', date);
  assert.equal(tomorrow.familiarMeals.length, 6);
  assert.ok(tomorrow.familiarMeals.every(row => row.stock === 'available' && row.slot === 'breakfast'));
  const fallback = buildMealLibrary(source, { date, targetDate: '2026-07-13' }).at(-1);
  assert.equal(fallback.key, key);
  assert.equal(fallback.stock, 'missing');
  assert.equal(fallback.foods[0].earlierUse, 190);
  assert.equal(source.items[0].quantity, 200);
});

test('a low-ranked favorite beyond the first 100 stays accessible and can be hidden or restored', () => {
  const date = canonicalLocalDate();
  const ids = Array.from({ length: 105 }, (_, n) => 'batch-' + n);
  const source = { ...state(day(date, ...ids.map(id => meal([food('oats'), food(id)], { title: id })))),
    revision: 0, schemaVersion: 1, events: [], operationIds: [], preferences: [] };
  source.items.push(...ids.map(id => item(id)));
  const key = mealLibraryEntries(source, { date })[0].key;
  const choose = (s, choice) => applyMutation(s, { action: 'set_meal_choice', operationId: 'choice-' + choice, expectedRevision: s.revision, key, choice },
    date + 'T16:00:00Z');
  const favorite = choose(source, 'favorite');
  favorite.items.find(item => item.id === mealLibraryEntries(favorite, { date })[0].foods[1].itemId).quantity = 1;
  assert.equal(mealLibraryEntries(favorite, { date }).at(-1).key, key);
  assert.equal(buildMealLibrary(favorite, { date, limit: 100 }).length, 100);
  const hidden = choose(favorite, 'hidden');
  assert.equal(readPlanningMemory(hidden, { section: 'hiddenMeals', date }).entries[0].key, key);
  assert.equal(choose(hidden, 'default').planningMemory.mealChoices[key], undefined);
});

test('preflight recognizes exact hidden meals and recipes within a new menu while preserving units and slot', () => {
  const both = [food('oats', 50), food('yogurt', 100)];
  const plain = meal(both);
  const grouped = meal(both, { actualRecipeGroups: [{ name: 'Bowl', actualEntryIds: ['oats', 'yogurt'] }] });
  const proposal = { slot: 'breakfast', plannedItems: [food('yogurt', 80, 'first'), food('oats', 40, 'second')] };
  for (const actual of [plain, grouped]) {
    const [entry] = buildMealLibrary(state(day(date, actual)), { date });
    const choices = { [entry.key]: 'hidden' };
    assert.equal(matchingHiddenMeal(proposal, choices), true);
    assert.equal(matchingHiddenMeal(proposal, { [entry.key]: 'favorite' }), false);
    assert.equal(matchingHiddenMeal({ ...proposal, slot: 'snack' }, choices), false);
    const withFruit = { ...proposal, plannedItems: [...proposal.plannedItems, food('peach')] };
    assert.equal(matchingHiddenMeal(withFruit, choices), false);
    const withRecipe = { ...withFruit, recipeGroups: [{ lineIds: ['first', 'second'] }] };
    assert.equal(matchingHiddenMeal(withRecipe, choices), true);
    assert.equal(matchingHiddenMeal({ ...withFruit, recipeGroups: [{ lineIds: ['first', 'missing'] }] }, choices), false);
    assert.equal(matchingHiddenMeal({ ...proposal, plannedItems: [both[0], { ...both[1], unit: 'ml' }] }, choices), false);
    assert.equal(matchingHiddenMeal({ ...proposal, plannedItems: [both[0], food('peach')] }, choices), false);
  }
});
