import type { MealSlot } from './diet-types';
import type { FoodItem } from './inventory-types';

export type LibraryFood = {
  itemId: string | null;
  name: string;
  quantity: number | null;
  unit: string;
  stock: 'available' | 'check' | 'missing';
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
};

export function matchingHiddenMeal(
  meal: {
    slot: MealSlot;
    plannedItems: readonly { id: string; itemId: string | null; unit?: string; name?: string }[];
    recipeGroups?: readonly { lineIds: readonly string[] }[];
  },
  choices?: Record<string, 'favorite' | 'hidden'>
): boolean;

export function buildMealLibrary(
  state: {
    items: readonly Pick<FoodItem, 'id' | 'name' | 'category' | 'unit' | 'status' | 'quantity'>[];
    plans?: readonly unknown[];
    planningMemory?: { mealChoices?: Record<string, 'favorite' | 'hidden'> };
  },
  options?: { includeHidden?: boolean; limit?: number; date?: string }
): LibraryMeal[];
