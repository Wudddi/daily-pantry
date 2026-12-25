import test from 'node:test';
import assert from 'node:assert/strict';
import { intakePlanFingerprint } from '../lib/intake-draft.mjs';
import { isPersonalFoodChecked } from '../lib/personal-food-checklist.mjs';
import { overviewEdits } from '../lib/overview-edit.mjs';
import { validateItem } from '../lib/inventory.mjs';
import { AT, DAY, ID, fixture, meal, mutate, plan, recipeMoves } from './fixtures/food-layout.mjs';

const mealId = 'breakfast', groupId = 'demo-oat-square', lineId = 'square-oats';
const food = { mealId, lineId }, recipe = { mealId, groupId };
const swap = { edit:'replace', itemId:'demo-rice', quantity:30, unit:'g' };
const edit = (state, target, fields) => mutate(state, 'edit_menu_portion', { planId:ID, ...target, ...fields });
const breakfast = state => meal(state, mealId);
const line = (state, id = lineId) => breakfast(state).plannedItems.find(row => row.id === id);
const stock = (state, id = 'demo-oats') => state.items.find(item => item.id === id).quantity;
const checked = (state, id) => isPersonalFoodChecked(plan(state), mealId, id);
const report = (state, quantity, id = lineId) => mutate(state, 'apply_checklist_intake', {
  planId:ID, expectedDraftVersion:null, draft:{
    id:'sample-' + state.revision, baseFingerprint:intakePlanFingerprint(plan(state), state.items),
    consumed:[{mealId, lineId:id, quantity, unit:'g'}], transfers:[], completedMealIds:[],
  },
});
const settle = state => mutate(state, 'settle_daily_menu', {
  planId:ID, effectiveDate:DAY, policyStartDate:DAY, confirmed:true,
}, '2026-04-10T05:00:00.000Z');
function facts(state) {
  const p = plan(state);
  return structuredClone([state.items, state.dietHistory, p.meals.map(m => [m.state, m.actualEntries,
    m.reportHistory, m.actualTime, m.completionReportedAt, m.sourceText, m.actualRecipeGroups]),
    p.supplementDoses, p.accountedDebits, p.dailySettlement, p.accountingIssues, p.inventoryAccounting]);
}
function sample() {
  const state = fixture();
  state.dailyMenuSettlementPolicy.enabled = true;
  return state;
}

test('the entered amount covers the remainder and settlement credits prior intake once', () => {
  const state = report(sample(), 20);
  const before = facts(state);
  assert.equal(overviewEdits(plan(state))(food).amount, 20);
  const changed = edit(state, food, {edit:'amount', quantity:12.5, unit:'g'});
  assert.deepEqual(facts(changed), before);
  assert.equal(line(changed).quantity, 32.5);
  assert.equal(checked(changed, lineId), true);
  assert.equal(breakfast(changed).planRevisionHistory.at(-1).previous.plannedItems[0].quantity, 40);
  const saved = settle(changed);
  assert.equal(stock(saved), 967.5);
  assert.strictEqual(settle(saved), saved);
  const removed = edit(saved, recipe, {edit:'remove'});
  assert.deepEqual(facts(removed), facts(saved));
  assert.equal(stock(removed), 967.5);
  assert.strictEqual(settle(removed), removed);
});

test('replacing a checked, partially eaten ingredient keeps its exact intake and never scales it back up', () => {
  const state = report(sample(), 20);
  const before = facts(state);
  const changed = edit(state, food, swap);
  const [kept, replacement] = breakfast(changed).plannedItems;
  assert.equal(kept.id, lineId);
  assert.equal(kept.quantity, 20);
  assert.equal(overviewEdits(plan(changed))(food), undefined);
  assert.deepEqual(facts(changed), before);
  assert.equal(replacement.itemId, 'demo-rice');
  assert.equal(replacement.quantity, 30);
  assert.equal(checked(changed, replacement.id), false);
  assert.deepEqual(breakfast(changed).recipeGroups[0].lineIds, [replacement.id,'square-milk','square-egg']);
  const scaled = mutate(changed, 'scale_recipe_group', {planId:ID, ...recipe, targetPortion:1});
  assert.equal(line(scaled).quantity, 20);
  assert.equal(line(scaled, replacement.id).quantity, 60);
  assert.deepEqual(facts(scaled), before);
  const withReport = report(changed, 30, replacement.id);
  const ready = mutate(withReport, 'set_food_personal_check', {planId:ID, mealId, lineIds:[replacement.id], checked:true});
  const saved = settle(ready);
  assert.equal(stock(saved), 980);
  assert.equal(stock(saved, 'demo-rice'), 970);
  assert.strictEqual(settle(saved), saved);
});

test('removing a partially reported ingredient detaches it without removing its report', () => {
  const state = report(sample(), 20);
  const changed = edit(state, food, {edit:'remove'});
  assert.equal(line(changed).quantity, 20);
  assert.deepEqual(breakfast(changed).recipeGroups[0].lineIds, ['square-milk','square-egg']);
  assert.deepEqual(facts(changed), facts(state));
  assert.equal(stock(settle(changed)), 980);
});

