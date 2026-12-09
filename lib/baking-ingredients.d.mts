import type { Category } from './inventory-types';

type PantryProduct = {
  name: string;
  category: Category;
  aliases?: readonly string[];
  categoryPinned?: boolean;
};
export type BakingIngredientKind = 'butter' | 'chocolate' | 'cocoa' | 'matcha' |
  'leavener' | 'yeast' | 'flour' | 'starch' | 'sweetener' | 'vanilla' | 'gelling_agent' | 'other_baking';
export function bakingIngredientKind(item: PantryProduct): BakingIngredientKind | null;
export function effectivePantryCategory(item: PantryProduct): Category;
export function isBakingQuery(query: string): boolean;
