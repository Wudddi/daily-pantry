export type CurrentDaySettlementReason = 'ready' | 'invalid_date' | 'different_local_date' | 'policy_disabled'
  | 'before_policy' | 'before_cutoff' | 'no_plan' | 'ambiguous_plan' | 'closed_plan' | 'no_food_menu'
  | 'pending_intake_draft' | 'already_processed' | 'settlement_conflict';
export type CurrentDaySettlementCandidate = {
  date: string; localDate: string; ready: boolean; reason: CurrentDaySettlementReason;
  planId: string | null; policyStartDate: string | null;
};
export function currentDaySettlementCandidate(state: unknown, date: string, at?: string): CurrentDaySettlementCandidate;
export function dailyMenuSettlementCandidates(state: unknown, now?: string): { enabled: boolean; localDate: string; policy: import('./daily-menu-policy.mjs').DailyMenuSettlementPolicy | null; candidates: { date: string; planId: string; inventoryAccounting?: string; dailySettlement: unknown }[]; total: number; hasMore: boolean; ambiguousDates: string[];
  /** Present while enabled; processed old dates are not returned as new candidates. */
  alreadyProcessedCount?: number; pendingPreviousCount?: number };
