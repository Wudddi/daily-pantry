import type { DailyMenuSettlementPolicy } from './daily-menu-policy.mjs';
export type DailyMenuPolicyContext = DailyMenuSettlementPolicy & { basis: 'checked_and_reported'; instructions: string };
export function dailyMenuPolicyContext(state: { dailyMenuSettlementPolicy?: DailyMenuSettlementPolicy }): DailyMenuPolicyContext | null;
export type DailyMenuSettlementSummary = {
  source: 'automatic_menu'; basis: 'auto_planned' | 'checked_and_reported' | 'unknown'; date: string | null;
  accounting: 'settled' | 'pending_reconciliation' | 'unknown';
  attemptedAt: string | null; settledAt: string | null; lastReconciledAt: string | null;
  assumedMealCount: number | null; plannedMealCount: number | null; checkedLineCount?: number | null; actualReportsIndependent: true; instructions: string;
};
export function dailyMenuSettlementSummary(plan: { dailySettlement?: unknown }): DailyMenuSettlementSummary | undefined;
