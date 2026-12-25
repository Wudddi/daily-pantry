"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeftRight, Check, Loader2, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { uiText, uiLocale } from '@/lib/ui-language.mjs';
import { unitLabel } from '@/lib/english-display.mjs';
import { isPersonalFoodChecked } from '@/lib/personal-food-checklist.mjs';
import { overviewAmount, type EditablePortion, type OverviewTarget, type OverviewChange } from '@/lib/overview-edit.mjs';
import type { DietPlan } from '@/lib/diet-types';
import type { FoodItem } from '@/lib/inventory-types';
import MealInventoryPicker from './meal-inventory-picker';
import './overview-editor.css';

type Props = {
  plan:DietPlan; items:FoodItem[]; revision:number; target:OverviewTarget; portion?:EditablePortion;
  pending:boolean; busy:boolean; stale:boolean;
  onClose:()=>void; onRecipe:(mealId:string, groupId:string)=>void;
  mutate:(action:string, payload:Record<string,unknown>, message:string)=>Promise<boolean>;
};
const quantity = (amount:number, unit:string) => new Intl.NumberFormat(uiLocale(), {maximumFractionDigits:6}).format(amount) + ' ' + unitLabel(unit,amount);

function Sheet({name, children, close, locked}: {name:string; children:ReactNode; close:()=>void; locked:boolean}) {
  const ref = useRef<HTMLDialogElement>(null), heading = useId();
  useEffect(() => {
    const dialog = ref.current!, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    dialog.showModal();
    return () => { dialog.close(); document.body.style.overflow = overflow; };
  }, []);
  return <dialog ref={ref} aria-labelledby={heading} className="overview-edit-sheet"
    onCancel={event => { event.preventDefault(); if (!locked) close(); }}
    onClick={event => { if (!locked && event.target === event.currentTarget) close(); }}>
    <div>
      <header><h3 id={heading}>{name}</h3>
        <button type="button" aria-label={uiText("Close")} disabled={locked} onClick={close}><X size={20}/></button>
      </header>
      {children}
    </div>
  </dialog>;
}

