import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { dailyMenuPlannedFingerprint, settleCurrentDailyMenu, torontoLocalDate } from '../lib/daily-menu-settlement.mjs';
import { currentDaySettlementCandidate } from '../lib/daily-menu-runner.mjs';
import { intakePlanFingerprint } from '../lib/intake-draft.mjs';
import { checkAllMeals } from './fixtures/checked-menu.mjs';

const DAY='2026-10-26',AT=DAY+'T16:00:00.000Z',MIDNIGHT='2026-10-27T04:00:00.000Z';let seq=0;
const copy=value=>structuredClone(value);
const nutrition={basisAmount:100,basisUnit:'g',kcal:100,protein:10,carbs:10,fat:2,source:'label'};
const food=(id,unit='g',extra={})=>validateItem({id,name:id,category:id==='creatine'?'supplement':'prepared',quantity:1000,unit,nutrition:{...nutrition,basisUnit:unit==='袋'?'g':unit},...extra},AT);
const mutate=(state,action,fields={},at=AT)=>applyMutation(state,{action,operationId:'midnight-test-'+(++seq),expectedRevision:state.revision,...fields},at);
const plan=state=>state.plans[0],stock=(state,id)=>state.items.find(item=>item.id===id).quantity;
const fixture = (extra = {}) => checkAllMeals(unmarkedMenu(extra));
function unmarkedMenu(extra={}) {
  return mutate({schemaVersion:1,revision:0,updatedAt:AT,preferences:[],events:[],operationIds:[],plans:[],
    dailyMenuSettlementPolicy:{version:1,enabled:true,timeZone:'America/Toronto',startsOn:DAY,updatedAt:AT,sourceText:"Use checked food lines and actual reports at settlement"},
    items:[food('rice'),food('milk','ml'),food('beef','袋',{quantity:10,gramsPerUnit:132}),food('creatine')],...extra},'save_meal_plan_draft',
    {plan:{id:'daily-food-'+DAY,date:DAY,title:"Day-end menu",meals:[
      {id:'breakfast',slot:'breakfast',title:"Breakfast",plannedItems:[{id:'milk-am',itemId:'milk',quantity:150,unit:'ml'}]},
      {id:'lunch',slot:'lunch',title:"Lunch",plannedItems:[{id:'rice-l',itemId:'rice',quantity:100,unit:'g'}]},
      {id:'dinner',slot:'dinner',title:"Dinner",plannedItems:[{id:'rice-d',itemId:'rice',quantity:100,unit:'g'},{id:'beef-d',itemId:'beef',quantity:1,unit:'袋'}]},
    ],supplementDoses:[{id:'creatine-am',itemId:'creatine',plannedQuantity:5,timingSlot:'breakfast'}]}});
}
const settle=(state,fields={},at=MIDNIGHT)=>mutate(state,'settle_daily_menu',{planId:plan(state).id,effectiveDate:plan(state).date,policyStartDate:state.dailyMenuSettlementPolicy.startsOn,confirmed:true,...fields},at);
const report=(state,mealId,entries,mode='append')=>mutate(state,'record_meal_intake',{planId:plan(state).id,mealId,mode,entries,sourceText:"The user explicitly reported actual intake"},MIDNIGHT);
const EVENING = DAY + 'T23:00:00.000Z';
const currentInput = (state, fields = {}) => ({
  action: 'settle_current_daily_menu', planId: plan(state).id, effectiveDate: DAY,
  policyStartDate: state.dailyMenuSettlementPolicy.startsOn, confirmed: true, ...fields,
});

test('current-day eligibility opens at 19:00 Toronto in both daylight and standard time', () => {
  const day = fixture();
  assert.equal(currentDaySettlementCandidate(day, DAY, DAY + 'T22:59:59.000Z').reason, 'before_cutoff');
  assert.equal(currentDaySettlementCandidate(day, DAY, EVENING).ready, true);
  assert.equal(currentDaySettlementCandidate(day, DAY, '2026-10-27T03:59:59.000Z').ready, true);
  assert.equal(currentDaySettlementCandidate(day, DAY, MIDNIGHT).reason, 'different_local_date');
  assert.equal(currentDaySettlementCandidate(day, '2026-10-25', EVENING).reason, 'different_local_date');
  assert.equal(currentDaySettlementCandidate(day, '2026-10-27', EVENING).reason, 'different_local_date');

  const winterDay = '2026-11-15';
  const winter = { ...day, plans: [{ ...plan(day), date: winterDay }] };
  assert.equal(currentDaySettlementCandidate(winter, winterDay, '2026-11-15T23:59:59.000Z').reason, 'before_cutoff');
  assert.equal(currentDaySettlementCandidate(winter, winterDay, '2026-11-16T00:00:00.000Z').ready, true);
  assert.equal(currentDaySettlementCandidate(winter, winterDay, '2026-11-16T05:00:00.000Z').reason, 'different_local_date');
});

