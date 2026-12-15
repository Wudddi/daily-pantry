import type { MealSlot } from './diet-types';
import type { FoodItem } from './inventory-types';
import type { PlanningIntent } from './planning-intent.mjs';

export type LibraryFood = {
  itemId: string | null;
  name: string;
  quantity: number | null;
  unit: string;
  stock: 'available' | 'check' | 'missing';
  earlierUse?: number | null;
};

export type LibraryMeal = {
  key: string;
  kind: 'meal' | 'recipe';
  title: string;
  slot: MealSlot;
  count: number;
  lastDate: string;
  choice: 'favorite' | 'hidden' | null;
  foods: LibraryFood[];
  stock: LibraryFood['stock'];
  portion?: number;
  review?: (PlanningIntent & { itemId: string })[];
  similarToFavorite?: { key: string; title: string };
};

export function matchingHiddenMeal(
  meal: {
    slot: MealSlot;
    plannedItems: readonly { id: string; itemId: string | null; unit?: string; name?: string }[];
    recipeGroups?: readonly { lineIds: readonly string[] }[];
  },
  choices?: Record<string, 'favorite' | 'hidden'>
): boolean;

type LibraryState = {
  items: readonly Pick<FoodItem, 'id' | 'name' | 'category' | 'unit' | 'status' | 'quantity' | 'planningIntent'>[];
  plans?: readonly unknown[];
  planningMemory?: { mealChoices?: Record<string, 'favorite' | 'hidden'> };
};
type LibraryOptions = { includeHidden?: boolean; date?: string; targetDate?: string };
export function mealReadiness(meal: LibraryMeal): number;
export function mealLibraryEntries(state: LibraryState, options?: LibraryOptions): LibraryMeal[];
export function buildMealLibrary(state: LibraryState, options?: LibraryOptions & { limit?: number }): LibraryMeal[];
