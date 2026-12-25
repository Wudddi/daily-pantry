// Both views reference the same item IDs. Changing views never moves a stock
// balance or disconnects a recipe, settlement or reconciliation from its item.
export const MAX_ITEMS = 10_000;

export function isHistoricalItem(item) {
  return item.status === 'archived' || item.status === 'depleted' || item.quantity === 0;
}

export function inventoryCapacity(items) {
  const total = items.length;
  const history = items.reduce((count, item) => count + Number(isHistoricalItem(item)), 0);
  return { limit: MAX_ITEMS, total, current: total - history, history, remaining: Math.max(0, MAX_ITEMS - total) };
}