test('current-day writer rechecks the policy, exact date, canonical plan and unresolved intake', () => {
  const day = fixture();
  const input = currentInput(day);
  const original = copy(day);
  assert.throws(() => settleCurrentDailyMenu(day, input, DAY + 'T22:59:59.000Z'), { code: 'DAILY_MENU_BEFORE_CUTOFF' });
  assert.throws(() => settleCurrentDailyMenu(day, input, MIDNIGHT), { code: 'DAILY_MENU_DATE_CONFLICT' });
  assert.throws(() => settleCurrentDailyMenu(day, { ...input, planId: 'replacement' }, EVENING), { code: 'DAILY_MENU_PLAN_CONFLICT' });
  assert.throws(() => settleCurrentDailyMenu(day, { ...input, policyStartDate: '2026-10-25' }, EVENING), { code: 'DAILY_MENU_POLICY_CONFLICT' });
  const disabled = { ...day, dailyMenuSettlementPolicy: { ...day.dailyMenuSettlementPolicy, enabled: false } };
  assert.throws(() => settleCurrentDailyMenu(disabled, input, EVENING), { code: 'DAILY_MENU_POLICY_REQUIRED' });
  const startsTomorrow = { ...day, dailyMenuSettlementPolicy: { ...day.dailyMenuSettlementPolicy, startsOn: '2026-10-27' } };
  assert.equal(currentDaySettlementCandidate(startsTomorrow, DAY, EVENING).reason, 'before_policy');
  assert.equal(currentDaySettlementCandidate({ ...day, plans: [] }, DAY, EVENING).reason, 'no_plan');
  const ambiguous = { ...day, plans: [...day.plans, { ...plan(day), id: 'duplicate-today' }] };
  assert.throws(() => settleCurrentDailyMenu(ambiguous, input, EVENING), { code: 'DAILY_MENU_AMBIGUOUS' });
  const closed = { ...day, plans: [{ ...plan(day), status: 'closed_with_actuals' }] };
  assert.equal(currentDaySettlementCandidate(closed, DAY, EVENING).reason, 'closed_plan');
  const supplementsOnly = { ...day, plans: [{ ...plan(day), meals: [], supplementOnly: true }] };
  assert.equal(currentDaySettlementCandidate(supplementsOnly, DAY, EVENING).reason, 'no_food_menu');
  const pending = { ...day, plans: [{ ...plan(day), intakeDraft: { id: 'draft-needs-review' } }] };
  assert.equal(currentDaySettlementCandidate(pending, DAY, EVENING).reason, 'pending_intake_draft');
  assert.throws(() => settleCurrentDailyMenu(pending, input, EVENING), { code: 'INTAKE_DRAFT_PENDING' });
  assert.deepEqual(day, original);
});

