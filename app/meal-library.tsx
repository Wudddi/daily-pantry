"use client";

import { useMemo, useState } from 'react';
import { ChevronDown, EyeOff, Star, Undo2 } from 'lucide-react';
import { canonicalLocalDate } from '@/lib/calendar-date.mjs';
import { unitLabel } from '@/lib/english-display.mjs';
import { mealLibraryEntries, type LibraryFood, type LibraryMeal } from '@/lib/meal-library.mjs';
import { activePlanningIntent, PLANNING_INTENT_LABELS } from '@/lib/planning-intent.mjs';
import type { FoodItem } from '@/lib/inventory-types';
import { uiLocale, uiText } from '@/lib/ui-language.mjs';
import './meal-library.css';

type Props = {
  date?: string;
  state: {
    items?: FoodItem[];
    plans?: unknown[];
    planningMemory?: { mealChoices?: Record<string, 'favorite' | 'hidden'> };
  };
  busy: boolean;
  mutate: (action: string, payload: Record<string, unknown>, message: string) => Promise<boolean>;
};

const slots = {
  breakfast: uiText("Breakfast"), lunch: uiText("Lunch"), snack: uiText("Snack"),
  dinner: uiText("Dinner"), other: uiText("Other"),
};
const counts = new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: 6 });
const dayLabel = new Intl.DateTimeFormat(uiLocale(), { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
function dateLabel(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) ? dayLabel.format(date) : value;
}
const pageSize = 8;

function portionLabel(portion: number) {
  if (portion === 0.5) return uiText("Half portion");
  if (portion === 1) return uiText("Whole portion");
  return counts.format(portion) + uiText(" portions");
}

function quantityLabel(food: LibraryFood) {
  if (food.quantity === null) return uiText("Amount unreported");
  return counts.format(food.quantity) + ' ' + unitLabel(food.unit, food.quantity);
}

function ingredientHint(food: LibraryFood, item: FoodItem | undefined) {
  if (!food.itemId) return uiText("Outside inventory");
  if (!item || item.status !== 'available') return uiText("Unavailable for planning");
  if (food.earlierUse !== undefined) return food.earlierUse === null
    ? uiText("Check earlier meals") : uiText("May run short after earlier meals");
  if (food.stock === 'missing') return uiText("Insufficient stock");
  if (item.unit !== food.unit) return uiText("Check the unit");
  if (food.stock === 'check' && food.quantity !== null) return uiText("Check stock");
  return '';
}

function MealIngredients({ meal, items, date }: { meal: LibraryMeal; items: Map<string, FoodItem>; date: string }) {
  return <ul className="familiar-ingredients">
    {meal.foods.map((food, index) => {
      const item = food.itemId ? items.get(food.itemId) : undefined;
      const intent = item && activePlanningIntent(item, date);
      const hint = ingredientHint(food, item);
      return <li key={index}>
        <span>{food.name}
          {hint && <small className="familiar-warning">{hint}</small>}
          {intent && <small>
            {uiText(PLANNING_INTENT_LABELS[intent.kind])}
            {intent.note && ' · ' + intent.note}
            {intent.until && ' · ' + uiText("Through ") + dateLabel(intent.until)}
          </small>}
        </span>
        <strong>{quantityLabel(food)}</strong>
      </li>;
    })}
  </ul>;
}

export default function MealLibrary({ state, busy, mutate, date }: Props) {
  const today = canonicalLocalDate();
  const planningDate = date ?? today;
  const [filter, setFilter] = useState<keyof typeof slots | 'all' | 'favorite' | 'hidden'>('all');
  const [limit, setLimit] = useState(pageSize);
  const library = useMemo(() => mealLibraryEntries({
    items: state.items ?? [], plans: state.plans, planningMemory: state.planningMemory,
  }, { date: today, targetDate: planningDate, includeHidden: true }), [state, today, planningDate]);
  const items = useMemo(() => new Map((state.items ?? []).map(item => [item.id, item])), [state.items]);
  const hiddenCount = library.filter(meal => meal.choice === 'hidden').length;
  const favorites = library.filter(meal => meal.choice === 'favorite');
  const visible = library.filter(meal => meal.choice !== 'hidden');
  const shown = filter === 'hidden' ? library.filter(meal => meal.choice === 'hidden')
    : filter === 'favorite' ? favorites
    : visible.filter(meal => filter === 'all' || meal.slot === filter);

  function select(next: typeof filter) {
    setFilter(next);
    setLimit(pageSize);
  }

  async function choose(meal: LibraryMeal, choice: 'favorite' | 'hidden' | 'default') {
    const message = choice === 'favorite' ? uiText("Meal added to favorites.")
      : choice === 'hidden' ? uiText("Meal hidden from Chat’s familiar meals.")
      : meal.choice === 'hidden' ? uiText("Meal restored.") : uiText("Meal removed from favorites.");
    const saved = await mutate('set_meal_choice', { key: meal.key, choice }, message);
    if (saved && shown.length === 1 && filter !== 'all' &&
      (choice === 'hidden' || filter === 'hidden' || filter === 'favorite')) select('all');
  }

  return <section className="familiar-library" aria-label={uiText("Familiar meals")}>
    {library.length === 0 ? <p>{uiText("Report a completed meal with ingredients to start your library.")}</p> : <>
      <p>{uiText("Chat can start with your favorites and adapt the latest reported portions to current stock.")}</p>
      <div className="familiar-filters" role="group" aria-label={uiText("Filter familiar meals")}>
        <button type="button" aria-pressed={filter === 'all'} onClick={() => select('all')}>{uiText("All")}</button>
        {favorites.length > 0 && <button type="button" aria-pressed={filter === 'favorite'} onClick={() => select('favorite')}>
          <Star size={15} aria-hidden="true"/>{uiText("Favorites")} ({favorites.length})
        </button>}
        {(Object.keys(slots) as (keyof typeof slots)[]).map(slot =>
          visible.some(meal => meal.slot === slot) &&
          <button type="button" key={slot} aria-pressed={filter === slot} onClick={() => select(slot)}>{slots[slot]}</button>
        )}
        {hiddenCount > 0 && <button type="button" aria-pressed={filter === 'hidden'} onClick={() => select('hidden')}>
          <EyeOff size={15} aria-hidden="true"/>{uiText("Hidden meals")} ({hiddenCount})
        </button>}
      </div>
      {!shown.length && <p>{uiText("Open Hidden meals to restore a combination.")}</p>}
      {shown.slice(0, limit).map(meal => {
        const favorite = meal.choice === 'favorite';
        const hidden = meal.choice === 'hidden';
        const useNotes = !!meal.review?.length;
        const forecast = meal.foods.some(food => food.earlierUse !== undefined);
        const starLabel = favorite ? uiText("Remove from favorites") : uiText("Add to favorites");
        const visibilityLabel = hidden ? uiText("Restore") : uiText("Hide from familiar meals");
        return <article className="familiar-meal" key={meal.key}>
          <details>
            <summary>
              <span className="familiar-line">
                <span>{slots[meal.slot]}</span>
                {meal.portion !== undefined && <span>{portionLabel(meal.portion)}</span>}
                <span>{counts.format(meal.count)}{meal.count === 1 ? uiText(" day reported") : uiText(" days reported")}</span>
                <time dateTime={meal.lastDate}>{uiText("Last reported ")}{dateLabel(meal.lastDate)}</time>
              </span>
              <strong>{meal.title}</strong>
              <span className="familiar-line">
                <span>{uiText("Ingredients and amounts · ")}{meal.foods.length}</span>
                {meal.stock !== 'available' && <span className="familiar-warning">
                  {meal.stock === 'missing' ? (forecast ? uiText("May run short after earlier meals") : uiText("Missing ingredients")) : uiText("Check amounts")}
                </span>}
                {useNotes && <span className="familiar-warning">{uiText("Check ingredient preferences")}</span>}
                <ChevronDown size={16} aria-hidden="true"/>
              </span>
            </summary>
            {meal.similarToFavorite && <p>{uiText("Similar to a favorite")} · {meal.similarToFavorite.title}</p>}
            <MealIngredients meal={meal} items={items} date={planningDate}/>
          </details>
          <div className="familiar-actions">
            {!hidden && <button type="button" title={starLabel} aria-label={starLabel + ' · ' + meal.title}
              aria-pressed={favorite} disabled={busy} onClick={() => choose(meal, favorite ? 'default' : 'favorite')}>
              <Star size={18} aria-hidden="true" fill={favorite ? 'currentColor' : 'none'}/>
            </button>}
            <button type="button" disabled={busy} title={visibilityLabel} aria-label={visibilityLabel + ' · ' + meal.title}
              onClick={() => choose(meal, hidden ? 'default' : 'hidden')}>
              {hidden ? <><Undo2 size={16} aria-hidden="true"/>{uiText("Restore")}</> : <EyeOff size={18} aria-hidden="true"/>}
            </button>
          </div>
        </article>;
      })}
      {shown.length > limit && <button className="familiar-more" type="button" onClick={() => setLimit(limit + pageSize)}>
        {uiText("Show more meals")}
      </button>}
    </>}
  </section>;
}
