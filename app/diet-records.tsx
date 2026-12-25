"use client";
import { canonicalLocalDate } from '@/lib/calendar-date.mjs';
import { uiText, uiLocale, getUiLanguage } from '@/lib/ui-language.mjs';
import { useMemo, useRef, useState } from 'react';
import { unitLabel, storageLabel } from '@/lib/english-display.mjs';
import { CheckCircle2, ChevronLeft, ChevronRight, Clock3, MessageCircle, Pill, RefreshCw, Utensils } from 'lucide-react';
import type { DietPlan, Meal, NutritionSnapshot } from '@/lib/diet-types';
import { mealExecutionView } from '@/lib/diet-edit-read.mjs';
import { mealNutritionView } from '@/lib/meal-nutrition-view.mjs';
import { foodLayoutView, type FoodLayoutMeal } from '@/lib/food-layout-view.mjs';
import { dailyFoodRollup } from '@/lib/daily-food-rollup.mjs';
import type { DailyMenuSettlementPolicy } from '@/lib/daily-menu-policy.mjs';
import type { FoodItem } from '@/lib/inventory-types';
import { resolveDietDays } from '@/lib/diet-day-summary.mjs';
import { projectCurrentDietPlan } from '@/lib/diet-current-plan.mjs';
import { getDailySupplementView } from '@/lib/diet.mjs';
import { foodDisplayAmount } from '@/lib/food-display-amount.mjs';
import DietCalendar from './diet-calendar';
import MealPlanner from './meal-planner';
import SupplementChecklist from './supplement-checklist';
import MealNutritionSummary, { FoodNutritionList } from './meal-nutrition';
import MealOverview, { type MealOverviewEditTarget } from './meal-overview';
import OverviewEditor from './overview-editor';
import { overviewEdits } from '@/lib/overview-edit.mjs';
import DailyFoodOverview from './daily-food-overview';
import IntakeDraftEditor from './intake-draft-editor';
import DayFoodChecklist from './day-food-checklist';
import type { ChecklistAccountingContext } from '@/lib/checklist-confirmation.mjs';
import MealInventoryPicker from './meal-inventory-picker';
import RecipePortionEditor from './recipe-portion-editor';
import './diet.css';
import './diet-checklist-layout.css';
import DietHistory from './diet-history';
import type { DietHistoryRecord } from '@/lib/diet-history-types';

type DietState = ChecklistAccountingContext & { planningMemory?: import('@/lib/inventory-types').PlanningMemory; revision: number; items?: FoodItem[]; plans?: unknown[]; dietHistory?: DietHistoryRecord[]; supplementRoutine?: unknown; dailyMenuSettlementPolicy?: DailyMenuSettlementPolicy };
type Props = { state: DietState | null; getLatest?: () => DietState | null; loading: boolean; saving: boolean; error: string; refresh: () => Promise<void>; mutate: (action: string, payload: Record<string, unknown>, message: string) => Promise<boolean>; dispatchCheck: (payload: { date: string; doseId: string; checked: boolean; expectedRevision: number }, message: string) => Promise<{ ok: boolean; revision: number }> };
const names = { breakfast: uiText("Breakfast"), lunch: uiText("Lunch"), dinner: uiText("Dinner"), snack: uiText("Snack"), other: uiText("Other") };
const number = (n: number) => new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 2 }).format(n);
const dailyNumber = (n: number, key: string) => new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: key === 'kcal' ? 0 : 1 }).format(n);
function today() { return canonicalLocalDate(); }
function settlementLabel(settlement: NonNullable<DietPlan['dailySettlement']>) {
  if (settlement.basis === 'checked_and_reported') {
    return settlement.accounting === 'settled'
      ? uiText("Settled from saved checks and reported intake")
      : uiText("Saved checks and reports · review stock differences");
  }
  return settlement.accounting === 'settled'
    ? uiText("Settled from menu · not a reported intake time")
    : uiText("Day-end record saved · inventory differences need review");
}
function shift(date: string, days: number) { const value = new Date(date + 'T12:00:00Z'); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10); }
function amount(value: number | null, unit: string) { return value === null ? uiText("Amount unreported") : number(value) + ' ' + unitLabel(unit, value); }
function mealState(state: string) { return state === 'completed' ? uiText("Completed · reported intake") : state === 'in_progress' ? uiText("Partially reported") : state === 'cancelled' ? uiText("Cancelled") : uiText("Current menu"); }

