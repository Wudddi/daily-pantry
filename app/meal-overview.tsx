"use client";
import { uiText, uiLocale } from '@/lib/ui-language.mjs';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ChevronDown, Clock3, MoreHorizontal, X } from 'lucide-react';
import type { DietPlan, Meal } from '@/lib/diet-types';
import type { PlanNutritionTotal } from '@/lib/diet-nutrition.mjs';
import type { FoodLayoutMeal, FoodLayoutSection, FoodLayoutView } from '@/lib/food-layout-view.mjs';
import { mealNutritionView, type MealNutritionRow } from '@/lib/meal-nutrition-view.mjs';
import { foodDisplayAmount } from '@/lib/food-display-amount.mjs';
import { groupMealRecipeRows, recipeIngredientDisplayName } from '@/lib/meal-recipe-groups-view.mjs';
import './meal-overview.css';

const slots = { breakfast: uiText("Breakfast"), lunch: uiText("Lunch"), dinner: uiText("Dinner"), snack: uiText("Snack"), other: uiText("Other") };
function format(value: number, key = '') {
  if (key && value > 0 && value < (key === 'kcal' ? 1 : .1)) return key === 'kcal' ? '<1' : '<0.1';
  return new Intl.NumberFormat(uiLocale(), { maximumFractionDigits: !key ? 6 : key === 'kcal' ? 0 : 1 }).format(value);
}
const portionText = (value?: number) => value === undefined ? '' : value === .5 ? uiText("Half portion") : value === 1 ? uiText("Whole portion") : format(value) + uiText(" portions");
function recipeCalories(rows: MealNutritionRow[]) {
  // The effective rows already reflect portions, substitutions and display moves.
  let kcal = 0, estimated = false;
  for (const row of rows) {
    const total = row.totals.find(entry => entry.key === 'kcal');
    if (!total || total.partial || total.value === null) return uiText("Calories unknown");
    kcal += total.value;
    estimated ||= total.estimated;
  }
  return (estimated ? '≈ ' : '') + format(kcal, 'kcal') + uiText(" kcal");
}
function Metric({ total, label, energy = false }: { total?: PlanNutritionTotal; label: string; energy?: boolean }) {
  const incomplete = !total || total.value === null || total.partial;
  return <div className={'overview-metric' + (energy ? ' overview-energy' : '')}>
    <dt>{label}</dt><dd>{incomplete ? uiText("Incomplete") : (total.estimated ? '≈ ' : '') + format(total.value!, total.key)}{!incomplete && <small>{energy ? uiText(" kcal") : ' g'}</small>}</dd>
    {incomplete && total?.value !== null && total?.value !== undefined && <span>{uiText("Known: ")}{total.estimated ? '≈ ' : ''}{format(total.value, total.key)}{energy ? uiText(" kcal") : ' g'}</span>}
  </div>;
}

