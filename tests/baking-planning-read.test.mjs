import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { readPlanningInventory } from '../lib/inventory-planning-read.mjs';
import { readFoodPlanEditContext } from '../lib/diet-edit-read.mjs';

const now = '2026-12-08T12:00:00Z';
const day = now.slice(0, 10);
function item(id, name, category, fields = {}) {
  return validateItem({
    id, name, category, quantity: 100, unit: 'g',
    nutrition: { basisAmount: 100, basisUnit: 'g', kcal: 400, protein: 10, carbs: 50, fat: 18, source: 'label' },
    ...fields,
  }, now);
}
function stock(extra = []) {
  return {
    schemaVersion: 1, revision: 5, updatedAt: now, events: [], preferences: [], operationIds: [], plans: [],
    items: [
      item('greens', 'Fresh greens', 'vegetable'),
      item('powder', 'Unsweetened Cocoa Powder', 'condiment', { quantity: null }),
      item('butter', 'Unsalted Butter', 'condiment'),
      item('chocolate', 'Dark Chocolate Chunks', 'baking'),
      item('pickles', 'Pickled cucumbers', 'condiment'),
      item('brownie', 'Finished chocolate brownie', 'dessert'),
      item('empty', 'Baking chocolate', 'condiment', { quantity: 0 }),
      item('pending', 'Baking powder', 'condiment', { status: 'pending' }),
      item('old', 'Baking soda', 'condiment', { status: 'archived' }),
      ...extra,
    ],
  };
}
function withPlan(state, plannedItems) {
  return applyMutation(state, {
    action: 'save_meal_plan_draft', operationId: 'fictional-menu', expectedRevision: state.revision,
    plan: { id: 'day', date: day, title: 'Daily menu', meals: [
      { id: 'breakfast', slot: 'breakfast', title: 'Breakfast', plannedItems },
    ], supplementDoses: [] },
  }, now);
}

test('first-page discovery reaches baking ingredients outside the current page, preserving nullable physical quantities and category provenance', () => {
  const state = stock(), before = structuredClone(state);
  let page = readPlanningInventory(state, { limit: 1 }, now);
  assert.equal(page.items[0].id, 'greens');
  assert.deepEqual(page.bakingIngredients.items.map(row => row.id).sort(), ['butter', 'chocolate', 'powder']);
  assert.equal(page.bakingIngredients.items.find(row => row.id === 'powder').quantity, null);
  assert.equal(page.bakingIngredients.total, 3);
  const details = [];
  while (page.hasMore) {
    page = readPlanningInventory(state, { limit: 1, cursor: page.nextCursor, expectedRevision: state.revision }, now);
    assert.equal(page.bakingIngredients, undefined);
    details.push(...page.items);
  }
  const cocoa = details.find(row => row.id === 'powder');
  assert.equal(cocoa.category, 'baking'); assert.equal(cocoa.storedCategory, 'condiment'); assert.equal(cocoa.bakingIngredientKind, 'cocoa');
  assert.equal(cocoa.nutrition.kcal, 400);
  assert.deepEqual(state, before);
});

test('baking query supports recipe and language lookups, and candidate matches do not change menu calories or stock', () => {
  const initial = stock();
  const state = withPlan(initial, [
    { id: 'cocoa-portion', itemId: 'powder', quantity: 5 },
    { id: 'chocolate-portion', itemId: 'chocolate', quantity: 10 },
  ]);
  const before = structuredClone(state);
  for (const query of ['烘焙', 'brownie', 'Basque cheesecake']) {
    const read = readFoodPlanEditContext(state, { planId: 'day', foodQuery: query });
    const picks = read.inventoryCandidates;
    assert.deepEqual(picks.bakingMatches.itemIds.slice().sort(), ['butter', 'chocolate', 'powder']);
    assert.equal(picks.items.length, new Set(picks.items.map(row => row.id)).size);
    assert.equal(read.dailyNutritionSummary.totals.find(nut => nut.key === 'kcal').value, 60);
  }
  const specific = readFoodPlanEditContext(state, { planId: 'day', foodQuery: '可可粉' });
  assert.deepEqual(specific.inventoryCandidates.bakingMatches.itemIds, ['powder']);
  assert.deepEqual(state, before);
  assert.deepEqual(state.items, initial.items);
});

test('large baking selections permit stable-ID follow-up and full discovery when the preview is capped', () => {
  const extra = Array.from({ length: 40 }, (_, i) => item('flour-' + i, 'Bread flour ' + i, 'condiment'));
  const state = withPlan(stock(extra), [{ id: 'veg', itemId: 'greens', quantity: 50 }]);
  const refs = readFoodPlanEditContext(state, { planId: 'day', foodQuery: 'baking ingredients' }).inventoryCandidates;
  const exact = readFoodPlanEditContext(state, { planId: 'day', foodQuery: 'Bread flour 39' }).inventoryCandidates;
  assert.equal(exact.items[0].id, 'flour-39', 'a specific product comes before other ingredients of the same kind');
  assert.ok(refs.items.length <= 12);
  assert.equal(refs.bakingMatches.total, 43);
  assert.equal(refs.bakingMatches.truncated, true);
  const edit = readFoodPlanEditContext(state, { planId: 'day', candidateItemIds: refs.bakingMatches.itemIds.slice(-2), expectedRevision: state.revision });
  assert.deepEqual(edit.inventoryCandidates.items.slice(0, 2).map(row => row.id), refs.bakingMatches.itemIds.slice(-2));
  const ids = [];
  let cursor;
  do {
    const page = readPlanningInventory(state, { cursor, limit: 8, expectedRevision: state.revision }, now);
    if (!cursor) assert.equal(page.bakingIngredients.truncated, true);
    for (const row of page.items) if (row.bakingIngredientKind && row.quantity !== 0 && row.status === 'available') ids.push(row.id);
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(ids).size, refs.bakingMatches.total);
});
