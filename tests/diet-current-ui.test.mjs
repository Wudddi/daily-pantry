import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { overviewEdits } from '../lib/overview-edit.mjs';

const compiledModules = new Map();
async function componentUrl(relative) {
  if (compiledModules.has(relative)) return compiledModules.get(relative);
  let compiled = ts.transpileModule(await readFile(new URL('../app/' + relative, import.meta.url), 'utf8'), {
    fileName: relative, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  compiled = compiled.replace(/import\s+["'][^"']+\.css["'];?/g, '');
  // Historical detail editing is separate from the current-menu state under test.
  compiled = compiled.replace(/import DietHistory from ['"]\.\/diet-history['"];?/, 'const DietHistory = () => null;');
  const matches = [...compiled.matchAll(/(?<=^import[^;\n]*\s)from\s+(["'])([^"']+)\1/gm)];
  for (const match of matches) {
    const specifier = match[2];
    const url = specifier.startsWith('./') ? await componentUrl(specifier.slice(2) + '.tsx')
      : specifier.startsWith('@/') ? new URL('../' + specifier.slice(2), import.meta.url).href : import.meta.resolve(specifier);
    compiled = compiled.replace(match[0], 'from ' + JSON.stringify(url));
  }
  const url = 'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64');
  compiledModules.set(relative, url); return url;
}
const { default: DietRecords, DailyMealProgress, ActualSupplementReceipts } = await import(await componentUrl('diet-records.tsx'));
const { default: SupplementChecklist } = await import(await componentUrl('supplement-checklist.tsx'));
const { MealOverviewCard } = await import(await componentUrl('meal-overview.tsx'));
const { default: OverviewEditor } = await import(await componentUrl('overview-editor.tsx'));
const { MenuReview } = await import(await componentUrl('meal-planner.tsx'));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const nutrition = { basisAmount: 100, basisUnit: 'g', kcal: 100, protein: 10, carbs: 12, fat: 2, source: 'estimate', sourceText: '已保存估算', sourceNote: '' };
function food(id, name = id, quantity = 100, unit = 'g') { return { id, itemId: id, name, quantity, unit, sourceText: '', nutritionSnapshot: { name, unit, gramsPerUnit: null, nutrition, ingredients: '', supplementFacts: '' } }; }
function meal(id, patch = {}) { return { id, slot: id, title: { breakfast: '早餐香蕉燕麦', lunch: '午餐扁豆汤', snack: '下午加餐吐司', dinner: '晚餐Blackbird面包' }[id], plannedItems: [food(id + '-food')], plannedTime: null, plannedTimeText: '', state: 'reserved', actualEntries: [], actualTime: null, actualTimeText: '', completionReportedAt: null, reportHistory: [], sourceText: '', ...patch }; }
function dose(patch = {}) { return { id: 'creatine-am', itemId: 'creatine', plannedQuantity: 5, unit: 'g', state: 'reserved', timingSlot: 'breakfast', requirement: 'daily', scheduled: true, instruction: '', trainingDayOnly: false, plannedMealId: null, plannedTime: null, plannedTimeText: '早餐后', actualEntries: [], actualTime: null, actualTimeText: '', reportHistory: [], reportSourceText: '', nutritionSnapshot: { name: '肌酸', unit: 'g', gramsPerUnit: null, nutrition }, ...patch }; }
function plan(patch = {}) { return { id: 'daily-food-' + today(), format: 'meals_v1', date: today(), title: '完整四餐菜单', timeZone: 'America/Toronto', status: 'draft', notes: '', meals: ['breakfast', 'lunch', 'snack', 'dinner'].map(id => meal(id)), supplementDoses: [dose()], items: [], accountedDebits: [], allocationAdjustments: {}, accountingIssues: [], inventoryAccounting: 'settled', intakeBasis: 'none', createdAt: '2026-10-21T21:00:00Z', updatedAt: '2026-10-22T12:48:00Z', ...patch }; }
function renderDay(p) { return renderToStaticMarkup(React.createElement(DietRecords, { state: { revision: 294, items: [], plans: [p], dietHistory: [] }, loading: false, saving: false, error: '', refresh: async () => {}, mutate: async () => { throw new Error('render must never write'); }, dispatchCheck: async () => { throw new Error('render must never check'); } })); }
const actual = (id, name, quantity, unit = 'g') => ({ ...food(id, name, quantity, unit), quantitySource: 'reported', reportedAt: '2026-10-22T12:48:00Z', correctionHistory: [] });

test('overview editor keeps reported food separate and blocks pending or stale edits', () => {
  const p = plan({meals:[meal('breakfast', {
    state: 'in_progress', plannedItems:[food('oats', 'Oats', 100), food('cocoa', 'Cocoa', 10)],
    actualEntries:[{...actual('report-oats', 'Oats', 35), itemId:'oats', intakeLineId:'oats'}],
    recipeGroups:[{id:'bowl',name:'Cocoa oats',lineIds:['oats','cocoa']}]
  })]});
  const before = structuredClone(p), editable = overviewEdits(p);
  const render = (target, patch = {}) => renderToStaticMarkup(React.createElement(OverviewEditor, {
    plan:p, items:[], revision:1, target, portion:editable(target), pending:false, stale:false, busy:false,
    mutate() { throw Error('render must never edit'); }, onRecipe() {}, onClose() {}, ...patch
  }));
  const foodTarget = {mealId:'breakfast',lineId:'oats'}, html = render(foodTarget);
  assert.match(html, /Already recorded 35 g\. Only the remaining amount can change\./);
  assert.match(html, /Remaining planned amount[\s\S]*<input[^>]*value="65"/);
  assert.match(html, /Replace food/);
  assert.match(html, /Remove food/);
  const recipe = render({mealId:'breakfast',groupId:'bowl'});
  assert.match(recipe, /Adjust recipe portions/);
  assert.match(recipe, /Remove recipe/);
  assert.doesNotMatch(recipe, /Replace food|<input/);
  for (const [flag, warning] of [['pending', /Review the pending intake draft/], ['stale', /Close and reopen to edit the latest amounts/]]) {
    const blocked = render(foodTarget, {[flag]:true});
    assert.match(blocked, /role="alert"/);
    assert.match(blocked, warning);
    assert.doesNotMatch(blocked, /<input|Replace food|Remove food|type="submit"/);
  }
  assert.deepEqual(p,before);
});

test('settlement controls are collapsed below meal content with the saved status visible', () => {
  const html = renderDay(plan());
  assert.ok(html.indexOf('diet-policy-settings') > html.indexOf('diet-menu-overview'));
  assert.match(html, /<details class="diet-policy-settings" aria-label="Automatic settlement settings"><summary>Auto settlement off<\/summary>/);
  assert.doesNotMatch(html, /Saved menus appear immediately\. Personal checks/);
  const enabled = renderToStaticMarkup(React.createElement(DietRecords, {state: {
    revision: 19, plans: [plan()], items: [], dailyMenuSettlementPolicy: { enabled: true, startsOn: today() }
  }, error: ''}));
  assert.match(enabled, /<summary>Auto settlement on<\/summary>/);
  assert.match(enabled, /Disable auto settlement/);
  assert.match(enabled, /Automatic settlement counts only saved checked portions and reported intake\. Overlapping amounts count once\./);
  assert.match(enabled, /Unchecked foods are skipped unless reported\. Final reported amounts, including zero, take priority\./);
  assert.match(enabled, /A saved intake draft pauses automatic settlement/);
  assert.doesNotMatch(enabled, /reminders only|deducts the saved menu|Personal checks do not affect inventory/);
  const beforeStart = renderToStaticMarkup(React.createElement(DietRecords, {state: {
    revision: 20, plans: [plan()], items: [], dailyMenuSettlementPolicy: { enabled: true, startsOn: '2999-01-01' }
  }, error: ''}));
  for (const other of [html, beforeStart]) assert.doesNotMatch(other, /class="food-settlement-note"/);
});

test('settlement history preserves the old basis and explains how to report changes after settlement', () => {
  for (const accounting of ['settled','pending_reconciliation']) {
    const render = basis => renderDay(plan({dailySettlement:{basis,accounting,source:'automatic_menu',date:today()}}));
    const history = render('auto_planned');
    const checked = render('checked_and_reported');
    const done = accounting === 'settled';
    assert.match(history,done ? /Settled from menu · not a reported intake time/ : /Day-end record saved · inventory differences need review/);
    assert.match(checked,done ? /Settled from saved checks and reported intake/ : /Saved checks and reports · review stock differences/);
    assert.doesNotMatch(checked, /Settled from menu|Day-end record saved/);
    for (const result of [history, checked]) {
      assert.match(result, /Automatic settlement already ran\. New checks do not rerun it\. Report or correct any later intake\./);
      assert.doesNotMatch(result, /Automatic settlement counts only/);
    }
  }
});

async function mountDietRecords(state=null, mutate) {
  // Isolated top-level hook host, with no system clipboard access.
  const url = await componentUrl('diet-records.tsx');
  const source = Buffer.from(url.split(',')[1], 'base64').toString();
  const host = `
    const cells = [];
    let cursor = 0;
    export function render(state, mutate) { cursor = 0; return DietRecords({state, mutate, error:''}); }
    function useMemo(factory) { return factory(); }
    function useState(initial) {
      const index = cursor++;
      if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
      return [cells[index], next => { cells[index] = next; }];
    }
    function useRef(initial) { return useState({current:initial})[0]; }
    export const clipboard = {};
    const navigator = { clipboard };
  `;
  const compiled = source.replace(/^import .* from .*react\/index\.js";$/m, '') + host;
  const {render, clipboard} = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64') + (state ? '#checklist' : '#prompt'));
  const nodes = element => React.Children.toArray(element).flatMap(item => React.isValidElement(item) ? [item, ...nodes(item.props.children)] : []);
  const get = predicate => nodes(render(state, mutate)).find(node => predicate(node.props));
  return {get, clipboard, tree:() => render(state, mutate)};
}

test('policy changes describe the checked portions rule when enabling and record only the opt-out when disabling', async () => {
  const writes = [];
  for (const enabled of [false,true]) {
    const state = {revision: 20, plans: [plan()], items: [], dailyMenuSettlementPolicy: { enabled, startsOn: '2020-01-01' }};
    const {get} = await mountDietRecords(state, (...args) => writes.push(args));
    const toggle = get(props => props.children === (enabled ? 'Disable auto settlement' : 'Allow automatic settlement'));
    toggle.props.onClick();
  }
  assert.equal(writes.length, 2);
  assert.ok(writes.every(([name]) => name === 'set_daily_menu_settlement_policy'));
  const [[,on], [,off]] = writes;
  assert.equal(on.enabled,true);
  assert.equal(on.startsOn,today());
  assert.match(on.sourceText,/saved checked portions and explicit food reports only/);
  assert.match(on.sourceText,/Count overlaps once and adjust only the difference/);
  assert.equal(off.enabled,false);
  assert.equal(off.startsOn,'2020-01-01');
  assert.equal(off.sourceText,'Automatic settlement disabled by the user.');
});

test('manual corrections stay inside Records and adjustments and share local draft state with intake confirmation',async()=>{
  const state={revision:2,plans:[plan()],items:[],inventoryReconciliationHistory:[],events:[],eventHistory:[]};
  const {get,tree}=await mountDietRecords(state);
  get(props=>props.id==='diet-checklist-tab').props.onClick();
  const html=renderToStaticMarkup(tree());
  assert.doesNotMatch(html,/diet-intake-tab|diet-intake-content/);
  assert.match(html,/<div id="diet-checklist-content"[^>]*>[\s\S]*Confirm checked foods[\s\S]*<details class="diet-inline-corrections"><summary>Partial intake and corrections<\/summary><section class="intake-editor"/);
  const reportDirty=get(props=>typeof props.onDirtyChange==='function').props.onDirtyChange;
  const checklist=()=>get(props=>typeof props.onOpenAdvanced==='function');
  assert.equal(checklist().props.accountingContext,state);
  reportDirty(true);assert.equal(checklist().props.hasLocalDraft,true);
  get(props=>props.id==='diet-meals-tab').props.onClick();
  assert.ok(get(props=>typeof props.onDirtyChange==='function'),'keep unsaved corrections mounted while hidden');
  get(props=>props.id==='diet-checklist-tab').props.onClick();
  assert.equal(checklist().props.hasLocalDraft,true);
  reportDirty(false);assert.equal(checklist().props.hasLocalDraft,false);
});

test('planning prompt feedback follows the selected date, including clipboard failure and a late response', async () => {
  const {get,clipboard}=await mountDietRecords();
  const byLabel = label => get(props => props['aria-label'] === label);
  const copy = () => get(props => props.className === 'button primary').props.onClick();
  const nextDate = () => byLabel('Next meal date').props.onClick();
  const tick = () => new Promise(resolve => setImmediate(resolve));
  clipboard.writeText = async () => {};
  copy(); await tick();
  assert.ok(get(props => props.children === 'View copied planning prompt'));
  nextDate();
  assert.ok(!get(props => props.children === 'View copied planning prompt'));
  clipboard.writeText = async () => { throw Error('clipboard disabled'); };
  copy(); await tick();
  const manual = byLabel('Planning prompt').props;
  assert.equal(manual.readOnly, true);
  assert.ok(manual.value.includes(byLabel('Meal date').props.value));
  assert.match(manual.value, /scheduled settlement counts only saved checked portions and explicit intake reports/);
  assert.match(manual.value, /Never assume unchecked food was eaten\. A final reported amount, including zero, takes priority/);
  assert.match(manual.value, /Count overlapping amounts only once and adjust only the difference/);
  assert.match(manual.value, /Never treat draft quantities or transfers as actual intake/);
  let finish;
  clipboard.writeText = () => new Promise(resolve => { finish = resolve; });
  copy(); nextDate(); finish(); await tick();
  assert.ok(!byLabel('Planning prompt'));
  assert.ok(!get(props => props.children === 'View copied planning prompt'));
});

test('meal planning tools stay compact until opened and the menu check uses the remaining quantities', () => {
  const p = plan({ meals: [meal('breakfast')], supplementDoses: [] });
  const html = renderDay(p);
  assert.match(html, /<details class="meal-planner"><summary><strong>Meal planning tools/);
  assert.match(html, /Feedback · Library · Review/);
  for (const id of ['feedback', 'library', 'review']) {
    assert.ok(html.includes('aria-controls="meal-planner-' + id + '"'));
    assert.ok(html.includes('id="meal-planner-' + id + '"'));
  }
  assert.ok(!html.includes('Training time (optional)'));
  const state = { items: [{ id: 'breakfast-food', name: 'Oats', unit: 'g', status: 'available', quantity: 30,
    planningIntent: { kind: 'reserve', note: 'For cookies' } }], plans: [p] };
  const original = structuredClone(state);
  const render = plan => renderToStaticMarkup(React.createElement(MenuReview, { state, plan }));
  assert.match(render(null), /Save a menu for this date/);
  const report = render(p);
  assert.match(report, /For cookies/);
  assert.match(report, /Not enough for the remaining meals/);
  assert.match(report, /Needed 100 g/);
  assert.match(report, /Available 30 g/);
  assert.match(report, /Short by 70 g/);
  assert.deepEqual(state, original);
});

test('the menu review distinguishes physical stock, earlier use and the projected shortfall', () => {
  const earlier = plan({ meals: [meal('breakfast')], supplementDoses: [] });
  const date = new Date(Date.parse(earlier.date) + 86400000).toISOString().slice(0, 10);
  const target = { ...earlier, date, id: 'future' };
  const render = quantity => renderToStaticMarkup(React.createElement(MenuReview, { plan: target, state: {
    items: [{ id: 'breakfast-food', name: 'Oats', unit: 'g', status: 'available', quantity }], plans: [earlier, target],
  } }));
  const short = render(120);
  assert.match(short, /On hand 120 g/);
  assert.match(short, /Earlier meals need 100 g/);
  assert.match(short, /Projected available 20 g/);
  assert.match(short, /Short by 80 g/);
  const enough = render(310);
  assert.match(enough, /Also planned for earlier meals/);
  assert.match(enough, /Projected available 210 g/);
  assert.doesNotMatch(enough, /Short by/);
});

test('a saved four-meal draft is visible immediately without an adoption or confirmation gate', () => {
  const html = renderDay(plan());
  for (const title of ['早餐香蕉燕麦', '午餐扁豆汤', '下午加餐吐司', '晚餐Blackbird面包']) assert.match(html, new RegExp(title));
  assert.equal([...html.matchAll(/aria-label="(?:Breakfast|Lunch|Snack|Dinner) overview"/g)].length, 4);
  assert.match(html, /Current menu · saved/); assert.match(html, /Current menu/);
  assert.doesNotMatch(html, /Approve this final plan|Confirm final version|Not yet reserved|Available amount deducted/);
});

test('legacy supplement-only actual ledger and nested current menu render together and survive a fresh read', () => {
  const saved = plan(), p = plan({ status: 'reserved', supplementOnly: true, supplementAccounting: 'actual_only', meals: [], draft: { id: saved.id, date: saved.date, title: saved.title, meals: saved.meals, supplementDoses: saved.supplementDoses }, supplementDoses: [dose({ state: 'completed', actualEntries: [actual('creatine-actual', '肌酸', 5)], actualTime: '08:48' })] });
  const before = structuredClone(p), html = renderDay(p), refreshed = renderDay(JSON.parse(JSON.stringify(p)));
  assert.equal([...html.matchAll(/aria-label="(?:Breakfast|Lunch|Snack|Dinner) overview"/g)].length, 4);
  assert.match(html, /Reported supplement intake/); assert.match(html, /肌酸/); assert.match(html, /08:48/); assert.match(html, /5 g/);
  assert.match(refreshed, /早餐香蕉燕麦/); assert.match(refreshed, /晚餐Blackbird面包/);
  assert.deepEqual(p, before);
});

test('current editable menu does not mask actual completion or partial reports', () => {
  const completed = meal('breakfast', { state: 'completed', actualEntries: [actual('banana', '实际香蕉', 103)] });
  const progress = renderToStaticMarkup(React.createElement(DailyMealProgress, { meals: [completed, meal('lunch', { state: 'in_progress' }), meal('snack'), meal('dinner')] }));
  assert.match(progress, /Completed: <strong>1<\/strong> meals/); assert.match(progress, /Not completed: <strong>3<\/strong> meals/); assert.match(progress, /including 1 partially reported meals/);
  const card = renderToStaticMarkup(React.createElement(MealOverviewCard, { meal: completed, planStatus: 'draft', targetId: 'detail', triggerId: 'breakfast', onSelect() {} }));
  assert.match(card, /Completed · reported intake/); assert.match(card, /实际香蕉/);
  assert.doesNotMatch(card, />Draft<|Planned · not completed/);
});

test('supplement checks are enabled on an editable menu without confirming food, while closed days remain read-only', () => {
  const props = { plan: plan(), items: [], revision: 1, busy: false, mutate: async () => true, dispatchCheck: async () => ({ ok: true, revision: 2 }) };
  const editable = renderToStaticMarkup(React.createElement(SupplementChecklist, props));
  assert.match(editable, /type="checkbox"/); assert.doesNotMatch(editable, /Confirm this date|type="checkbox"[^>]*disabled/);
  const closed = renderToStaticMarkup(React.createElement(SupplementChecklist, { ...props, plan: plan({ status: 'closed_with_actuals' }) }));
  assert.match(closed, /type="checkbox"[^>]*disabled/);
});

test('actual supplement receipts preserve reported quantities and times instead of copying planned doses', () => {
  const p = plan({ supplementDoses: [dose({ plannedQuantity: 5, actualTime: '08:48', actualEntries: [actual('reported-dose', '肌酸', 3)] }), dose({ id: 'beta', itemId: 'beta', actualEntries: [actual('unknown-dose', 'β-丙氨酸', null)] })] });
  const html = renderToStaticMarkup(React.createElement(ActualSupplementReceipts, { plan: p }));
  assert.match(html, /3 g/); assert.doesNotMatch(html, /5 g/); assert.match(html, /08:48/); assert.match(html, /Amount unreported/); assert.match(html, /Time unreported/);
});

test('compact food portions display frozen grams and drink millilitres without altering saved package accounting', () => {
  const packaged = food('milk-yogurt', '原味酸奶', .025, '袋'); packaged.nutritionSnapshot.gramsPerUnit = 1000;
  const input = meal('breakfast', { plannedItems: [packaged, food('drink', "Milk", 150, 'ml')] }), before = structuredClone(input);
  const html = renderToStaticMarkup(React.createElement(MealOverviewCard, { meal: input, planStatus: 'draft', targetId: 'detail', triggerId: 'meal', onSelect() {} }));
  assert.match(html, /25 g/); assert.match(html, /150 mL/); assert.doesNotMatch(html, /0.025 bag|150 ml/);
  assert.deepEqual(input, before);
});
