import test from 'node:test';
import assert from 'node:assert/strict';
import { intakeDraftVersion, intakePlanFingerprint } from '../lib/intake-draft.mjs';
import { ID, fixture, meal, mutate, plan } from './fixtures/food-layout.mjs';

const mealId = 'breakfast', lineId = 'square-oats';
const patch = (state, ...itemPatches) => mutate(state, 'patch_meal_plan', {
  planId: ID, mode: 'draft', mealPatches: [{ id: mealId, itemPatches }],
});
const stock = (state, id) => state.items.find(item => item.id === id).quantity;
const facts = state => meal(state, mealId).actualEntries;
const draft = (state, quantity, id = lineId, unit = 'g') => ({
  planId: ID, expectedDraftVersion: null, draft: {
    id: 'demo-entry-' + state.revision, baseFingerprint: intakePlanFingerprint(plan(state), state.items),
    consumed: [{ mealId, lineId: id, quantity, unit }], transfers: [], completedMealIds: [],
  },
});
const record = (state, ...args) => mutate(state, 'apply_checklist_intake', draft(state, ...args));
const conflict = { code: 'INTAKE_LINE_IDENTITY_CONFLICT', status: 409 };

test('replacing a line cannot overwrite earlier intake or refund its stock through either draft submission path', () => {
  const original = record(fixture(), 20);
  const replaced = patch(original, { id: lineId, itemId: 'demo-rice', quantity: 30 });
  assert.equal(stock(replaced, 'demo-oats'), 980);
  assert.equal(stock(replaced, 'demo-rice'), 1000);
  assert.deepEqual(facts(replaced), facts(original));
  const before = structuredClone(replaced);
  assert.throws(() => record(replaced, 30), conflict);
  assert.deepEqual(replaced, before);

  const pending = mutate(replaced, 'save_intake_draft', draft(replaced, 30));
  const saved = structuredClone(pending), entry = plan(pending).intakeDraft;
  assert.throws(() => mutate(pending, 'submit_intake_draft', {
    planId: ID, draftId: entry.id, baseFingerprint: entry.baseFingerprint,
    expectedDraftVersion: intakeDraftVersion(entry),
  }), conflict);
  assert.deepEqual(pending, saved);
  assert.deepEqual(plan(pending).accountedDebits, plan(original).accountedDebits);
});

test('a separate replacement line preserves the original intake and charges only the new portion', () => {
  const original = record(fixture(), 20);
  const changed = patch(original, { id: lineId, quantity: 20 }, { id: 'new-rice', itemId: 'demo-rice', quantity: 30 });
  const saved = record(changed, 30, 'new-rice');
  assert.deepEqual(facts(saved)[0], facts(original)[0]);
  assert.equal(facts(saved).length, 2);
  assert.equal(stock(saved, 'demo-oats'), 980);
  assert.equal(stock(saved, 'demo-rice'), 970);
  const adjusted = record(saved, 35, 'new-rice');
  assert.deepEqual(facts(adjusted)[0], facts(original)[0]);
  assert.equal(facts(adjusted).length, 2);
  assert.equal(stock(adjusted, 'demo-rice'), 965);
});

test('untracked names and units must still match before correcting a managed portion', () => {
  const external = (name, unit = 'g') => ({ id: lineId, itemId: null, name, unit, quantity: 40 });
  const original = record(patch(fixture(), external('Dried peas')), 20);
  const replaced = patch(original, external('Brown sugar'));
  assert.throws(() => record(replaced, 30), conflict);
  const changedUnit = patch(original, external('Dried peas', 'ml'));
  assert.throws(() => record(changedUnit, 30, lineId, 'ml'), { code: 'INTAKE_ACTUAL_REQUIRES_REVIEW' });
  assert.deepEqual(facts(replaced), facts(original));
  assert.deepEqual(facts(changedUnit), facts(original));
  const sameFood = record(patch(original, external('DRIED   PEAS')), 30);
  assert.equal(facts(sameFood).length, 1);
  assert.equal(facts(sameFood)[0].quantity, 30);
  assert.equal(facts(sameFood)[0].id, facts(original)[0].id);
  assert.deepEqual(sameFood.items, original.items);
});
