"use client";
import { uiText, uiLocale, getUiLanguage } from '@/lib/ui-language.mjs';

import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { unitLabel, storageLabel } from '@/lib/english-display.mjs';
import { ArrowRightLeft, Check, ChevronDown, Loader2, MoreHorizontal, Plus, X } from 'lucide-react';
import type { DietPlan, MealPlanPatch } from '@/lib/diet-types';
import type { FoodItem } from '@/lib/inventory-types';
import { nutritionTotalsFromLines, transferredFoodRemainders, type PlanNutritionTotal } from '@/lib/diet-nutrition.mjs';
import { intakeDraftView, type IntakeDraftMeal } from '@/lib/intake-draft.mjs';
import { buildChecklistAction, canReceiveChecklistFood, groupChecklistRows, nextChecklistMealId, type ChecklistAction, type ChecklistGroup } from '@/lib/checklist-actions.mjs';
import { isPersonalFoodChecked } from '@/lib/personal-food-checklist.mjs';
import { personalFoodChecklistView, previewChecklistAmount, extraReportedFoods, type ReportedExtra } from '@/lib/personal-food-view.mjs';
import { previewFoodPlanSync } from '@/lib/sync-food-plan.mjs';
import { previewChecklistConfirmation, type ChecklistConfirmationInput, type ChecklistAccountingContext } from '@/lib/checklist-confirmation.mjs';
import { canonicalLocalDate } from '@/lib/calendar-date.mjs';
import { foodLayoutFingerprint } from '@/lib/food-layout.mjs';
import { groupMealRecipeRows } from '@/lib/meal-recipe-groups-view.mjs';
import RecipePortionEditor from './recipe-portion-editor';
import './day-food-checklist.css';

