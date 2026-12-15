import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { pendingFoodReviews, previewFoodBalanceReconciliation } from '../lib/food-balance-reconciliation.mjs';

const AT = '2026-10-27T12:00:00.000Z', DAY = '2026-10-26';
let seq = 0;
const copy = value => structuredClone(value);
const mutate = (state, action, fields, operationId = `reconciliation-test-${++seq}`) => applyMutation(state, { action, ...fields, operationId, expectedRevision: state.revision }, AT);
const balance = (state, id = 'food') => state.items.find(item => item.id === id);
const current = state => state.plans[0];
const report = (state, quantity) => mutate(state, 'record_meal_intake', { planId: 'day', mealId: 'dinner', mode: 'correct', entries: [{ id: 'actual-food', itemId: 'food', quantity, unit: 'g', sourceText: `用户更正实际吃了${quantity}g。` }], sourceText: "Explicit correction of the original actual quantity." });

function fixture(name = "Broccoli", actualQuantity = 200) {
  let state = { schemaVersion: 1, revision: 0, updatedAt: AT, preferences: ["Keep existing preference"], items: [validateItem({ id: 'food', name, category: 'vegetable', quantity: null, unit: 'g', nutrition: { basisAmount: 100, basisUnit: 'g', kcal: 30, protein: 3, carbs: 5, fat: 0, source: 'label' } }, AT), validateItem({ id: 'other', name: "Other food", category: 'vegetable', quantity: 500, unit: 'g' }, AT)], plans: [], events: [], operationIds: [], dietHistory: [{ id: 'history', sourceText: "Historical source text that cannot be overwritten" }] };
  state = mutate(state, 'save_meal_plan_draft', { plan: { id: 'day', date: DAY, title: "Existing menu", meals: [{ id: 'dinner', slot: 'dinner', title: "Dinner", plannedItems: [{ id: 'line-food', itemId: 'food', quantity: actualQuantity, unit: 'g' }] }], supplementDoses: [] } });
  state = mutate(state, 'record_meal_intake', { planId: 'day', mealId: 'dinner', mode: 'complete', entries: [{ id: 'actual-food', itemId: 'food', quantity: actualQuantity, unit: 'g', sourceText: "The user explicitly reported eating." }], sourceText: "Dinner completed." });
  return state;
}
const reconcile = (state, quantity, extra = {}) => mutate(state, 'reconcile_food_inventory', { itemId: 'food', quantity, confirmed: true, sourceText: "The user explicitly counted the current remaining stock, including this prior intake.", planIds: previewFoodBalanceReconciliation(state, 'food', AT).planIds, ...extra });

function unresolved(quantity = 420) {
  const state = fixture(), plan = current(state);
  plan.items = []; plan.accountedDebits = [];
  plan.inventoryAccounting = 'pending_reconciliation';
  plan.accountingIssues = [{ code: 'BALANCE_COVERAGE_REQUIRES_REVIEW', itemId: 'food', message: 'Counted later' }];
  balance(state).quantity = quantity;
  if (quantity === 0) balance(state).status = 'depleted';
  return state;
}
const review = (state, extra = {}) => ({ action: 'acknowledge_food_history', expectedRevision: state.revision, operationId: 'review-' + state.revision,
  itemId: 'food', planIds: ['day'], unit: balance(state).unit, bookQuantity: balance(state).quantity,
  confirmed: true, sourceText: 'The physical count already includes this intake.', ...extra });

test('reviewed past intake never re-debits after restock, and a different food still settles', () => {
  const base = unresolved(), old = copy(base), request = review(base);
  let state = applyMutation(base, request, AT);
  assert.deepEqual(base, old); assert.deepEqual(state.items, base.items);
  assert.equal(current(state).inventoryAccounting, 'settled');
  assert.deepEqual(current(state).meals, current(base).meals);
  assert.deepEqual(current(state).accountedDebits, []);
  assert.deepEqual(pendingFoodReviews(state, AT), []);
  assert.equal(previewFoodBalanceReconciliation(state, 'food', AT).reviews[0].inventoryEffect, 'none');
  assert.equal(state.inventoryReconciliationHistory[0].planCreditBeforeAfter[0].before.accountingIssues.length, 1);
  state = mutate(state, 'restock', { itemId: 'food', quantity: 900 });
  state.operationIds = [];
  assert.equal(applyMutation(state, request, AT), state);
  assert.throws(() => applyMutation(state, { ...request, sourceText: 'Different' }, AT), e => e.code === 'OPERATION_ID_CONFLICT');
  state = mutate(state, 'record_meal_intake', { planId:'day', mealId:'dinner', mode:'append', sourceText:'Also had a side.',
    entries:[{id:'other-side',itemId:'other',quantity:25,unit:'g',sourceText:'Confirmed'}] });
  assert.equal(balance(state).quantity, 900); assert.equal(balance(state,'other').quantity, 475);
  assert.equal(current(state).inventoryAccounting, 'settled');
  assert.deepEqual(current(state).accountedDebits.map(line => line.itemId), ['other']);
});

