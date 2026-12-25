import test from 'node:test';
import assert from 'node:assert/strict';
import { DAY, ID, fixture, mutate, plan, recipeMoves } from './fixtures/food-layout.mjs';

const midnight = '2026-04-10T05:00:00.000Z';
const oats = state => state.items.find(item => item.id === 'demo-oats').quantity;
const settle = state => mutate(state, 'settle_daily_menu', {
  planId: ID, effectiveDate: DAY, policyStartDate: DAY, confirmed: true,
}, midnight);

test('moving an actual to the checked meal also offsets that serving and freezes the link', () => {
  let state = fixture();
  state.dailyMenuSettlementPolicy.enabled = true;
  const report = (mode, quantity) => mutate(state, 'record_meal_intake', {
    planId: ID, mealId: 'dinner', mode,
    entries: [{id:'oats-at-dinner', itemId:'demo-oats', quantity, unit:'g', sourceText:'Actual oat portion'}],
  }, mode === 'correct' ? '2026-04-10T05:06:00Z' : DAY + 'T23:00:00Z');
  state = report('append', 25);
  const move = targetMealId => mutate(state, 'set_food_layout', {planId:ID,
    moves:[{sourceMealId:'dinner',sourceKind:'actual',sourceId:'oats-at-dinner',targetMealId}]});
  state = settle(move('breakfast'));
  assert.equal(oats(state), 960);
  state = move('dinner');
  state = report('correct', 30);
  assert.equal(oats(state), 970);
});

test('one partial report cannot offset two different checked servings of the same item', () => {
  let state = fixture();
  state.dailyMenuSettlementPolicy.enabled = true;
  state = mutate(state, 'patch_meal_plan', {planId:ID, mode:'draft',
    mealPatches:[{id:'dinner', itemPatches:[{id:'more-oats', itemId:'demo-oats', quantity:60}]}]});
  state = mutate(state, 'set_food_personal_check', {planId:ID, mealId:'dinner', lineIds:['more-oats'], checked:true});
  state = mutate(state, 'set_food_layout', {planId:ID, moves:recipeMoves('dinner')});
  state = mutate(state, 'record_meal_intake', {planId:ID, mealId:'dinner', mode:'append',
    entries:[{id:'partial',itemId:'demo-oats',quantity:70,unit:'g',sourceText:'Ate 70 g so far'}]});
  assert.equal(oats(state), 930);
  assert.equal(oats(settle(state)), 900);
});

for (const timing of ['before', 'after']) {
  test('reporting a moved checked portion ' + timing + ' settlement charges it once under either meal ID', () => {
    for (const mealId of ['dinner', 'breakfast']) {
      let state = fixture();
      state.dailyMenuSettlementPolicy.enabled = true;
      state = mutate(state, 'set_food_layout', { planId: ID, moves: recipeMoves('dinner') });
      assert.equal(oats(state), 1000);
      assert(plan(state).personalFoodChecks.checks.some(row =>
        row.mealId === 'breakfast' && row.lineId === 'square-oats' && row.checked));
      if (timing === 'after') {
        state = settle(state);
        assert.equal(oats(state), 960);
      }
      state = mutate(state, 'record_meal_intake', {
        planId: ID, mealId, mode: 'append',
        entries: [{ id: 'oats-eaten', itemId: 'demo-oats', quantity: 40, unit: 'g', sourceText: 'Ate the moved 40 g of oats' }],
      }, timing === 'before' ? DAY + 'T23:00:00.000Z' : '2026-04-10T05:02:00.000Z');
      assert.equal(oats(state), 960, mealId);
      if (timing === 'before') state = settle(state);
      assert.equal(oats(state), 960, mealId);
      assert.equal(plan(state).accountedDebits.find(line => line.itemId === 'demo-oats').quantity, 40);
      const facts = plan(state).meals.flatMap(meal => meal.actualEntries
        .filter(entry => entry.itemId === 'demo-oats').map(entry => [meal.id, entry.id, entry.quantity]));
      assert.deepEqual(facts, [[mealId, 'oats-eaten', 40]]);
      assert.strictEqual(settle(state), state);
    }
  });
}