type Latest = { plan: DietPlan; items: FoodItem[]; revision: number };
export type DayFoodChecklistProps = Latest & {
  active?: boolean; hasLocalDraft?: boolean; automaticSettlement?: boolean;
  accountingContext?: ChecklistAccountingContext;
  busy: boolean; error?: string; mutate: (action: string, payload: Record<string, unknown>, message: string) => Promise<boolean>;
  refresh: () => Promise<unknown>; getLatest?: () => Latest | null; onOpenAdvanced?: () => void; onAddFood?: (mealId:string)=>void;
};
type PersonalCheck = {type:'personal_check';mealId:string;lineIds:string[];checked:boolean};
type LayoutMove = {type:'move_layout';fromMealId:string;lineIds:string[];toMealId:string;actual?:boolean};
type ChangeAmount = { type:'change_amount'; fromMealId:string; lineIds:string[]; patch:MealPlanPatch; expectedRevision:number };
type UiAction = Extract<ChecklistAction,{type:'move_remaining'}> | PersonalCheck | LayoutMove | ChangeAmount;
type QueueEntry = { action: UiAction; operationId: string; draftId: string; payload?: Record<string, unknown> };
type Editor = { mealId: string; displayMealId:string; groupId: string; lineIds:string[]; baseFingerprint: string; mode: 'split' | 'portion'; incoming:boolean; quantity: string; moveQuantity: string; targetMealId: string };
type Drag = { mealId:string; sourceMealId:string; id:string; lineIds:string[]; name:string; amountText:string; recipe:boolean; actual?:boolean; x:number; y:number; targetMealId:string|null; moved:boolean };
const slots: Record<string, string> = { breakfast: uiText("Breakfast"), lunch: uiText("Lunch"), snack: uiText("Snack"), dinner: uiText("Dinner"), other: uiText("Other") };
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const n = (value: number, digits = 1) => new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: digits }).format(value);
const unit = (value: string) => unitLabel(value);
const amount = (value: number | null, u: string) => finite(value) ? n(value, 3) + ' ' + unitLabel(u, value) : uiText("Needs review");
const mealName = (meal: { slot: string; title?: string } | undefined) => meal ? slots[meal.slot] ?? meal.title ?? uiText("Other") : uiText("Next meal");
const key = (mealId: string, lineId: string) => JSON.stringify([mealId, lineId]);
function total(totals: readonly PlanNutritionTotal[], name: PlanNutritionTotal['key']) {
  const value = totals.find(value => value.key === name);
  if (!value || value.partial || !finite(value.value)) return uiText("Unknown");
  return (value.estimated ? '≈' : '') + n(value.value, name === 'kcal' ? 0 : 1);
}
function shortName(group: Pick<ChecklistGroup, 'name' | 'itemId'>, items: readonly FoodItem[]) {
  const item = items.find(item => item.id === group.itemId), original = group.name;
  const chinese = getUiLanguage() === 'zh-CN';
  const aliases = item?.aliases ?? [];
  const alias = chinese ? aliases.find(value => /[\u3400-\u9fff]/.test(value) && value.length <= 18)
    : aliases.find(value => /[A-Za-z]/.test(value) && !/[\u3400-\u9fff]/.test(value) && value.length <= 40);
  const withoutPackage = (value: string) => value.replace(/\d+(?:\.\d+)?\s*(?:kg|g|ml|l|lbs?)(?:装|袋|盒|瓶)?/gi, '').trim();
  let text = withoutPackage(alias || original.replace(/（[^）]*）|\([^)]*\)/g, '').trim());
  if (item?.brand && text.toLowerCase().startsWith(item.brand.toLowerCase() + ' ')) text = text.slice(item.brand.length).trim();
  if (chinese && !alias && !/[\u3400-\u9fff]/.test(text)) {
    // Keep a bilingual label's descriptive part. Never use a package count as a food name.
    const label = original.match(/[（(]([^()（）]*[\u3400-\u9fff][^()（）]*)[)）]/)?.[1].split(/[,，;；]/)[0];
    if (label && !/^\s*[\d.]+\s*(?:[个盒片袋条瓶份]|[kmg])/i.test(label)) text = withoutPackage(label) || text;
  }
  if (chinese && /[\u3400-\u9fff]/.test(text)) text = text.replace(/^[A-Za-z][A-Za-z'’.\s-]+\s*(?=[\u3400-\u9fff])/, '');
  const description = [original, ...(item?.aliases ?? []), item?.brand ?? ''].join(' ');
  if (/croissant|可颂|牛角/i.test(description)) {
    text = /chocolate|巧克力/i.test(description) ? (/almond|杏仁/i.test(description) ? uiText("Almond chocolate croissant") : uiText("Chocolate croissant")) : /butter|黄油/i.test(description) ? uiText("Butter croissant") : uiText("Croissant");
  } else if (/yog[ou]rt|酸奶|酸乳/i.test(description)) {
    const brand = /\boikos\b/i.test(description) ? 'Oikos' : /\bPC\b/i.test(description) ? 'PC' : '';
    const fat = description.match(/\d+(?:\.\d+)?\s*%/)?.[0].replace(/\s/g, '') || (/无脂|零脂|脱脂/.test(description) ? '0%' : '');
    text = [brand, (fat ? fat + ' ' : '') + uiText("yogurt")].filter(Boolean).join(' ');
  } else if (/chocolate (chips|chunks)|巧克力豆|巧克力碎/i.test(description)) {
    const cocoa = description.match(/\b\d+(?:\.\d+)?\s*%/)?.[0].replace(/\s/g, '');
    text = [cocoa, uiText("Chocolate chips")].filter(Boolean).join(' ');
  } else if (/cocoa powder|可可粉/i.test(description)) text = /无糖|unsweetened/i.test(description) ? uiText("Unsweetened cocoa powder") : uiText("Cocoa powder");
  else if (/whey|乳清/i.test(description)) text = /chocolate|巧克力/i.test(description) ? uiText("Chocolate whey") : uiText("Whey protein");
  else if (/broccoli|西兰花/i.test(description)) text = /frozen|冷冻/i.test(description) ? uiText("Frozen broccoli") : uiText("Broccoli");
  else if (/mixed\s+garden\s+vegetables|mixed\s+vegetables|冷冻杂蔬|冷冻混合蔬菜/i.test(description)) text = /frozen|冷冻/i.test(description) ? uiText("Frozen mixed vegetables") : uiText("Mixed vegetables");
  else if (!/面包|吐司/.test(text) && /whole\s*wheat|全麦/i.test(description) && (/bread|pan\s+bread/i.test(description) || item?.category === 'bread')) text = uiText("Whole wheat bread");
  else if (/chopped spinach/i.test(description)) text = uiText("Chopped spinach");
  else if (/whole leaf spinach/i.test(description)) text = uiText("Whole leaf spinach");
  else if (/mixed sweet peppers/i.test(description)) text = uiText("Sweet peppers");
  else if (/\brice\b|米饭/i.test(description) && !/\brice (flour|cakes?|noodles?|vinegar|paper|milk|oil|crackers?)\b/i.test(description)) text = uiText("Rice");
  else if (/\beggs?\b|鸡蛋/i.test(description) && !/\begg (whites?|yolks?|noodles?)\b/i.test(description)) text = uiText("Eggs");
  const date = item?.category === 'prepared' ? original.match(/\d{4}[-/.](\d{1,2})[-/.](\d{1,2})/) : null;
  if (date) text = text.replace(date[0], '').trim();
  return (text || original).slice(0, 28) + (date ? '·' + Number(date[1]) + '/' + Number(date[2]) : '');
}
function actionKeys(action: UiAction) {
  const mealId = action.type === 'personal_check' ? action.mealId : action.fromMealId;
  if (action.type === 'move_layout' && action.actual) return action.lineIds.map(id => extraKey(mealId, id));
  return action.lineIds.map(id => key(mealId, id));
}
const extraKey = (mealId: string, id: string) => JSON.stringify(['actual', mealId, id]);
type ChecklistSection = {kind:'recipe'|'food';id:string;groupId?:string;sourceMealId:string;name:string;lineIds:string[];groups:ChecklistGroup[];energy?:string};
function checklistSections(plan:DietPlan,meal:IntakeDraftMeal):ChecklistSection[] {
  const origins=new Map<string,typeof meal.rows>();
  for(const row of meal.rows){const origin=(row as {sourceMealId?:string}).sourceMealId??meal.id;const list=origins.get(origin)??[];list.push(row);origins.set(origin,list);}
  return [...origins].flatMap(([sourceMealId,sourceRows])=>{
  const source=plan.meals.find(source=>source.id===sourceMealId);if(!source)return [];
  const rows=plan.foodLayoutOverrides?.length?sourceRows.map(row=>({...row,sourceMealId})):sourceRows;
  const sections=groupMealRecipeRows(source,rows),looseRows=sections.filter(section=>section.kind==='food').flatMap(section=>section.rows);
  const loose=groupChecklistRows({...meal,rows:looseRows}),seen=new Set<string>();
  return sections.flatMap<ChecklistSection>(section=>{
    if(section.kind==='recipe'){
      const groups=groupChecklistRows({...meal,rows:section.rows}).map(group=>({...group,sourceMealId,id:JSON.stringify(['recipe',section.id,group.id])}));
      const ingredients = source.plannedItems.filter(line => section.lineIds.includes(line.id));
      const kcal = nutritionTotalsFromLines(ingredients.map(line => ({
        quantity: line.quantity, unit: line.unit, snapshot: line.nutritionSnapshot, supplement: false
      }))).find(entry => entry.key === 'kcal');
      const energy = kcal && !kcal.partial && finite(kcal.value)
        ? (kcal.estimated ? '≈' : '') + n(kcal.value,0) + uiText(" kcal") : uiText("Calories unknown");
      return [{...section,id:sourceMealId===meal.id?section.id:JSON.stringify([sourceMealId,section.id]),groupId:section.groupId??section.id,sourceMealId,groups,energy}];
    }
    const group=loose.find(group=>group.lineIds.includes(section.rows[0].lineId));
    if(!group||seen.has(group.id))return [];
    seen.add(group.id);return [{kind:'food' as const,id:group.id,sourceMealId,name:group.name,lineIds:group.lineIds,groups:[{...group,sourceMealId}]}];
  });
  });
}

export default function DayFoodChecklist({ plan, items, revision, busy, error = '', mutate, refresh, getLatest, onOpenAdvanced, onAddFood, active = true, hasLocalDraft = false, accountingContext, automaticSettlement = false }: DayFoodChecklistProps) {
  const latestRef = useRef<Latest>({ plan, items, revision }); latestRef.current = { plan, items, revision };
  const apiRef = useRef({ mutate, refresh, getLatest }); apiRef.current = { mutate, refresh, getLatest };
  const queueRef = useRef<QueueEntry[]>([]), runningRef = useRef(false), mountedRef = useRef(true);
  const [queued, setQueued] = useState<QueueEntry[]>([]), [saving, setSaving] = useState(false), [paused, setPaused] = useState(false);
  const [localError, setLocalError] = useState(''), [notice, setNotice] = useState(''), [editor, setEditor] = useState<Editor | null>(null);
  const [dayTotalsOpen, setDayTotalsOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<ChecklistConfirmationInput | null>(null);
  const [openRecipes,setOpenRecipes]=useState<string[]>([]);
  const [openExtra, setOpenExtra] = useState('');
  const [recipeEditor,setRecipeEditor]=useState<{mealId:string;groupId:string}|null>(null);
  const [drag, setDrag] = useState<Drag | null>(null), dragRef = useRef<Drag | null>(null);
  const longPress = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; lift: () => void } | null>(null), ignoreClickRef = useRef(false);
  const dragPointer = useRef<{ element: HTMLElement; pointerId: number; pointerType: string } | null>(null);
  const gestureRef = useRef({ updateDrag, finishDrag, cancelDrag, cancelLongPress }); gestureRef.current = { updateDrag, finishDrag, cancelDrag, cancelLongPress };
  const editHeading = useId(), totalsHeading = useId(), dialogRef = useRef<HTMLDivElement>(null), totalsRef = useRef<HTMLDivElement>(null);
  const readOnly = plan.status === 'cancelled', closed = plan.status === 'closed_with_actuals';
  const blocked = readOnly || paused || busy && !saving;
  const draftPending = !!plan.intakeDraft || hasLocalDraft;
  const allocationBlocked = blocked || draftPending;
  const confirmationBlocked = allocationBlocked || closed || saving || busy || queued.length > 0;
  const view = useMemo(() => personalFoodChecklistView(plan, items, checkedForLine), [plan, items, queued]);
  const sectionsByMeal=useMemo(()=>new Map(view.meals.map(meal=>[meal.id,checklistSections(plan,meal)])),[view,plan]);
  const extrasByMeal = useMemo(() => extraReportedFoods(plan), [plan]);
  const sourceMeals=view.sourceMeals??view.meals;
  const hasChecks = sourceMeals.some(meal => meal.rows.some(row => checkedForLine(meal.id, row.lineId)));
  const closedLines = useMemo(() => {
    const ids = new Set<string>();
    for (const source of plan.meals.filter(meal => meal.state === 'completed')) {
      const incoming = transferredFoodRemainders(plan.id,source);
      for (const line of source.plannedItems) {
        if (!incoming.some(row => row.id === line.id && row.quantity !== 0)) ids.add(key(source.id,line.id));
      }
    }
    return ids;
  }, [plan]);
  const pending = new Set(queued.flatMap(entry => actionKeys(entry.action)));
  const editMeal = editor ? sourceMeals.find(meal => meal.id === editor.mealId) : undefined;
  const editGroup = editor ? sectionsByMeal.get(editor.displayMealId)?.flatMap(section=>section.groups)
    .find(group => group.id === editor.groupId && group.sourceMealId === editor.mealId) : undefined;
  const nextMeal = editor ? sourceMeals.find(meal => meal.id === editor.targetMealId) : undefined;
  const editQuantity = editor?.quantity.trim() ? Number(editor.quantity) : NaN;
  const moveQuantity = editor?.moveQuantity.trim() ? Number(editor.moveQuantity) : NaN;
  const portion = editor && editGroup ? previewChecklistAmount(plan, editor.mealId, editGroup, editQuantity) : null;
  // Transfers occur in physical meals. Never withdraw from an unrelated dish
  // or from a line merely dragged into the selected meal for display.
  const incomingGroup = editor && nextMeal && editGroup ? sectionsByMeal.get(nextMeal.id)
    ?.filter(section => section.kind === 'food' && section.sourceMealId === nextMeal.id)
    .flatMap(section => section.groups).find(group => group.itemId === editGroup.itemId && group.unit === editGroup.unit
      && (group.itemId !== null || group.name === editGroup.name) && group.canEdit && !!group.remainingQuantity) : undefined;
  const transferGroup = editor?.incoming ? incomingGroup : editGroup;
  const movable = transferGroup?.remainingQuantity;
  const moveValid = finite(movable) && finite(moveQuantity) && moveQuantity > 0 && moveQuantity <= movable;
  const editorStale = !!editor && (editor.baseFingerprint !== view.baseFingerprint || JSON.stringify(editor.lineIds)!==JSON.stringify(editGroup?.lineIds));
  const mealColumns: typeof view.meals[] = [[], []];
  view.meals.forEach((meal, index) => {
    const column = meal.slot === 'breakfast' || meal.slot === 'snack' ? 0 : meal.slot === 'lunch' || meal.slot === 'dinner' ? 1 : index % 2;
    mealColumns[column].push(meal);
  });

  useEffect(() => {
    mountedRef.current = true;
    if (typeof document === 'undefined') return () => { mountedRef.current = false; };
    // Leave ordinary swipes alone. Once a row is held and lifted, cancel native
    // panning so iPhone touch movement keeps carrying the selected food.
    function touchMove(event: TouchEvent) {
      if (!dragRef.current || !event.touches[0]) return;
      if (event.cancelable) event.preventDefault();
      gestureRef.current.updateDrag(event.touches[0].clientX, event.touches[0].clientY);
    }
    function touchEnd() { if (dragRef.current) gestureRef.current.finishDrag(); }
    function touchCancel() { gestureRef.current.cancelDrag(); gestureRef.current.cancelLongPress(); }
    function keyboard(event: KeyboardEvent) { if (event.key === 'Escape') { gestureRef.current.cancelDrag(); gestureRef.current.cancelLongPress(); } }
    document.addEventListener('touchmove', touchMove, { passive: false });
    document.addEventListener('touchend', touchEnd);
    document.addEventListener('touchcancel', touchCancel);
    document.addEventListener('keydown', keyboard);
    return () => {
      mountedRef.current = false; if (longPress.current) clearTimeout(longPress.current.timer);
      document.removeEventListener('touchmove', touchMove); document.removeEventListener('touchend', touchEnd);
      document.removeEventListener('touchcancel', touchCancel); document.removeEventListener('keydown', keyboard);
      if (dragPointer.current?.element.hasPointerCapture?.(dragPointer.current.pointerId)) dragPointer.current.element.releasePointerCapture(dragPointer.current.pointerId);
    };
  }, []);
  useEffect(() => {
    if (!editor && !dayTotalsOpen) return;
    const activeDialog = editor ? dialogRef : totalsRef;
    const previous = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; activeDialog.current?.focus();
    function keyboard(event: KeyboardEvent) {
      if (event.key === 'Escape') { setEditor(null); setDayTotalsOpen(false); }
      if (event.key !== 'Tab') return;
      const fields = activeDialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled])');
      if (!fields?.length) return;
      const first = fields[0], last = fields[fields.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === activeDialog.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', keyboard);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', keyboard); previous?.focus(); };
  }, [!!editor, dayTotalsOpen]);
  useEffect(() => { setDayTotalsOpen(false); setSyncOpen(false); setConfirmation(null); setEditor(null); setOpenRecipes([]); setRecipeEditor(null); setOpenExtra(''); }, [plan.id, plan.date]);
  useEffect(() => {
    if (!active) { setDayTotalsOpen(false); setSyncOpen(false); setConfirmation(null); setEditor(null); setRecipeEditor(null); cancelLongPress(); cancelDrag(); }
  }, [active]);

  function reviewIntake(input: ChecklistConfirmationInput) {
    if (confirmationBlocked || runningRef.current || queueRef.current.length || input.scope === 'checked' && !hasChecks) return;
    cancelLongPress(); cancelDrag(); setConfirmation(input);
  }
  function reviewCorrections() {
    setEditor(null); setSyncOpen(false); setConfirmation(null);
    onOpenAdvanced?.();
  }

  function syncQueue() { if (mountedRef.current) setQueued([...queueRef.current]); }
  async function processQueue() {
    if (runningRef.current) return;
    runningRef.current = true; setSaving(true); setPaused(false); setLocalError('');
    try {
      while (queueRef.current.length) {
        const entry = queueRef.current[0];
        if (!entry.payload) {
          const latest = apiRef.current.getLatest?.() ?? latestRef.current;
          if (latest.plan.id !== plan.id || latest.plan.date !== plan.date) throw new Error(uiText("The date changed. Return to the original date to review the pending action."));
          if (entry.action.type === 'change_amount') {
            entry.payload = { ...entry.action.patch, expectedRevision:entry.action.expectedRevision, operationId:entry.operationId };
          } else if (entry.action.type === 'personal_check') {
            entry.payload = {planId:latest.plan.id,mealId:entry.action.mealId,lineIds:entry.action.lineIds,checked:entry.action.checked,
              expectedRevision:latest.revision,operationId:entry.operationId};
          } else if (entry.action.type === 'move_layout') {
            const move=entry.action;
            entry.payload = {planId:latest.plan.id,moves:move.lineIds.map(sourceId=>({sourceMealId:move.fromMealId,sourceKind:move.actual?'actual':'planned',sourceId,targetMealId:move.toMealId})),
              expectedFingerprint:foodLayoutFingerprint(latest.plan),expectedRevision:latest.revision,operationId:entry.operationId};
          } else {
            const result = buildChecklistAction(latest.plan, latest.items, entry.action, { draftId: entry.draftId });
            if (result.noChange) { queueRef.current.shift(); syncQueue(); continue; }
            entry.payload = { planId: latest.plan.id, draft: result.draft, expectedDraftVersion: result.expectedDraftVersion,
              expectedRevision: latest.revision, operationId: entry.operationId };
          }
        }
        const mutation = { personal_check: 'set_food_personal_check', move_layout: 'set_food_layout',
          change_amount: 'patch_meal_plan', move_remaining: 'apply_checklist_intake' };
        const success = await apiRef.current.mutate(mutation[entry.action.type], entry.payload, '');
        if (!success) throw new Error(uiText("Saving has not been confirmed. Review before retrying."));
        queueRef.current.shift(); syncQueue();
        if (mountedRef.current) setNotice(entry.action.type === 'change_amount' ? uiText("Planned amount updated. Inventory unchanged.")
          : entry.action.type === 'move_layout' ? uiText("Meal layout saved; intake and inventory unchanged")
          : entry.action.type === 'move_remaining' ? uiText("Meal allocation updated; inventory unchanged")
          : entry.action.checked ? uiText("Personal check saved") : uiText("Personal check cleared"));
      }
    } catch (cause) {
      if (mountedRef.current) { setLocalError(cause instanceof Error ? uiText(cause.message) : uiText("Saving has not been confirmed. Refresh to verify.")); setPaused(true); }
    } finally { runningRef.current = false; if (mountedRef.current) setSaving(false); }
  }
  function enqueue(action: UiAction) {
    const simple = action.type === 'personal_check' || action.type === 'move_layout';
    if ((simple ? blocked : allocationBlocked) || paused || action.type!=='personal_check' && queueRef.current.some(entry => JSON.stringify(entry.action) === JSON.stringify(action))) return;
    queueRef.current.push({ action, operationId: crypto.randomUUID(), draftId: crypto.randomUUID() }); syncQueue();
    setNotice(''); void processQueue();
  }
  async function retry() { await apiRef.current.refresh(); await processQueue(); }
  async function reloadLatest() {
    await apiRef.current.refresh(); queueRef.current = []; syncQueue(); setPaused(false); setLocalError(''); setNotice(uiText("Latest records loaded. Review before continuing."));
  }
  function openEditor(displayMealId: string, group: ChecklistGroup) {
    cancelLongPress();
    const mealId = group.sourceMealId ?? displayMealId;
    const target = nextChecklistMealId(intakeDraftView(plan,items,null), mealId);
    const canResize = previewChecklistAmount(plan, mealId, group, NaN) !== null;
    setEditor({ mealId, displayMealId, groupId: group.id, lineIds:[...group.lineIds], baseFingerprint: view.baseFingerprint,
      mode: canResize || !target ? 'portion' : 'split', incoming: false,
      quantity: String(group.plannedQuantity ?? ''), moveQuantity: String(group.remainingQuantity ?? ''), targetMealId: target ?? '' });
  }
  function cancelLongPress() { if (longPress.current) clearTimeout(longPress.current.timer); longPress.current = null; }
  function pressStart(event: ReactPointerEvent, mealId: string, group: ChecklistGroup) {
    startLayoutPress(event,{mealId,sourceMealId:group.sourceMealId??mealId,id:group.id,lineIds:group.lineIds,name:shortName(group,items),amountText:amount(group.plannedQuantity,group.unit),recipe:false});
  }
  function pressRecipeStart(event:ReactPointerEvent,mealId:string,section:ChecklistSection,portionLabel:string){
    startLayoutPress(event,{mealId,sourceMealId:section.sourceMealId,id:section.id,lineIds:section.lineIds,name:section.name,amountText:portionLabel,recipe:true});
  }
  function startLayoutPress(event:ReactPointerEvent,selection:Omit<Drag,'x'|'y'|'targetMealId'|'moved'>){
    if (event.button !== 0 || event.isPrimary === false) return;
    ignoreClickRef.current = false; cancelLongPress();
    if (blocked || !selection.lineIds.length || selection.lineIds.some(id => pending.has((selection.actual ? extraKey : key)(selection.sourceMealId, id)))) return;
    const element = event.currentTarget as HTMLElement, pointerId = event.pointerId, pointerType = event.pointerType;
    const x = event.clientX, y = event.clientY;
    const lift = () => {
      ignoreClickRef.current = true; cancelLongPress();
      dragPointer.current = { element, pointerId, pointerType };
      element.setPointerCapture?.(pointerId);
      const initial = { ...selection, x, y, targetMealId: null, moved: false };
      dragRef.current = initial; setDrag(initial);
    };
    longPress.current = { x, y, lift, timer: setTimeout(lift, 380) };
  }
  function pressMove(event: ReactPointerEvent) {
    if (dragRef.current) { event.preventDefault(); updateDrag(event.clientX, event.clientY); return; }
    if (longPress.current && Math.hypot(event.clientX - longPress.current.x, event.clientY - longPress.current.y) > 8) {
      if (event.pointerType === 'mouse') { longPress.current.lift(); event.preventDefault(); updateDrag(event.clientX, event.clientY); }
      else { ignoreClickRef.current = true; cancelLongPress(); }
    }
  }
  function pressEnd() { cancelLongPress(); if (dragRef.current) finishDrag(); }
  function completeItem(mealId: string, group: ChecklistGroup) {
    cancelLongPress();
    if (ignoreClickRef.current) { ignoreClickRef.current = false; return; }
    enqueue({type:'personal_check',mealId:group.sourceMealId??mealId,lineIds:group.lineIds,checked:!checkedForGroup(mealId,group)});
  }
  function checkedForLine(mealId:string,lineId:string) {
    let checked = isPersonalFoodChecked(plan,mealId,lineId);
    for (const { action } of queueRef.current) {
      if(action.type === 'personal_check' && action.mealId === mealId && action.lineIds.includes(lineId)) checked=action.checked;
    }
    return checked;
  }
  function checkedForGroup(mealId: string, group: ChecklistGroup) {return group.lineIds.length>0&&group.lineIds.every(lineId=>checkedForLine(group.sourceMealId??mealId,lineId));}
  function mixedForGroup(mealId:string,group:ChecklistGroup) {return !checkedForGroup(mealId,group)&&group.lineIds.some(lineId=>checkedForLine(group.sourceMealId??mealId,lineId));}
  function updateDrag(x: number, y: number) {
    const current = dragRef.current; if (!current) return;
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-checklist-meal]');
    const latest = apiRef.current.getLatest?.() ?? latestRef.current;
    const candidate = element?.closest<HTMLElement>('[data-checklist-plan]')?.dataset.checklistPlan === latest.plan.id ? element.dataset.checklistMeal ?? null : null;
    const eligible = latest.plan.meals.some(meal => meal.id === candidate);
    const target = eligible ? candidate : null;
    const moved = current.moved || Math.hypot(x - current.x, y - current.y) > 6;
    const next = { ...current, x, y, targetMealId: target !== current.mealId ? target : null, moved };
    dragRef.current = next; setDrag(next);
    if (y < 75) window.scrollBy(0, -12);
    else if (y > window.innerHeight - 75) window.scrollBy(0, 12);
  }
  function cancelDrag() {
    dragRef.current = null; setDrag(null);
    const pointer = dragPointer.current; dragPointer.current = null;
    if (pointer?.element.hasPointerCapture?.(pointer.pointerId)) pointer.element.releasePointerCapture(pointer.pointerId);
  }
  function finishDrag() {
    const current = dragRef.current; dragRef.current = null; setDrag(null);
    cancelDrag();
    if (current?.moved && current.targetMealId) {
      setOpenExtra('');
      enqueue({ type: 'move_layout', fromMealId: current.sourceMealId, lineIds: current.lineIds, toMealId: current.targetMealId, actual: current.actual });
    }
  }
  function saveEdit() {
    if (!editor || !editGroup || editorStale || allocationBlocked || saving || closed) return;
    if (editor.mode === 'split') {
      if (!moveValid || !transferGroup || !nextMeal) return;
      enqueue({ type: 'move_remaining', fromMealId: editor.incoming ? nextMeal.id : editor.mealId,
        lineIds: transferGroup.lineIds, toMealId: editor.incoming ? editor.mealId : nextMeal.id, quantity: moveQuantity });
      setEditor(null); return;
    }
    if (!portion?.patch) return;
    enqueue({ type: 'change_amount', fromMealId: editor.mealId, lineIds: editGroup.lineIds, patch: portion.patch, expectedRevision: revision });
    setEditor(null);
  }

  function renderFoodGroup(meal:IntakeDraftMeal,group:ChecklistGroup) {
          const sourceMealId=group.sourceMealId??meal.id;
          const queuedForGroup = group.lineIds.some(id => pending.has(key(sourceMealId, id)));
          const checked = checkedForGroup(meal.id, group);
          const mixed = mixedForGroup(meal.id,group);
          const label = shortName(group, items), displayed = group.plannedQuantity;
          const dragging = drag?.mealId === meal.id && !drag.recipe && drag.id === group.id;
          return <li key={group.id} data-source-meal={sourceMealId} data-source-lines={JSON.stringify(group.lineIds)} className={'food-check-row' + (checked ? ' is-eaten' : '') + (queuedForGroup ? ' is-pending' : '') + (dragging ? ' is-dragging' : '')}>
            <button type="button" className="food-row-main" role="checkbox" aria-checked={mixed?'mixed':checked} aria-busy={queuedForGroup} aria-label={(checked ? uiText("Uncheck ") : uiText("Check ")) + mealName(meal) + " · " + label} disabled={blocked} title={group.name} onClick={() => completeItem(meal.id, group)} onPointerDown={event => pressStart(event, meal.id, group)} onPointerMove={pressMove} onPointerUp={pressEnd} onPointerCancel={() => { cancelLongPress(); cancelDrag(); }} onLostPointerCapture={() => { if (dragRef.current) cancelDrag(); }} onContextMenu={event => event.preventDefault()}>
              <span className="food-row-box">{checked ? <Check size={13}/> : mixed?'−':null}</span><span className="food-row-name">{label}</span><strong>{amount(displayed, group.unit)}</strong>
            </button><button type="button" className="food-row-more" aria-label={uiText("Edit ") + mealName(meal) + " · " + label} title={uiText("Edit planned amount or move between meals")} disabled={allocationBlocked || queuedForGroup} onClick={() => openEditor(meal.id, group)}><MoreHorizontal size={15}/></button>
          </li>;

  }

  function renderExtra(meal: IntakeDraftMeal, extra: ReportedExtra) {
    const id = extraKey(extra.sourceMealId, extra.id);
    const name = shortName(extra, items);
    const display = amount(extra.quantity, extra.unit);
    const expanded = openExtra === id, waiting = pending.has(id);
    return <li key={id} className={'food-extra-row' + (drag?.actual && drag.id === id ? ' is-dragging' : '')}>
      <button type="button" className="food-extra-trigger" aria-expanded={expanded} title={extra.name}
        aria-label={uiText("Move reported food ") + mealName(meal) + ' · ' + name + ' ' + display}
        disabled={blocked || waiting || view.meals.length < 2} aria-busy={waiting}
        onPointerDown={event => startLayoutPress(event, { mealId: meal.id, sourceMealId: extra.sourceMealId, id, lineIds: [extra.id],
          name, amountText: display, recipe: false, actual: true })}
        onPointerMove={pressMove} onPointerUp={pressEnd} onPointerCancel={() => { cancelLongPress(); cancelDrag(); }}
        onLostPointerCapture={() => { if (dragRef.current) cancelDrag(); }} onContextMenu={event => event.preventDefault()}
        onClick={() => {
          cancelLongPress();
          if (ignoreClickRef.current) { ignoreClickRef.current = false; return; }
          setOpenExtra(expanded ? '' : id);
        }}>
        <span>{name}</span><strong>{display}</strong><ArrowRightLeft size={13} aria-hidden="true"/>
      </button>
      {expanded && <div className="food-extra-targets">
        <p>{uiText("Display only. Intake and stock stay unchanged.")}</p>
        {view.meals.filter(target => target.id !== meal.id).map(target =>
          <button key={target.id} type="button" disabled={blocked || waiting} onClick={() => {
            setOpenExtra('');
            enqueue({ type:'move_layout', fromMealId: extra.sourceMealId, lineIds:[extra.id], toMealId: target.id, actual:true });
          }}>{uiText("Show in ")}{mealName(target)}</button>)}
      </div>}
    </li>;
  }

  return <section className="food-checklist" data-checklist-plan={plan.id} aria-label={uiText("Daily food checklist")}>
    {!readOnly && !closed && (plan.dailySettlement || automaticSettlement) && <p className="food-settlement-note">
      {plan.dailySettlement
        ? uiText("Automatic settlement already ran. New checks do not rerun it. Report or correct any later intake.")
        : plan.intakeDraft
          ? uiText("A saved intake draft pauses automatic settlement for this day. Review it before the scheduled task runs.")
          : uiText("Automatic settlement counts only saved checked portions and reported intake. Overlapping amounts count once.")}
    </p>}
    <div className="food-checklist-plan-tools">
      <span className="food-checklist-status" role="status" title={uiText("Planned food checklist · excludes supplements")}>
        {saving ? <><Loader2 size={12} className="spin"/>{uiText("Saving")}{queued.length > 1 ? " · " + queued.length + uiText(" items") : ''}</>
          : notice || uiText("Checking food does not deduct stock immediately")}
      </span>
      <div className="food-checklist-actions">
        {draftPending && onOpenAdvanced
          ? <button type="button" className="food-intake-trigger" disabled={paused || busy || saving} onClick={reviewCorrections}>{uiText("Review intake draft")}</button>
          : !closed && !readOnly && <button type="button" className="food-intake-trigger" aria-haspopup="dialog" disabled={confirmationBlocked || !hasChecks}
            onClick={() => reviewIntake({ scope:'checked' })}>{uiText("Confirm checked foods")}</button>}
        <button type="button" className="food-plan-sync-trigger" aria-haspopup="dialog" aria-expanded={syncOpen} disabled={hasLocalDraft || paused || busy || saving || queued.length > 0} onClick={() => { cancelLongPress(); cancelDrag(); setSyncOpen(true); }}><ArrowRightLeft size={14}/>{plan.date === canonicalLocalDate() ? uiText("Sync today's plan") : uiText("Sync this day's plan")}</button>
      </div>
    </div>
    <div className="food-progress-strip" aria-label={uiText("Personal checklist progress")}><span>{uiText("Checked plan: ")}<strong>{total(view.totals.checked, 'kcal')}</strong>{uiText(" kcal")}</span><span>{uiText("Unchecked plan: ")}<strong>{total(view.totals.unchecked, 'kcal')}</strong>{uiText(" kcal")}</span><button type="button" className="food-day-trigger" aria-haspopup="dialog" aria-expanded={dayTotalsOpen} onClick={() => setDayTotalsOpen(value => !value)}>{uiText("Daily ingredients")}<ChevronDown size={12}/></button></div>
    {syncOpen && <FoodPlanSyncDialog plan={plan} items={items} revision={revision} busy={busy || saving || queued.length > 0} mutate={mutate} onClose={() => setSyncOpen(false)} onReviewDraft={() => { setSyncOpen(false); onOpenAdvanced?.(); }}/>}
    {confirmation && <ChecklistIntakeDialog plan={plan} items={items} revision={revision} input={confirmation} accountingContext={accountingContext}
      busy={confirmationBlocked} mutate={mutate} onClose={() => setConfirmation(null)}
      onReviewDraft={onOpenAdvanced ? reviewCorrections : undefined}
      onSuccess={() => { setNotice(uiText("Intake saved")); setConfirmation(null); }}/>}
    {draftPending && <div className="food-checklist-warning" role="status"><span>{hasLocalDraft
      ? uiText("Finish or discard your unsaved intake edits before confirming foods.")
      : uiText("An unsubmitted intake draft is saved. Personal checks and meal layout stay editable; review it before reporting actual intake.")}</span>
      {!onOpenAdvanced && <span>{uiText("Review intake draft")}</span>}</div>}
    {(error || localError) && <div className="food-checklist-warning" role="alert"><span>{error || localError}</span>{paused ? <><button type="button" onClick={() => void retry()}>{uiText("Retry same action")}</button><button type="button" onClick={() => void reloadLatest()}>{uiText("Load latest and cancel pending action")}</button></> : <button type="button" onClick={() => void refresh()}>{uiText("Refresh and review")}</button>}</div>}
    {plan.inventoryAccounting === 'pending_reconciliation' && <div className="food-checklist-warning" role="status">{uiText("Intake records are saved; some ingredient accounting needs review.")}<button type="button" onClick={onOpenAdvanced}>{uiText("View details")}</button></div>}
    <div className="food-meal-grid">{mealColumns.map((column, columnIndex) => <div className="food-meal-column" key={columnIndex} aria-label={columnIndex === 0 ? uiText("Breakfast and snack") : uiText("Lunch and dinner")}>{column.map(meal => {
      const source = plan.meals.find(entry => entry.id === meal.id)!,sections=sectionsByMeal.get(meal.id)??[],groups=sections.flatMap(section=>section.groups);
      const nutrition = view.mealTotals.find(value=>value.mealId===meal.id)!;
      const extras = extrasByMeal.get(meal.id) ?? [];
      const mealPending = groups.some(group=>group.lineIds.some(lineId=>pending.has(key(group.sourceMealId??meal.id,lineId))));
      const recorded = groups.length > 0 && groups.every(group=>group.lineIds.every(id=>closedLines.has(key(group.sourceMealId??meal.id,id))));
      const done = groups.length > 0 && groups.every(group => checkedForGroup(meal.id, group));
      const partlyChecked = !done&&groups.some(group=>group.lineIds.some(lineId=>checkedForLine(group.sourceMealId??meal.id,lineId)));
      const target = drag?.moved && drag.targetMealId === meal.id;
      return <section className={'food-meal-card' + (done ? ' is-complete' : '') + (target ? ' is-drop-target' : '') + (drag && meal.id !== drag.mealId ? ' can-receive-drag' : '')} key={meal.id} style={{ order: view.meals.indexOf(meal) }} data-checklist-meal={meal.id} aria-label={mealName(meal) + uiText(" plan")}>
        <header><div><h3>{mealName(meal)} <small>{source.plannedTime ?? ''}</small></h3><p><span className="food-meal-planned-label">{uiText("Planned food: ")}</span>{total(nutrition.totals, 'kcal')} kcal <span>· P{total(nutrition.totals, 'protein')} C{total(nutrition.totals, 'carbs')} F{total(nutrition.totals, 'fat')}</span></p></div><button type="button" role="checkbox" aria-checked={partlyChecked?'mixed':done} aria-busy={mealPending} className={'food-meal-check' + (done ? ' checked' : '')} disabled={blocked || !groups.length} onClick={() => {
          const checked = groups.every(group => checkedForGroup(meal.id, group));
          const origins=new Map<string,string[]>();
          for(const group of groups){const origin=group.sourceMealId??meal.id;origins.set(origin,[...(origins.get(origin)??[]),...group.lineIds]);}
          for(const [mealId,lineIds]of origins)enqueue({type:'personal_check',mealId,lineIds:[...new Set(lineIds)],checked:!checked});
        }} aria-label={done ? uiText("Uncheck ") + mealName(meal) : uiText("Check ") + mealName(meal)} title={done ? uiText("Uncheck meal") : uiText("Check meal")}><Check size={16}/><span>{done ? uiText("Checked") : uiText("Check meal")}</span></button></header>
        <ul>{sections.map(section=>{
          if(section.kind==='food')return renderFoodGroup(meal,section.groups[0]);
          const recipeKey=key(meal.id,section.id),expanded=openRecipes.includes(recipeKey),contentId=editHeading+'-recipe-'+encodeURIComponent(meal.id)+"-"+encodeURIComponent(section.id);
          const checked=section.lineIds.length>0&&section.lineIds.every(lineId=>checkedForLine(section.sourceMealId,lineId));
          const mixed=!checked&&section.lineIds.some(lineId=>checkedForLine(section.sourceMealId,lineId));
          const recipePending=section.lineIds.some(lineId=>pending.has(key(section.sourceMealId,lineId)));
          const recipeSource=plan.meals.find(meal=>meal.id===section.sourceMealId)?.recipeGroups?.find(group=>group.id===section.groupId);
          const recipePortion=recipeSource?.portion??1;
          const recipePortionLabel=recipeSource?.lineIds.length!==section.lineIds.length?uiText("Partial ingredients"):recipePortion===.5?uiText("Half portion"):recipePortion===1?uiText("Whole portion"):n(recipePortion,3)+uiText(" portions");
          return <li className={'food-recipe-row'+(checked?' is-marked':'')+(drag?.recipe&&drag.mealId===meal.id&&drag.id===section.id?' is-dragging':'')} key={'recipe:'+section.id} data-recipe-id={section.id}>
            <div className="food-recipe-heading"><button type="button" className="food-recipe-check" role="checkbox" aria-checked={mixed?'mixed':checked} aria-busy={recipePending} disabled={blocked} aria-label={(checked?uiText("Uncheck "):uiText("Check "))+mealName(meal)+uiText(" dish ")+section.name} title={uiText("Personal reminder only; does not indicate intake")} onClick={()=>enqueue({type:'personal_check',mealId:section.sourceMealId,lineIds:section.lineIds,checked:!checked})}><span className="food-row-box">{checked?<Check size={13}/>:mixed?'−':null}</span></button><button type="button" className="food-recipe-toggle" aria-expanded={expanded} aria-controls={contentId} aria-label={(expanded?uiText("Collapse "):uiText("Expand "))+mealName(meal)+" · "+section.name+uiText(" recipe")} title={uiText("Hold or drag to move the whole recipe")} onPointerDown={event=>pressRecipeStart(event,meal.id,section,recipePortionLabel)} onPointerMove={pressMove} onPointerUp={pressEnd} onPointerCancel={()=>{cancelLongPress();cancelDrag();}} onLostPointerCapture={()=>{if(dragRef.current)cancelDrag();}} onContextMenu={event=>event.preventDefault()} onClick={()=>{cancelLongPress();if(ignoreClickRef.current){ignoreClickRef.current=false;return;}setOpenRecipes(values=>expanded?values.filter(value=>value!==recipeKey):[...values,recipeKey]);}}><span>{section.name}<small>{recipePortionLabel}{" · "}{section.groups.length}{uiText(" ingredients")}<span>{" · "}{section.energy}</span></small></span><ChevronDown size={14}/></button><button type="button" className="food-recipe-more" aria-label={uiText("Adjust ")+mealName(meal)+uiText(" recipe ")+section.name} title={uiText("Adjust whole recipe amount or allocation")} disabled={blocked||saving||queued.length>0} onClick={()=>{cancelLongPress();cancelDrag();setEditor(null);setRecipeEditor({mealId:section.sourceMealId,groupId:section.groupId??section.id});}}><MoreHorizontal size={15}/></button></div>
            <ul className="food-recipe-ingredients" id={contentId} hidden={!expanded} aria-label={section.name+uiText(" recipe ingredients")}>{section.groups.map(group=>renderFoodGroup(meal,group))}</ul>
          </li>;
        })}</ul>{!groups.length && !extras.length && <p className="food-meal-empty">{uiText("Food dragged from another meal")}</p>}
        {!!extras.length && <div className="food-extra-intake">
          <p>{uiText("Extra intake")}</p>
          <ul>{extras.map(extra => renderExtra(meal, extra))}</ul>
        </div>}
        {onAddFood&&<button type="button" className="food-meal-add" disabled={allocationBlocked||closed||saving||queued.length>0} aria-label={uiText("Add inventory food to ")+mealName(meal)} onClick={()=>onAddFood(meal.id)}><Plus size={13}/>{uiText("Add from inventory")}</button>}
        {recorded && <p className="food-meal-recorded">{uiText("Meal recorded")}</p>}
        {!recorded && !readOnly && !closed && source.state !== 'cancelled' && !!groups.length && <button type="button" className="food-meal-confirm" aria-haspopup="dialog"
          aria-label={uiText("Confirm entire meal") + " · " + mealName(meal)} disabled={confirmationBlocked}
          onClick={() => reviewIntake({ scope:'meal', mealId:meal.id })}>{uiText("Confirm entire meal")}</button>}
        {target && <div className="food-drop-label">{uiText("Release to move to ")}{mealName(meal)}</div>}
      </section>;
    })}</div>)}</div>
    {readOnly && <p className="food-checklist-readonly">{uiText("This day is cancelled. Reported intake is retained.")}</p>}
    {drag && <div className="food-drag-ghost" style={{ left: Math.max(8, Math.min(drag.x - 90, (typeof window === 'undefined' ? 390 : window.innerWidth) - 200)), top: Math.max(8, drag.y - 80) }}><strong>{drag.name}</strong> {drag.amountText}<small>{drag.targetMealId ? uiText("Release to move to ") + mealName(view.meals.find(meal => meal.id === drag.targetMealId)) : uiText("Drag to the target meal")}</small></div>}
    {recipeEditor&&<RecipePortionEditor key={plan.id+":"+recipeEditor.mealId+":"+recipeEditor.groupId} plan={plan} items={items} revision={revision} mealId={recipeEditor.mealId} groupId={recipeEditor.groupId} busy={busy||saving} mutate={mutate} onClose={()=>setRecipeEditor(null)}/>}
    {dayTotalsOpen && <div className="food-day-overlay" onPointerDown={event => { if (event.target === event.currentTarget) setDayTotalsOpen(false); }}><div className="food-day-dialog" role="dialog" aria-modal="true" aria-labelledby={totalsHeading} tabIndex={-1} ref={totalsRef}>
      <header><div><h2 id={totalsHeading}>{uiText("Daily ingredient totals")}</h2><p>{uiText("Matching food amounts combined")}</p></div><button type="button" className="food-day-close" aria-label={uiText("Close daily ingredient totals")} onClick={() => setDayTotalsOpen(false)}><X size={20}/><span>{uiText("Close")}</span></button></header>
      <div className="food-day-scroll"><div className="food-day-columns"><span>{uiText("Ingredient")}</span><span>{uiText("Daily")}</span><span>{uiText("Checked")}</span><span>{uiText("Unchecked")}</span></div>{view.dayRows.map((row, index) => <div className="food-day-total-row" key={row.itemId + ':' + index}><span>{shortName(row,items)}</span><strong>{amount(row.plannedQuantity, row.unit)}</strong><span>{amount(row.checkedQuantity, row.unit)}</span><strong>{amount(row.uncheckedQuantity, row.unit)}</strong></div>)}</div>
    </div></div>}
    {editor && editGroup && <div className="food-edit-overlay" onPointerDown={event => { if (event.target === event.currentTarget) setEditor(null); }}><div className="food-edit-sheet" role="dialog" aria-modal="true" aria-labelledby={editHeading} tabIndex={-1} ref={dialogRef}>
      <header><div><span>{mealName(editMeal)}</span><h2 id={editHeading}>{shortName(editGroup, items)}</h2></div><button type="button" className="icon-button" aria-label={uiText("Close food editor")} onClick={() => setEditor(null)}><X size={20}/></button></header>
      <p className="food-edit-original">{uiText("Planned: ")}{amount(editGroup.plannedQuantity, editGroup.unit)}{uiText(" · Personal check: ")}{checkedForGroup(editor.mealId,editGroup)?uiText("Checked"):uiText("Unchecked")}</p>
      {editorStale && <p className="food-checklist-warning" role="alert">{uiText("The menu or intake records changed. Close and reopen to edit the latest amounts.")}</p>}
      {editor.displayMealId !== editor.mealId && <p className="food-edit-note">
        {uiText("Displayed in ")}{mealName(view.meals.find(meal => meal.id === editor.displayMealId))}
        {uiText(" · Original meal ")}{mealName(editMeal)}
      </p>}
      {editGroup.canEdit && !closed && (portion || editor.targetMealId && !!editGroup.remainingQuantity) ? <>
        <div className="food-edit-tabs" role="tablist" aria-label={uiText("Food adjustment method")}>
          <button type="button" role="tab" aria-selected={editor.mode === 'portion'} disabled={!portion}
            onClick={() => setEditor({ ...editor, mode:'portion' })}>{uiText("Change daily amount")}</button>
          <button type="button" role="tab" aria-selected={editor.mode === 'split'} disabled={!editor.targetMealId}
            onClick={() => setEditor({ ...editor, mode:'split' })}><ArrowRightLeft size={14}/>{uiText("Move between meals")}</button>
        </div>
        {editor.mode === 'split' ? <>
          <label className="food-edit-amount">{uiText("Amount to move")}<div><input aria-label={uiText("Amount to move")}
            type="number" min="0" max={movable ?? undefined} step="any" inputMode="decimal" value={editor.moveQuantity}
            onChange={event => setEditor({ ...editor, moveQuantity: event.target.value })}/><span>{unit(editGroup.unit)}</span></div></label>
          <div className="food-split-quick">
            <button type="button" disabled={!movable} onClick={() => setEditor({ ...editor, moveQuantity: String(Math.round((movable ?? 0) * 5e5) / 1e6) })}>{uiText("Half portion")}</button>
            <button type="button" disabled={!movable} onClick={() => setEditor({ ...editor, moveQuantity:String(movable ?? '') })}>{uiText("All")}</button>
            <span>{uiText("Can move ")}{amount(movable ?? 0, editGroup.unit)}</span>
          </div>
          <label className="food-split-target">
            {editor.incoming ? uiText("Source meal") : uiText("Destination meal")}
            <select aria-label={editor.incoming ? uiText("Source meal") : uiText("Destination meal")} value={editor.targetMealId}
              onChange={event => setEditor({ ...editor, targetMealId: event.target.value })}>
              {sourceMeals.filter(meal => meal.id !== editor.mealId && canReceiveChecklistFood(meal))
                .map(meal => <option key={meal.id} value={meal.id}>{mealName(meal)}</option>)}
            </select>
          </label>
          {(incomingGroup || editor.incoming) && <button type="button" className="food-split-direction"
            onClick={() => setEditor({ ...editor, incoming:!editor.incoming, moveQuantity: String(
              (editor.incoming ? editGroup : incomingGroup)?.remainingQuantity ?? '') })}>
            <ArrowRightLeft size={14}/>{editor.incoming ? uiText("Move out of this meal") : uiText("Take from that meal")}
          </button>}
          {editor.incoming && !incomingGroup && <p className="food-checklist-warning">
            {uiText("No matching standalone food remains in this meal.")}</p>}
          <p className="food-edit-effect">{uiText("Changes this day only; the daily total stays the same.")}</p>
          <div className="food-edit-actions"><button type="button" className="button primary"
            disabled={allocationBlocked || saving || editorStale || !moveValid || !editor.targetMealId} onClick={saveEdit}>
            {uiText("Move to ")}{mealName(editor.incoming ? editMeal : nextMeal)}
          </button></div>
        </> : <>
          <label className="food-edit-amount">{uiText("Amount for this meal")}
            <div><input aria-label={uiText("Planned amount for this meal")} type="number" min={portion?.minimum ?? 0} step="any"
              inputMode="decimal" value={editor.quantity} onChange={event => setEditor({ ...editor, quantity: event.target.value })}/>
              <span>{unit(editGroup.unit)}</span></div>
          </label>
          <div className="food-split-quick">
            <button type="button" disabled={!portion || (editGroup.plannedQuantity ?? 0) / 2 < portion.minimum}
              onClick={() => setEditor({ ...editor, quantity: String(Math.round((editGroup.plannedQuantity ?? 0) * 5e5) / 1e6) })}>
              {uiText("Half portion")}
            </button>
            <button type="button" disabled={!portion} onClick={() => setEditor({ ...editor, quantity: String(portion?.minimum ?? 0) })}>
              {portion?.minimum ? uiText("Remove remainder") : uiText("Remove")}
            </button>
          </div>
          {portion && portion.minimum > 0 && <p className="food-edit-note">{uiText("Minimum to preserve existing records ")}{amount(portion.minimum,editGroup.unit)}</p>}
          {portion && editQuantity < portion.minimum && <p className="food-checklist-warning" role="alert">
            {uiText("This amount would reduce food already reported.")}</p>}
          {portion?.patch && <p className="food-edit-delta" role="status">
            {uiText("Daily change ")}
            <strong>{editQuantity > (editGroup.plannedQuantity ?? 0) ? '+' : '−'}
              {amount(Math.abs(editQuantity - (editGroup.plannedQuantity ?? 0)), editGroup.unit)}</strong>
            {' · '}{portion.kcalDelta === null ? uiText("Calories unknown") :
              '≈ ' + (portion.kcalDelta > 0 ? '+' : '') + n(portion.kcalDelta,1) + uiText(" kcal")}
          </p>}
          <p className="food-edit-effect">{uiText("Updates this meal and daily nutrition. Other meals, intake and stock stay unchanged.")}</p>
          <div className="food-edit-actions"><button type="button" className="button primary"
            disabled={allocationBlocked || saving || editorStale || !portion?.patch} onClick={saveEdit}>{uiText("Save planned amount")}</button></div>
        </>}
      </> : <p className="food-checklist-warning">{closed || editMeal?.completed || !editGroup.remainingQuantity
        ? uiText("No unconsumed portion to edit. Review intake to correct a report.")
        : uiText(editGroup.issue) || uiText("Review this planned amount first.")}</p>}
      <details className="food-edit-details"><summary>{uiText("Full name and more actions")}</summary><p>{editGroup.name}</p>
        {onOpenAdvanced && <button type="button" onClick={reviewCorrections}>{uiText("Partial intake and corrections")}</button>}
      </details>
    </div></div>}
  </section>;
}