test('review does not invent missing credits or change an unknown balance, and revised evidence reopens only that item', () => {
  const state = unresolved(null);
  const plan = current(state), credit = {itemId:'food',name:'Broccoli',quantity:100,unit:'g',unknownBalance:true,baselineToken:'existing'};
  plan.items = [credit]; plan.accountedDebits = [copy(credit)];
  plan.accountingIssues.push({ itemId:'other',code:'ATOMIC_ACCOUNTING_PENDING', message:'Check separately' });
  const reviewed = applyMutation(state, review(state), AT);
  assert.equal(balance(reviewed).quantity,null);
  assert.deepEqual(current(reviewed).accountedDebits,[credit]);
  assert.deepEqual(current(reviewed).accountingIssues,[plan.accountingIssues[1]]);
  const stocked = mutate(reviewed,'restock',{itemId:'food',quantity:600});
  for (const amount of [0, 150, 275]) {
    const changed = report(stocked,amount);
    assert.equal(balance(changed).quantity,600);
    assert.deepEqual(current(changed).accountedDebits,[credit]);
    assert.equal(current(changed).accountingIssues[0].code,'BALANCE_COVERAGE_REQUIRES_REVIEW');
    assert.equal(pendingFoodReviews(changed, AT)[0].days[0].quantity,amount);
  }
  const calibrated = reconcile(reviewed, 600);
  assert.equal(balance(report(calibrated, 225)).quantity,575);
});

test('a finished package may be closed without converting grams to packages, unlike a partly full one', () => {
  const state = unresolved(0);
  balance(state).unit = '袋';
  current(state).accountingIssues[0].code = 'UNIT_CONFLICT';
  assert.equal(previewFoodBalanceReconciliation(state,'food',AT).canReconcile,false);
  const row = pendingFoodReviews(state,AT)[0];
  assert.equal(row.canConfirm,true); assert.equal(row.days[0].unit,'g');
  const reviewed = applyMutation(state,review(state),AT);
  const stocked = mutate(reviewed,'restock',{itemId:'food',quantity:2});
  assert.equal(balance(report(stocked,200)).quantity,2);
  assert.equal(current(report(stocked,200)).inventoryAccounting,'settled');
  balance(state).quantity = 1.5; balance(state).status='available';
  assert.equal(pendingFoodReviews(state,AT)[0].canConfirm,false);
  assert.throws(()=>applyMutation(state,review(state),AT),e=>e.status===409);
});

test('history acknowledgement rejects incomplete, stale, uncertain, assumed or unconfirmed requests', () => {
  const state = unresolved();
  for (const change of [{planIds:[]},{planIds:['day','day']},{bookQuantity:10},{unit:'ml'},{quantity:10},{sourceText:' '},{confirmed:false},{expectedRevision:0}]) {
    assert.throws(()=>applyMutation(state,review(state,change),AT));
  }
  for (const alter of [plan=>{plan.foodAccounting='reserved';},plan=>{plan.date=AT.slice(0,10);},
    plan=>{plan.meals[0].actualEntries[0].quantity=null;},plan=>{plan.meals[0].actualEntries=[];},
    plan=>{plan.meals[0].state='partial';plan.dailySettlement={source:'automatic_menu',date:DAY,plannedMeals:[{mealId:'dinner',plannedItems:[{...plan.meals[0].plannedItems[0],quantity:500}]}]};}]) {
    const changed = copy(state); alter(current(changed));
    assert.equal(pendingFoodReviews(changed,AT)[0].canConfirm,false);
    assert.throws(()=>applyMutation(changed,review(changed),AT));
  }
});

test('Kensington unknown-balance60g credit is acknowledged at620g without a second subtraction and later corrections settle only their delta', () => {
  const before = fixture('Kensington Sourdough', 60), old = copy(before), oldActual = copy(current(before).meals);
  assert.equal(current(before).accountedDebits[0].unknownBalance, true);
  const preview = previewFoodBalanceReconciliation(before, 'food', AT);
  assert.deepEqual(preview.planIds, ['day']); assert.equal(preview.recordedQuantity, 60); assert.equal(preview.canReconcile, true);
  let state = reconcile(before, 620);
  assert.equal(balance(state).quantity, 620, 'do not subtract the historical60g again');
  assert.equal(current(state).accountedDebits[0].quantity, 60);
  assert.equal(current(state).accountedDebits[0].unknownBalance, false);
  assert.equal(current(state).accountedDebits[0].baselineToken, balance(state).quantityBaselineToken);
  assert.deepEqual(current(state).meals, oldActual);
  assert.deepEqual(state.inventoryReconciliationHistory[0].itemBefore, balance(before));
  assert.deepEqual(state.inventoryReconciliationHistory[0].itemAfter, balance(state));
  assert.deepEqual(state.inventoryReconciliationHistory[0].planCreditBeforeAfter[0].before.accountedDebits, current(before).accountedDebits);
  state = report(state, 80); assert.equal(balance(state).quantity, 600);
  state = report(state, 50); assert.equal(balance(state).quantity, 630);
  assert.deepEqual(before, old);
});