test('current-day settlement uses the latest menu, preserves prior credits and supports later actual corrections', () => {
  let day = fixture();
  const historical = { ...copy(plan(day)), id: 'historical-menu', date: '2026-10-25' };
  day.plans.push(historical);
  day = mutate(day, 'patch_meal_plan', {
    planId: plan(day).id, mode: 'draft',
    mealPatches: [{ id: 'breakfast', itemPatches: [{ id: 'milk-am', quantity: 160 }] }],
  });
  day = mutate(day, 'record_meal_intake', {
    planId: plan(day).id, mealId: 'lunch', mode: 'complete',
    entries: [{ id: 'lunch-rice', itemId: 'rice', quantity: 60, unit: 'g', sourceText: 'Ate 60 g.' }],
  }, DAY + 'T22:00:00.000Z');
  assert.equal(stock(day, 'rice'), 940);
  const before = copy(plan(day));
  const input = currentInput(day, { operationId: 'current-evening', expectedRevision: day.revision });
  const settled = applyMutation(day, input, EVENING);
  assert.deepEqual(settled.plans[1], historical);
  assert.equal(stock(settled, 'rice'), 840);
  assert.equal(stock(settled, 'milk'), 840);
  assert.equal(stock(settled, 'beef'), 9);
  assert.equal(stock(settled, 'creatine'), 1000);
  assert.deepEqual(plan(settled).meals, before.meals);
  assert.deepEqual(plan(settled).supplementDoses, before.supplementDoses);
  assert.equal(plan(settled).dailySettlement.source, 'automatic_menu');
  assert.deepEqual(plan(settled).dailySettlement.assumedMealIds, ['breakfast', 'dinner']);
  assert.equal(currentDaySettlementCandidate(settled, DAY, EVENING).reason, 'already_processed');
  assert.strictEqual(applyMutation(settled, input, EVENING), settled);
  assert.strictEqual(mutate(settled, input.action, currentInput(settled), EVENING), settled);
  assert.strictEqual(settle(settled), settled);
  assert.throws(() => applyMutation(day, { ...input, expectedRevision: day.revision - 1 }, EVENING), { code: 'REVISION_CONFLICT' });

  const corrected = mutate(settled, 'record_meal_intake', {
    planId: plan(settled).id, mealId: 'dinner', mode: 'complete',
    entries: [
      { id: 'dinner-rice', itemId: 'rice', quantity: 80, unit: 'g', sourceText: 'Ate only 80 g.' },
      { id: 'dinner-beef', itemId: 'beef', quantity: 1, unit: '袋', sourceText: 'Ate one bag.' },
    ],
  }, '2026-10-27T01:05:00.000Z');
  assert.equal(stock(corrected, 'rice'), 860);
  assert.equal(stock(corrected, 'beef'), 9);
  assert.equal(plan(corrected).meals.find(meal => meal.id === 'dinner').actualTime, null);
  assert.deepEqual(plan(corrected).dailySettlement.assumedMealIds, ['breakfast']);
});

const mark = (state, mealId, lineId, checked = true) => mutate(state, 'set_food_personal_check', {
  planId: plan(state).id, mealId, lineIds: [lineId], checked,
});
for (const [when, run] of [
  ['current day', state => mutate(state, 'settle_current_daily_menu', currentInput(state), EVENING)],
  ['midnight', settle],
]) {
  test(when + ' freezes only checked lines and leaves actuals, supplements and checkmarks intact', () => {
    const unmarked = unmarkedMenu(), empty = run(unmarked);
    assert.deepEqual(empty.items, unmarked.items);
    assert.deepEqual(plan(empty).accountedDebits, []);
    assert.deepEqual(plan(empty).dailySettlement.assumedMealIds, []);
    assert.equal(plan(empty).dailySettlement.basis, 'checked_and_reported');
    assert.strictEqual(settle(empty), empty);

    let state = mark(unmarked, 'dinner', 'rice-d');
    state = mark(mark(state, 'lunch', 'rice-l'), 'lunch', 'rice-l', false);
    assert.deepEqual(state.items, unmarked.items, 'checking alone makes no debit');
    const before = copy(plan(state));
    state = run(state);
    const saved = plan(state), receipt = saved.dailySettlement;
    assert.equal(stock(state, 'rice'), 900);
    assert.equal(stock(state, 'milk'), 1000);
    assert.equal(stock(state, 'beef'), 10);
    assert.equal(stock(state, 'creatine'), 1000);
    assert.deepEqual(saved.meals, before.meals);
    assert.deepEqual(saved.supplementDoses, before.supplementDoses);
    assert.deepEqual(saved.personalFoodChecks, before.personalFoodChecks);
    assert.equal(saved.status, 'draft');
    assert.equal(receipt.basis, 'checked_and_reported');
    assert.equal(receipt.source, 'automatic_menu');
    assert.equal(receipt.accounting, 'settled');
    assert.deepEqual(receipt.assumedMealIds, ['dinner']);
    assert.deepEqual(receipt.plannedMeals.map(row => row.plannedItems.map(line => line.id)), [[], [], ['rice-d']]);
    assert(saved.meals.every(meal => !meal.actualEntries.length && !meal.actualTime && !meal.completionReportedAt));
    assert.strictEqual(run(state), state);
    assert.strictEqual(settle(state), state);
  });

  test(when + ' reconciles a checked portion with existing reports once, including final amounts and zero', () => {
    for (const [checked, quantity, mode, total] of [
      [false, 60, 'append', 60], [true, 60, 'append', 100], [true, 120, 'append', 120],
      [true, 60, 'complete', 60], [true, 50, 'correct', 50], [true, 0, 'append', 0],
    ]) {
      let state = unmarkedMenu();
      if (checked) state = mark(state, 'lunch', 'rice-l');
      const actual = (amount, kind) => mutate(state, 'record_meal_intake', {
        planId: plan(state).id, mealId: 'lunch', mode: kind,
        entries: [{ id: 'reported-rice', itemId: 'rice', quantity: amount, unit: 'g', sourceText: 'Ate ' + amount + ' g' }],
      });
      if (mode === 'correct') state = actual(60, 'append');
      state = actual(quantity, mode);
      assert.equal(stock(state, 'rice'), 1000 - quantity);
      const facts = copy(plan(state).meals);
      state = run(state);
      assert.equal(stock(state, 'rice'), 1000 - total, [checked, quantity, mode].join(' '));
      assert.deepEqual(plan(state).meals, facts);
      assert.strictEqual(settle(state), state);
    }
  });

  test(when + ' ignores stale, malformed and contradictory check rows without changing the evidence', () => {
    const original = mark(unmarkedMenu(), 'lunch', 'rice-l');
    const row = plan(original).personalFoodChecks.checks[0];
    for (const checks of [
      [{ ...row, lineId: 'removed-line' }], [{ ...row, mealId: 'dinner' }],
      [{ ...row, checked: 'true' }], [{ ...row, updatedAt: 'invalid' }], [row, { ...row, checked: false }],
    ]) {
      const before = copy(original);
      plan(before).personalFoodChecks.checks = copy(checks);
      const saved = run(before);
      assert.deepEqual(saved.items, original.items);
      assert.deepEqual(plan(saved).personalFoodChecks.checks, checks);
      assert.deepEqual(plan(saved).dailySettlement.assumedMealIds, []);
    }
  });

  test(when + ' rejects ambiguous dates and conflicting settlement history before any debit', () => {
    const duplicate = fixture(), conflict = fixture();
    duplicate.plans.push({ ...copy(plan(duplicate)), id: 'second-saved-menu' });
    plan(conflict).dailySettlement = { source: 'automatic_menu', date: '2026-10-25', basis: 'auto_planned' };
    for (const [state, code] of [[duplicate, 'DAILY_MENU_AMBIGUOUS'], [conflict, 'DAILY_MENU_SETTLEMENT_CONFLICT']]) {
      const before = copy(state);
      assert.throws(() => run(state), { code });
      assert.deepEqual(state, before);
    }
  });
}

