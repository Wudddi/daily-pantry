import type { DietPlan } from './diet-types';

type FoodTarget = { mealId:string; lineId:string };
type RecipeTarget = { mealId:string; groupId:string };
export type OverviewTarget = FoodTarget | RecipeTarget;
export type Replacement = { itemId:string; quantity:number; unit:string };
export type OverviewChange = { edit:'amount'; quantity:number; unit:string } | { edit:'remove' } | ({ edit:'replace' } & Replacement);
export type EditableFood = FoodTarget & { kind:'food'; itemId:string|null; name:string; amount:number; unit:string; factor:number; kept:number; reported:number };
export type EditableRecipe = RecipeTarget & { kind:'recipe'; name:string; foods:EditableFood[]; partial:boolean };
export type EditablePortion = EditableFood | EditableRecipe;
export function overviewEdits(plan?:DietPlan|null): (target:OverviewTarget) => EditablePortion | undefined;
export function overviewAmount(food:EditableFood, value:number):number|null;
