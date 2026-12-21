import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { previewMenu, reviewMenu } from '../lib/menu-review.mjs';

const now = '2026-04-23T12:00:00.000Z';
const nutrition = { basisUnit: 'g', basisAmount: 100, kcal: 200, protein: 10, carbs: 30, fat: 4, source: 'label' };
const line = (id, quantity = 100, extra = {}) => ({
  id, itemId: 'oats', quantity, unit: 'g', nutritionSnapshot: { nutrition: { ...nutrition, ...extra } },
});
const meal = (id, plannedTime, extra = {}) => ({
  id, plannedTime, slot: 'snack', title: id, plannedItems: [line(id + '-oats')], ...extra,
});
const plan = meals => ({ id: 'day', date: '2026-04-23', title: 'Synthetic menu', meals });
function pantry() {
  return {
    schemaVersion: 1, plans: [], preferences: [], operationIds: [], events: [], revision: 0,
    items: [validateItem({ id: 'oats', name: 'Oats', unit: 'g', category: 'other', quantity: 1000, nutrition }, now)],
  };
}
const around = (meals, trainingTime = '16:00') => reviewMenu(pantry(), plan(meals), { trainingTime }).trainingMeals;

test('choose the nearest planned meal on each side of training start, without assuming a finish time', () => {
  const meals = [meal('late', '21:30'), meal('early', '08:00'), meal('start', '16:00'),
    meal('after', '16:01'), meal('before', '15:59'), meal('tie', '15:59')];
  const snapshot = structuredClone(meals);
  const review = reviewMenu(pantry(), plan(meals), { trainingTime: '16:00' });
  assert.deepEqual(review.trainingMeals, {
    trainingTime: '16:00',
    before: { id: 'before', time: '15:59', slot: 'snack', carbsG: 30, proteinG: 10 },
    afterStart: { id: 'after', time: '16:01', slot: 'snack', carbsG: 30, proteinG: 10 },
  });
  assert.deepEqual(review.issues, []);
  assert.deepEqual(meals, snapshot);
  assert.ok(!Object.hasOwn(reviewMenu(pantry(), plan(meals)), 'trainingMeals'));
  assert.equal(around(meals, '00:00').before, null);
  assert.equal(around(meals, '23:59').afterStart, null);
  assert.throws(() => around(meals, '24:00'), /HH:mm/);
});

test('no invented times or revival of completed, cancelled, skipped, corrected or eaten food', () => {
  const entry = { id: 'entry', itemId: 'oats', unit: 'g', quantity: 100 };
  const meals = [
    meal('no-time', null, { plannedTimeText: '15:30' }), meal('invalid', '16:60'),
    meal('cancelled', '15:10', { state: 'cancelled' }), meal('skip', '16:10', { state: 'skipped' }),
    meal('done', '15:20', { state: 'completed', plannedItems: [line('ui-transfer-item')] }),
    meal('eaten', '15:30', { actualEntries: [entry] }),
    meal('zero', '16:15', { actualEntries: [{ ...entry, quantity: 0 }] }),
    meal('final', '16:20', { actualEntries: [{ ...entry, quantity: 25 }], reportHistory: [{ mode: 'correct', entryIds: ['entry'] }] }),
    meal('same', '16:00'),
  ];
  assert.deepEqual(around(meals), { trainingTime: '16:00', before: null, afterStart: null });
});

test('remaining nutrients require a complete value independently and retain known zero', () => {
  const meals = [
    meal('a', '15:30', { plannedItems: [line('one', 50), line('two', 25, { protein: null })] }),
    meal('b', '17:00', { plannedItems: [line('three', 100, { protein: 0, carbs: null })] }),
  ];
  const result = around(meals);
  assert.equal(result.before.carbsG, 22.5);
  assert.equal(result.before.proteinG, null);
  assert.equal(result.afterStart.proteinG, 0);
  assert.equal(result.afterStart.carbsG, null);
  const uncertain = around([meal('partial', '15:30', { actualEntries: [{ itemId: 'oats', unit: 'g', quantity: null }] })]);
  assert.equal(uncertain.before.carbsG, null);
  assert.equal(uncertain.before.proteinG, null);
});

test('draft, saved and patch previews use only outstanding amounts and never write', () => {
  const menu = plan([meal('main', '17:30', { slot: 'dinner', plannedItems: [
    { id: 'first', itemId: 'oats', quantity: 40 }, { id: 'second', itemId: 'oats', quantity: 60 },
  ] })]);
  const state = pantry(), initial = structuredClone(state);
  const proposed = previewMenu(state, { expectedRevision: 0, plan: menu, trainingTime: '16:00' });
  assert.equal(proposed.trainingMeals.afterStart.carbsG, 30);
  assert.deepEqual(state, initial);
  const saved = applyMutation(state, { action: 'save_meal_plan_draft', operationId: 'draft', expectedRevision: 0, plan: menu }, now);
  const partial = applyMutation(saved, {
    action: 'record_meal_intake', operationId: 'partial', expectedRevision: 1, planId: 'day', mealId: 'main',
    mode: 'append', sourceText: 'Ate some oats.', entries: [{ id: 'actual', itemId: 'oats', unit: 'g', quantity: 75, sourceText: 'Ate 75 g.' }],
  }, now);
  const original = structuredClone(partial);
  const result = previewMenu(partial, { expectedRevision: 2, planId: 'day', trainingTime: '16:00' });
  assert.deepEqual(result.trainingMeals.afterStart, { id: 'main', slot: 'dinner', time: '17:30', carbsG: 7.5, proteinG: 2.5 });
  assert.equal(result.totals.find(row => row.key === 'carbs').value, 30);
  assert.equal(result.inventoryEffect, 'none');
  assert.equal(result.saved, false);
  assert.deepEqual(partial, original);
  const patch = { planId: 'day', mealPatches: [{ id: 'main', plannedTime: '14:00' }] };
  const patched = previewMenu(saved, { expectedRevision: 1, patch, trainingTime: '16:00' });
  assert.equal(patched.trainingMeals.afterStart, null);
  assert.equal(patched.trainingMeals.before.time, '14:00');
  assert.equal(saved.plans[0].meals[0].plannedTime, '17:30');
});