test('a frozen legacy auto_planned receipt survives retries, new checks and a later correction', () => {
  let state = unmarkedMenu();
  const p = plan(state), amounts = { rice: 200, milk: 150, beef: 1 };
  p.accountedDebits = state.items.filter(item => item.id in amounts).map(item => ({
    itemId: item.id, name: item.name, unit: item.unit, quantity: amounts[item.id], unknownBalance: false,
    baselineToken: item.quantityBaselineToken ?? item.confirmedAt,
  }));
  p.items = copy(p.accountedDebits);
  for (const item of state.items) item.quantity -= amounts[item.id] ?? 0;
  p.inventoryAccounting = 'settled';
  p.dailySettlement = {
    version: 1, date: DAY, effectiveDate: DAY, source: 'automatic_menu', basis: 'auto_planned',
    policyStartDate: DAY, attemptedAt: MIDNIGHT, settledAt: MIDNIGHT, lastReconciledAt: MIDNIGHT,
    plannedFingerprint: dailyMenuPlannedFingerprint(p), accounting: 'settled',
    assumedMealIds: p.meals.map(meal => meal.id),
    plannedMeals: p.meals.map(meal => ({ mealId: meal.id,
      plannedItems: meal.plannedItems.map(({ id, itemId, unit, quantity }) => ({ id, itemId, unit, quantity })),
    })),
  };
  const receipt = copy(p.dailySettlement);
  assert.strictEqual(settle(state), state);
  state = mark(state, 'dinner', 'beef-d');
  assert.deepEqual(plan(state).dailySettlement, receipt);
  assert.strictEqual(settle(state), state);
  state = report(state, 'lunch', [{ id: 'late-rice', itemId: 'rice', unit: 'g', quantity: 80, sourceText: 'Only 80 g' }], 'complete');
  assert.equal(stock(state, 'rice'), 820);
  assert.equal(stock(state, 'milk'), 850);
  assert.equal(stock(state, 'beef'), 9);
  assert.equal(plan(state).dailySettlement.basis, 'auto_planned');
  assert.deepEqual(plan(state).dailySettlement.plannedMeals, receipt.plannedMeals);
  assert.strictEqual(settle(state), state);
});

