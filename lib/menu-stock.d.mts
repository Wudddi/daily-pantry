import type { DietPlan, Meal, PlannedFood } from './diet-types';
import type { FoodItem } from './inventory-types';

export type StockForecast = { earlierUse: number | null; projectedAvailable: number | null; unit: string };
export type MenuRequirement = { quantity: number | null; unit: string; meals: Set<string> };
type FutureLine = Omit<PlannedFood, 'quantity'> & { quantity: number | null };
export function projectEarlierMeals(state: unknown, targetDate: string, today?: string): Map<string, StockForecast>;
export function menuCredit(plan: DietPlan, item: FoodItem): number;
export function futureLines(plan: DietPlan, meal: Meal): FutureLine[];
export function remainingMenuRequirements(plan: DietPlan, visit?: (meal: Meal, lines: FutureLine[]) => void): Map<string, MenuRequirement>;