test('whole recipe removal preserves standalone sides, earlier records and history, even on retry', () => {
  const state = mutate(report(sample(), 20), 'add_food_to_meal', {planId:ID, mealId, itemId:'demo-rice', quantity:27});
  const request = { edit:'remove', operationId:'one-recipe-removal', expectedRevision:state.revision };
  const changed = edit(state, recipe, request);
  assert.equal(breakfast(changed).recipeGroups?.length ?? 0, 0);
  assert.deepEqual(breakfast(changed).plannedItems.map(row => [row.itemId, row.quantity]), [['demo-oats',20],['demo-rice',27]]);
  assert.deepEqual(facts(changed), facts(state));
  assert.strictEqual(edit(changed, recipe, request), changed);
  const saved = settle(changed);
  for (const id of ['demo-oats','demo-egg','demo-milk','demo-rice']) assert.equal(stock(saved,id), stock(state,id));
});

test('a replacement follows its moved recipe, without inheriting a check or an intake ID', () => {
  const state = mutate(sample(), 'set_food_layout', {planId:ID, moves:recipeMoves('dinner')});
  const changed = edit(state, food, swap);
  const first = breakfast(changed).plannedItems[0];
  assert.equal(first.itemId, 'demo-rice');
  assert.notEqual(first.id, lineId);
  assert.equal(checked(changed, first.id), false);
  assert.equal(checked(changed, 'square-egg'), true);
  assert.equal(plan(changed).foodLayoutOverrides.find(move => move.sourceId === first.id).targetMealId, 'dinner');
  assert.equal(plan(changed).foodLayoutOverrides.some(move => move.sourceId === lineId), false);
  assert.deepEqual(facts(changed), facts(state));
  const empty = edit(changed, recipe, {edit:'remove'});
  assert.equal(breakfast(empty).plannedItems.length, 0);
  assert.equal(plan(empty).foodLayoutOverrides?.length ?? 0, 0);
  assert.deepEqual(meal(empty,'dinner'), meal(state,'dinner'));
  assert.deepEqual(facts(empty), facts(state));
});

test('an adopted plan converts replacements once and keeps its saved package weight for later edits', () => {
  const state = mutate(sample(), 'commit_meal_plan', {planId:ID, confirmed:true});
  state.items.push(validateItem({id:'test-bags',name:'Sample bags',unit:'袋',quantity:3,gramsPerUnit:250,category:'other'}, AT));
  const target = {mealId:'dinner', lineId:'rice-line'};
  const changed = edit(state, target, {...swap, itemId:'test-bags', quantity:75});
  assert.deepEqual(facts(changed), facts(state));
  assert.equal(plan(changed).status, 'reserved');
  const saved = meal(changed,'dinner').plannedItems[0];
  assert.equal(saved.quantity, 0.3);
  assert.equal(saved.unit, '袋');
  const next = {...target, lineId:saved.id};
  changed.items.find(item => item.id === 'test-bags').gramsPerUnit = 400;
  assert.equal(overviewEdits(plan(changed))(next).amount, 75);
  const adjusted = edit(changed, next, {edit:'amount', quantity:50, unit:'g'});
  assert.equal(meal(adjusted,'dinner').plannedItems[0].quantity, 0.2);
  assert.deepEqual(facts(adjusted), facts(changed));
  assert.equal(stock(settle(adjusted),'test-bags'), 3);
});

test('a Chat report survives recipe removal and check settlement unchanged', () => {
  const state = mutate(sample(), 'record_meal_intake', {planId:ID, mealId, mode:'append',
    entries:[{id:'sample-oats', itemId:'demo-oats', quantity:18, unit:'g', sourceText:'Reported 18 g oats'}]});
  const changed = edit(state, recipe, {edit:'remove'});
  assert.deepEqual(facts(changed), facts(state));
  assert.equal(stock(changed), 982);
  assert.equal(stock(settle(changed)), 982);
});

test('closed facts, pending drafts, stale writes and malformed menu edits cannot touch inventory', () => {
  const state = sample(), before = structuredClone(state);
  assert.throws(() => edit(fixture({pending:true}), food, swap), /pending intake draft/);
  assert.throws(() => edit(state, {mealId:'lunch',lineId:'sauce-line'}, swap), /cannot be edited/);
  assert.throws(() => edit(state, food, {...swap, expectedRevision:state.revision-1}));
  assert.throws(() => edit(state, food, {...swap, actualEntries:[]}));
  assert.throws(() => edit(state, food, {...swap, itemId:'demo-mineral'}));
  assert.throws(() => edit(state, food, {...swap, itemId:'demo-oats'}));
  assert.throws(() => edit(state, food, {...swap, unit:'ml'}));
  assert.throws(() => edit(state, food, {edit:'amount', quantity:0, unit:'g'}));
  assert.throws(() => edit(state, recipe, swap));
  assert.throws(() => edit(state, recipe, {edit:'remove',lineId}));
  assert.deepEqual(state, before);
});