test('a check added after evening settlement cannot reopen the receipt, but a real late snack still counts once', () => {
  const original = unmarkedMenu();
  let state = mutate(original, 'settle_current_daily_menu', currentInput(original), EVENING);
  const receipt = copy(plan(state).dailySettlement);
  state = mutate(state, 'set_food_personal_check', {
    planId: plan(state).id, mealId: 'dinner', wholeMeal: true, checked: true,
  }, '2026-10-27T01:00:00.000Z');
  assert.deepEqual(plan(state).dailySettlement, receipt);
  assert.deepEqual(state.items, original.items);
  state = mutate(state, 'record_meal_intake', {
    planId: plan(state).id, mealId: 'dinner', mode: 'append',
    entries: [{ id: 'snack', itemId: 'rice', unit: 'g', quantity: 25, sourceText: 'Late snack, 25 g' }],
  }, '2026-10-27T03:00:00.000Z');
  assert.equal(stock(state, 'rice'), 975);
  assert.equal(stock(state, 'beef'), 10);
  assert.deepEqual(plan(state).dailySettlement.plannedMeals, receipt.plannedMeals);
  assert.strictEqual(settle(state), state);
});

test('the latest saved amount of a checked food line is used at midnight',()=>{
  let state=fixture();
  state=mutate(state,'patch_meal_plan',{planId:plan(state).id,mode:'draft',mealPatches:[{id:'lunch',itemPatches:[{id:'rice-l',quantity:70}]}]});
  assert.equal(stock(state,'rice'),1000);
  state=settle(state);
  assert.equal(stock(state,'rice'),830);
  assert.equal(plan(state).dailySettlement.plannedMeals.find(meal=>meal.mealId==='lunch').plannedItems[0].quantity,70);
});

test('a moved checked line retains its source meal and prior debit, without billing other lines for the same food', () => {
  let state = unmarkedMenu();
  const planId = plan(state).id;
  state = mutate(state, 'patch_meal_plan', {
    planId, mode: 'draft', mealPatches: [{ id: 'lunch', itemPatches: [{ id: 'rice-extra', itemId: 'rice', quantity: 50 }] }],
  });
  state = mutate(state, 'set_food_layout', {
    planId, moves: [{ sourceMealId: 'lunch', sourceKind: 'planned', sourceId: 'rice-l', targetMealId: 'dinner' }],
  });
  state = mark(state, 'lunch', 'rice-l');
  state = report(state, 'lunch', [{ id: 'progress', itemId: 'rice', unit: 'g', quantity: 60, sourceText: 'Already ate 60 g' }]);
  assert.equal(stock(state, 'rice'), 940);
  const saved = settle(state);
  assert.equal(stock(saved, 'rice'), 900);
  assert.deepEqual(plan(saved).dailySettlement.assumedMealIds, ['lunch']);
  assert.deepEqual(plan(saved).dailySettlement.plannedMeals.flatMap(meal => meal.plannedItems.map(line => line.id)), ['rice-l']);
  assert.deepEqual(plan(saved).foodLayoutOverrides, plan(state).foodLayoutOverrides);
  assert.strictEqual(settle(saved), saved);
});

test('replacing a checked food clears its authorization even when the line ID and unit stay the same', () => {
  const original = unmarkedMenu();
  original.items.push(food('oats'));
  const before = mark(mark(original, 'lunch', 'rice-l'), 'dinner', 'rice-d');
  const replacement = { id: 'rice-l', itemId: 'oats', unit: 'g', quantity: 75 };
  const updated = {
    id: plan(before).id, date: DAY, title: 'New lunch',
    meals: plan(before).meals.map(({ id, title, slot, plannedItems }) => ({
      id, title, slot, plannedItems: id === 'lunch' ? [replacement] : plannedItems,
    })),
  };
  for (const edited of [
    mutate(before, 'patch_meal_plan', { planId: updated.id, mode: 'draft', mealPatches: [{ id: 'lunch', itemPatches: [replacement] }] }),
    mutate(before, 'save_meal_plan_draft', { plan: updated }),
  ]) {
    assert.deepEqual(edited.items, before.items);
    assert.deepEqual(plan(edited).personalFoodChecks.checks.filter(row => row.checked).map(row => row.lineId), ['rice-d']);
    const saved = settle(edited);
    assert.equal(stock(saved, 'oats'), 1000);
    assert.equal(stock(saved, 'rice'), 900);
    assert.equal(stock(settle(mark(edited, 'lunch', 'rice-l')), 'oats'), 925);
  }
});