test('broccoli200g saved but uncredited actual can be acknowledged at300g once, preserving original facts and enabling delta refunds', () => {
  const before = fixture('PC Broccoli Florets500g', 200);
  current(before).accountedDebits = []; current(before).items = [];
  current(before).inventoryAccounting = 'pending_reconciliation'; current(before).accountingIssues = [{ itemId: 'food', code: 'ATOMIC_ACCOUNTING_PENDING', message: "Another food in this operation is pending; 200 g has not been debited." }];
  balance(before).status = 'pending';
  const actual = copy(current(before).meals), other = copy(balance(before, 'other'));
  let state = reconcile(before, 300, { sourceText: "Original bag was 500 g; 200 g eaten and no other use, leaving 300 g. The current balance already includes that 200 g." });
  assert.equal(balance(state).quantity, 300); assert.equal(balance(state).status, 'available');
  assert.equal(current(state).inventoryAccounting, 'settled'); assert.deepEqual(current(state).accountingIssues, []);
  assert.equal(current(state).accountedDebits[0].quantity, 200); assert.equal(current(state).items[0].quantity, 200);
  assert.deepEqual(current(state).meals, actual); assert.deepEqual(balance(state, 'other'), other);
  assert.equal(state.inventoryReconciliationHistory[0].sourceText, "Original bag was 500 g; 200 g eaten and no other use, leaving 300 g. The current balance already includes that 200 g.");
  state = report(state, 180); assert.equal(balance(state).quantity, 320);
  state = report(state, 180); assert.equal(balance(state).quantity, 320, 'same desired actual does not refund twice');
});

test('other item debits, unknown problems, actuals and historical records remain unchanged', () => {
  const before = fixture();
  const otherLine = { itemId: 'other', name: 'other', quantity: 20, unit: 'g', unknownBalance: false, baselineToken: 'old-token' };
  current(before).accountedDebits.push(copy(otherLine)); current(before).items.push(copy(otherLine));
  current(before).inventoryAccounting = 'pending_reconciliation'; current(before).accountingIssues = [{ itemId: 'food', code: 'ATOMIC_ACCOUNTING_PENDING', message: "Target issue" }, { itemId: 'other', code: 'BASELINE_REQUIRES_REVIEW', message: "Other issues must not be unlocked as a side effect" }];
  balance(before, 'other').status = 'pending';
  const old = copy(before), state = reconcile(before, 300);
  assert.deepEqual(balance(state, 'other'), balance(before, 'other'));
  assert.deepEqual(current(state).accountedDebits.find(line => line.itemId === 'other'), otherLine);
  assert.deepEqual(current(state).items.find(line => line.itemId === 'other'), otherLine);
  assert.deepEqual(current(state).accountingIssues, [old.plans[0].accountingIssues[1]]);
  assert.equal(current(state).inventoryAccounting, 'pending_reconciliation');
  for (const key of ['meals', 'supplementDoses', 'status', 'foodAccounting']) assert.deepEqual(current(state)[key], current(before)[key]);
  assert.deepEqual(state.dietHistory, before.dietHistory); assert.deepEqual(state.preferences, before.preferences);
  assert.deepEqual(before, old);
});

test('every related day and credit must be covered and unknown or incompatible facts fail atomically', () => {
  const base = fixture();
  const second = copy(current(base)); second.id = 'earlier'; second.date = '2026-10-25'; second.meals[0].actualEntries[0].id = 'earlier-actual'; base.plans.push(second);
  const preview = previewFoodBalanceReconciliation(base, 'food', AT);
  assert.deepEqual(preview.planIds, ['day', 'earlier']); assert.equal(preview.recordedQuantity, 400);
  const old = copy(base);
  assert.throws(() => reconcile(base, 100, { planIds: ['day'] }), error => error.status === 409 && error.code === 'RECONCILIATION_PLAN_COVERAGE_CONFLICT');
  for (const alter of [
    state => { current(state).meals[0].actualEntries[0].quantity = null; },
    state => { current(state).meals[0].actualEntries[0].unit = '袋'; },
    state => { current(state).accountedDebits[0].unit = '袋'; },
    state => { current(state).date = '2026-10-28'; },
    state => { delete current(state).foodAccounting; current(state).meals[0].state = 'reserved'; },
    state => { current(state).meals[0].actualEntries[0].id = undefined; },
    state => { state.plans[1].meals[0].actualEntries[0].id = 'actual-food'; },
  ]) {
    const invalid = copy(base); alter(invalid); const before = copy(invalid);
    const result = previewFoodBalanceReconciliation(invalid, 'food', AT); assert.equal(result.canReconcile, false); assert(result.errors.length);
    assert.throws(() => reconcile(invalid, 100), error => error.status === 409);
    assert.deepEqual(invalid, before);
  }
  const reconciled = reconcile(base, 100);
  assert(reconciled.plans.every(plan => plan.accountedDebits[0].baselineToken === balance(reconciled).quantityBaselineToken));
  assert.deepEqual(base, old);
});

