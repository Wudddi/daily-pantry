import { intakePlanFingerprint, intakeSourceAmounts } from './intake-draft.mjs';
import { foodLayoutFingerprint, foodLayoutTarget } from './food-layout.mjs';
import { isPersonalFoodChecked } from './personal-food-checklist.mjs';
import { extraReportedFoods } from './personal-food-view.mjs';
import { finalFoodKeys, reportFoodKey } from './meal-execution.mjs';
import { futureLines } from './menu-stock.mjs';

const finite = n => Number.isFinite(n) && n >= 0;
const round = n => Math.round(n * 1e6) / 1e6;
const messages = {
  closed: 'This menu is closed. Review the original intake before making a correction.',
  draft: 'Review or discard the saved intake draft before confirming food.',
  meal: 'This meal is no longer on the menu. Refresh and review it.',
  unknown: 'A selected portion or its earlier intake is unclear. Review the amounts before confirming.',
  checked: 'Check the foods you ate before confirming.',
  covered: 'No new intake to record. Previous reports and skipped portions are preserved.',
  stock: 'Stock needs review. This action cannot adjust unrelated food or refund earlier deductions.',
  pending: 'Some balances need review. Those amounts will stay unchanged.',
  short: 'Some food exceeds the available stock. The shortfall is recorded separately.',
  untracked: 'Items with an unknown balance stay unknown.',
  manual: 'Manually counted packages stay unchanged. Only intake and nutrition are recorded for them.',
};

function digest(data) {
  const text = JSON.stringify(data);
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x85ebca6b);
  }
  return [text.length, a >>> 0, b >>> 0].join('-');
}

export function emptyConfirmation() {
  return { canApply: false, fingerprint: '', issues: [], warnings: [], rows: [], skippedCount: 0,
    retainedCount: 0, extraCount: 0, debits: [], completedMealIds: [] };
}

/** Resolve selection by visible meal, with exact source line IDs for the
 * actual records. Never infer an extra portion from an existing report. */
export function selectConfirmation(plan, items, input) {
  const preview = emptyConfirmation(), additions = new Map(), totals = new Map();
  const result = { preview, additions, totals };
  const block = message => { if (!preview.issues.includes(message)) preview.issues.push(message); };
  const checked = input?.scope === 'checked';
  const display = plan.meals.find(meal => meal.id === input?.mealId);
  if (!['draft', 'reserved'].includes(plan.status)) block(messages.closed);
  if (plan.intakeDraft) block(messages.draft);
  if (checked ? input.mealId !== undefined : input?.scope !== 'meal' || !display || display.state === 'cancelled') block(messages.meal);
  if (preview.issues.length) return result;
  const actuals = intakeSourceAmounts(plan);
  const extras = extraReportedFoods(plan);
  preview.extraCount = checked ? [...extras.values()].reduce((n, rows) => n + rows.length, 0) : extras.get(display.id)?.length ?? 0;
  let selected = 0;
  for (const meal of plan.meals) {
    if (meal.state === 'cancelled') continue;
    const closed = meal.state === 'completed';
    const final = finalFoodKeys(meal);
    const outstanding = futureLines(plan, meal), remaining = new Map();
    for (const line of outstanding) {
      const key = reportFoodKey(line), previous = remaining.get(key);
      remaining.set(key, finite(line.quantity) && previous !== null ? round((previous ?? 0) + line.quantity) : null);
    }
    let count = 0, complete = !checked && !closed;
    const updates = [];
    for (const line of meal.plannedItems) {
      if (line.quantity === 0) continue;
      const displayMealId = foodLayoutTarget(plan, meal.id, 'planned', line.id);
      const include = checked ? isPersonalFoodChecked(plan, meal.id, line.id) : displayMealId === display.id;
      const source = actuals.get(meal.id)?.get(line.id);
      const key = reportFoodKey(line);
      const incoming = closed && outstanding.find(row => row.id === line.id);
      const resolved = !closed && final.has(key);
      const covered = resolved || closed && !incoming || finite(source?.reported) && source.reported >= line.quantity;
      if (!include) {
        if (!covered) complete = false;
        continue;
      }
      count++; selected++;
      if (resolved && (source?.reported ?? 0) < line.quantity) { preview.skippedCount++; continue; }
      if (covered) { preview.retainedCount++; continue; }
      const left = remaining.get(key) ?? (remaining.has(key) ? null : 0);
      if (source?.blocked || !finite(source?.reported) || !finite(line.quantity) || !finite(left)) {
        block(messages.unknown); continue;
      }
      const additional = round(line.quantity - source.reported);
      if (!additional) { preview.retainedCount++; continue; }
      // If an overage on another line for this same SKU would change the
      // answer, require review instead of assigning the overage by row order.
      if (additional > left) { block(messages.unknown); continue; }
      remaining.set(key, round(left - additional));
      const name = line.name || line.nutritionSnapshot?.name || items.find(item => item.id === line.itemId)?.name || line.itemId;
      const quantity = round(line.quantity * source.factor), reported = round(source.reported * source.factor);
      preview.rows.push({ sourceMealId: meal.id, displayMealId, lineId: line.id, itemId: line.itemId, name,
        unit: source.unit, quantity, reported, additional: round(quantity - reported) });
      updates.push({ line, displayMealId, name, additional,
        id: 'ui-confirm-' + digest([plan.id, meal.id, line.id, meal.actualEntries.length, line.quantity, source.reported]) });
      if (line.itemId !== null) totals.set(line.itemId, round((totals.get(line.itemId) ?? 0) + additional));
    }
    if (updates.length) additions.set(meal.id, updates);
    if (count && complete && (updates.length || meal.actualEntries.length)) preview.completedMealIds.push(meal.id);
  }
  if (!preview.issues.length && !preview.rows.length && !preview.completedMealIds.length) block(checked && !selected ? messages.checked : messages.covered);
  return result;
}

/** Compare the real, detached accounting result with the authorized rows.
 * Never turn a food confirmation into an unrelated debit or a refund. */
export function confirmationImpact(old, items, settled, input, selection) {
  const { preview, totals } = selection;
  const warnings = new Set(), before = new Map(old.accountedDebits.map(row => [row.itemId, row]));
  const after = new Map(settled.plan.accountedDebits.map(row => [row.itemId, row]));
  for (const [index, item] of items.entries()) {
    const prior = before.get(item.id), next = after.get(item.id);
    const credit = round((next?.quantity ?? 0) - (prior?.quantity ?? 0));
    const amount = totals.get(item.id) ?? 0;
    const quantity = item.quantity === null ? null : round(item.quantity - settled.items[index].quantity);
    if (credit < 0 || credit > amount || quantity < 0 || quantity > amount) {
      preview.issues.push(messages.stock); return preview;
    }
    if (!amount) continue;
    if (item.manualPackageCount) warnings.add(messages.manual);
    if ((next?.shortfallQuantity ?? 0) > (prior?.shortfallQuantity ?? 0)) warnings.add(messages.short);
    if (quantity === null && credit > 0) warnings.add(messages.untracked);
    if (quantity > 0 || quantity === null && credit > 0) preview.debits.push({ itemId: item.id, name: item.name, unit: item.unit, quantity });
  }
  if (settled.plan.accountingIssues.some(issue => totals.has(issue.itemId))) warnings.add(messages.pending);
  preview.warnings = [...warnings];
  preview.canApply = true;
  preview.fingerprint = 'confirm-' + digest([old.id, old.date, input.scope, input.mealId, intakePlanFingerprint(old, items),
    foodLayoutFingerprint(old), old.personalFoodChecks, old.accountedDebits, old.dailySettlement, preview]);
  return preview;
}
