"use client";
import { uiText, uiLocale } from '@/lib/ui-language.mjs';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { unitLabel, storageLabel } from '@/lib/english-display.mjs';
import { ArrowLeftRight, Plus, Search, X } from 'lucide-react';
import type { DietPlan } from '@/lib/diet-types';
import type { FoodItem } from '@/lib/inventory-types';
import { inventoryDisplayAmount } from '@/lib/food-display-amount.mjs';
import { nutritionTotalsFromLines } from '@/lib/diet-nutrition.mjs';
import { buildMealInventoryAddition, inventoryMealChoices, mealAdditionQuantity, mealAdditionUnits } from '@/lib/meal-inventory-addition.mjs';
import './meal-inventory-picker.css';

export type MealInventoryPickerProps = { plan: DietPlan; items: FoodItem[]; revision: number; mealId: string; busy: boolean;
  replacement?: { name: string; itemId: string | null; onSave: (input: { itemId: string; quantity: number; unit: string }) => Promise<boolean> };
  mutate: (action: string, payload: Record<string, unknown>, message: string) => Promise<boolean>; onClose: () => void };
const slots: Record<string, string> = { breakfast: uiText("Breakfast"), lunch: uiText("Lunch"), dinner: uiText("Dinner"), snack: uiText("Snack"), other: uiText("Other") };
const labelUnit = (unit: string) => unitLabel(unit);
const n = (value: number) => new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 2 }).format(value);
export default function MealInventoryPicker({ plan, items, revision, mealId, busy, mutate, onClose, replacement }: MealInventoryPickerProps) {
  const [query, setQuery] = useState(''), [selectedId, setSelectedId] = useState(''), [quantity, setQuantity] = useState(''), [unit, setUnit] = useState('');
  const [writing, setWriting] = useState(false), [error, setError] = useState('');
  const heading = useId(), dialog = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null), lock = useRef(false);
  const amountInput = useRef<HTMLInputElement>(null);
  const requests = useRef(new Map<string, ReturnType<typeof buildMealInventoryAddition>>());
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  const meal = plan.meals.find(meal => meal.id === mealId);
  const replacing = replacement !== undefined, excludedId = replacement?.itemId;
  const choices = useMemo(() => inventoryMealChoices(items, query).filter(item => item.id !== excludedId), [items, query, excludedId]);
  const selected = items.find(item => item.id === selectedId), units = selected ? mealAdditionUnits(selected) : [];
  const validItem = selected && selected.id !== excludedId && inventoryMealChoices([selected]).length > 0;
  let nativeQuantity: number | null = null;
  let amountError = '';
  try {
    if (selected && validItem && quantity.trim()) nativeQuantity = mealAdditionQuantity(selected, Number(quantity), unit);
  } catch (cause) { amountError = cause instanceof Error ? uiText(cause.message) : uiText("Review the food and amount."); }
  const nutrition = selected && nativeQuantity !== null ? nutritionTotalsFromLines([{ snapshot: selected, quantity: nativeQuantity, unit: selected.unit, supplement: false }]) : [];
  const blocked = busy || writing || !meal || meal.state === 'cancelled' || ['cancelled', 'closed_with_actuals'].includes(plan.status)
    || (replacing && (typeof replacement?.onSave !== 'function' || (excludedId !== null && !excludedId?.trim())));
  const canSave = !blocked && validItem && nativeQuantity !== null && units.includes(unit);
  useEffect(() => {
    if (replacing && selectedId) amountInput.current?.focus();
  }, [replacing, selectedId]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null, overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; search.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !lock.current) closeRef.current();
      if (event.key !== 'Tab') return;
      const fields = dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled])');
      if (!fields?.length) return;
      const first = fields[0], last = fields[fields.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.body.style.overflow = overflow; document.removeEventListener('keydown', key); previous?.focus(); };
  }, []);
  async function save() {
    if (!canSave || lock.current) return;
    try {
      lock.current = true; setWriting(true); setError('');
      if (replacing) {
        // The caller owns revision checks and converts the displayed amount exactly once.
        const saved = await replacement.onSave({ itemId: selectedId, quantity: Number(quantity), unit });
        if (saved === true) onClose();
        else setError(uiText("Saving has not been confirmed. Refresh to verify."));
        return;
      }
      const identity = JSON.stringify([plan.id, mealId, selectedId, quantity, unit]);
      let payload = requests.current.get(identity);
      if (!payload) {
        payload = buildMealInventoryAddition(plan, items, { mealId, itemId: selectedId, quantity: Number(quantity), unit }, { operationId: crypto.randomUUID(), expectedRevision: revision });
        requests.current.set(identity, payload);
      }
      const success = await mutate('add_food_to_meal', payload, uiText("Added to this meal; inventory unchanged"));
      if (success) onClose(); else setError(uiText("Saving is unconfirmed. Refresh to verify; retrying uses the same operation ID."));
    } catch (cause) { setError(cause instanceof Error ? uiText(cause.message) : uiText("Review the food and amount.")); }
    finally { lock.current = false; setWriting(false); }
  }
  return <div className="meal-stock-overlay" onPointerDown={event => { if (event.target === event.currentTarget && !lock.current) onClose(); }}>
    <div className="meal-stock-dialog" role="dialog" aria-modal="true" aria-labelledby={heading} ref={dialog} tabIndex={-1}>
      <header><div><span>{meal ? slots[meal.slot] ?? meal.title : uiText("This meal")}</span>
        <h2 id={heading}>{replacing ? uiText("Replace food") : uiText("Add from inventory")}</h2>
        <p>{replacing ? replacement?.name : uiText("Choose a food and amount for the current menu.")}</p>
      </div><button type="button" aria-label={uiText("Close inventory picker")} disabled={writing} onClick={onClose}><X size={20}/></button></header>
      <label className="meal-stock-search"><Search size={17}/><input ref={search} type="search" aria-label={uiText("Search inventory food")} placeholder={uiText("Search name or brand")} disabled={writing} value={query} onChange={event => {
        setQuery(event.target.value);
        if (replacing) { setSelectedId(''); setUnit(''); setQuantity(''); setError(''); }
      }}/></label>
      <div className="meal-stock-options" role="group" aria-label={uiText("Available inventory food")}>{choices.map(item => <button type="button" key={item.id} aria-pressed={selectedId === item.id} disabled={writing} onClick={() => {
        if (replacing && selectedId === item.id) return;
        if (replacing) setQuantity('');
        setSelectedId(item.id); setUnit(mealAdditionUnits(item).includes('g') ? 'g' : item.unit); setError('');
      }}>
        <span><strong>{item.name}</strong><small>{[item.brand, item.location ? storageLabel(item.location) : ''].filter(Boolean).join(" · ")}</small></span><span>{item.quantity === null ? uiText("Available · balance unrecorded") : inventoryDisplayAmount(item).text}</span>
      </button>)}{!choices.length && <p>{uiText("No matching available food. Try another name.")}</p>}</div>
      {selected && <section className="meal-stock-portion" aria-label={replacing ? uiText("Meal amount") : uiText("Amount to add")}><strong>{selected.name}</strong>
        <label htmlFor={heading + '-amount'}>{uiText("Amount for this meal")}</label>
        <div>
          <input ref={amountInput} id={heading + '-amount'} aria-label={replacing ? uiText("Planned amount for this meal") : uiText("Food amount to add")}
            type="number" min="0" step="any" inputMode="decimal" placeholder={replacing ? uiText("Enter amount") : undefined}
            disabled={writing} value={quantity} onChange={event => { setQuantity(event.target.value); setError(''); }}/>
          {units.length > 1 ? <select aria-label={replacing ? uiText("Quantity unit") : uiText("Food unit to add")} disabled={writing} value={unit} onChange={event => {
            if (replacing) setQuantity('');
            setUnit(event.target.value); setError('');
          }}>{units.map(value => <option key={value} value={value}>{labelUnit(value)}</option>)}</select> : <span>{labelUnit(unit)}</span>}
        </div>
        {!validItem && <p role="alert">{uiText("This food is no longer available. Choose another.")}</p>}
        {amountError && <p role="alert" className="meal-stock-error">{amountError}</p>}
        {nativeQuantity !== null && <p className="meal-stock-nutrition">{nutrition.map(total => <span key={total.key}>{{ kcal: uiText("Calories"), protein: uiText("Protein"), carbs: uiText("Carbs"), fat: uiText("Fat") }[total.key]} {total.partial || total.value === null ? uiText("Unknown") : (total.estimated ? '≈' : '') + n(total.value)}{!total.partial && total.value !== null ? total.key === 'kcal' ? uiText(" kcal") : 'g' : ''}</span>)}</p>}
        {!replacing && meal?.state === 'completed' && <p>{uiText("This meal has reported intake. Adding food updates the plan comparison only; actual intake still follows your report.")}</p>}
      </section>}
      {error && <p className="meal-stock-error" role="alert">{uiText(error)}</p>}
      <footer><span>{replacing ? uiText("Only the plan changes. Intake and stock stay the same.") : uiText("Adds to the menu only. Record after eating.")}</span>
        <button type="button" className="button primary" disabled={!canSave} onClick={() => void save()}>
          {replacing ? <ArrowLeftRight size={16}/> : <Plus size={16}/>}
          {writing ? uiText("Saving…") : replacing ? uiText("Replace") : uiText("Add to meal")}
        </button>
      </footer>
    </div>
  </div>;
}