test('real completed meals and explicit zero overrides win over the automatic menu',()=>{
  let state=fixture();
  state=report(state,'lunch',[{id:'actual-rice-l',itemId:'rice',quantity:60,unit:'g',sourceText:"Lunch actual: only 60 g"}],'complete');
  state=report(state,'dinner',[{id:'actual-beef-zero',itemId:'beef',quantity:0,unit:'袋',sourceText:"Did not eat beef"}]);
  const facts=copy(plan(state).meals);
  state=settle(state);
  assert.equal(stock(state,'rice'),840);assert.equal(stock(state,'beef'),10);assert.equal(stock(state,'milk'),850);
  assert.deepEqual(plan(state).meals,facts);
  assert.deepEqual(plan(state).dailySettlement.assumedMealIds,['breakfast','dinner']);
});

test('a partial actual report is topped up to the saved menu at midnight while a completed report is not',()=>{
  let partial=report(fixture(),'lunch',[{id:'partial-rice',itemId:'rice',quantity:60,unit:'g',sourceText:"Lunch so far: 60 g"}]);
  assert.equal(stock(partial,'rice'),940);
  const facts=copy(plan(partial).meals[1].actualEntries);
  partial=settle(partial);
  assert.equal(stock(partial,'rice'),800,'midnight adds the remaining40g plus dinner100g');
  assert.deepEqual(plan(partial).meals[1].actualEntries,facts,'the assumed remaining40g is accounting only');
  let completed=report(fixture(),'lunch',[{id:'finished-rice',itemId:'rice',quantity:60,unit:'g',sourceText:"Lunch finished with only 60 g eaten"}],'complete');
  completed=settle(completed);
  assert.equal(stock(completed,'rice'),840,'completed actual60g overrides planned100g');
});

test('later actual corrections settle only their difference while other automatically accounted meals remain charged',()=>{
  let state=report(fixture(),'lunch',[{id:'actual-rice-l',itemId:'rice',quantity:60,unit:'g',sourceText:"Lunch actual: 60 g"}],'complete');
  state=settle(state);
  assert.equal(stock(state,'rice'),840);
  state=report(state,'lunch',[{id:'actual-rice-l',itemId:'rice',quantity:80,unit:'g',sourceText:"Correct lunch actual to 80 g"}],'correct');
  assert.equal(stock(state,'rice'),820);assert.equal(stock(state,'milk'),850);assert.equal(stock(state,'beef'),9);
  state=report(state,'dinner',[{id:'actual-beef-zero',itemId:'beef',quantity:0,unit:'袋',sourceText:"Actually did not eat beef"}]);
  assert.equal(stock(state,'beef'),10);assert.equal(stock(state,'rice'),820);assert.equal(stock(state,'milk'),850);
  assert(plan(state).meals[0].actualEntries.length===0,'assumed breakfast stays explicitly unreported');
});

test('supplement checking before or after automatic food settlement remains independent',()=>{
  let state=mutate(fixture(),'set_daily_supplement_check',{date:DAY,doseId:'creatine-am',checked:true});
  const facts=copy(plan(state).supplementDoses);
  state=settle(state);assert.equal(stock(state,'creatine'),995);assert.deepEqual(plan(state).supplementDoses,facts);
  const foodQuantities=state.items.filter(item=>item.id!=='creatine').map(item=>[item.id,item.quantity]);
  state=mutate(state,'set_daily_supplement_check',{date:DAY,doseId:'creatine-am',checked:false},MIDNIGHT);
  assert.equal(stock(state,'creatine'),1000);
  assert.deepEqual(state.items.filter(item=>item.id!=='creatine').map(item=>[item.id,item.quantity]),foodQuantities);
  assert.equal(plan(state).dailySettlement.accounting,'settled');
});

test('personal marks and later plan-only edits preserve the frozen accounting basis and do not reopen automatic settlement',()=>{
  let state=settle(fixture());const amounts=copy(state.items),basis=copy(plan(state).dailySettlement);
  state=mutate(state,'set_food_personal_check',{planId:plan(state).id,mealId:'lunch',wholeMeal:true,checked:false},MIDNIGHT);
  state=mutate(state,'patch_meal_plan',{planId:plan(state).id,mode:'draft',mealPatches:[{id:'lunch',itemPatches:[{id:'rice-l',quantity:500}]}]},MIDNIGHT);
  assert.deepEqual(state.items,amounts);assert.deepEqual(plan(state).dailySettlement,basis);
  state=report(state,'dinner',[{id:'explicit-beef-zero',itemId:'beef',quantity:0,unit:'袋',sourceText:"Did not eat beef"}]);
  assert.equal(stock(state,'rice'),800,'a later real correction does not silently bill a subsequently edited old menu');
  assert.equal(stock(state,'beef'),10);assert.strictEqual(settle(state),state);
});