export type MealOverviewEditTarget = { mealId: string; lineId: string } | { mealId: string; groupId: string };
type OverviewActions = {
  onAddFood?: (mealId: string) => void;
  onAdjustRecipe?: (mealId: string, groupId: string) => void;
  onEditPlan?: (target: MealOverviewEditTarget) => void;
  canEditPlan?: (target: MealOverviewEditTarget) => boolean;
  busy?: boolean;
};
export type MealOverviewCardProps = OverviewActions & { meal: Meal; planStatus: DietPlan['status']; planId?: string; layout?:FoodLayoutMeal; expanded?: boolean; targetId: string; triggerId: string; onSelect: () => void };
export function MealOverviewCard({ meal, planStatus, planId, layout, expanded = false, targetId, triggerId, onSelect, onAddFood, onAdjustRecipe, onEditPlan, canEditPlan, busy = false }: MealOverviewCardProps) {
  const view = layout?.nutrition ?? mealNutritionView(meal, { planStatus, planId });
  const unreported = view.issues.some(issue => issue.code === 'COMPLETED_CONTENT_UNREPORTED');
  const actualOnly = !layout && view.mode === 'actual' && !unreported;
  const foodRows = view.rows.filter(row => !row.zero);
  const sections: FoodLayoutSection[] = layout ? layout.sections.map(section => ({...section,rows:section.rows.filter(row => !row.zero)})).filter(section => section.rows.length) : groupMealRecipeRows(meal,foodRows,{planId});
  const hasRecipes=sections.some(section=>section.kind==='recipe');
  const overviewSections=hasRecipes?[...sections.filter(section=>section.kind==='recipe'),...sections.filter(section=>section.kind==='food')]:sections;
  const readOnly = ['cancelled', 'closed_with_actuals'].includes(planStatus) || meal.state === 'cancelled';
  const isPlanRow = (row: MealNutritionRow) => row.origin !== 'reported' && row.sourceKind !== 'actual';
  const isWholeRecipe = (section: FoodLayoutSection) => section.kind === 'recipe' && section.source === 'planned' && !section.partialRecipe && section.rows.some(isPlanRow);
  const adjustableRecipes = onEditPlan ? [] : overviewSections.filter(isWholeRecipe);
  function editButton(target: MealOverviewEditTarget, name: string) {
    if (!onEditPlan || readOnly || canEditPlan && !canEditPlan(target)) return null;
    const prefix = 'groupId' in target ? uiText("Recipe options for ") : uiText("Food options for ");
    return <button type="button" className="meal-overview-options" disabled={busy} aria-haspopup="dialog"
      aria-label={prefix + slots[meal.slot] + " · " + name} onClick={() => onEditPlan(target)}>
      <MoreHorizontal size={19} aria-hidden="true"/>
    </button>;
  }
  function renderFood(row: MealNutritionRow, section?: FoodLayoutSection) {
    const name = recipeIngredientDisplayName(section, row);
    const source = row.sourceMealId ?? section?.sourceMealId ?? meal.id;
    const options = isPlanRow(row) && section?.source !== 'actual'
      ? editButton({ mealId: source, lineId: row.id }, section?.kind === 'recipe' ? section.name + " · " + name : name)
      : null;
    return <li key={source + ':' + row.origin + ':' + row.id} className={section?.kind === 'food' ? 'meal-overview-single' : undefined}
      data-food-options={options ? true : undefined}>
      <span>{name}</span><strong>{foodDisplayAmount(row).text}</strong>{options}
    </li>;
  }
  function renderDish(section: FoodLayoutSection) {
    if (section.kind === 'food') return renderFood(section.rows[0], section);
    const portion = section.partialRecipe ? uiText("Part of recipe") : portionText(section.portion);
    const options = isWholeRecipe(section)
      ? editButton({ mealId: section.sourceMealId ?? meal.id, groupId: section.groupId ?? section.id }, section.name)
      : null;
    return <li className="meal-overview-recipe" data-recipe-source={section.source} data-recipe-options={options ? true : undefined} key={'recipe:' + section.id}>
      <details>
        <summary>
          <h3 title={section.name}>{section.name}</h3>
          <span>{portion ? portion + " · " : ""}{section.rows.length}{uiText(" ingredients")}</span>
          <strong>{recipeCalories(section.rows)}<ChevronDown size={14}/></strong>
        </summary>
        <ul aria-label={section.name + uiText(" recipe ingredients")}>{section.rows.map(row => renderFood(row, section))}</ul>
      </details>
      {options}
    </li>;
  }
  const emptyMenu = !actualOnly && !meal.plannedItems?.length && !meal.actualEntries?.length;
  // Keep the authored title on file, but avoid naming removed foods on the current card.
  const changedFoods = !hasRecipes && !actualOnly && meal.planRevisionHistory?.some(({previous}) =>
    previous.title === meal.title && previous.plannedItems.some(old =>
      !meal.plannedItems.some(line => line.id === old.id && line.itemId === old.itemId)));
  const title = layout || emptyMenu || changedFoods ? foodRows.map(row => row.name).join(' ＋ ') || uiText("No foods arranged here") : actualOnly || view.mode === 'partial'
    ? foodRows.map(row => row.name).join(' ＋ ') || (actualOnly ? uiText("No reported foods") : uiText("Food details incomplete"))
    : meal.title;
  const badge = layout ? uiText("Meal arrangement") : planStatus === 'cancelled' || meal.state === 'cancelled' ? uiText("Cancelled") : unreported ? uiText("Actual foods unreported") : actualOnly ? uiText("Completed · reported intake") : view.mode === 'partial' ? uiText("Partially reported") : uiText("Current menu");
  return <article className={'meal-overview-card panel' + (expanded ? ' is-selected' : '')} aria-label={slots[meal.slot] + uiText(" overview")}>
    <div className="meal-overview-card-heading"><strong>{slots[meal.slot]}</strong><span className={'diet-badge ' + meal.state}>{badge}</span></div>
    <p className="meal-overview-time"><Clock3 size={13}/>{actualOnly ? uiText("Actual: ") + (meal.actualTime || meal.actualTimeText || uiText("Time unreported")) : uiText("Planned: ") + (meal.plannedTime || meal.plannedTimeText || uiText("Flexible time"))}</p>
    {hasRecipes?<div className="meal-overview-dishes" aria-label={slots[meal.slot]+uiText(" dishes and individual foods")}><ul>{overviewSections.map(renderDish)}</ul></div>:<>
      <h3 title={title}>{title}</h3>
      <details className="meal-overview-foods"><summary>{uiText("Ingredients and amounts · ")}{foodRows.length}{uiText(" items")}<ChevronDown size={14}/></summary><ul>{foodRows.map(row => renderFood(row))}</ul></details>
    </>}
    <dl className="meal-overview-metrics" aria-label={slots[meal.slot] + uiText(" nutrition total")}>
      <Metric label={uiText("Calories")} energy total={view.totals.find(total => total.key === 'kcal')}/>
      <div className="meal-overview-macros"><Metric label={uiText("Protein")} total={view.totals.find(total => total.key === 'protein')}/><Metric label={uiText("Carbs")} total={view.totals.find(total => total.key === 'carbs')}/><Metric label={uiText("Fat")} total={view.totals.find(total => total.key === 'fat')}/></div>
    </dl>
    <button className="meal-overview-open" id={triggerId} aria-expanded={expanded} aria-controls={targetId} onClick={onSelect}>{expanded ? uiText("Viewing") : uiText("View ") + slots[meal.slot] + uiText(" details")}<ArrowDown size={15}/></button>
    {(onAddFood || onAdjustRecipe && adjustableRecipes.length > 0) && <div className="meal-overview-actions">
      {onAdjustRecipe && adjustableRecipes.map(group => <button type="button" key={group.id} disabled={busy || readOnly} onClick={() => onAdjustRecipe(group.sourceMealId ?? meal.id, group.groupId ?? group.id)} aria-label={uiText("Adjust ") + slots[meal.slot] + " · " + group.name + uiText(" portions and meal allocation")}>{group.name}{uiText(" · Adjust portion")}</button>)}
      {onAddFood && <button type="button" disabled={busy || readOnly} onClick={() => onAddFood(meal.id)} aria-label={uiText("Add inventory food to ") + slots[meal.slot]}>{uiText("＋ Add from inventory")}</button>}
    </div>}
  </article>;
}

