"use client";

import { useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ClipboardCheck, History } from 'lucide-react';
import type { DietPlan } from '@/lib/diet-types';
import type { FoodItem, PlanningMemory } from '@/lib/inventory-types';
import { unitLabel } from '@/lib/english-display.mjs';
import { uiText } from '@/lib/ui-language.mjs';
import { reviewMenu, type MenuIssue } from '@/lib/menu-review.mjs';
import { readPlanFeedback, type FeedbackItem } from '@/lib/plan-feedback.mjs';
import PlanFeedback from './plan-feedback';
import MealLibrary from './meal-library';
import './meal-planner.css';

type Props = {
  date: string;
  plan?: DietPlan | null;
  state: { items?: FoodItem[]; plans?: unknown[]; planningMemory?: PlanningMemory };
  busy: boolean;
  mutate: (action: string, payload: Record<string, unknown>, message: string) => Promise<boolean>;
};

const messages = {
  shortage: uiText("Not enough for the remaining meals"),
  check_balance: uiText("Check the amount available"),
  unavailable: uiText("Unavailable ingredient"),
  reserve: uiText("Reserved for a dish"),
  prepare: uiText("Needs preparation"),
  pause: uiText("Skip for now"),
  avoid: uiText("Only include on request"),
  hidden_meal: uiText("You hid this combination"),
  repeated_edit: uiText("You changed this on several days"),
  prior_edit: uiText("Check against your saved change"),
  partial_nutrition: uiText("Some nutrition values are missing"),
  reference_range: uiText("Outside your preferred range"),
  close_meals: uiText("Snack and dinner are less than an hour apart"),
  training_gap: uiText("Less than an hour before training"),
};
const nutrients = { kcal: uiText("Calories"), protein: uiText("Protein"), carbs: uiText("Carbs"), fat: uiText("Fat") };

function changeText(item?: FeedbackItem) {
  if (!item) return '';
  if (item.quantity == null) return item.name;
  return [item.name, item.quantity, unitLabel(item.unit, item.quantity)].join(' ').trim();
}

function EarlierUse({ onHand, earlierUse, unit }: Pick<MenuIssue, 'onHand' | 'earlierUse' | 'unit'>) {
  if (onHand == null || earlierUse == null) return null;
  return <span>{uiText("On hand ")}{onHand} {unitLabel(unit, onHand)}
    {' · '}{uiText("Earlier meals need ")}{earlierUse} {unitLabel(unit, earlierUse)}</span>;
}

function ReviewRow({ issue }: { issue: MenuIssue }) {
  const { meal, name, time, nutrient, reason, before, after } = issue;
  const description = [meal, name, time, nutrient && nutrients[nutrient]].filter(Boolean).join(' · ');
  return <li>
    <strong>{description}</strong>
    <span>{messages[issue.code]}{reason && ' · ' + reason}</span>
    {issue.code === 'shortage' && <>
      <EarlierUse {...issue}/>
      <span>{uiText("Needed ")}{issue.quantity} {unitLabel(issue.unit, issue.quantity)}
        {' · '}{issue.earlierUse != null ? uiText("Projected available ") : uiText("Available ")}{issue.available} {unitLabel(issue.unit, issue.available)}
        {' · '}<b>{uiText("Short by ")}{issue.shortfall} {unitLabel(issue.unit, issue.shortfall)}</b></span>
    </>}
    {before && <span>{changeText(before)}{' → '}{after ? changeText(after) : uiText("Removed")}</span>}
  </li>;
}

export function MenuReview({ state, plan }: Pick<Props, 'state' | 'plan'>) {
  const [training, setTraining] = useState('');
  const report = useMemo(() => plan && reviewMenu({ ...state, items: state.items ?? [] }, plan,
    { trainingTime: training || undefined }), [state, plan, training]);
  if (!report) return <p>{uiText("Save a menu for this date to check it here. Chat can also check a draft before saving.")}</p>;
  return <div className="menu-review">
    <div className="menu-review-heading">
      <strong>{report.issueCount ? uiText("Worth checking") + ' · ' + report.issueCount
        : report.upcomingMeals ? uiText("No conflicts found in the remaining menu") : uiText("No remaining meals to check")}</strong>
      {!!report.upcomingMeals && <label>{uiText("Training time (optional)")}
        <input type="time" value={training} onChange={event => setTraining(event.currentTarget.value)}/>
      </label>}
    </div>
    {!!report.issueCount && <ul>{report.issues.map((issue, i) => <ReviewRow key={i} issue={issue}/>)}</ul>}
    {report.truncated && <p>{uiText("Showing the first 32 items.")}</p>}
    {report.sharedStock && <details className="menu-review-stock">
      <summary>{uiText("Also planned for earlier meals")} · {report.sharedStockCount}</summary>
      <ul>{report.sharedStock.map(row => <li key={row.itemId}>
        <strong>{row.name}</strong>
        <EarlierUse {...row}/>
        <span>{uiText("Projected available ")}{row.available} {unitLabel(row.unit, row.available)}</span>
      </li>)}</ul>
      {report.sharedStockCount !== report.sharedStock.length && <p>{uiText("Showing the first 32 items.")}</p>}
    </details>}
    <p>{uiText("Checks remaining stock, ingredient use, past changes, meal times and missing nutrition. This review does not change your menu or inventory.")}</p>
  </div>;
}

export default function MealPlanner({ plan, ...props }: Props) {
  const [open, setOpen] = useState('');
  const count = useMemo(() => readPlanFeedback(props.state.planningMemory, props.date).suggestions.length,
    [props.state.planningMemory, props.date]);
  const panels = [
    { id: 'feedback', title: uiText("Menu feedback"), Icon: History },
    { id: 'library', title: uiText("Familiar meals"), Icon: BookOpen },
    { id: 'review', title: uiText("Menu review"), Icon: ClipboardCheck },
  ];
  return <details className="meal-planner">
    <summary>
      <strong>{uiText("Meal planning tools")}</strong>
      <span>{count > 0 ? uiText("Suggestions to review") + ' · ' + count : uiText("Feedback · Library · Review")}</span>
      <ChevronDown size={16} aria-hidden="true"/>
    </summary>
    <div className="meal-planner-options">
      {panels.map(({ id, title, Icon }) => <button type="button" key={id} aria-expanded={open === id}
        aria-controls={'meal-planner-' + id} onClick={() => setOpen(open === id ? '' : id)}>
        <Icon size={16} aria-hidden="true"/>{title}
        {id === 'feedback' && count > 0 && <span>{count}</span>}
      </button>)}
    </div>
    {panels.map(({ id, title }) => <div key={id} id={'meal-planner-' + id} role="region" aria-label={title}
      className="panel meal-planner-panel" hidden={open !== id}>
      {open === id && (id === 'feedback' ? <PlanFeedback {...props}/> : id === 'library'
        ? <MealLibrary {...props}/> : <MenuReview plan={plan} state={props.state}/>)}
    </div>)}
  </details>;
}