export default function DietRecords({ state, getLatest, loading, saving, error, refresh, mutate, dispatchCheck }: Props) {
  const [date, setDate] = useState(today), [month, setMonth] = useState(() => today().slice(0, 7));
  const [copyResult, setCopyResult] = useState<'ready' | 'copied' | 'manual'>('ready'), copyAttempt = useRef(0);
  const [addingFood, setAddingFood] = useState<string | null>(null), [recipeEditor, setRecipeEditor] = useState<{ mealId: string; groupId: string } | null>(null);
  const [view, setView] = useState<'meals' | 'checklist' | 'supplements'>('meals'), [showCalendar, setShowCalendar] = useState(false);
  const corrections = useRef<HTMLDetailsElement>(null);
  const [pendingCorrections, setPendingCorrections] = useState('');
  const [editing, setEditing] = useState<{target:MealOverviewEditTarget; revision:number; day:string} | null>(null);
  const policy = state?.dailyMenuSettlementPolicy;
  function toggleAutomaticSettlement() {
    const enabled = !policy?.enabled;
    return mutate('set_daily_menu_settlement_policy', {
      enabled, timeZone: 'America/Toronto', startsOn: policy?.enabled ? policy.startsOn : today(), confirmed: true,
      sourceText: enabled
        ? uiText("The user authorized scheduled settlement of saved checked portions and explicit food reports only. Final reports including zero take priority. Count overlaps once and adjust only the difference.")
        : uiText("Automatic settlement disabled by the user.")
    }, enabled ? uiText("Scheduled settlement allowed") : uiText("Automatic settlement disabled"));
  }
  function openCorrections() {
    const panel = corrections.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector('summary')?.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
  }
  const days = useMemo(() => resolveDietDays((state?.plans ?? []).filter((entry): entry is DietPlan => !!entry && typeof entry === 'object' && 'format' in entry && entry.format === 'meals_v1'), state?.dietHistory ?? [], state?.items ?? []), [state]);
  const day = days.find(entry => entry.date === date), current = day?.plan;
  const editKey = current ? current.id + ':' + date : '';
  const editable = useMemo(() => overviewEdits(current), [current]);
  function latestChecklistState() {
    const latest = getLatest?.() ?? state;
    if (!latest || !current) return null;
    const saved = (latest.plans ?? []).find((entry): entry is DietPlan => !!entry && typeof entry === 'object' && 'format' in entry && entry.format === 'meals_v1' && 'id' in entry && entry.id === current.id && 'date' in entry && entry.date === date);
    const plan = saved ? projectCurrentDietPlan(saved, latest.items ?? []) : null;
    return plan && plan.id === current.id ? { plan, items: latest.items ?? [], revision: latest.revision } : null;
  }
  const foodSummary = useMemo(() => current ? dailyFoodRollup(current, state?.items ?? []) : null, [current, state?.items]);
  const arrangedFood = useMemo(() => current ? foodLayoutView(current) : undefined,[current]);
  const supplementView = useMemo(() => state ? getDailySupplementView(state, date) : null, [state, date]);
  const supplementPlan = supplementView?.plan as DietPlan | null | undefined;
  const history = state?.dietHistory ?? [], hasHistory = history.some(record => record.date === date);
  function selectDate(value: string) {
    copyAttempt.current++;
    setCopyResult('ready');
    setAddingFood(null); setRecipeEditor(null); setEditing(null); setDate(value); setMonth(value.slice(0, 7));
  }
  function selectMonth(value: string) { selectDate(days.find(entry => entry.date.startsWith(value + "-"))?.date ?? value + '-01'); }
  const calendarDays = days.map(entry => { const energy = entry.totals.find(total => total.key === 'kcal'); return { date: entry.date, kcal: energy?.value ?? null, partial: energy?.partial ?? true, estimated: energy?.estimated ?? false, draft: entry.plan?.status === 'draft' }; });
  const prompt = `${uiText("@Daily Pantry Read the latest inventory, preferences, weight and training context, and meal records for ")}${date}${uiText(". Plan meals and supplements for ")}${date}${uiText(". Reuse the canonical planId and stable mealId, itemId and doseId for this date. Saved menus appear immediately and remain editable. Saving or editing never reserves or deducts food inventory. Calculate daily calories and protein, carbs and fat from the complete current menu. After saving, verify the receipt dailyFoodSummary, including combined daily ingredient totals, allocations and nutrition, and include those totals in the reply. Do not maintain a separate manual total that may become stale. Ingredients may be cooked together and split between lunch and dinner. Read the latest personalCheckContext as advisory context for my selected food. When I explicitly ask to settle checked foods, use that selection to record actual intake and deduct only amounts not already accounted for, preserving original actual IDs and credits. Checking alone does not record intake or immediately deduct stock. When enabled, scheduled settlement counts only saved checked portions and explicit intake reports. Never assume unchecked food was eaten. A final reported amount, including zero, takes priority. Count overlapping amounts only once and adjust only the difference. After settlement, use explicit reports or corrections for further changes. Preserve reported intake and unsubmitted drafts. A saved intake draft blocks automatic settlement. Never treat draft quantities or transfers as actual intake. Supplement check-ins are independent and must not overwrite or hide the menu. Keep sourced nutrition estimates for staple ingredients. Display food by g and drinks by mL. Leave unreported actual times blank.")}` + uiText(" Read planningBrief for the menu date, keep my recent changes, consider familiar meals and ingredient uses, and check the draft with check_food_plan before presenting. Save only reasons and preferences I explicitly give.");
  async function copyPrompt() {
    const attempt = ++copyAttempt.current;
    try {
      await navigator.clipboard.writeText(prompt);
      if (copyAttempt.current === attempt) setCopyResult('copied');
    } catch {
      if (copyAttempt.current === attempt) setCopyResult('manual');
    }
  }
  return <div className={'diet-page' + ((view === 'meals' || view === 'checklist') && current ? ' diet-checklist-home' : '')}>
    <div className="page-heading"><div><div className="eyebrow"><span/>{uiText("DAILY MEALS")}</div><h1>{uiText("Daily meals")}<span className="heading-dot">.</span></h1><p>{view === 'supplements' ? uiText("Daily routines stay available. Check each dose after taking it; optional and as-needed doses are your choice.") : uiText("Plan with Chat and prepare from daily totals; distribute lunch and dinner flexibly.")}</p></div><button className="button secondary" onClick={() => void refresh()} disabled={loading || saving}><RefreshCw size={17} className={loading ? 'spin' : ''}/>{uiText("Refresh records")}</button></div>
    <div className="diet-day-bar panel"><div className="diet-date-picker"><button aria-label={uiText("Previous meal date")} onClick={() => selectDate(shift(date, -1))}><ChevronLeft size={19}/></button><label>{uiText("Date")}<input aria-label={uiText("Meal date")} type="date" value={date} onChange={e => { if (e.target.value) selectDate(e.target.value); }}/></label><button aria-label={uiText("Next meal date")} onClick={() => selectDate(shift(date, 1))}><ChevronRight size={19}/></button><button className="diet-today" onClick={() => selectDate(today())}>{uiText("Today")}</button></div>{view === 'meals' && !current && <button className="button primary" onClick={() => void copyPrompt()}><MessageCircle size={17}/>{copyResult === 'copied' ? uiText("Prompt copied") : uiText("Ask Chat to plan this day")}</button>}</div>
    <div className="diet-view-tabs" role="tablist" aria-label={uiText("Daily meal content")}><button id="diet-meals-tab" role="tab" aria-selected={view === 'meals'} aria-controls="diet-meals-content" onClick={() => setView('meals')}><Utensils size={17}/>{uiText("What to eat today")}</button><button id="diet-checklist-tab" role="tab" aria-selected={view === 'checklist'} aria-controls="diet-checklist-content" onClick={() => setView('checklist')}><CheckCircle2 size={17}/>{uiText("Records and adjustments")}</button><button id="diet-supplements-tab" role="tab" aria-selected={view === 'supplements'} aria-controls="diet-supplements-content" onClick={() => setView('supplements')}><Pill size={17}/>{uiText("Supplement checklist")}</button><button className="diet-calendar-toggle" aria-expanded={showCalendar} onClick={() => setShowCalendar(value => !value)}>{showCalendar ? uiText("Hide calendar") : uiText("Calendar")}</button></div>
    {showCalendar && <DietCalendar days={calendarDays} month={month} selectedDate={date} onMonthChange={selectMonth} onSelectDate={selectDate}/>}
    {(view === 'meals' || view === 'checklist') && day && <section className="diet-daily-summary" aria-label={uiText("Daily nutrition summary")}><div className="diet-summary-heading"><div><span className="diet-badge">{uiText("Reported intake + remaining menu, including counted supplements")}</span><h2>{date}{uiText(" · Daily nutrition")}</h2></div><p>{uiText("Completed meals use reported intake; other meals retain the current menu. Counted supplement nutrition is included.")}</p></div><div className="diet-nutrition-grid">{day.totals.map(total => <div className="panel" key={total.key}><span>{{ kcal: uiText("Daily calories"), protein: uiText("Protein"), carbs: uiText("Carbs"), fat: uiText("Fat") }[total.key]}</span><strong>{total.value === null || total.partial ? uiText("Incomplete") : (total.estimated ? '≈ ' : '') + dailyNumber(total.value, total.key)}{total.value !== null && !total.partial && <small>{total.key === 'kcal' ? uiText(" kcal") : ' g'}</small>}</strong><p>{total.partial ? total.value === null ? uiText("Nutrition not provided") : uiText("Known portion: ") + dailyNumber(total.value, total.key) + (total.key === 'kcal' ? uiText(" kcal") : ' g') + uiText(", not the full daily total") : total.estimated ? uiText("Estimated current nutrition") : uiText("Current nutrition total")}</p></div>)}</div><p className="diet-summary-note">{!!day.matchedHistoryId ? uiText("Complete nutrition for this same menu has been verified.") : uiText("Calculated from the current menu and reported foods.")}{uiText("Supplement nutrition reflects scheduled amounts and reported corrections, without claiming a planned dose was taken. Missing values stay unknown.")}</p>{day.issues.length > 0 && <details className="diet-summary-details"><summary>{uiText("Calculation sources and missing information")}</summary>{day.issues.map((issue, index) => <p key={index}>{uiText(issue.message)}</p>)}</details>}</section>}
    {view === 'supplements' && <div id="diet-supplements-content" role="tabpanel" aria-labelledby="diet-supplements-tab">{supplementPlan && state ? <SupplementChecklist key={date} plan={supplementPlan} items={state.items ?? []} revision={state.revision} busy={saving || loading} mutate={mutate} dispatchCheck={dispatchCheck} routineSourcePlanId={supplementView?.sourcePlanId ?? null}/> : <div className="panel diet-empty"><Pill size={30}/><h2>{loading ? uiText("Loading supplement schedule") : uiText("No supplement routine yet")}</h2><p>{uiText("Save your routine once to view it each day. Intake records are saved separately by date.")}</p></div>}{error && <p className="form-error" role="alert">{uiText(error)}</p>}</div>}

    <div id="diet-meals-content" role="tabpanel" aria-labelledby="diet-meals-tab" hidden={view !== 'meals'}>
    {!current && <div className="diet-chat-guide"><MessageCircle size={18}/><p>{uiText("In your health project, select ")}<strong>{uiText("@Daily Pantry")}</strong>{uiText(" and ask Chat to plan. The saved menu appears here as your daily checklist.")}</p></div>}
    {!current && copyResult === 'copied' && <details className="diet-prompt"><summary>{uiText("View copied planning prompt")}</summary><p>{prompt}</p></details>}
    {!current && copyResult === 'manual' && <div className="diet-prompt">
      <p role="status">{uiText("Copy failed. Select and copy the planning prompt below.")}</p>
      <textarea aria-label={uiText("Planning prompt")} readOnly rows={5} value={prompt} onFocus={event => event.currentTarget.select()} />
    </div>}
    {error && <p className="form-error" role="alert">{uiText(error)}</p>}
    {loading && !state ? <div className="panel diet-empty"><h2>{uiText("Loading meal records")}</h2></div> : !current ? hasHistory ? null : <>
      <div className="panel diet-empty"><span className="diet-empty-icon"><Utensils size={30}/></span><h2>{uiText("No menu saved for this date")}</h2><p>{uiText("Ask Chat to plan from inventory. The saved menu will appear here. Supplements can be viewed and recorded independently each day.")}</p><p className="diet-light-note">{uiText("Menus stay editable. Automatic settlement requires both permission and a scheduled task.")}</p></div>
      <div className="diet-empty-slots">{[uiText("Breakfast"), uiText("Lunch"), uiText("Dinner")].map((label, i) => <div className="panel" key={label}><Utensils size={21}/><h3>{label}</h3><p>{uiText("Waiting for Chat to save a plan")}</p></div>)}</div>
    </> : <>
      <section className="panel diet-menu-overview">{current.dailySettlement && <p className="diet-light-note">{settlementLabel(current.dailySettlement)}</p>}{current.accountingWarnings?.length ? <p className="diet-light-note" role="status">{uiText("Stock shortfall recorded; reported amounts retained: ")}{current.accountingWarnings.slice(0, 3).map(w => `${state?.items?.find(item => item.id === w.itemId)?.name ?? w.itemId} ${w.quantity} ${unitLabel(w.unit,w.quantity)}`).join("; ")}</p> : null}<span className="diet-badge">{uiText("Current menu · saved")}</span><p className="diet-light-note">{current.title}</p><MealOverview key={current.id + ':' + date} meals={current.meals} layout={arrangedFood} planStatus={current.status} planId={current.id} busy={saving || loading} onAddFood={setAddingFood}
        canEditPlan={target => !!editable(target)}
        onEditPlan={target => state && setEditing({target, day:editKey, revision:state.revision})}
        renderDetail={(meal,layout) => <ExecutedMealCard key={meal.id} meal={meal} layout={layout} draft={current.status === 'draft'} planStatus={current.status} planId={current.id}/>}/></section>
      {foodSummary && <details className="panel diet-reference-details"><summary>{uiText("Combined daily ingredients · ")}{foodSummary.rows.length}{uiText(" items")}</summary><DailyFoodOverview summary={foodSummary}/></details>}
      {current.notes && <details className="panel diet-notes"><summary>{uiText("Plan notes")}</summary><p className="health-original">{current.notes}</p></details>}
    </>}
    {(supplementPlan ?? current)?.supplementDoses.some(dose => dose.actualEntries.length > 0) && <details className="panel diet-reference-details"><summary>{uiText("Reported supplement intake")}</summary><ActualSupplementReceipts plan={(supplementPlan ?? current)!}/></details>}
    {state && <DietHistory records={history} date={date} selectDate={selectDate} showNutrition={false} showDateNavigation={false} collapsed={!!current} revision={state.revision} busy={saving || loading} error={uiText(error)} mutate={mutate}/>}
    </div>
    <div id="diet-checklist-content" role="tabpanel" aria-labelledby="diet-checklist-tab" hidden={view !== 'checklist'}>
      {current && state ? <>
        <DayFoodChecklist key={editKey} active={view === 'checklist'} plan={current} items={state.items ?? []}
          revision={state.revision} busy={saving || loading} error={uiText(error)} mutate={mutate} refresh={refresh}
          getLatest={latestChecklistState} onOpenAdvanced={openCorrections} onAddFood={setAddingFood}
          automaticSettlement={!!policy?.enabled && date >= policy.startsOn}
          accountingContext={state} hasLocalDraft={pendingCorrections === editKey}/>
        {(view === 'checklist' || pendingCorrections === editKey) && <details className="diet-inline-corrections" ref={corrections} key={'correct:' + editKey}>
          <summary>{uiText("Partial intake and corrections")}</summary>
          <IntakeDraftEditor plan={current} items={state.items ?? []} revision={state.revision} busy={saving || loading}
            error={uiText(error)} mutate={mutate} refresh={refresh} onAddFood={setAddingFood}
            onDirtyChange={pending => setPendingCorrections(pending ? editKey : '')}/>
        </details>}
      </> : <div className="panel diet-empty"><h2>{uiText("No adjustable menu for this date")}</h2><p>{uiText("Ask Chat to save the daily menu, then use personal checks and move food between meals here.")}</p><button className="button secondary" onClick={() => setView('meals')}>{uiText("View daily meals")}</button></div>}
    </div>
    {current && state && addingFood && <MealInventoryPicker key={current.id + ':' + addingFood} plan={current} items={state.items ?? []} revision={state.revision} mealId={addingFood} busy={saving || loading} mutate={mutate} onClose={() => setAddingFood(null)}/>}
    {current && state && editing?.day === editKey && view === 'meals' && <OverviewEditor
      plan={current} items={state.items ?? []} target={editing.target} portion={editable(editing.target)}
      revision={editing.revision} stale={editing.revision !== state.revision}
      pending={!!current.intakeDraft || pendingCorrections === editKey}
      busy={saving || loading} mutate={mutate} onClose={() => setEditing(null)}
      onRecipe={(mealId, groupId) => { setEditing(null); setRecipeEditor({mealId, groupId}); }}/>}
    {current && state && recipeEditor && <RecipePortionEditor key={current.id + ':' + recipeEditor.mealId + ':' + recipeEditor.groupId} plan={current} items={state.items ?? []} revision={state.revision} mealId={recipeEditor.mealId} groupId={recipeEditor.groupId} busy={saving || loading} mutate={mutate} onClose={() => setRecipeEditor(null)}/>}
    {state && (view === 'meals' || view === 'checklist') && <MealPlanner key={date} state={state} date={date} plan={current} busy={saving || loading} mutate={mutate}/>}
    {state && <details className="diet-policy-settings" aria-label={uiText("Automatic settlement settings")}>
      <summary>{policy?.enabled ? uiText("Auto settlement on") : uiText("Auto settlement off")}</summary>
      <p>{uiText("A scheduled task counts only saved checked portions and reported intake. Unchecked foods are skipped unless reported. Final reported amounts, including zero, take priority. Only the difference affects stock.")}</p>
      <p>{uiText("A saved intake draft pauses automatic settlement. After settlement, report or correct later intake explicitly. Changing checks alone will not rerun settlement.")}</p>
      <button className="text-button" disabled={saving || loading} onClick={() => void toggleAutomaticSettlement()}>
        {policy?.enabled ? uiText("Disable auto settlement") : uiText("Allow automatic settlement")}
      </button>
    </details>}
  </div>;
}