export default function MealOverview({ meals, planStatus, planId, layout, renderDetail, ...actions }: OverviewActions & { meals: Meal[]; planStatus: DietPlan['status']; planId?: string; layout?:FoodLayoutView; renderDetail: (meal: Meal, layout?:FoodLayoutMeal) => ReactNode }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const prefix = useId(), detailRef = useRef<HTMLDivElement>(null);
  const selected = meals.find(meal => meal.id === selectedId) ?? null;
  const targetId = prefix + '-detail';
  useEffect(() => { if (selectedId) detailRef.current?.scrollIntoView({ block: 'start', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }, [selectedId]);
  return <section className="meal-overview" aria-label={uiText("Daily meal overview")}>
    <div className="meal-overview-heading"><h2>{uiText("What to eat today")}</h2><p>{layout?.active ? uiText("Meal arrangement only. Original intake records and daily nutrition are unchanged.") : uiText("See each meal at a glance. Expand portions and nutrition as needed; edit the current menu when plans change.")}</p></div>
    {layout?.issues.map(issue => <p className="diet-light-note" role="status" key={issue.code+':'+issue.mealId+':'+issue.lineId}>{uiText(issue.message)}</p>)}
    <div className="meal-overview-grid">{meals.map((meal, index) => <MealOverviewCard key={meal.id} meal={meal} layout={layout?.active ? layout.meals.find(entry => entry.mealId === meal.id) : undefined} planStatus={planStatus} planId={planId} targetId={targetId} triggerId={prefix + '-meal-' + index} expanded={selected?.id === meal.id} onSelect={() => setSelectedId(meal.id)} {...actions}/>)}</div>
    <div id={targetId} ref={detailRef} className="meal-overview-detail" hidden={!selected}>
      {selected && <>
        <div className="meal-detail-navigation"><div role="group" aria-label={uiText("Choose meal details")}>{meals.map(meal => <button key={meal.id} aria-pressed={selected.id === meal.id} onClick={() => setSelectedId(meal.id)}>{slots[meal.slot]}</button>)}</div><button className="meal-detail-close" onClick={() => { const index = meals.findIndex(meal => meal.id === selected.id); setSelectedId(null); document.getElementById(prefix + '-meal-' + index)?.focus(); }}><X size={15}/>{uiText("Hide details")}</button></div>
        <div className="diet-meals diet-meals-detailed" role="region" aria-label={slots[selected.slot] + uiText(" meal details")}>{renderDetail(selected,layout?.active ? layout.meals.find(entry => entry.mealId === selected.id) : undefined)}</div>
      </>}
    </div>
  </section>;
}
