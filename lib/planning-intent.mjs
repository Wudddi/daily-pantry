import { canonicalLocalDate } from './calendar-date.mjs';

export const PLANNING_INTENT_KINDS = ['reserve', 'prioritize', 'prepare', 'pause', 'avoid', 'use_first'];
export const PLANNING_INTENT_LABELS = {
  reserve: "Save for a specific dish",
  prioritize: "Prefer in upcoming meals",
  prepare: "Needs preparation",
  pause: "Skip for now",
  avoid: "Only include on request",
  use_first: "Use first",
};

/** An item preference applies through the named local meal date, inclusive. */
export function activePlanningIntent(item, date) {
  const intent = item.planningIntent;
  if (!intent || item.category === 'supplement') return null;
  return intent.until && intent.until < (date ?? canonicalLocalDate()) ? null : intent;
}

// Existing priority flags are retained under a temporary override.
export function hasPlanningPriority(item, date) {
  const intent = activePlanningIntent(item, date);
  return intent ? intent.kind === 'prioritize' || intent.kind === 'use_first' : item.priority === true;
}
