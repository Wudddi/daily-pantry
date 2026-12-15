import { projectCurrentDietPlan } from './diet-current-plan.mjs';
import { currentDaySettlementCandidate } from './daily-menu-runner.mjs';
import { foodReportDecision, reportFoodKey as foodKey } from './meal-execution.mjs';

const rows=value=>Array.isArray(value)?value:[];
const copy=value=>structuredClone(value);
function fail(message,status=400,code='INVALID_DAILY_MENU_SETTLEMENT') { throw Object.assign(new Error(message),{status,code}); }
function day(value) { return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value; }
export function torontoLocalDate(at=new Date().toISOString()) {
  const value=new Date(at);if(!Number.isFinite(value.valueOf())) fail("Settlement requires a valid timestamp.");
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);
}
function plannedMeals(plan) {
  return rows(plan.meals).map(meal=>({mealId:meal.id,plannedItems:rows(meal.plannedItems).map(line=>({id:line.id,itemId:line.itemId,
    ...(line.itemId===null?{name:line.name??line.nutritionSnapshot?.name??''}:{}),quantity:line.quantity,unit:line.unit}))}));
}
export function dailyMenuPlannedFingerprint(plan) {
  const value=JSON.stringify({id:plan.id,date:plan.date,meals:plannedMeals(plan)});
  let a=2166136261,b=0x9e3779b9;
  for(let i=0;i<value.length;i++){a=Math.imul(a^value.charCodeAt(i),16777619);b=Math.imul(b^value.charCodeAt(i),2246822519);}
  return 'menu-'+(a>>>0).toString(16)+(b>>>0).toString(16)+'-'+value.length;
}
function unknownCompletedEntries(meal,basis) {
  if(rows(meal.actualEntries).length||!['completed'].includes(meal.state)) return [];
  // A historical completion without amounts is not a report of zero intake.
  return rows(basis.plannedItems).filter(line=>line.itemId!==null).map(line=>({id:'auto-unknown-'+line.id,itemId:line.itemId,
    name:line.name??'',quantity:null,unit:line.unit}));
}
function accountingView(plan) {
  const settlement=plan.dailySettlement;
  if(settlement?.source!=='automatic_menu'||settlement.date!==plan.date||!Array.isArray(settlement.plannedMeals)) return {plan,assumedMealIds:[]};
  const sourceById=new Map(rows(plan.meals).map(meal=>[meal.id,meal]));
  const assumedMealIds=[];
  const meals=settlement.plannedMeals.map(basis=>{
    const source=sourceById.get(basis.mealId)??{id:basis.mealId,state:'reserved',actualEntries:[],reportHistory:[],actualTime:null,actualTimeText:'',completionReportedAt:null};
    const actualEntries=copy(rows(source.actualEntries));
    let assumed=false;
    if(!['completed','cancelled'].includes(source.state)) {
      const groups=new Map();
      for(const line of rows(basis.plannedItems)) {
        if(!(typeof line.quantity==='number'&&line.quantity>0)) continue;
        const key=foodKey(line);if(!groups.has(key)) groups.set(key,[]);groups.get(key).push(line);
      }
      for(const [key,lines] of groups) {
        const facts=rows(source.actualEntries).filter(entry=>foodKey(entry)===key),first=lines[0];
        let quantity=lines.reduce((sum,line)=>sum+line.quantity,0);
        if(facts.length) {
          // A partial progress report does not mean the rest of the saved menu
          // was left uneaten. Automatic settlement fills the planned remainder,
          // while explicit zero and a later correction override that default.
          const { quantity: sum, final } = foodReportDecision(source, facts);
          if(sum===null||final) continue;
          // Different units remain an accounting conflict; do not infer a
          // gram/package conversion from current mutable package metadata.
          if(facts.some(entry=>entry.unit!==first.unit)||lines.some(line=>line.unit!==first.unit)) continue;
          quantity=Math.max(0,Math.round((quantity-sum)*1e6)/1e6);
        }
        if(quantity<=0) continue;
        actualEntries.push({id:'auto-menu-'+basis.mealId+'-'+first.id,itemId:first.itemId,name:first.name??'',quantity,unit:first.unit,
          ...(settlement.manualPackageIds?.includes(first.itemId)?{inventoryEffect:'manual_package_count'}:{})});
        assumed=true;
      }
    } else actualEntries.push(...unknownCompletedEntries(source,basis));
    if(assumed) assumedMealIds.push(basis.mealId);
    return {...source,plannedItems:[],actualEntries,state:'completed'};
  });
  // New genuine reports whose meal was not in the original saved menu remain
  // genuine facts. They do not manufacture another automatically planned meal.
  for(const meal of rows(plan.meals)) if(!meals.some(old=>old.id===meal.id)) meals.push({...copy(meal),plannedItems:[],state:'completed'});
  const accountingPlan={...plan,meals,foodAccounting:'actual_only',allocationAdjustments:{},
    ...(plan.legacyReservations?{legacyReservations:{...copy(plan.legacyReservations),meals:meals.map(meal=>({id:meal.id,plannedItems:[]})),allocationAdjustments:{}}}:{})};
  return {plan:accountingPlan,assumedMealIds};
}