export function DailyMealProgress({ meals }: { meals: Meal[] }) {
  const completed = meals.filter(meal => meal.state === 'completed').length;
  const partial = meals.filter(meal => meal.state === 'in_progress').length;
  const cancelled = meals.filter(meal => meal.state === 'cancelled').length;
  return <div className="diet-meal-progress" role="status" aria-label={uiText("Meal completion")}><span>{uiText("Completed: ")}<strong>{completed}</strong>{uiText(" meals")}</span><span>{uiText("Not completed: ")}<strong>{meals.length - completed - cancelled}</strong>{uiText(" meals")}{partial > 0 && <small>{uiText("(including ")}{partial}{uiText(" partially reported meals)")}</small>}</span>{cancelled > 0 && <span>{uiText("Cancelled: ")}{cancelled}{uiText(" meals")}</span>}<p>{uiText("Completion comes from intake reports. You do not need meal check-ins to see the full menu.")}</p></div>;
}

export function ActualSupplementReceipts({ plan }: { plan: DietPlan }) {
  const receipts = plan.supplementDoses.flatMap(dose => dose.actualEntries.filter(entry => entry.quantity === null || entry.quantity > 0).map(entry => ({ doseId: dose.id, ...entry, actualTime: dose.actualTime || dose.actualTimeText })));
  return <section className="panel diet-supplement-receipts" aria-label={uiText("Reported supplements for this date")}><header><h2><Pill size={17}/>{uiText("Reported supplement intake")}</h2><span>{receipts.length ? receipts.length + uiText(" recorded") : uiText("Not reported")}</span></header>{receipts.length ? <ul>{receipts.map(entry => <li key={entry.doseId + ':' + entry.id}><span>{entry.name || entry.nutritionSnapshot?.name || uiText("Supplements")}</span><strong>{amount(entry.quantity, entry.unit)}</strong><small>{entry.actualTime || uiText("Time unreported")}</small></li>)}</ul> : <p>{uiText("A scheduled supplement is not recorded as taken. After taking it, use the checklist or tell Chat.")}</p>}</section>;
}

