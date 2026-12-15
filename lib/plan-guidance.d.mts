import type { FeedbackChange, FeedbackRule, FeedbackSuggestion } from './plan-feedback.mjs';
import type { LibraryMeal, LibraryFood } from './meal-library.mjs';
import type { PlanningIntent } from './planning-intent.mjs';

export type PlanningBrief = {
  date: string;
  active: FeedbackRule[];
  suggestions: FeedbackSuggestion[];
  recentEdits: { key: string; date: string; changes: FeedbackChange[]; omitted?: number }[];
  itemUses: (PlanningIntent & { itemId: string; name: string })[];
  familiarMeals: (Omit<LibraryMeal, 'foods'> & {
    foods: Omit<LibraryFood, 'name'>[];
    review?: (PlanningIntent & { itemId: string })[];
  })[];
  instructions: string;
  omitted: Record<'active' | 'suggestions' | 'recentEdits' | 'itemUses' | 'familiarMeals', number>;
};
export function planningDate(value?: unknown, fallback?: string): string;
export function planningBrief(state: unknown, date: string, today: string, options?: { focused?: boolean }): PlanningBrief | undefined;
export function readPlanningMemory(state: unknown, input?: unknown): {
  revision: number; date: string; section: string; entries: unknown[]; total: number;
  nextCursor: number | null; instructions: string;
};
