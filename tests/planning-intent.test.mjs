import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { readPlanningInventory } from '../lib/inventory-planning-read.mjs';
import { readFoodPlanEditContext } from '../lib/diet-edit-read.mjs';
import { inventoryViewItems } from '../lib/inventory-organization.mjs';
import { activePlanningIntent } from '../lib/planning-intent.mjs';

const now = '2026-02-22T12:00:00Z';
const food = (id, fields = {}) => validateItem({
  id, name: id, category: 'protein', unit: 'g', quantity: 60,
  nutrition: { basisAmount: 100, basisUnit: 'g', kcal: 90, source: 'label' }, ...fields,
}, now);
const state = items => ({ schemaVersion: 1, items, revision: 0, updatedAt: now, preferences: [], events: [], operationIds: [], plans: [] });
const mutate = (source, payload) => applyMutation(source, {
  ...payload, expectedRevision: source.revision, operationId: 'edit-' + source.revision,
}, now);
const reserve = { kind: 'reserve', note: 'Cheesecake', until: '2026-02-23' };

test('upsert replaces or clears the planning intent, keeping stock evidence and nutrition on partial updates', () => {
  const original = food('curd', { quantityBaselineToken: 'verified', confirmedAt: '2026-02-18' });
  const initial = state([original]);
  const tagged = mutate(initial, { action: 'upsert', item: { id: original.id, planningIntent: reserve } });
  assert.deepEqual(tagged.items[0].planningIntent, reserve);
  assert.deepEqual(initial.items[0], original);
  const updated = mutate(tagged, { action: 'upsert', item: { id: original.id, notes: 'Label update' } });
  assert.deepEqual(updated.items[0].planningIntent, reserve);
  for (const key of ['confirmedAt', 'quantity', 'quantityBaselineToken', 'nutrition', 'status']) {
    assert.deepEqual(updated.items[0][key], original[key], key);
  }
  const restocked = mutate(updated, { action: 'restock', itemId: original.id, quantity: 150 });
  assert.deepEqual(restocked.items[0].planningIntent, reserve);
  const replaced = mutate(restocked, { action: 'upsert', item: { id: original.id, planningIntent: { kind: 'avoid' } } });
  assert.deepEqual(replaced.items[0].planningIntent, { kind: 'avoid' });
  const cleared = mutate(replaced, { action: 'upsert', item: { id: original.id, planningIntent: null } });
  assert.ok(!Object.hasOwn(cleared.items[0], 'planningIntent'));
  assert.equal(cleared.items[0].quantity, 150);
});

test('invalid preferences, notes and impossible calendar dates fail validation', () => {
  const invalid = [
    {}, 'reserve', { kind: 'delete' }, { ...reserve, until: '2026-02-29' }, { ...reserve, until: '2026-2-1' },
    { ...reserve, note: 4 }, { ...reserve, note: 'x'.repeat(241) }, { ...reserve, other: true },
  ];
  for (const planningIntent of invalid) {
    assert.throws(() => food('milk', { planningIntent }), { code: 'INVALID_INPUT' });
  }
});

test('inventory, use-first filter and baking index honor purpose, priority and local expiration', () => {
  const items = [
    food('curd', { priority: true, planningIntent: reserve }),
    food('chocolate', { category: 'baking', planningIntent: reserve }),
    food('pasta', { planningIntent: { kind: 'pause' } }),
    food('meat', { planningIntent: { kind: 'prepare' } }),
    food('milk', { planningIntent: { kind: 'prioritize' } }),
    food('yogurt', { planningIntent: { kind: 'use_first' } }),
    food('eggs'),
  ];
  const source = state(items);
  const sameDay = readPlanningInventory(source, {}, '2026-02-24T04:59:00Z');
  const nextDay = readPlanningInventory(source, {}, '2026-02-24T05:00:00Z');
  assert.deepEqual(sameDay.bakingIngredients.items[0].planningIntent, reserve);
  assert.equal(nextDay.bakingIngredients.items[0].planningIntent, undefined);
  const saved = sameDay.items.find(row => row.id === 'curd');
  assert.equal(saved.priority, false);
  assert.equal(saved.planningHints, undefined);
  assert.deepEqual(saved.planningIntent, reserve);
  assert.ok(nextDay.items.find(row => row.id === 'curd').priority);
  assert.deepEqual(sameDay.items.slice(0, 3).map(row => row.id), ['yogurt', 'milk', 'eggs']);
  const options = { filter: 'priority', date: '2026-02-23' };
  assert.deepEqual(inventoryViewItems(items, options).map(row => row.id), ['milk', 'yogurt']);
  assert.equal(inventoryViewItems(items, { query: 'cheesecake' })[0].id, 'curd');
  assert.equal(activePlanningIntent(items[0], '2026-02-24'), null);
  saved.planningIntent.note = 'Detached';
  assert.equal(items[0].planningIntent.note, 'Cheesecake');
});

test('edit candidates respect the date of the menu, not the date when the user edits it', () => {
  const items = [food('yogurt'), food('curd', { planningIntent: reserve })];
  for (const date of ['2026-02-23', '2026-02-24']) {
    const source = mutate(state(items), { action: 'save_meal_plan_draft', plan: {
      id: 'draft', date, title: 'Menu', meals: [
        { id: 'lunch', slot: 'lunch', title: 'Lunch', plannedItems: [{ id: 'line', itemId: 'yogurt', quantity: 15 }] },
      ],
    } });
    const edit = readFoodPlanEditContext(source, { planId: 'draft', mealIds: ['lunch'], candidateItemIds: ['curd'] });
    assert.deepEqual(edit.inventoryCandidates.items[0].planningIntent, date === reserve.until ? reserve : undefined);
  }
});
