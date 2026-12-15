import type { DietPlan } from './diet-types';
import type { FoodItem } from './inventory-types';

export type ChecklistConfirmationInput = { scope: 'checked' } | { scope: 'meal'; mealId: string };
export type ChecklistConfirmationPreview = {
  canApply: boolean;
  fingerprint: string;
  issues: string[];
  warnings: string[];
  rows: {
    sourceMealId: string; displayMealId: string; lineId: string; itemId: string | null;
    name: string; unit: string; quantity: number; additional: number; reported: number;
  }[];
  skippedCount: number;
  retainedCount: number;
  extraCount: number;
  debits: { itemId: string; name: string; unit: string; quantity: number | null }[];
  completedMealIds: string[];
};
export type ChecklistAccountingContext = {
  inventoryReconciliationHistory?: unknown;
  events?: unknown;
  eventHistory?: unknown;
};
export function previewChecklistConfirmation(plan: DietPlan, items: FoodItem[], input: ChecklistConfirmationInput, accountingContext?: ChecklistAccountingContext): ChecklistConfirmationPreview;
