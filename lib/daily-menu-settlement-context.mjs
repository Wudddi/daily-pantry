import { readDailyMenuSettlementPolicy } from './daily-menu-policy.mjs';

/** Preserve the owner's original setting text while identifying the current rule. */
export function dailyMenuPolicyContext(state) {
  const policy = readDailyMenuSettlementPolicy(state);
  if (!policy) return null;
  return {
    ...policy, basis: 'checked_and_reported',
    instructions: 'When enabled, count saved food checks and explicit reports only. Skip unchecked unreported items. A saved intake draft blocks settlement. Checks alone create no actual intake or immediate debit. Honor explicit corrections including zero and apply only the difference after existing credits. Never replay a processed day. sourceText records the original setting.',
  };
}

/** Bounded accounting receipt. Read frozen evidence, never today's live checks. */
export function dailyMenuSettlementSummary(plan) {
  if (plan.dailySettlement === undefined) return undefined;
  const source = plan.dailySettlement;
  if (!source || typeof source !== 'object' || Array.isArray(source) || source.source !== 'automatic_menu') {
    throw Object.assign(new Error("The automatic settlement summary could not be read reliably. Review the original record."), { status: 503, code: 'DAILY_MENU_SETTLEMENT_CONTEXT_UNAVAILABLE' });
  }
  const timestamp = value => typeof value === 'string' && value.length <= 50 && Number.isFinite(Date.parse(value)) ? value : null;
  const day = typeof source.date === 'string' && /^\d{4}-\d\d-\d\d$/.test(source.date) && Number.isFinite(Date.parse(source.date)) && new Date(source.date).toISOString().slice(0, 10) === source.date ? source.date : null;
  const basis = ['auto_planned', 'checked_and_reported'].includes(source.basis) ? source.basis : 'unknown';
  const checked = basis === 'checked_and_reported';
  const description = checked ? 'Saved checks and explicit reports only. Frozen line counts do not imply debits.'
    : basis === 'auto_planned' ? 'Legacy saved-menu assumptions may include unchecked foods.' : 'Unknown basis. Review the original record.';
  return {
    source: 'automatic_menu', basis, date: day,
    accounting: ['settled', 'pending_reconciliation'].includes(source.accounting) ? source.accounting : 'unknown',
    attemptedAt: timestamp(source.attemptedAt), settledAt: timestamp(source.settledAt), lastReconciledAt: timestamp(source.lastReconciledAt),
    assumedMealCount: Array.isArray(source.assumedMealIds) ? source.assumedMealIds.length : null,
    plannedMealCount: Array.isArray(source.plannedMeals) ? source.plannedMeals.length : null,
    ...(checked ? { checkedLineCount: Array.isArray(source.plannedMeals) && source.plannedMeals.every(meal => Array.isArray(meal?.plannedItems))
      ? source.plannedMeals.reduce((sum, meal) => sum + meal.plannedItems.length, 0) : null } : {}),
    actualReportsIndependent: true,
    instructions: description + ' This is accounting, not evidence of actual meal completion. pending_reconciliation requires review. Do not deduct old entries again. Menu or check changes do not reopen settlement. Apply explicit actual corrections including zero by difference only.',
  };
}