type FoodDisplayLine = { id: string; itemId: string | null; name?: string; quantity: number | null; unit: string; nutritionSnapshot?: { name: string; unit?: string; gramsPerUnit?: number | null; nutrition?: { basisUnit?: string } } | null; sourceText?: string; remainingNote?: string };
function FoodLines({ lines, actual = false }: { lines: FoodDisplayLine[]; actual?: boolean }) {
  return <ul className="diet-food-lines">{lines.map(line => <li key={line.id}><span>{line.name || line.nutritionSnapshot?.name || line.itemId || uiText("Unnamed food")}{line.remainingNote && <small>{line.remainingNote}</small>}</span><strong>{actual && line.quantity === 0 ? uiText("Not eaten (") + foodDisplayAmount(line).text + ")" : foodDisplayAmount(line).text}</strong></li>)}</ul>;
}

export function ExecutedMealCard({ meal, draft = false, planStatus = 'reserved', planId, layout }: { meal: Meal; draft?: boolean; planStatus?: DietPlan['status']; planId?: string; layout?:FoodLayoutMeal }) {
  const nutrition = layout?.nutrition ?? mealNutritionView(meal, { planStatus: draft ? 'draft' : planStatus, planId });
  const baseExecution = mealExecutionView(planStatus === 'cancelled' ? { ...meal, state: 'cancelled' } : meal);
  const execution = nutrition.mode === 'partial' && baseExecution.mode === 'actual' ? { ...baseExecution, mode: 'partial', remainingItems: nutrition.remainingRows.map(row => ({ id: row.id, itemId: row.itemId, name: row.name, quantity: row.displayQuantity ?? row.quantity, unit: row.displayUnit ?? row.unit })) } : baseExecution;
  const revisions = meal.planRevisionHistory ?? [];
  const hasReports = meal.actualEntries.length > 0 || !!meal.sourceText || meal.reportHistory.length > 0;
  const unreportedCompletion = meal.state === 'completed' && !meal.actualEntries.length && planStatus !== 'cancelled';
  const originalPlan = <details className="diet-actual"><summary>{unreportedCompletion ? uiText("Nutrition temporarily based on the plan · actual foods unreported") : uiText("Original plan (comparison only)")}</summary><p className="health-original">{meal.title}</p>{unreportedCompletion ? <FoodNutritionList meal={meal} planId={planId} rows={nutrition.plannedRows} ariaLabel={uiText("Planned nutrition retained while intake is unreported")}/> : <FoodLines lines={meal.plannedItems}/>}{meal.plannedItems.filter(line => line.sourceText).map(line => <p className="health-original" key={line.id}>{line.sourceText}</p>)}</details>;
  return <section className="panel diet-meal">
    <div className="diet-meal-heading"><div><span className="diet-meal-slot">{names[meal.slot]}</span><h3>{layout ? names[meal.slot] + uiText(" · Meal arrangement") : meal.state === 'completed' ? names[meal.slot] + (unreportedCompletion ? uiText(" · Actual foods incomplete") : uiText(" · Reported intake")) : execution.mode === 'partial' ? names[meal.slot] + uiText(" · Partially reported") : meal.title}</h3></div><span className={'diet-badge ' + meal.state}>{layout ? uiText("Meal arrangement") : unreportedCompletion ? uiText("Actual foods unreported") : mealState(planStatus === 'cancelled' ? 'cancelled' : meal.state)}</span></div>
    <div className="diet-times"><span><Clock3 size={15}/>{uiText("Planned: ")}{meal.plannedTime || meal.plannedTimeText || uiText("Flexible time")}</span><span>{uiText("Actual: ")}{meal.actualTime || meal.actualTimeText || uiText("Time not recorded")}</span></div>
    <MealNutritionSummary totals={nutrition.totals} basisLabel={nutrition.basisLabel} note={nutrition.note}/>
    {layout ? <><FoodNutritionList meal={meal} planId={planId} rows={nutrition.rows} sections={layout.sections} ariaLabel={names[meal.slot] + uiText("Food and nutrition details")}/>
      {(nutrition.actualRows.length > 0 || nutrition.remainingRows.length > 0) && <details className="diet-execution-details"><summary>{uiText("View reported foods and remaining plan")}</summary><p className="diet-light-note">{uiText("Reported and remaining sections are comparison only; they are already represented in the meal total.")}</p>
        {nutrition.actualRows.length > 0 && <><p className="diet-light-note">{uiText("Reported foods")}</p><FoodNutritionList meal={meal} planId={planId} rows={nutrition.actualRows} sections={layout.actualSections}/></>}
        {nutrition.remainingRows.length > 0 && <><p className="diet-light-note">{uiText("Retained plan · unreported")}</p><FoodNutritionList meal={meal} planId={planId} rows={nutrition.remainingRows} sections={layout.remainingSections}/></>}
      </details>}{originalPlan}</> : execution.mode === 'planned' ? <FoodNutritionList meal={meal} planId={planId} rows={nutrition.rows} ariaLabel={names[meal.slot] + uiText("Food and nutrition details")}/> : execution.mode === 'actual' ? <>
      {meal.actualEntries.length ? <FoodNutritionList meal={meal} planId={planId} rows={nutrition.actualRows} ariaLabel={names[meal.slot] + uiText("Reported food and nutrition details")}/> : <p className="diet-light-note">{uiText("Actual foods were not specified. The original plan is not treated as eaten.")}</p>}
      {originalPlan}
    </> : <>
      <p className="diet-meal-counted-label">{uiText("Foods included in this meal")}</p>
      <FoodNutritionList meal={meal} planId={planId} rows={nutrition.rows} ariaLabel={names[meal.slot] + uiText("Foods and nutrition included in totals")}/>
      <details className="diet-execution-details"><summary>{uiText("View reported foods and remaining plan")}</summary>
        <p className="diet-light-note">{uiText("Reported foods")}</p>
        {meal.actualEntries.length ? <FoodLines lines={meal.actualEntries} actual/> : <p className="diet-light-note">{uiText("Actual foods were not specified. The original plan is not treated as eaten.")}</p>}
        <div aria-label={uiText("Unreported remaining plan")}><p className="diet-light-note">{uiText("Retained plan · unreported")}</p>{execution.remainingItems.length ? <FoodLines lines={execution.remainingItems}/> : <p className="diet-light-note">{uiText("Planned amounts were reported, but this meal has not been reported finished.")}</p>}<p className="diet-light-note">{uiText("These are remaining planned amounts, not foods already eaten. Tell Chat if anything changes.")}</p></div>
      </details>
      {originalPlan}
    </>}
    {nutrition.issues.length > 0 && <details className="diet-meal-nutrition-issues"><summary>{uiText("Meal nutrition sources and missing information")}</summary>{nutrition.issues.map((issue, index) => <p key={index}>{uiText(issue.message)}</p>)}</details>}
    {hasReports && <details className="health-source"><summary>{uiText("Original intake reports and corrections")}</summary>{meal.sourceText && <p className="health-original">{meal.sourceText}</p>}{meal.actualEntries.map(entry => <div key={entry.id}><p className="health-original">{entry.name}{" · "}{entry.quantity === 0 ? uiText("Not eaten (") + amount(0, entry.unit) + ")" : amount(entry.quantity, entry.unit)}{entry.sourceText ? '\n' + entry.sourceText : ''}</p><ActualNutritionDetails entry={entry}/>{entry.correctionHistory?.length > 0 && <details><summary>{uiText("Corrections to this intake record")}</summary>{entry.correctionHistory.map((previous, index) => <p className="health-original" key={index}>{previous.name}{" · "}{amount(previous.quantity, previous.unit)}{previous.sourceText ? '\n' + previous.sourceText : ''}</p>)}</details>}</div>)}{meal.reportHistory.map((report, index) => <p className="health-original" key={index}>{report.sourceText || uiText("No original wording included")}{report.actualTime ? uiText("\nActual time: ") + report.actualTime : report.actualTimeText ? '\n' + report.actualTimeText : ''}</p>)}</details>}
    {revisions.length > 0 && <details className="diet-actual"><summary>{uiText("Previous plan (")}{revisions.length})</summary>{revisions.map((entry, index) => <div key={index}><p className="diet-light-note">{entry.at}{" · "}{entry.previous.title}</p>{(entry.previous.plannedTime || entry.previous.plannedTimeText) && <p className="diet-light-note">{[entry.previous.plannedTime, entry.previous.plannedTimeText].filter(Boolean).join(" · ")}</p>}<FoodLines lines={entry.previous.plannedItems}/>{entry.previous.plannedItems.filter(line => line.sourceText).map(line => <p className="health-original" key={line.id}>{line.sourceText}</p>)}</div>)}</details>}
    <div className="diet-meal-footer"><p>{layout ? uiText("Meal arrangement only. Original intake records and daily nutrition are unchanged.") : execution.mode === 'actual' ? uiText("Displays reported foods; original plans and corrections are retained.") : execution.mode === 'partial' ? uiText("Only reported amounts count as actual; the rest remains planned.") : uiText("Menu edits and checks do not deduct stock immediately. Scheduled settlement uses only saved checked portions and reported intake.")}</p></div>
  </section>;
}