/** Transient accounting only: none of the synthesized entries are persisted. */
export function dailyMenuAccountingPlan(plan) { return accountingView(plan).plan; }
export function dailyMenuAssumedMealIds(plan) { return accountingView(plan).assumedMealIds; }

const writeFields = new Set(['action', 'operationId', 'expectedRevision', 'planId', 'effectiveDate', 'policyStartDate', 'confirmed']);

function freezeSavedMenu(plan, effectiveDate, policyStartDate, at, items) {
  // An old automatic menu must keep its original accounting behavior even
  // if the next purchase is tracked by ordinary package deductions again.
  const planned = new Set(rows(plan.meals).flatMap(meal => rows(meal.plannedItems).map(line => line.itemId)));
  const manualPackageIds = rows(items).filter(item => item.manualPackageCount && planned.has(item.id)).map(item => item.id);
  const next = {
    ...copy(plan),
    dailySettlement: {
      version: 1, date: plan.date, effectiveDate, source: 'automatic_menu', basis: 'auto_planned',
      policyStartDate, attemptedAt: at, settledAt: null, lastReconciledAt: at,
      plannedFingerprint: dailyMenuPlannedFingerprint(plan), plannedMeals: plannedMeals(plan),
      ...(manualPackageIds.length ? { manualPackageIds } : {}),
      assumedMealIds: [], accounting: 'pending_reconciliation',
    },
  };
  next.dailySettlement.assumedMealIds = dailyMenuAssumedMealIds(next);
  return { plan: next, noChange: false };
}

function alreadyProcessed(plan) {
  const detail = plan.dailySettlement.accounting === 'pending_reconciliation'
    ? "Automatic settlement was already attempted and requires review. Nothing was deducted again and prior issues were not cleared."
    : "This day's menu was already automatically settled. Repeated requests do not deduct again.";
  return { noChange: true, detail };
}

/** Validate the enabled standing policy and freeze the latest saved menu once.
 * Actual meals, personal marks and supplement checks are never rewritten. */