function useChecklistDialog(onClose: () => void, locked: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose), lockedRef = useRef(false); closeRef.current = onClose; lockedRef.current = locked;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const previous = document.activeElement as HTMLElement|null, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; box.current?.focus();
    function keyboard(event:KeyboardEvent) {
      if (event.key === 'Escape' && !lockedRef.current) closeRef.current();
      if (event.key !== 'Tab') return;
      const controls = box.current?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href]');
      if (!controls?.length) return; const first = controls[0], last = controls[controls.length-1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown',keyboard);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown',keyboard); previous?.focus(); };
  },[]);
  return box;
}

type ConfirmationProps = Latest & Pick<DayFoodChecklistProps, 'mutate' | 'busy' | 'accountingContext'> & {
  input: ChecklistConfirmationInput;
  onClose: () => void;
  onReviewDraft?: () => void;
  onSuccess: () => void;
};
export function ChecklistIntakeDialog({ plan, items, revision, input, busy, mutate, onClose, onSuccess, onReviewDraft, accountingContext }: ConfirmationProps) {
  const [writing, setWriting] = useState(false), [failed, setFailed] = useState('');
  const lock = useRef(false), request = useRef<Record<string, unknown> | null>(null);
  const box = useChecklistDialog(onClose, writing);
  const heading = useId(), description = useId();
  const current = useMemo(() => {
    try { return { preview: previewChecklistConfirmation(plan,items,input,accountingContext), error:'' }; }
    catch (error) { return { preview:null, error: error instanceof Error ? uiText(error.message) : uiText("Unable to preview intake. Refresh and try again.") }; }
  }, [plan, items, input, accountingContext]);
  const [opening] = useState(() => ({ ...current, revision }));
  const preview = opening.preview;
  const stale = revision !== opening.revision || current.preview?.fingerprint !== preview?.fingerprint;
  const canSave = preview?.canApply && !busy && !writing && !stale && !plan.intakeDraft;
  const label = (id:string) => mealName(plan.meals.find(meal => meal.id === id));
  const quantityText = (value:number|null, unit:string) => value === null ? uiText("Needs review") : n(value,6) + ' ' + unitLabel(unit,value);
  async function confirm() {
    if (!canSave || !preview || lock.current) return;
    lock.current = true; setWriting(true); setFailed('');
    // Retry a lost response using the exact request that was reviewed.
    request.current ??= { planId:plan.id, ...input, expectedFingerprint:preview.fingerprint, expectedRevision:opening.revision,
      confirmed:true, operationId:crypto.randomUUID() };
    try {
      const ok = await mutate('confirm_checklist_intake', request.current, uiText("Intake saved"));
      if (!ok) throw new Error(uiText("Intake not confirmed. Close and refresh, or retry the same action."));
      onSuccess();
    } catch (error) {
      setFailed(error instanceof Error ? uiText(error.message) : uiText("Intake not confirmed. Close and refresh, or retry the same action."));
    } finally { lock.current = false; setWriting(false); }
  }
  return <div className="food-sync-overlay" onPointerDown={event => { if (event.target === event.currentTarget && !writing) onClose(); }}>
    <div className="food-sync-dialog food-intake-preview" ref={box} role="dialog" aria-modal="true" aria-labelledby={heading} aria-describedby={description} tabIndex={-1}>
      <header><div><span>{plan.date}</span><h2 id={heading}>{input.scope === 'checked' ? uiText("Confirm checked foods") : uiText("Confirm entire meal") + " · " + label(input.mealId)}</h2></div>
        <button type="button" disabled={writing} aria-label={uiText("Cancel")} onClick={onClose}><X size={20}/></button>
      </header>
      <p id={description}>{input.scope === 'checked' ? uiText("Only checked amounts still unreported will be added. Meals stay open.")
        : uiText("Includes unchecked foods in this meal. Already recorded amounts are kept.")}</p>
      {opening.error && <p className="food-checklist-warning" role="alert">{opening.error}</p>}
      {stale && <p className="food-checklist-warning" role="alert">{uiText("The plan or stock changed. Close and reopen this preview.")}</p>}
      {preview && <>
        {!!preview.rows.length && <section>
          <h3>{uiText("New intake")}</h3>
          <ul>{preview.rows.map(row => <li key={key(row.sourceMealId,row.lineId)}>
            <span>{row.name}<small>{label(row.displayMealId)}
              {row.displayMealId !== row.sourceMealId && ' · ' + uiText("Recorded under ") + label(row.sourceMealId)}
              {row.reported > 0 && ' · ' + uiText("Already recorded ") + quantityText(row.reported,row.unit)}</small></span>
            <strong>+{quantityText(row.additional,row.unit)}</strong>
          </li>)}</ul>
        </section>}
        {!!(preview.retainedCount || preview.skippedCount || preview.extraCount) && <p className="food-intake-retained">
          {[preview.retainedCount && uiText("Already covered ") + preview.retainedCount,
            preview.skippedCount && uiText("Skipped or corrected ") + preview.skippedCount,
            preview.extraCount && uiText("Extra records kept ") + preview.extraCount].filter(Boolean).join(" · ")}
        </p>}
        {!!preview.completedMealIds.length && <p>{uiText("Meals to complete ") + preview.completedMealIds.map(label).join(' / ')}</p>}
        {preview.debits.length ? <section>
          <h3>{uiText("Stock to deduct")}</h3>
          <ul>{preview.debits.map(debit => <li key={debit.itemId}>
            <span>{debit.name}</span>
            <strong>{debit.quantity === null ? uiText("Quantity unknown") : "−" + quantityText(debit.quantity,debit.unit)}</strong>
          </li>)}</ul>
        </section> : <p>{uiText("No stock deduction")}</p>}
        {preview.warnings.map((message,index) => <p className="food-checklist-warning" key={index}>{uiText(message)}</p>)}
        {preview.issues.map((message,index) => <p className="food-checklist-warning" role="alert" key={index}>{uiText(message)}</p>)}
        {!preview.canApply && !preview.issues.length && <p role="status">{uiText("Nothing new to record")}</p>}
      </>}
      {failed && <p className="food-checklist-warning" role="alert">{failed}</p>}
      {onReviewDraft && <button type="button" className="text-button" disabled={writing} onClick={onReviewDraft}>{uiText("Partial intake and corrections")}</button>}
      <footer><div><button type="button" className="button secondary" disabled={writing} onClick={onClose}>{uiText("Cancel")}</button>
        <button type="button" className="button primary" disabled={!canSave} onClick={() => void confirm()}>
          {writing && <Loader2 size={14} className="spin"/>}{failed ? uiText("Retry same action") : uiText("Save intake")}
        </button></div>
      </footer>
    </div>
  </div>;
}