export default function OverviewEditor({plan,items,revision,target,portion,pending,busy,stale,mutate,onClose,onRecipe}:Props) {
  const [mode,setMode] = useState<'edit'|'replace'|'remove'>('edit');
  const [amount,setAmount] = useState(() => portion?.kind === 'food' ? String(portion.amount) : '');
  const [error,setError] = useState(''), [writing,setWriting] = useState(false);
  const lock = useRef(false), requests = useRef(new Map<string,string>());
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (mode === 'remove') confirm.current?.focus(); }, [mode]);
  if (!portion || stale || pending) return <Sheet name={uiText("Edit menu")} close={onClose} locked={writing}>
    <p role="alert">{pending ? uiText("Review the pending intake draft before editing the menu.")
      : uiText("The menu or intake records changed. Close and reopen to edit the latest amounts.")}</p>
  </Sheet>;
  const food = portion.kind === 'food' ? portion : null;
  const locked = writing || busy;
  const amountValid = food && Number(amount) !== food.amount && overviewAmount(food, Number(amount)) !== null;
  const hasReported = portion.kind === 'recipe' ? portion.partial : portion.reported > 0;
  const removalLabel = portion.kind === 'recipe' ? uiText("Remove recipe") : uiText("Remove food");
  const changeMode = (value: typeof mode) => { setError(''); setMode(value); };
  async function save(change:OverviewChange) {
    if (lock.current || locked || stale || pending || !portion) return false;
    lock.current = true;
    setWriting(true);
    setError('');
    const identity = JSON.stringify(change);
    try {
      const operationId = requests.current.get(identity) ?? crypto.randomUUID();
      requests.current.set(identity, operationId);
      const saved = await mutate('edit_menu_portion', {
        planId:plan.id, ...target, ...change, operationId, expectedRevision:revision,
      }, uiText("Menu updated. Intake and stock unchanged."));
      if (!saved) setError(uiText("Saving has not been confirmed. Refresh to verify."));
      else if (change.edit !== 'replace') onClose();
      return saved;
    } catch {
      setError(uiText("Saving has not been confirmed. Refresh to verify."));
      return false;
    } finally {
      lock.current = false;
      setWriting(false);
    }
  }
  if (mode === 'replace' && food) {
    const reported = new Set(plan.meals.find(meal => meal.id === food.mealId)?.actualEntries.map(entry => entry.itemId));
    return <MealInventoryPicker plan={plan} items={items.filter(item => !reported.has(item.id))} revision={revision}
      mealId={food.mealId} busy={locked} mutate={mutate} onClose={onClose}
      replacement={{name:food.name,itemId:food.itemId,onSave:input => save({edit:'replace', ...input})}}/>;
  }
  return <Sheet name={portion.name} close={onClose} locked={writing}>
    {hasReported && <p className="overview-edit-kept">{food
      ? uiText("Already recorded ") + quantity(food.kept, food.unit) + uiText(". Only the remaining amount can change.")
      : uiText("Removing the recipe keeps all reported portions.")}</p>}
    {mode === 'remove' ? <>
      <p>{portion.kind === 'recipe' ? uiText("Remove these planned ingredients together?") : uiText("Remove this portion from the menu?")}</p>
      <ul>{(portion.kind === 'recipe' ? portion.foods : [portion]).map(row =>
        <li key={row.lineId}><span>{row.name}</span><strong>{quantity(row.amount,row.unit)}</strong></li>)}</ul>
      <footer>
        <button type="button" ref={confirm} disabled={locked} onClick={() => changeMode('edit')}>{uiText("Cancel")}</button>
        <button type="button" className="overview-edit-delete" disabled={locked} onClick={() => void save({edit:'remove'})}>
          {writing ? <Loader2 size={17} className="spin"/> : <Trash2 size={17}/>}{uiText("Confirm removal")}
        </button>
      </footer>
    </> : <>
      {food && <form onSubmit={event => { event.preventDefault(); if (amountValid) void save({edit:'amount', quantity:Number(amount), unit:food.unit}); }}>
        <label><span>{food.reported ? uiText("Remaining planned amount") : uiText("Planned amount for this meal")}</span>
          <span className="overview-edit-input">
            <input type="number" min="0" step="any" inputMode="decimal" value={amount} disabled={locked}
              onFocus={event => event.target.select()} onChange={event => {setError(''); setAmount(event.target.value);}}/>
            <span>{unitLabel(food.unit)}</span>
          </span>
        </label>
        <button type="submit" className="overview-edit-save" disabled={locked || !amountValid}>
          {writing ? <Loader2 size={17} className="spin"/> : <Check size={17}/>}{uiText("Save")}
        </button>
      </form>}
      <div className="overview-edit-options">
        {portion.kind === 'recipe'
          ? <button type="button" disabled={locked} onClick={() => onRecipe(portion.mealId,portion.groupId)}>
            <SlidersHorizontal size={18}/>{uiText("Adjust recipe portions")}</button>
          : <button type="button" disabled={locked} onClick={() => changeMode('replace')}>
            <ArrowLeftRight size={18}/>{uiText("Replace food")}</button>}
        <button type="button" className="overview-edit-danger" disabled={locked} onClick={() => changeMode('remove')}>
          <Trash2 size={18}/>{removalLabel}
        </button>
      </div>
    </>}
    <p className="overview-edit-note">{plan.dailySettlement
      ? uiText("Already settled. Menu edits do not change earlier stock deductions.")
      : mode === 'edit' && food && isPersonalFoodChecked(plan,food.mealId,food.lineId)
      ? uiText("Checked. Saving leaves stock unchanged. Settlement uses the updated amount and credits prior reports.")
      : uiText("Only the plan changes. Intake and stock stay the same.")}</p>
    {error && <p className="overview-edit-danger" role="alert">{error}</p>}
  </Sheet>;
}