function NutritionEvidence({ snapshot }: { snapshot: NutritionSnapshot }) {
  if (!snapshot) return <p className="health-original">{uiText("No nutrition snapshot")}</p>;
  const value = snapshot.nutrition;
  const labels: Record<string, string> = { label: uiText("Label"), recipe: uiText("Recipe calculation"), estimate: uiText("Estimate"), unknown: uiText("Not provided") };
  return <div><p className="health-original">{snapshot.name}{value.basisAmount > 0 ? uiText(" · Per ") + amount(value.basisAmount, value.basisUnit) : uiText(" · Nutrition basis not provided")}{'\n'}{(['kcal', 'protein', 'carbs', 'fat'] as const).map(key => ({ kcal: uiText("Calories"), protein: uiText("Protein"), carbs: uiText("Carbs"), fat: uiText("Fat") }[key]) + ": " + (value[key] === null ? uiText("Not provided") : number(value[key]) + (key === 'kcal' ? uiText(" kcal") : ' g')) + " (" + (labels[value.nutrientSources?.[key] ?? value.source] ?? uiText("Not provided")) + ")").join(" · ")}</p>{value.sourceText && <p className="health-original">{value.sourceText}</p>}{value.sourceNote && <p className="health-original">{value.sourceNote}</p>}</div>;
}

function ActualNutritionDetails({ entry }: { entry: { nutritionSnapshot: NutritionSnapshot; nutritionCorrectionHistory?: { at: string; sourceText: string; previous: NutritionSnapshot }[] } }) {
  const history = entry.nutritionCorrectionHistory ?? [];
  if (!history.length) return null;
  return <details><summary>{uiText("Nutrition corrections and sources (")}{history.length})</summary><p className="diet-light-note">{uiText("Current nutrition source")}</p><NutritionEvidence snapshot={entry.nutritionSnapshot}/>{history.map((change, index) => <div key={index}><p className="diet-light-note">{change.at}{uiText(" · Before correction")}</p><p className="health-original">{change.sourceText}</p><NutritionEvidence snapshot={change.previous}/></div>)}</details>;
}
