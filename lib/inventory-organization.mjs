import { effectivePantryCategory } from './baking-ingredients.mjs';
import { hasPlanningPriority } from './planning-intent.mjs';
import { canonicalLocalDate } from './calendar-date.mjs';
import { isHistoricalItem } from './inventory-capacity.mjs';

// Inventory presentation is deliberately stable: editing a label should not
// move a product, and shelf-stable supplies do not crowd the daily food list.
export const FOOD_CATEGORY_ORDER = ['prepared', 'protein', 'staple', 'vegetable', 'fruit', 'nuts', 'bread', 'dessert', 'other'];
export const SAVORY_CATEGORY_ORDER = ['pickled', 'spice', 'dried_goods', 'condiment'];
const CATEGORY_ORDER = [...FOOD_CATEGORY_ORDER, 'baking', ...SAVORY_CATEGORY_ORDER, 'supplement'];
export function categoryScope(category) {
  if (category === 'baking' || category === 'supplement') return category;
  return SAVORY_CATEGORY_ORDER.includes(category) ? 'condiment' : 'food';
}
const collator = new Intl.Collator('en-CA', { numeric: true, sensitivity: 'base' });
export const isInventoryArchived = isHistoricalItem;
export function inventoryItemInScope(item, scope) {
  if (scope === 'archive') return isInventoryArchived(item);
  if (isInventoryArchived(item)) return false;
  return categoryScope(effectivePantryCategory(item)) === scope;
}
export function inventoryScopeCounts(items) {
  const counts = { food: 0, baking: 0, supplement: 0, condiment: 0, archive: 0 };
  for (const item of items) counts[isInventoryArchived(item) ? 'archive' : categoryScope(effectivePantryCategory(item))]++;
  return counts;
}
const categoryRank = new Map(CATEGORY_ORDER.map((key, index) => [key, index]));
function sortRank(item, date) {
  const category = categoryRank.get(effectivePantryCategory(item)) ?? CATEGORY_ORDER.length;
  return category * 2 + Number(!hasPlanningPriority(item, date));
}
function compareRanked(a, b, rankA, rankB) {
  return rankA - rankB
    || Number(a.status === 'pending') - Number(b.status === 'pending')
    || collator.compare(a.name, b.name)
    || collator.compare(a.id, b.id);
}
export function compareInventoryItems(a, b, date) {
  return compareRanked(a, b, sortRank(a, date), sortRank(b, date));
}
function sortItems(rows, date) {
  // Resolve categories and active intentions once per result, never per sort
  // comparison. The cache belongs to this read so edits are visible immediately.
  const ranks = new Map(rows.map(item => [item, sortRank(item, date)]));
  return rows.sort((a, b) => compareRanked(a, b, ranks.get(a), ranks.get(b)));
}
const normalizeSearch = text => text.normalize('NFKC').toLocaleLowerCase('en-CA').trim();
function matchesInventorySearch(item, search) {
  if (!search) return true;
  const searchable = [item.name, item.brand, ...(item.aliases ?? []), item.notes, item.planningIntent?.note, item.ingredients, item.supplementFacts].filter(Boolean);
  return normalizeSearch(searchable.join(' ')).includes(search);
}
// Search across all sections without changing the user's last scope or filters.
// Retained labels and pending portions are never available-balance results.
export function inventorySearchSections(items, query, date = canonicalLocalDate()) {
  const search = normalizeSearch(query);
  if (!search) return [];
  const sections = { available: [], pending: [], archive: [] };
  for (const item of items) {
    if (!matchesInventorySearch(item, search)) continue;
    const key = isInventoryArchived(item) ? 'archive' : item.status === 'available' ? 'available' : 'pending';
    sections[key].push(item);
  }
  return Object.entries(sections).filter(([, rows]) => rows.length).map(([key, rows]) => ({
    key, items: sortItems(rows, date),
  }));
}
export function inventoryViewItems(items, { scope = 'food', filter = 'all', category = 'all', query = '', date = canonicalLocalDate() } = {}) {
  const search = normalizeSearch(query);
  return sortItems(items.filter(item => {
    if (!inventoryItemInScope(item, scope)) return false;
    if (category !== 'all' && effectivePantryCategory(item) !== category) return false;
    if (filter === 'available' && item.status !== 'available') return false;
    if (filter === 'pending' && item.status !== 'pending') return false;
    if (filter === 'priority' && (item.status !== 'available' || !hasPlanningPriority(item, date))) return false;
    if (filter === 'missing' && (item.category === 'supplement' || item.status !== 'available' || !['kcal', 'protein', 'carbs', 'fat'].some(key => item.nutrition?.[key] === null))) return false;
    return matchesInventorySearch(item, search);
  }), date);
}
export function groupInventoryItems(items) {
  const groups = [];
  for (const item of items) {
    const category = effectivePantryCategory(item);
    let group = groups.find(value => value.category === category);
    if (!group) { group = { category, items: [] }; groups.push(group); }
    group.items.push(item);
  }
  return groups;
}