type SyncDialogProps = { plan:DietPlan; items:readonly FoodItem[]; revision:number; busy:boolean;
  mutate:(action:string,payload:Record<string,unknown>,message:string)=>Promise<boolean>;
  onClose:()=>void; onReviewDraft:()=>void };

/** A user-requested preview; nothing is written until Apply sync is pressed. */
export function FoodPlanSyncDialog({plan,items,revision,busy,mutate,onClose,onReviewDraft}:SyncDialogProps) {
  const readPreview = () => { try { return { value:previewFoodPlanSync(plan,items), error:'' }; } catch (cause) { return { value:null, error:cause instanceof Error ? uiText(cause.message) : uiText("Unable to preview plan sync. Refresh and review the records.") }; } };
  const [initial] = useState(readPreview), [openingRevision] = useState(revision);
  const current = readPreview(), preview = initial.value;
  const [writing,setWriting] = useState(false), [unknown,setUnknown] = useState(false), [localError,setLocalError] = useState('');
  const request = useRef<Record<string,unknown>|null>(null), lock = useRef(false), box = useChecklistDialog(onClose, busy || writing);
  const heading = useId(), description = useId();
  const stale = openingRevision !== revision || current.value?.fingerprint !== preview?.fingerprint;
  const changed = preview?.meals.filter(meal => meal.changed) ?? [], unchanged = preview?.meals.filter(meal => !meal.changed) ?? [];
  const pendingDraft = preview?.hasIntakeDraft ?? !!plan.intakeDraft;
  const hasUnresolvedMeals = preview?.issues.some(issue => issue.severity === 'skip' || issue.severity === 'error') ?? false;
  const canApply = !!preview?.canApply && !preview.noChange && !busy && !writing && !stale && !unknown;
  async function apply(retry=false) {
    if (lock.current || busy || !retry && !canApply || retry && !request.current || !preview) return;
    if (!request.current) request.current = { planId:plan.id,expectedRevision:openingRevision,expectedFingerprint:preview.fingerprint,operationId:crypto.randomUUID() };
    lock.current = true; setWriting(true); setLocalError('');
    try {
      const ok = await mutate('sync_food_plan',request.current,uiText("Reviewed plan changes saved; inventory unchanged"));
      if (!ok) throw new Error(uiText("Sync result is unconfirmed. Refresh to verify, or retry the same operation."));
      setUnknown(false); onClose();
    } catch (cause) { setUnknown(true); setLocalError(cause instanceof Error ? uiText(cause.message) : uiText("Sync result is unconfirmed. Your records are retained.")); }
    finally { lock.current = false; setWriting(false); }
  }
  return <div className="food-sync-overlay" onPointerDown={event => { if (event.target === event.currentTarget && !busy && !writing) onClose(); }}><div className="food-sync-dialog" ref={box} role="dialog" aria-modal="true" aria-labelledby={heading} aria-describedby={description} tabIndex={-1}>
    <header><div><span>{plan.date}</span><h2 id={heading}>{uiText("Sync plan to reported food")}</h2></div><button type="button" aria-label={uiText("Close plan sync preview")} disabled={busy || writing} onClick={onClose}><X size={20}/></button></header>
    <p className="food-sync-intro" id={description}>{uiText("Review the changes below. Only the plan is updated; reported intake, inventory and supplement records stay unchanged.")}</p>
    {pendingDraft && <div className="food-sync-warning" role="alert"><strong>{uiText("Review the saved intake draft first")}</strong><p>{uiText("A pending intake draft blocks plan sync. Review and submit or explicitly discard that draft before trying again; it will not be cleared automatically.")}</p><button type="button" className="button secondary small" disabled={busy || writing} onClick={onReviewDraft}>{uiText("Review intake draft")}</button></div>}
    {preview?.issues.filter(issue => issue.code !== 'INTAKE_DRAFT_PENDING').map((issue,index) => <div className="food-sync-warning" role={issue.severity === 'error' ? 'alert' : 'status'} key={issue.code+index}><p>{issue.severity === 'skip' && <strong>{uiText("Skipped meal · ")}</strong>}{issue.mealId && <strong>{mealName(plan.meals.find(meal => meal.id === issue.mealId))}{": "}</strong>}{uiText(issue.message)}</p>{issue.code === 'SYNC_RECIPE_GROUPS_REMOVED' && <small>{uiText("Ingredients are kept as individual plan lines; only unproven recipe grouping is removed.")}</small>}</div>)}
    {(initial.error || localError) && <p className="food-sync-warning" role="alert">{localError || initial.error}</p>}
    {stale && !unknown && <p className="food-sync-warning" role="alert">{uiText("The menu or intake records changed. Close and reopen this preview before syncing.")}</p>}
    {preview?.noChange && !pendingDraft && <p className="food-sync-empty">{hasUnresolvedMeals ? uiText("No safe plan changes can be applied. Review the messages above; the affected meals remain unchanged.") : uiText("The plan already matches the supported intake reports. Nothing needs syncing.")}</p>}
    {changed.length > 0 && <div className="food-sync-meals">{changed.map(meal => <section key={meal.mealId} aria-label={(slots[meal.slot] ?? meal.title) + uiText(" sync changes")}><div className="food-sync-meal-heading"><strong>{slots[meal.slot] ?? meal.title}</strong><span>{meal.state === 'completed' ? uiText("Completed meal · align to report") : uiText("Partial report · retain unreported plan")}</span></div><p className="food-sync-calories">{uiText("Planned food: ")}{total(meal.beforeTotals,'kcal')} kcal → {total(meal.afterTotals,'kcal')} kcal</p><ul>{meal.changes.map((change,index) => <li key={change.lineId+index}><span>{change.name}</span><strong>{change.kind === 'add' ? uiText("Not in plan") : amount(change.beforeQuantity,change.beforeUnit)} → {change.kind === 'remove' ? uiText("Remove from plan") : amount(change.afterQuantity,change.afterUnit)}</strong></li>)}</ul></section>)}</div>}
    {unchanged.length > 0 && <p className="food-sync-unchanged">{uiText("Unchanged meals: ")}{unchanged.map(meal => slots[meal.slot] ?? meal.title).join(' / ')}</p>}
    <footer><p>{uiText("Syncing changes the plan only. It does not settle stock.")}</p><div><button type="button" className="button secondary" disabled={busy || writing} onClick={onClose}>{unknown ? uiText("Close and review") : uiText("Cancel")}</button>{unknown ? <button type="button" className="button primary" disabled={busy || writing} onClick={() => void apply(true)}>{writing && <Loader2 size={14} className="spin"/>}{uiText("Retry same action")}</button> : <button type="button" className="button primary" disabled={!canApply} onClick={() => void apply()}>{writing ? <Loader2 size={14} className="spin"/> : <Check size={14}/>} {uiText("Apply sync")}</button>}</div></footer>
  </div></div>;
}
