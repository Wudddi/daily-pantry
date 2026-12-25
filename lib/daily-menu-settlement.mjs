import { projectCurrentDietPlan } from './diet-current-plan.mjs';
import { currentDaySettlementCandidate } from './daily-menu-runner.mjs';
import { settlementCheckContext } from './ai-food-read-state.mjs';
import { foodReportDecision, reportFoodKey as foodKey } from './meal-execution.mjs';

const rows=value=>Array.isArray(value)?value:[];
const copy=value=>structuredClone(value);
function fail(message,status=400,code='INVALID_DAILY_MENU_SETTLEMENT') { throw Object.assign(new Error(message),{status,code}); }
function day(value) { return typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value; }
export function torontoLocalDate(at=new Date().toISOString()) {
  const value=new Date(at);if(!Number.isFinite(value.valueOf())) fail("Settlement requires a valid timestamp.");
  return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit'}).format(value);
}
function plannedMeals(plan, selected) {
  return rows(plan.meals).map(meal=>({mealId:meal.id,plannedItems:rows(meal.plannedItems)
    .filter(line=>!selected || selected.get(meal.id)?.has(line.id))
    .map(line=>({id:line.id,itemId:line.itemId,
    ...(selected && selected.get(meal.id).get(line.id)!==meal.id ? {displayMealId:selected.get(meal.id).get(line.id)} : {}),
    ...(selected && rows(line.syncActualEntryIds).length ? {syncActualEntryIds:copy(line.syncActualEntryIds)} : {}),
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
// Apply an explicit portion at most once. A moved row can be reported under
// its original meal or where it was shown. Freeze both locations so a later
// layout-only edit cannot change an existing receipt.
function checkedRemainders(plan, settlement, sourceById) {
  const byFood = new Map(), remaining = new Map();
  for (const meal of settlement.plannedMeals) {
    if (['completed','cancelled'].includes(sourceById.get(meal.mealId)?.state)) continue;
    for (const line of rows(meal.plannedItems)) {
      const key = foodKey(line);
      if (!byFood.has(key)) byFood.set(key, []);
      byFood.get(key).push({ line, source: meal.mealId, display: line.displayMealId ?? meal.mealId });
      remaining.set(line, line.quantity);
    }
  }
  const moved = new Map(rows(settlement.movedActuals).map(move =>
    [JSON.stringify([move.sourceMealId, move.sourceId]), move.targetMealId]));
  const staleLinks = new Set(rows(settlement.staleIntakeEntryIds));
  const reports = [];
  for (const meal of rows(plan.meals)) {
    const groups = new Map();
    for (const entry of rows(meal.actualEntries)) {
      const key = foodKey(entry), portions = byFood.get(key);
      if (!portions) continue;
      const display = moved.get(JSON.stringify([meal.id, entry.id])) ?? meal.id;
      // A sync can replace a managed row ID. An obsolete link must not
      // prevent an earlier debit from covering its replacement.
      const synced = portions.find(p => p.source === meal.id && p.line.syncActualEntryIds?.includes(entry.id));
      const linkedId = synced?.line.id ?? (staleLinks.has(entry.id) ? undefined : entry.intakeLineId);
      const groupId = JSON.stringify([key, display, linkedId]);
      if (!groups.has(groupId)) {
        const direct = portions.filter(p => p.source === meal.id && (!linkedId || p.line.id === linkedId));
        const relocated = linkedId ? [] : portions.filter(p => p.source !== meal.id &&
          (p.source === display || p.display === meal.id || p.display === display));
        groups.set(groupId, { meal, facts: [], portions: [...direct, ...relocated], priority: linkedId ? 0 : direct.length ? 1 : 2 });
      }
      groups.get(groupId).facts.push(entry);
    }
    reports.push(...groups.values());
  }
  for (const {meal, facts, portions} of reports.sort((a,b) => a.priority - b.priority)) {
    const decision = foodReportDecision(meal, facts);
    let credit = decision.quantity;
    const final = decision.final || credit === null || ['completed','cancelled'].includes(meal.state);
    for (const {line} of portions) {
      if (final || facts.some(entry => entry.unit !== line.unit)) {
        remaining.set(line, 0);
        continue;
      }
      if (credit <= 0) break;
      const left = remaining.get(line), used = Math.min(credit, left);
      remaining.set(line, Math.round((left - used) * 1e6) / 1e6);
      credit = Math.round((credit - used) * 1e6) / 1e6;
    }
  }
  return remaining;
}
function accountingView(plan) {
  const settlement=plan.dailySettlement;
  if(settlement?.source!=='automatic_menu'||settlement.date!==plan.date||!Array.isArray(settlement.plannedMeals)) return {plan,assumedMealIds:[]};
  const sourceById=new Map(rows(plan.meals).map(meal=>[meal.id,meal]));
  const remaining = settlement.basis === 'checked_and_reported' ? checkedRemainders(plan, settlement, sourceById) : null;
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
        const facts=remaining ? [] : rows(source.actualEntries).filter(entry=>foodKey(entry)===key),first=lines[0];
        let quantity=lines.reduce((sum,line)=>sum+(remaining?.get(line) ?? line.quantity),0);
        if(facts.length) {
          // Legacy receipts retain their original per-meal assumptions.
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
  // Keep every source meal for later actual corrections. Retain only valid
  // checked rows in the automatic basis. Presentation moves never create a
  // second inventory identity. Do not apply the public read pagination cap.
  const selected = new Map();
  for (const check of settlementCheckContext(plan).rows) {
    if (!check.checked) continue;
    if (!selected.has(check.sourceMealId)) selected.set(check.sourceMealId, new Map());
    selected.get(check.sourceMealId).set(check.lineId, check.displayMealId);
  }
  const frozen = plannedMeals(plan, selected);
  // A removed or replaced line cannot keep its earlier intake from offsetting
  // the same food added back to the meal. Check the complete menu now: an
  // existing unchecked line still owns its own intake. Never infer a broken
  // link later from an edited menu or an older receipt's checked subset.
  const staleIntakeEntryIds = [];
  for (const meal of rows(plan.meals)) {
    const sources = new Map(rows(meal.plannedItems).map(line => [line.id, foodKey(line)]));
    for (const entry of rows(meal.actualEntries)) {
      if (entry.intakeLineId && sources.get(entry.intakeLineId) !== foodKey(entry)) staleIntakeEntryIds.push(entry.id);
    }
  }
  const movedActuals = rows(plan.foodLayoutOverrides).filter(move => move?.sourceKind === 'actual' &&
    rows(plan.meals).some(meal => meal.id === move.sourceMealId && rows(meal.actualEntries).some(entry => entry.id === move.sourceId)))
    .map(({sourceMealId, sourceId, targetMealId}) => ({sourceMealId, sourceId, targetMealId}));
  // An old automatic menu must keep its original accounting behavior even
  // if the next purchase is tracked by ordinary package deductions again.
  const planned = new Set(frozen.flatMap(meal => meal.plannedItems.map(line => line.itemId)));
  const manualPackageIds = rows(items).filter(item => item.manualPackageCount && planned.has(item.id)).map(item => item.id);
  const next = {
    ...copy(plan),
    dailySettlement: {
      version: 1, date: plan.date, effectiveDate, source: 'automatic_menu', basis: 'checked_and_reported',
      policyStartDate, attemptedAt: at, settledAt: null, lastReconciledAt: at,
      plannedFingerprint: dailyMenuPlannedFingerprint(plan), plannedMeals: frozen,
      ...(staleIntakeEntryIds.length ? { staleIntakeEntryIds } : {}),
      ...(movedActuals.length ? { movedActuals } : {}),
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
  if (rows(state.plans).filter(plan => plan.format === 'meals_v1' && plan.date === original.date).length !== 1
    || rows(state.plans).filter(plan => plan.id === original.id).length !== 1) fail(...currentDayFailures.ambiguous_plan);
  if (original.dailySettlement != null) fail(...currentDayFailures.settlement_conflict);
  if (original.intakeDraft != null) fail(...currentDayFailures.pending_intake_draft);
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
