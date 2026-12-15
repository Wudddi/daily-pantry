import type { FeedbackItem } from './plan-feedback.mjs';
import type { DietPlan } from './diet-types';
import type { PlanNutritionTotal } from './diet-nutrition.mjs';

export type MenuIssue = {
  code: 'close_meals' | 'training_gap' | 'partial_nutrition' | 'reference_range' | 'hidden_meal'
    | 'repeated_edit' | 'prior_edit' | 'unavailable' | 'reserve' | 'prepare' | 'pause' | 'avoid'
    | 'check_balance' | 'shortage';
  meal?: string; time?: string; trainingTime?: string;
  quantity?: number; available?: number; name?: string; reason?: string;
  onHand?: number; earlierUse?: number; shortfall?: number;
  itemId?: string; unit?: string; key?: string; before?: FeedbackItem; after?: FeedbackItem;
  nutrient?: PlanNutritionTotal['key']; value?: number; range?: [number, number];
};
export type MenuReview = {
  date: string; planId: string; upcomingMeals: number; totals: PlanNutritionTotal[]; issues: MenuIssue[];
  sharedStock?: { itemId: string; name: string; unit: string; onHand: number; earlierUse: number; available: number }[];
  sharedStockCount?: number;
  issueCount: number; truncated: boolean; activeRuleCount: number; instructions: string;
};
export function reviewMenu(state: unknown, plan: DietPlan, options?: {
  trainingTime?: string; targets?: Partial<Record<PlanNutritionTotal['key'], [number, number]>>;
}): MenuReview;
export function previewMenu(state: unknown, input?: unknown): MenuReview & {
  revision: number; inventoryEffect: 'none'; saved: false;
};