test('confirmation, source, explicit numbers and allowed fields are required; zero balance remains genuine zero', () => {
  const before = fixture(), old = copy(before);
  for (const change of [{ confirmed: false }, { sourceText: '' }, { sourceText: '字'.repeat(1001) }, { quantity: null }, { quantity: -1 }, { quantity: NaN }, { quantity: '300' }, { unit: '袋' }, { planIds: ['day', 'day'] }]) assert.throws(() => reconcile(before, 300, change));
  assert.deepEqual(before, old);
  const zero = reconcile(before, 0); assert.equal(balance(zero).quantity, 0); assert.equal(balance(zero).status, 'depleted');
  assert.equal(current(zero).accountedDebits[0].quantity, 200);
});

test('durable original-payload retries survive short ledger eviction without restoring old balances or duplicating history', () => {
  let state = fixture();
  const payload = { action: 'reconcile_food_inventory', itemId: 'food', quantity: 300, confirmed: true, sourceText: "The user explicitly confirmed 300 g remaining, including the original 200 g intake.", planIds: ['day'], operationId: 'reconcile-once', expectedRevision: state.revision };
  state = applyMutation(state, payload, AT);
  const firstHistory = copy(state.inventoryReconciliationHistory);
  for (let i = 0; i < 1001; i++) state = mutate(state, 'set_quantity', { id: 'food', quantity: 310 + i % 2 });
  assert.equal(state.operationIds.some(op => op.id === payload.operationId), false);
  const old = copy(state);
  assert.strictEqual(applyMutation(state, payload, AT), state);
  assert.strictEqual(applyMutation(state, { ...payload, expectedRevision: state.revision }, AT), state);
  assert.throws(() => applyMutation(state, { ...payload, quantity: 301, expectedRevision: state.revision }, AT), error => error.status === 409 && error.code === 'OPERATION_ID_CONFLICT');
  assert.throws(() => applyMutation(state, { ...payload, operationId: 'stale-new-operation' }, AT), error => error.status === 409 && error.code === 'REVISION_CONFLICT');
  assert.deepEqual(state.inventoryReconciliationHistory, firstHistory); assert.deepEqual(state, old);
});

test('reconciliation history is retained across later calibration and invalid history is never silently repaired', () => {
  const first = reconcile(fixture(), 300), firstAudit = copy(first.inventoryReconciliationHistory[0]);
  const second = reconcile(first, 290);
  assert.deepEqual(second.inventoryReconciliationHistory[0], firstAudit);
  assert.equal(second.inventoryReconciliationHistory.length, 2);
  for (const alter of [state => { state.inventoryReconciliationHistory = {}; }, state => { state.inventoryReconciliationHistory[0].sourceText = ''; }, state => { state.inventoryReconciliationHistory[0].itemAfter.unit = '袋'; }, state => { state.inventoryReconciliationHistory.push(copy(state.inventoryReconciliationHistory[0])); }]) {
    const invalid = copy(second); alter(invalid); const before = copy(invalid);
    assert.throws(() => mutate(invalid, 'set_quantity', { id: 'other', quantity: 400 }), error => error.status === 503 && error.code === 'INVALID_INVENTORY_RECONCILIATION_HISTORY');
    assert.deepEqual(invalid, before);
  }
});

test('automatic menu assumptions cannot be silently erased as if their unreported portions were zero actual', () => {
  const state = fixture();
  current(state).meals[0].state = 'in_progress'; current(state).dailySettlement = { source: 'automatic_menu', date: DAY, plannedMeals: [{ mealId: 'dinner', plannedItems: [{ id: 'line-food', itemId: 'food', quantity: 300, unit: 'g' }] }] };
  const before = copy(state), preview = previewFoodBalanceReconciliation(state, 'food', AT);
  assert.equal(preview.canReconcile, false); assert(preview.errors.some(error => error.code === 'AUTOMATIC_BASIS_REQUIRES_REVIEW'));
  assert.throws(() => reconcile(state, 300), error => error.code === 'AUTOMATIC_BASIS_REQUIRES_REVIEW');
  assert.deepEqual(state, before);
});