export function prepareDailyMenuSettlement(state,original,payload,at) {
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(key=>!writeFields.has(key))) fail("End-of-day settlement contains unsupported fields.");
  if(payload.confirmed!==true) fail("End-of-day settlement requires enabled, explicit user authorization.",403,'DAILY_MENU_POLICY_REQUIRED');
  const policy=state.dailyMenuSettlementPolicy;
  if(policy?.version!==1||policy.enabled!==true||policy.timeZone!=='America/Toronto'||!day(policy.startsOn)) fail("Midnight automatic settlement is not enabled.",403,'DAILY_MENU_POLICY_REQUIRED');
  if(payload.policyStartDate!==policy.startsOn) fail("The end-of-day policy changed. Read it again.",409,'DAILY_MENU_POLICY_CONFLICT');
  if(!day(payload.effectiveDate)||payload.effectiveDate!==original.date) fail("effectiveDate must match the original plan date.",409,'DAILY_MENU_DATE_CONFLICT');
  if(original.date<policy.startsOn) fail("This menu predates automatic settlement. Historical inventory will not be deducted.",409,'DAILY_MENU_BEFORE_POLICY');
  if(torontoLocalDate(at)<=original.date) fail("This menu's day has not ended. It cannot be settled early.",409,'DAILY_MENU_DAY_NOT_ENDED');
  if(original.format!=='meals_v1') fail("Historical flat records cannot be automatically converted or deducted again.",409,'LEGACY_PLAN_CONFLICT');
  if(['cancelled','closed_with_actuals'].includes(original.status)) return {noChange:true,detail:"This day is cancelled or closed. Automatic settlement was skipped; actual records and earlier accounts were preserved."};
  const plan=projectCurrentDietPlan(original,state.items);
  if(!rows(plan.meals).length) return {noChange:true,detail:"No food menu is saved for this day. Supplements were preserved separately; no automatic settlement occurred."};
  if(original.dailySettlement?.source==='automatic_menu'&&original.dailySettlement.date===original.date) return alreadyProcessed(original);
  return freezeSavedMenu(plan, payload.effectiveDate, policy.startsOn, at, state.items);
}

const currentDayFailures = {
  invalid_date: ['Provide a valid settlement date in YYYY-MM-DD format.', 400, 'INVALID_DAILY_MENU_SETTLEMENT'],
  different_local_date: ['Current-day settlement requires the current date in America/Toronto.', 409, 'DAILY_MENU_DATE_CONFLICT'],
  policy_disabled: ['Automatic menu settlement is disabled.', 403, 'DAILY_MENU_POLICY_REQUIRED'],
  before_policy: ['This menu predates the date authorized for automatic settlement.', 409, 'DAILY_MENU_BEFORE_POLICY'],
  before_cutoff: ['Current-day settlement opens at 19:00 America/Toronto.', 409, 'DAILY_MENU_BEFORE_CUTOFF'],
  no_plan: ['There is no saved menu for the current date.', 404, 'PLAN_NOT_FOUND'],
  ambiguous_plan: ['Multiple or ambiguous records match the current date. Review the original menus.', 409, 'DAILY_MENU_AMBIGUOUS'],
  closed_plan: ['The current menu is cancelled or closed.', 409, 'PLAN_CLOSED'],
  no_food_menu: ['There is no saved food menu to settle for the current date.', 409, 'DAILY_MENU_NO_FOOD'],
  pending_intake_draft: ['A saved intake draft requires review before automatic settlement.', 409, 'INTAKE_DRAFT_PENDING'],
  settlement_conflict: ['Existing settlement metadata conflicts with the current date. Review the original settlement.', 409, 'DAILY_MENU_SETTLEMENT_CONFLICT'],
};

/** Prepare a current-day settlement inside the revision-checked inventory write. */
export function settleCurrentDailyMenu(state, payload, at) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some(key => !writeFields.has(key))) fail("Current-day settlement contains unsupported fields.");
  if (payload.confirmed !== true) fail("Current-day settlement requires enabled, explicit user authorization.", 403, 'DAILY_MENU_POLICY_REQUIRED');

  const candidate = currentDaySettlementCandidate(state, payload.effectiveDate, at);
  if (candidate.reason !== 'ready' && candidate.reason !== 'already_processed') fail(...currentDayFailures[candidate.reason]);
  if (payload.policyStartDate !== candidate.policyStartDate) fail("The automatic settlement policy changed. Read it again.", 409, 'DAILY_MENU_POLICY_CONFLICT');
  if (payload.planId !== candidate.planId) fail("The plan ID does not match the current date's canonical menu.", 409, 'DAILY_MENU_PLAN_CONFLICT');

  const original = state.plans.find(plan => plan.id === candidate.planId);
  if (candidate.reason === 'already_processed') return alreadyProcessed(original);
  const plan = projectCurrentDietPlan(original, state.items);
  return freezeSavedMenu(plan, candidate.localDate, candidate.policyStartDate, at, state.items);
}