test('automatic food shortage clamps its balance and audits the assumed basis while other foods settle once',()=>{
  let state=fixture({items:[food('rice','g',{quantity:50}),food('milk','ml'),food('beef','袋',{quantity:10,gramsPerUnit:132}),food('creatine')]});
  const facts=copy(plan(state).meals);
  state=settle(state);
  assert.equal(stock(state,'rice'),0);assert.equal(stock(state,'milk'),850);assert.equal(stock(state,'beef'),9);assert.equal(stock(state,'creatine'),1000);
  assert.equal(plan(state).inventoryAccounting,'settled');assert.equal(plan(state).dailySettlement.accounting,'settled');
  const riceCredit=plan(state).accountedDebits.find(line=>line.itemId==='rice');
  assert.equal(riceCredit.quantity,200);assert.equal(riceCredit.shortfallQuantity,150);assert.deepEqual(plan(state).meals,facts);
  assert(plan(state).accountingWarnings.some(issue=>issue.code==='STOCK_SHORTFALL_RECORDED'&&issue.itemId==='rice'&&issue.quantity===150));
  assert.equal(plan(state).accountingAdjustmentHistory.at(-1).basis,'automatic_menu');
  assert.strictEqual(settle(state),state);
});

test('changed stock baselines prevent refund of that old credit while unrelated automatic food settles',()=>{
  let state=fixture();
  const rice=state.items.find(item=>item.id==='rice');
  plan(state).accountedDebits=[{itemId:'rice',name:'rice',quantity:400,unit:'g',unknownBalance:false,baselineToken:rice.quantityBaselineToken??rice.confirmedAt}];
  plan(state).items=copy(plan(state).accountedDebits);
  rice.quantity=700;rice.quantityBaselineToken='new-user-count';
  state=settle(state);
  assert.equal(stock(state,'rice'),700);assert.equal(stock(state,'milk'),850);assert.equal(stock(state,'beef'),9);assert.equal(stock(state,'creatine'),1000);
  assert.equal(plan(state).dailySettlement.accounting,'pending_reconciliation');
  assert(plan(state).accountingIssues.some(issue=>issue.code==='BASELINE_REQUIRES_REVIEW'));
  assert.equal(plan(state).accountingIssues.some(issue=>issue.itemId!=='rice'),false);
  assert.equal(plan(state).accountedDebits.find(line=>line.itemId==='rice').quantity,400);
  assert.equal(plan(state).accountedDebits.find(line=>line.itemId==='milk').quantity,150);
  const saved=copy(state.items);assert.strictEqual(settle(state),state);assert.deepEqual(state.items,saved);
});

function withLegacyReservations(state) {
  const p=plan(state);
  p.status='reserved';delete p.foodAccounting;delete p.supplementAccounting;
  const amounts={rice:200,milk:150,beef:1,creatine:5};
  p.accountedDebits=state.items.map(item=>({itemId:item.id,name:item.name,quantity:amounts[item.id],unit:item.unit,unknownBalance:false,baselineToken:item.quantityBaselineToken??item.confirmedAt}));
  p.items=copy(p.accountedDebits);for(const item of state.items)item.quantity-=amounts[item.id];
  return state;
}

test('missing checks never authorize a silent refund of legacy reservation credits', () => {
  const original = withLegacyReservations(unmarkedMenu());
  for (const state of [original, mark(original, 'lunch', 'rice-l')]) {
    const before = copy(state);
    const saved = settle(state);
    assert.deepEqual(saved.items, before.items);
    assert.deepEqual(plan(saved).accountedDebits, plan(before).accountedDebits);
    assert.equal(plan(saved).dailySettlement.accounting, 'pending_reconciliation');
    assert(plan(saved).accountingIssues.some(issue => issue.itemId === 'rice' && issue.code === 'UNVERIFIED_EARLIER_CREDIT'));
    assert.strictEqual(settle(saved), saved);
    const later = report(saved, 'dinner', [{ id: 'actual-beef', itemId: 'beef', unit: '袋', quantity: 1, sourceText: 'One bag' }]);
    assert.equal(stock(later, 'rice'), 800, 'an unrelated actual report cannot refund the suspended credit');
    assert.equal(stock(later, 'milk'), 850);
    assert.equal(stock(later, 'beef'), 9);
    assert.equal(stock(later, 'creatine'), 995);
  }
});

