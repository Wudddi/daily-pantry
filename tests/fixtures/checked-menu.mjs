import { applyMutation } from '../../lib/inventory.mjs';

// Exercise the same persisted line checks used by the food checklist.
export function checkAllMeals(state, plan = state.plans[0], at = state.updatedAt) {
  return plan.meals.reduce((next, meal) => applyMutation(next, {
    action: 'set_food_personal_check', operationId: 'fixture-check-' + next.revision,
    expectedRevision: next.revision, planId: plan.id, mealId: meal.id, wholeMeal: true, checked: true,
  }, at), state);
}
