export const PLANNING_INTENT_KINDS: readonly ['reserve', 'prioritize', 'prepare', 'pause', 'avoid', 'use_first'];
export const PLANNING_INTENT_LABELS: Record<PlanningIntent['kind'], string>;
export type PlanningIntent = {
  kind: typeof PLANNING_INTENT_KINDS[number];
  note?: string;
  until?: string;
};
type PlanningItem = { category?: string; planningIntent?: PlanningIntent | null; priority?: boolean };
export function activePlanningIntent(item: PlanningItem, date?: string): PlanningIntent | null;
export function hasPlanningPriority(item: PlanningItem, date?: string): boolean;