test('historical food and supplement reservation credits are reused rather than debited or refunded at midnight',()=>{
  let state=withLegacyReservations(fixture());const p=plan(state);
  const quantities=state.items.map(item=>[item.id,item.quantity]),supplements=copy(p.supplementDoses);
  state=settle(state);
  assert.deepEqual(state.items.map(item=>[item.id,item.quantity]),quantities);
  assert.deepEqual(plan(state).supplementDoses,supplements);
  assert.equal(plan(state).dailySettlement.accounting,'settled');
  state=report(state,'lunch',[{id:'final-lunch80',itemId:'rice',quantity:80,unit:'g',sourceText:"Later clarified that lunch was only 80 g"}],'complete');
  assert.equal(stock(state,'rice'),820,'only20g is refunded from the already-accounted daily total');
  assert.equal(stock(state,'milk'),850);assert.equal(stock(state,'beef'),9);assert.equal(stock(state,'creatine'),995);
});

test('unknown real portions or incompatible units remain pending for that food while other automatic foods settle',()=>{
  for(const [mealId,entry] of [
    ['lunch',{id:'unknown-rice',itemId:'rice',quantity:null,unit:'g',sourceText:"Ate, but the actual quantity is still unknown"}],
    ['dinner',{id:'different-beef-unit',itemId:'beef',quantity:66,unit:'g',sourceText:"Actual 66 g, with no verified inventory bag conversion"}],
  ]) {
    let state=report(fixture(),mealId,[entry]);
    const facts=copy(plan(state).meals),badId=entry.itemId,badStock=stock(state,badId);
    state=settle(state);
    assert.equal(stock(state,badId),badStock,'the conflicting or unknown food is neither guessed nor charged');
    assert.equal(stock(state,'milk'),850);
    if(badId==='rice')assert.equal(stock(state,'beef'),9);
    else assert.equal(stock(state,'rice'),800);
    assert.deepEqual(plan(state).meals,facts);
    assert.equal(plan(state).dailySettlement.accounting,'pending_reconciliation');
    assert(plan(state).accountingIssues.some(issue=>issue.itemId===badId&&['ACTUAL_QUANTITY_UNKNOWN','UNIT_CONFLICT'].includes(issue.code)));
    assert.equal(plan(state).accountingIssues.some(issue=>issue.itemId!==badId),false);
  }
});

test('midnight never submits an outstanding intake draft or confuses its tentative amounts with actuals',()=>{
  let state=fixture();
  state=mutate(state,'save_intake_draft',{planId:plan(state).id,expectedDraftVersion:null,draft:{id:'unsent-tentative-portion',baseFingerprint:intakePlanFingerprint(plan(state),state.items),
    consumed:[{mealId:'lunch',lineId:'rice-l',quantity:40,unit:'g'}],transfers:[],completedMealIds:[]}});
  const draft=copy(plan(state).intakeDraft),facts=copy(plan(state).meals);
  assert.throws(() => settle(state), { code: 'INTAKE_DRAFT_PENDING' });
  assert.equal(stock(state,'rice'),1000,'no settlement until the user resolves the draft');
  assert.equal(plan(state).dailySettlement,undefined);
  assert.deepEqual(plan(state).intakeDraft,draft);
  assert.deepEqual(plan(state).meals,facts);
  assert.equal(plan(state).intakeDraftAudit,undefined);
});

test('midnight uses Toronto dates, requires enabled matching standing policy, and never backfills older history',()=>{
  const state=fixture(),before=copy(state);
  assert.equal(torontoLocalDate('2026-10-27T03:59:59Z'),DAY);assert.equal(torontoLocalDate(MIDNIGHT),'2026-10-27');
  assert.equal(torontoLocalDate('2026-11-02T04:59:59Z'),'2026-11-01');assert.equal(torontoLocalDate('2026-11-02T05:00:00Z'),'2026-11-02');
  assert.throws(()=>settle(state,{},'2026-10-27T03:59:59Z'),error=>error.code==='DAILY_MENU_DAY_NOT_ENDED');
  assert.throws(()=>settle(state,{policyStartDate:'2026-10-25'}),error=>error.code==='DAILY_MENU_POLICY_CONFLICT');
  assert.throws(()=>settle(state,{effectiveDate:'2026-10-25'}),error=>error.code==='DAILY_MENU_DATE_CONFLICT');
  const disabled=copy(state);disabled.dailyMenuSettlementPolicy.enabled=false;
  assert.throws(()=>settle(disabled),error=>error.code==='DAILY_MENU_POLICY_REQUIRED');
  const old=copy(state);old.dailyMenuSettlementPolicy.startsOn='2026-10-27';
  assert.throws(()=>settle(old),error=>error.code==='DAILY_MENU_BEFORE_POLICY');
  assert.deepEqual(state,before);
});
