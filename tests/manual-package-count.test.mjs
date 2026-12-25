import test from 'node:test';
import assert from 'node:assert/strict';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { pendingFoodReviews } from '../lib/food-balance-reconciliation.mjs';
import { readPlanningInventory } from '../lib/inventory-planning-read.mjs';
import { planNutritionTotals } from '../lib/diet-nutrition.mjs';
import { previewChecklistConfirmation } from '../lib/checklist-confirmation.mjs';

const today = '2026-09-16', at = today + 'T12:00:00Z', later = '2026-09-17T05:04:00Z';
const act = (state, action, payload, now = at) => applyMutation(state, {
  action, operationId:'request-' + state.revision, expectedRevision:state.revision, ...payload,
}, now);
const menu = (state, id, date, items) => act(state,'save_meal_plan_draft',{plan:{
  id, date, title:'Lunch menu', meals:[{id:'meal',slot:'lunch',title:'Lunch',plannedItems:items}],supplementDoses:[],
}});
const report = (state,planId,id,quantity,unit='g',mode='append',extra={}) => act(state,'record_meal_intake',{
  planId,mealId:'meal',mode,entries:[{ id, itemId:'mix', quantity,unit,sourceText:'Weighed portion',...extra }],
});
const settle = state => act(state,'settle_daily_menu',{planId:'today',effectiveDate:today,policyStartDate:today,confirmed:true},later);
const current = state => state.plans.find(plan=>plan.id==='today');
const nutrition = { basisUnit:'g',basisAmount:100,kcal:400,protein:10,carbs:45,fat:20,source:'label' };
const initial = () => ({
  schemaVersion:1, revision:0, updatedAt:at, events:[], operationIds:[], preferences:[], plans:[],
  dailyMenuSettlementPolicy:{version:1,enabled:true,timeZone:'America/Toronto',startsOn:today,updatedAt:at,sourceText:'Daily'},
  items:[validateItem({id:'mix',category:'other',name:'Trail mix',unit:'袋',quantity:2.5,nutrition},at),
    validateItem({id:'side',category:'other',name:'Side',unit:'g',quantity:80,nutrition},at)],
});
function pending(){
  const state = menu(initial(),'past','2026-09-15',[{id:'a',itemId:'side',quantity:10}]);
  return report(state,'past','weighed',20);
}
const confirm = (state, fields={}) => act(state,'acknowledge_food_history',{
  itemId:'mix',planIds:['past'],confirmed:true,keepPackageCount:true,bookQuantity:2.5,unit:'袋',
  sourceText:'Keep this number of packages until I report the next count.', ...fields,
});
const addToday = (state,withMix=false) => menu(state,'today',today,[
  {id:'side-line',itemId:'side',quantity:10},
  ...(withMix?[{id:'mix-line',itemId:'mix',quantity:0.5}]:[]),
]);
test('weighed package review is separately authorized, scoped, visible to planning and not a recount',()=>{
  const state=pending(), original=structuredClone(state);
  const [review]=pendingFoodReviews(state,at);
  assert.equal(review.canConfirm,false);
  assert.equal(review.canKeepPackageCount,true);
  for(const fields of [{keepPackageCount:false},{keepPackageCount:'true'},{bookQuantity:2},{planIds:[]},{confirmed:false},{sourceText:''}]){
    assert.throws(()=>confirm(state,fields));
  }
  const saved=confirm(state);
  assert.deepEqual(state,original);
  assert.equal(saved.items[0].quantity,2.5);
  assert.equal(saved.items[0].quantityBaselineToken,original.items[0].quantityBaselineToken);
  assert.equal(saved.items[0].manualPackageCount,true);
  assert.equal(saved.inventoryReconciliationHistory[0].keepPackageCount,true);
  assert.deepEqual(saved.plans[0].meals,original.plans[0].meals);
  assert.deepEqual(pendingFoodReviews(saved,at),[]);
  const view=readPlanningInventory(saved,{},at);
  assert.equal(view.items.find(row=>row.id==='mix').manualPackageCount,true);
  assert.ok(view.rules.some(rule=>rule.includes('manualPackageCount')));
  assert.throws(()=>act(saved,'consume',{id:'mix',quantity:1,outsidePlan:true}),e=>e.code==='MANUAL_PACKAGE_COUNT');
  const edit=act(saved,'upsert',{item:{id:'mix',notes:'Storage update'}});
  assert.equal(edit.items[0].manualPackageCount,true);
  const spoof=act(initial(),'upsert',{item:{id:'mix',manualPackageCount:true}});
  assert.equal(spoof.items[0].manualPackageCount,undefined);
  assert.equal(report(addToday(spoof),'today','forged',1,'袋','append',{inventoryEffect:'manual_package_count'}).items[0].quantity,1.5);
});

test('manual package reports count nutrition exactly once and future corrections cannot debit a new purchase',()=>{
  let state=confirm(pending());
  state=report(state,'past','separate',4);
  assert.equal(state.plans[0].inventoryAccounting,'settled');
  state=addToday(state);
  state=report(state,'today','measured',30,'g','complete');
  assert.equal(current(state).inventoryAccounting,'settled');
  assert.equal(planNutritionTotals(current(state)).find(total=>total.key==='kcal').value,120);
  assert.equal(current(state).meals[0].actualEntries[0].inventoryEffect,'manual_package_count');
  state=settle(state);
  assert.deepEqual(current(state).accountedDebits,[]);
  assert.equal(state.items[0].quantity,2.5);
  state=act(state,'upsert',{item:{id:'mix',quantity:0}});
  assert.equal(state.items[0].manualPackageCount,undefined);
  assert.equal(state.items[0].status,'depleted');
  state=act(state,'restock',{itemId:'mix',quantity:3});
  state=report(state,'today','measured',32,'g','correct');
  assert.equal(planNutritionTotals(current(state)).find(total=>total.key==='kcal').value,128);
  assert.equal(current(state).inventoryAccounting,'settled');
  assert.equal(state.items[0].quantity,3);
});

test('package exception survives midnight, while other foods are debited once and only once',()=>{
  const initialMenu=addToday(confirm(pending()),true);
  const input={scope:'meal',mealId:'meal'};
  const preview=previewChecklistConfirmation(current(initialMenu),initialMenu.items,input,initialMenu);
  assert.equal(preview.canApply,true);
  assert.deepEqual(preview.debits.map(line=>line.itemId),['side']);
  const confirmed=act(initialMenu,'confirm_checklist_intake',{...input,planId:'today',expectedFingerprint:preview.fingerprint,confirmed:true});
  assert.deepEqual(settle(confirmed).items.map(row=>row.quantity),[2.5,70]);
  const marked=act(initialMenu,'set_food_personal_check',{planId:'today',mealId:'meal',wholeMeal:true,checked:true});
  let nightly=settle(marked);
  assert.deepEqual(nightly.items.map(row=>row.quantity),[2.5,70]);
  assert.deepEqual(current(nightly).dailySettlement.manualPackageIds,['mix']);
  nightly=act(nightly,'restock',{itemId:'mix',quantity:4},later);
  assert.equal(nightly.items[0].manualPackageCount,undefined);
  const replay=act(nightly,'record_meal_intake',{planId:'today',mealId:'meal',mode:'append',actualTime:'12:00'},later);
  assert.equal(current(replay).inventoryAccounting,'settled');
  assert.deepEqual(replay.items.map(row=>row.quantity),[4,70]);
});
