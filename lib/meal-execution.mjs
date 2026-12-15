import { unitLabel } from './english-display.mjs';

const rows = value => Array.isArray(value) ? value : [];
const nameKey = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '') : '';

// The settlement ledger groups inventory by SKU and external foods by name
// and unit. Resolve the last applicable report per food, never per meal.
export function reportFoodKey(entry) {
  return entry.itemId === null
    ? 'external:' + nameKey(entry.name ?? entry.nutritionSnapshot?.name) + ':' + entry.unit
    : 'item:' + entry.itemId;
}

export function foodReportDecision(meal, facts) {
  if (!facts.length || facts.some(entry => !Number.isFinite(entry.quantity))) {
    return { quantity: null, final: false };
  }
  const quantity = facts.reduce((sum, entry) => sum + entry.quantity, 0);
  const ids = new Set(facts.map(entry => entry.id));
  const last = rows(meal.reportHistory).findLast(report => rows(report.entryIds).some(id => ids.has(id)));
  return { quantity, final: quantity === 0 || last?.mode === 'correct' };
}

/** Only a compatible, explicit final amount replaces the plan. Missing
 * evidence and conflicts still require review, never a guessed amount. */
export function finalFoodKeys(meal) {
  const groups = new Map();
  for (const entry of rows(meal.actualEntries)) {
    const key = reportFoodKey(entry);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  const final = new Set();
  for (const [key, facts] of groups) {
    if (!foodReportDecision(meal, facts).final) continue;
    const unit = facts[0].unit;
    if (!facts.every(entry => entry.unit === unit)) continue;
    if (rows(meal.plannedItems).some(line => reportFoodKey(line) === key && line.unit !== unit)) continue;
    final.add(key);
  }
  return final;
}

/** Read-only execution view: reports never rewrite the saved plan. */
export function mealExecutionView(meal) {
  const actualEntries = rows(meal.actualEntries), plannedItems = rows(meal.plannedItems);
  const mode = meal.state === 'completed' || meal.state === 'cancelled' ? 'actual' : meal.state === 'in_progress' || actualEntries.length ? 'partial' : 'planned';
  if (mode !== 'partial') return { mode, actualEntries, plannedItems, remainingItems: [] };
  const final = finalFoodKeys(meal);
  const used = new Map();
  const remainingItems = plannedItems.filter(line => !final.has(reportFoodKey(line))).map(line => {
    const matching = actualEntries.filter(entry => line.itemId != null || entry.itemId != null
      ? line.itemId != null && line.itemId === entry.itemId
      : !!nameKey(line.name ?? line.nutritionSnapshot?.name)
        && nameKey(line.name ?? line.nutritionSnapshot?.name) === nameKey(entry.name ?? entry.nutritionSnapshot?.name));
    const uncertain = matching.some(entry => !Number.isFinite(entry.quantity) || entry.quantity < 0 || entry.unit !== line.unit);
    if (uncertain) return { ...line, quantity: null, remainingNote: "Remaining balance needs review; original plan " + line.quantity + ' ' + unitLabel(line.unit, line.quantity) };
    const taken = matching.reduce((sum, entry) => sum + entry.quantity, 0);
    const previous = used.get(matching[0]) ?? 0;
    const allocated = Math.min(line.quantity, Math.max(0, taken - previous));
    if (matching.length) used.set(matching[0], previous + allocated);
    return { ...line, quantity: Math.max(0, Math.round((line.quantity - allocated) * 1e6) / 1e6), remainingNote: '' };
  }).filter(line => line.quantity === null || line.quantity > 0);
  return { mode, actualEntries, plannedItems, remainingItems };
}
