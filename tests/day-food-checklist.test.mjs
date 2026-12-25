import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { personalFoodChecklistView } from '../lib/personal-food-view.mjs';
import { planNutritionTotals } from '../lib/diet-nutrition.mjs';

const path = new URL('../app/day-food-checklist.tsx', import.meta.url);
const recipeSource=await readFile(new URL('../app/recipe-portion-editor.tsx',import.meta.url),'utf8');
const compileRecipe=(react)=>{
  const compiled=ts.transpileModule(recipeSource,{fileName:'recipe-portion-editor.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace(/import\s+["']\.\/recipe-portion-editor\.css["'];?/g,'');
  return 'data:text/javascript;base64,'+Buffer.from(compiled.replace(/(?<=^import[^;\n]*\s)from\s+(["'])([^"']+)\1/gm,(_m,_q,specifier)=>'from '+JSON.stringify(specifier==='react'?react:specifier.startsWith('@/')?new URL('../'+specifier.slice(2),import.meta.url).href:import.meta.resolve(specifier)))).toString('base64');
};
const compile = (react = import.meta.resolve('react')) => {
  let compiled = ts.transpileModule(source, { fileName: 'day-food-checklist.tsx', compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022,
  } }).outputText.replace(/import\s+["']\.\/day-food-checklist\.css["'];?/g, '');
  return 'data:text/javascript;base64,' + Buffer.from(compiled.replace(/(?<=^import[^;\n]*\s)from\s+(["'])([^"']+)\1/gm, (_m, _q, specifier) => 'from ' + JSON.stringify(
    specifier === 'react' ? react : specifier==='./recipe-portion-editor'?compileRecipe(react):specifier.startsWith('@/') ? new URL('../' + specifier.slice(2), import.meta.url).href : import.meta.resolve(specifier),
  ))).toString('base64');
};
const source = await readFile(path, 'utf8'), css = await readFile(new URL('../app/day-food-checklist.css', import.meta.url), 'utf8');
const Component = (await import(compile())).default;
const NOW='2026-10-26T16:00:00.000Z';
const rawItem = id => ({ id, name: id === 'rice' ? 'No Name 米饭（每袋200g）' : 'No Name Eggs（Eggs，12个装）',
  aliases: id === 'rice' ? ["Rice"] : ['Eggs'], quantity: 1000, unit: 'g', category: 'protein',
  nutrition: { basisAmount:100,basisUnit:'g',kcal:100,protein:10,carbs:12,fat:2,source:'label' } });
function fixture() {
  let state = {schemaVersion:1,revision:0,updatedAt:NOW,items:['rice','egg'].map(id=>validateItem(rawItem(id),NOW)),plans:[],events:[],operationIds:[],preferences:[]};
  return applyMutation(state,{action:'save_meal_plan_draft',expectedRevision:0,operationId:'fixture',plan:{id:'checklist-test',date:'2026-10-26',title:'本机测试四餐',meals:
    ['breakfast','lunch','snack','dinner'].map(id=>({id,slot:id,title:id,plannedTime:'12:30',plannedItems:[{id:id+'-rice',itemId:'rice',quantity:200},{id:id+'-egg',itemId:'egg',quantity:50}]}))}},NOW);
}
const props=state=>({plan:state.plans[0],items:state.items,revision:state.revision,busy:false,mutate:async()=>true,refresh:async()=>{}});
test('default screen shows every meal as a compact checklist, without numeric inputs or draft-save steps',()=>{
  const state=fixture(),before=structuredClone(state),html=renderToStaticMarkup(React.createElement(Component,props(state)));
  for(const name of ["Breakfast plan","Lunch plan","Snack plan","Dinner plan"]) assert.ok(html.includes('aria-label="'+name+'"'));
  assert.equal((html.match(/role="checkbox"/g)||[]).length,12);
  assert.equal((html.match(/class="food-meal-column"/g)||[]).length,2);
  assert.equal((html.match(/Check meal/g)||[]).length,8);
  assert.match(html,/Checking food does not deduct stock immediately/);
  assert.doesNotMatch(html,/Automatic settlement counts/);
  assert.match(html,/Checked/);assert.match(html,/Unchecked/);
  assert.doesNotMatch(html,/type="number"|Save draft|Cumulative consumed amount|Intake draft/);
  assert.match(html,/Rice/);assert.match(html,/200 g/);assert.deepEqual(state,before);
  assert.match(css,/grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css,/\.food-meal-column\{display:flex;flex-direction:column/);
  assert.match(html,/aria-label="Breakfast and snack"[\s\S]*aria-label="Breakfast plan"[\s\S]*aria-label="Snack plan"[\s\S]*aria-label="Lunch and dinner"[\s\S]*aria-label="Lunch plan"[\s\S]*aria-label="Dinner plan"/);
  assert.match(css,/touch-action:pan-y/);assert.doesNotMatch(html,/class="food-row-drag"/);
});
test('an older intake draft is never submitted and does not block private checks',()=>{
  const state=fixture();state.plans[0].intakeDraft={id:'old',baseFingerprint:'old',consumed:[],transfers:[],completedMealIds:[]};
  const html=renderToStaticMarkup(React.createElement(Component,props(state)));
  assert.match(html,/Personal checks and meal layout stay editable/);assert.match(html,/Review intake draft/);
  assert.doesNotMatch(html,/class="food-row-main"[^>]*disabled=""/);
  const scheduled = renderToStaticMarkup(React.createElement(Component,{...props(state),automaticSettlement:true}));
  assert.match(scheduled,/A saved intake draft pauses automatic settlement for this day/);
  assert.doesNotMatch(scheduled,/Automatic settlement counts only/);
});

const hooksUrl='data:text/javascript;base64,'+Buffer.from(`
let active;export const host=()=>({cells:[],cursor:0,effects:[],changed:false});
export function begin(h){active=h;h.cursor=0;h.effects=[];h.changed=false;}
const same=(a,b)=>a&&b&&a.length===b.length&&a.every((v,i)=>Object.is(v,b[i]));
export function useState(initial){const h=active,i=h.cursor++;if(!(i in h.cells))h.cells[i]=typeof initial==='function'?initial():initial;return[h.cells[i],next=>{const value=typeof next==='function'?next(h.cells[i]):next;if(!Object.is(value,h.cells[i])){h.cells[i]=value;h.changed=true;}}];}
export function useRef(initial){const h=active,i=h.cursor++;return h.cells[i]??={current:initial};}
export function useMemo(fn,deps){const h=active,i=h.cursor++;if(!h.cells[i]||!same(h.cells[i].deps,deps))h.cells[i]={value:fn(),deps};return h.cells[i].value;}
export function useEffect(fn,deps){const h=active,i=h.cursor++,old=h.cells[i];if(!old||!same(old.deps,deps))h.effects.push(()=>{old?.cleanup?.();h.cells[i]={deps,cleanup:fn()};});}
export function useId(){return ':check-'+active.cursor+++':';}
export function effects(h){h.effects.forEach(effect=>effect());}
`).toString('base64');
const hooks=await import(hooksUrl), Interactive=(await import(compile(hooksUrl))).default;
function find(node,predicate){if(!node||typeof node!=='object')return null;if(!Array.isArray(node)&&predicate(node))return node;for(const child of Array.isArray(node)?node:[node.props?.children]){const found=find(child,predicate);if(found)return found;}return null;}
const text=node=>typeof node==='string'||typeof node==='number'?String(node):Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):'';
const pause=()=>new Promise(resolve=>setImmediate(resolve));
function mount(mutator,initialState=fixture()){const host=hooks.host(),calls=[];let state=initialState,tree;
  const initialProps=props(state);
  function render(patch={}){Object.assign(initialProps,{plan:state.plans[0],items:state.items,revision:state.revision},patch);for(let i=0;i<20;i++){hooks.begin(host);tree=Interactive(initialProps);hooks.effects(host);if(!host.changed)return tree;}throw Error('unstable hooks');}
  initialProps.getLatest=()=>({plan:state.plans[0],items:state.items,revision:state.revision});
  initialProps.mutate=async(action,payload)=>{calls.push({action,payload:structuredClone(payload)});if(mutator)return mutator({action,payload,get state(){return state;},set state(value){state=value;}});state=applyMutation(state,{action,...payload},NOW);render();return true;};
  initialProps.refresh=async()=>render();
  // Keep the actual mutation and reader across subsequent renders.
  const mutation=initialProps.mutate,latest=initialProps.getLatest,refresh=initialProps.refresh;
  const renderActual=patch=>render({mutate:mutation,getLatest:latest,refresh,...patch});renderActual();
  return{calls,render:renderActual,get tree(){return tree;},get state(){return state;},find:predicate=>find(tree,predicate),
    click(label){const button=find(tree,node=>node.type==='button'&&(node.props['aria-label']===label||text(node).trim()===label));assert(button,'missing '+label);assert(!button.props.disabled,'disabled '+label);button.props.onClick();renderActual();return pause();}};
}
test('saved drafts and unsaved local edits route to review and cannot be submitted by either shortcut',async()=>{
  for (const saved of [false,true]) {
    const initial=fixture();
    if (saved) initial.plans[0].intakeDraft={id:'demo-pending',baseFingerprint:'demo',consumed:[],transfers:[],completedMealIds:[]};
    const ui=mount(undefined, initial),before=structuredClone(initial);
    let opened=0;
    ui.render({onOpenAdvanced:()=>{opened++;},hasLocalDraft:!saved});
    assert.equal(ui.find(n=>n.type==='button' && text(n)==='Confirm checked foods'),null);
    const full=ui.find(n=>n.props?.['aria-label']==='Confirm entire meal · Lunch');
    assert.equal(full.props.disabled,true);full.props.onClick();ui.render();
    assert.equal(ui.find(n=>n.props?.input?.scope),null);
    await ui.click('Review intake draft');
    assert.equal(opened,1);assert.equal(ui.calls.length,0);assert.deepEqual(ui.state,before);
  }
});

function previewDialog(ui){
  const element=ui.find(n=>n.props?.input?.scope);
  assert.ok(element,'missing confirmation preview');
  const host=hooks.host();let tree;
  function render(overrides={}){
    hooks.begin(host);tree=element.type({...element.props,...overrides});hooks.effects(host);
  }
  render();
  return {render,get tree(){return tree;},button(label){
    const button=find(tree,n=>n.type==='button'&&text(n)===label);assert.ok(button,'missing '+label);return button;
  }};
}

test('checked intake previews only saved selections and needs explicit confirmation before deducting',async()=>{
  const ui=mount();
  assert.equal(ui.find(n=>n.type==='button'&&text(n)==='Confirm checked foods').props.disabled,true);
  await ui.click('Check Lunch · Rice');await pause();ui.render();
  const before=structuredClone(ui.state);
  const accountingContext={events:ui.state.events,inventoryReconciliationHistory:[],eventHistory:[]};
  ui.render({accountingContext});
  await ui.click('Confirm checked foods');
  assert.equal(ui.find(n=>n.props?.input?.scope).props.accountingContext,accountingContext);
  let preview=previewDialog(ui);
  assert.match(text(preview.tree),/New intake.*\+200 g.*Stock to deduct.*−200 g/);
  assert.doesNotMatch(text(preview.tree),/Eggs/);
  preview.button('Cancel').props.onClick();ui.render();
  assert.deepEqual(ui.state,before);assert.equal(ui.calls.length,1);
  await ui.click('Confirm checked foods');
  preview=previewDialog(ui);
  const submit=preview.button('Save intake');
  assert.equal(submit.props.disabled,false);
  submit.props.onClick();submit.props.onClick();await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.equal(ui.calls[1].action,'confirm_checklist_intake');
  const {scope,expectedRevision,expectedFingerprint,confirmed}=ui.calls[1].payload;
  assert.equal(ui.calls[1].payload.accountingContext,undefined);
  assert.equal(scope,'checked');assert.equal(expectedRevision,before.revision);assert.ok(expectedFingerprint);assert.equal(confirmed,true);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,800);
  assert.equal(ui.state.items.find(item=>item.id==='egg').quantity,1000);
  assert.notEqual(ui.state.plans[0].meals.find(m=>m.id==='lunch').state,'completed');
  await ui.click('Confirm entire meal · Lunch');
  const rest=previewDialog(ui);
  assert.match(text(rest.tree),/\+50 g/);assert.doesNotMatch(text(rest.tree),/\+200 g/);
  rest.button('Save intake').props.onClick();await pause();ui.render();
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,800);
  assert.equal(ui.state.items.find(item=>item.id==='egg').quantity,950);
  assert.equal(ui.state.plans[0].meals.find(m=>m.id==='lunch').state,'completed');
  assert.match(text(mealNode(ui,'lunch')),/Meal recorded/);
  assert.equal(ui.find(n=>n.props?.['aria-label']==='Confirm entire meal · Lunch'),null);
});

test('whole meal previews unchecked foods, disables stale confirmation and retries the original request after a lost reply',async()=>{
  const ui=mount(async()=>false);
  await ui.click('Confirm entire meal · Dinner');
  let dialog=previewDialog(ui);
  assert.match(text(dialog.tree),/Includes unchecked foods/);
  assert.match(text(dialog.tree),/Meals to complete Dinner/);
  dialog.render({revision:ui.state.revision+1});
  const stale=dialog.button('Save intake');assert.equal(stale.props.disabled,true);stale.props.onClick();
  assert.equal(ui.calls.length,0);
  dialog.button('Cancel').props.onClick();ui.render();await ui.click('Confirm entire meal · Dinner');
  dialog=previewDialog(ui);dialog.button('Save intake').props.onClick();await pause();dialog.render();
  dialog.button('Retry same action').props.onClick();await pause();
  assert.equal(ui.calls.length,2);assert.deepEqual(ui.calls[0],ui.calls[1]);
  assert.equal(ui.calls[0].payload.mealId,'dinner');assert.equal(ui.calls[0].payload.scope,'meal');
});

test('an optimistic check never enables confirmation until acknowledged',async()=>{
  let finish;
  const ui=mount(async()=>new Promise(resolve=>{finish=resolve;}));
  await ui.click('Check Lunch · Rice');ui.render();
  const shortcut=ui.find(n=>n.type==='button'&&text(n)==='Confirm checked foods');
  assert.equal(shortcut.props.disabled,true);shortcut.props.onClick();ui.render();
  assert.equal(ui.find(n=>n.props?.input?.scope),null);
  finish(false);await pause();ui.render();
  assert.equal(ui.find(n=>n.props?.['aria-label']==='Confirm entire meal · Lunch').props.disabled,true);
});

test('one meal click saves private checks without changing actual intake, completion, supplements or stock',async()=>{
  const ui=mount(),before=structuredClone(ui.state);await ui.click("Check Lunch");await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_personal_check');
  assert.deepEqual(ui.calls[0].payload.lineIds,['lunch-rice','lunch-egg']);assert.equal(ui.calls[0].payload.checked,true);assert.equal(ui.calls[0].payload.draft,undefined);
  assert.deepEqual(ui.state.items,before.items);assert.deepEqual(ui.state.plans[0].meals,before.plans[0].meals);assert.deepEqual(ui.state.plans[0].supplementDoses,before.plans[0].supplementDoses);
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],true);
  const reloaded=mount(undefined,structuredClone(ui.state));assert.equal(foodCheckbox(reloaded,'lunch',"Rice").props['aria-checked'],true,'private reminders survive reload');
});
test('rapid checks queue against the latest state and carry different operation IDs, without a second page read',async()=>{
  let release;let count=0;const ui=mount(async ctx=>{if(++count===1)await new Promise(resolve=>{release=resolve;});ctx.state=applyMutation(ctx.state,{action:ctx.action,...ctx.payload},NOW);return true;});
  const first=ui.click("Check Lunch · Rice");const second=ui.click("Check Lunch · Eggs");assert.equal(ui.calls.length,1);release();await Promise.all([first,second]);await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.notEqual(ui.calls[0].payload.operationId,ui.calls[1].payload.operationId);
  assert.equal(ui.calls[1].payload.expectedRevision,ui.calls[0].payload.expectedRevision+1);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);assert.equal(ui.state.items.find(item=>item.id==='egg').quantity,1000);
});
test('an unconfirmed personal check retries the same request without touching intake or stock',async()=>{
  let attempts=0;const ui=mount(ctx=>{ctx.state=applyMutation(ctx.state,{action:ctx.action,...ctx.payload},NOW);attempts++;return attempts>1;});
  await ui.click("Check Lunch · Rice");await pause();ui.render();
  assert.equal(ui.calls.length,1);assert(ui.find(node=>node.type==='button'&&text(node)==="Retry same action"));
  const revision=ui.state.revision;assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);
  await ui.click("Retry same action");await pause();ui.render();assert.equal(ui.calls.length,2);assert.deepEqual(ui.calls[1].payload,ui.calls[0].payload);
  assert.equal(ui.state.revision,revision);assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);assert.equal(ui.state.plans[0].meals.flatMap(meal=>meal.actualEntries).length,0);
});

function withDocument(test){return async()=>{const oldDocument=globalThis.document,oldWindow=globalThis.window;
  const listeners=new Map();
  globalThis.document={body:{style:{overflow:''}},activeElement:null,
    addEventListener(type,listener){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(listener);},
    removeEventListener(type,listener){listeners.get(type)?.delete(listener);},
    dispatchEvent(event){for(const listener of listeners.get(event.type)??[])listener(event);},
    elementFromPoint(){return null;}};
  globalThis.window={innerHeight:844,scrollBy(){}};
  try{await test();}finally{globalThis.document=oldDocument;globalThis.window=oldWindow;}
};}
test('the more button separates changing the daily amount from splitting half of dinner into lunch',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);assert.equal(ui.find(node=>node.type==='input'&&node.props.type==='number'),null);
  await ui.click("Edit Dinner · Rice");
  assert.ok(ui.find(node=>node.props?.['aria-label']==='Planned amount for this meal'));
  await ui.click('Move between meals');
  const input=ui.find(node=>node.type==='input'&&node.props['aria-label']==="Amount to move");assert(input);assert.equal(input.props.value,'200');
  const target=ui.find(node=>node.type==='select'&&node.props['aria-label']==="Destination meal");assert(target);
  for(const id of ['breakfast','lunch','snack'])assert(find(target,node=>node.type==='option'&&node.props.value===id),'missing destination '+id);
  assert.equal(ui.find(node=>node.type==='input'&&node.props['aria-label']==='这餐累计已吃量'),null);
  await ui.click("Half portion");assert.equal(ui.find(node=>node.props?.['aria-label']==="Amount to move").props.value,'100');
  ui.find(node=>node.props?.['aria-label']==="Destination meal").props.onChange({target:{value:'lunch'}});ui.render();await ui.click('Move to Lunch');await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].payload.draft.consumed.length,0);assert.equal(ui.calls[0].payload.draft.transfers[0].quantity,100);
  const plan=ui.state.plans[0],lunch=plan.meals.find(meal=>meal.id==='lunch'),dinner=plan.meals.find(meal=>meal.id==='dinner');
  assert.equal(lunch.plannedItems.filter(line=>line.itemId==='rice').reduce((sum,line)=>sum+line.quantity,0),300);
  assert.equal(dinner.plannedItems.filter(line=>line.itemId==='rice').reduce((sum,line)=>sum+line.quantity,0),100);
  assert.deepEqual(ui.state.items,before.items);assert.equal(plan.meals.flatMap(meal=>meal.actualEntries).length,0);
}));

test('old Chat actuals remain separate while personal checks and incoming allocations are updated',withDocument(async()=>{
  let initial=fixture();initial=applyMutation(initial,{action:'record_meal_intake',operationId:'chat-breakfast',expectedRevision:initial.revision,planId:initial.plans[0].id,mealId:'breakfast',mode:'complete',matchesPlannedFood:true,sourceText:'本机Chat明确汇报早餐已吃'},NOW);
  const ui=mount(undefined,initial);assert.equal(foodCheckbox(ui,'breakfast',"Rice").props['aria-checked'],false,'old actuals must not infer personal checks');
  await ui.click("Check Breakfast");await pause();ui.render();
  const before=structuredClone(ui.state),actualBefore=structuredClone(ui.state.plans[0].meals[0].actualEntries);
  await ui.click('Edit Snack · Rice');
  await ui.click('Move between meals');
  const target=ui.find(node=>node.props?.['aria-label']==="Destination meal");assert(find(target,node=>node.type==='option'&&node.props.value==='breakfast'));
  target.props.onChange({target:{value:'breakfast'}});ui.render();await ui.click("Half portion");await ui.click('Move to Breakfast');await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.deepEqual(ui.state.items,before.items);
  assert.deepEqual(ui.state.plans[0].meals[0].actualEntries,actualBefore);
  assert.equal(ui.state.plans[0].meals[0].plannedItems.filter(line=>line.itemId==='rice').reduce((sum,line)=>sum+line.quantity,0),300);
  assert.equal(foodCheckbox(ui,'breakfast',"Rice").props['aria-checked'],'mixed','new transfer stays unmarked while the old line retains its private check');
  await ui.click("Check Breakfast · Rice");await pause();ui.render();
  assert.equal(ui.calls.length,3);assert.equal(ui.calls[2].action,'set_food_personal_check');assert.equal(ui.calls[2].payload.checked,true);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,before.items.find(item=>item.id==='rice').quantity);
  const currentBreakfast=ui.state.plans[0].meals[0];
  for(const oldActual of actualBefore)assert.deepEqual(currentBreakfast.actualEntries.find(entry=>entry.id===oldActual.id),oldActual);
  assert.equal(currentBreakfast.actualEntries.filter(entry=>entry.itemId==='rice').reduce((sum,entry)=>sum+entry.quantity,0),200);
  assert.equal(foodCheckbox(ui,'breakfast',"Rice").props['aria-checked'],true);
  const latest=ui.calls[2],after=structuredClone(ui.state);
  assert.deepEqual(applyMutation(ui.state,{action:latest.action,...latest.payload},NOW),after,'replaying the private check cannot change intake or charge incoming food');
}));

test('reducing a planned portion updates the day and learns the change without transferring or reporting intake',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);await ui.click("Edit Lunch · Rice");await ui.click("Change daily amount");
  const input=ui.find(node=>node.props?.['aria-label']==="Planned amount for this meal");assert(input);
  input.props.onChange({target:{value:'120'}});ui.render();
  assert.match(text(ui.tree), /Daily change −80 g · ≈ -80 kcal/);
  await ui.click("Save planned amount");await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'patch_meal_plan');
  assert.deepEqual(ui.calls[0].payload.mealPatches,[{id:'lunch',itemPatches:[{id:'lunch-rice',quantity:120}]}]);
  assert.deepEqual(ui.state.plans[0].meals.filter(m=>m.id!=='lunch'),before.plans[0].meals.filter(m=>m.id!=='lunch'));
  const amountChange=ui.state.planningMemory.feedbackEntries[0].changes[0];
  assert.equal(amountChange.kind,'amount');assert.equal(amountChange.before.quantity,200);assert.equal(amountChange.after.quantity,120);
  assert.equal(planNutritionTotals(ui.state.plans[0])[0].value,planNutritionTotals(before.plans[0])[0].value-80);
  assert.equal(ui.state.plans[0].meals.find(meal=>meal.id==='lunch').plannedItems.find(line=>line.itemId==='rice').quantity,120);
  assert.equal(ui.state.plans[0].meals.flatMap(meal=>meal.actualEntries).length,0);assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);
}));
test('a displayed meal edit updates only its source line even when the target contains the same food',withDocument(async()=>{
  const ui=mount();
  await dropHeld(ui,holdFood(ui,'lunch','Rice'),'dinner');
  const before=structuredClone(ui.state);
  const row=find(mealNode(ui,'dinner'),node=>node.props?.['data-source-meal']==='lunch');
  await clickNode(ui,find(row,node=>node.props?.className==='food-row-more'));
  assert.match(text(ui.tree),/Displayed in Dinner · Original meal Lunch/);
  await ui.click('Half portion');await ui.click('Save planned amount');await pause();ui.render();
  assert.deepEqual(ui.calls[1].payload.mealPatches,[{id:'lunch',itemPatches:[{id:'lunch-rice',quantity:100}]}]);
  assert.deepEqual(ui.state.plans[0].meals.find(m=>m.id==='dinner'),before.plans[0].meals.find(m=>m.id==='dinner'));
  assert.deepEqual(ui.state.items,before.items);
  assert.deepEqual(ui.state.plans[0].foodLayoutOverrides,before.plans[0].foodLayoutOverrides);
}));
test('growing a planned portion works without another source meal, and an unconfirmed retry is idempotent',withDocument(async()=>{
  const state=fixture();
  state.plans[0].meals=state.plans[0].meals.filter(m=>m.id==='lunch');
  const original=structuredClone(state);let count=0;
  const ui=mount(ctx=>{ctx.state=applyMutation(ctx.state,{action:ctx.action,...ctx.payload},NOW);return ++count>1;},state);
  await ui.click('Edit Lunch · Rice');
  ui.find(node=>node.props?.['aria-label']==='Planned amount for this meal').props.onChange({target:{value:'220'}});ui.render();
  assert.match(text(ui.tree),/Daily change \+20 g · ≈ \+20 kcal/);
  await ui.click('Save planned amount');await pause();ui.render();
  await ui.click('Retry same action');await pause();ui.render();
  assert.deepEqual(ui.calls[0],ui.calls[1]);
  assert.equal(ui.state.revision,original.revision+1);
  assert.equal(ui.state.plans[0].meals[0].plannedItems[0].quantity,220);
  assert.equal(ui.state.planningMemory.feedbackEntries.length,1);assert.deepEqual(ui.state.items,original.items);
}));
test('an editable gram quantity on a packaged food preserves the stock unit and frozen weight',withDocument(async()=>{
  const rice=validateItem({...rawItem('rice'),quantity:4,unit:'袋',gramsPerUnit:200},NOW);
  const state=applyMutation({schemaVersion:1,revision:0,updatedAt:NOW,items:[rice],plans:[],events:[],operationIds:[],preferences:[]},
    {action:'save_meal_plan_draft',operationId:'packaged-menu',expectedRevision:0,plan:{id:'demo-pack',date:'2026-10-26',title:'Demo menu',meals:[
      {id:'lunch',slot:'lunch',title:'Lunch',plannedItems:[{id:'bag',itemId:rice.id,quantity:1}]}]}},NOW);
  const ui=mount(undefined,state);
  await ui.click('Edit Lunch · Rice');
  assert.equal(ui.find(node=>node.props?.['aria-label']==='Planned amount for this meal').props.value,'200');
  await ui.click('Half portion');
  assert.match(text(ui.tree),/Daily change −100 g · ≈ -100 kcal/);
  await ui.click('Save planned amount');await pause();ui.render();
  const line=ui.state.plans[0].meals[0].plannedItems[0];
  assert.equal(line.quantity,0.5);assert.equal(line.unit,rice.unit);
  assert.equal(line.nutritionSnapshot.gramsPerUnit,200);
  assert.deepEqual(ui.state.items,state.items);
}));

test('an amount below a partial report cannot be saved and removing only the remainder preserves actuals',withDocument(async()=>{
  let state=fixture();
  state=applyMutation(state,{action:'record_meal_intake',operationId:'eaten-before-edit',expectedRevision:state.revision,
    planId:state.plans[0].id,mealId:'lunch',mode:'append',entries:[{id:'rice-part',itemId:'rice',quantity:80,unit:'g',sourceText:'Demo 80 g so far'}]},NOW);
  const ui=mount(undefined,state),before=structuredClone(state);
  await ui.click('Edit Lunch · Rice');
  const field=ui.find(node=>node.props?.['aria-label']==='Planned amount for this meal');
  assert.equal(field.props.min,80);field.props.onChange({target:{value:'70'}});ui.render();
  const save=ui.find(node=>node.type==='button'&&text(node)==='Save planned amount');
  assert.equal(save.props.disabled,true);save.props.onClick();assert.equal(ui.calls.length,0);
  await ui.click('Remove remainder');await ui.click('Save planned amount');await pause();ui.render();
  const lunch=ui.state.plans[0].meals.find(m=>m.id==='lunch');
  assert.equal(lunch.plannedItems[0].quantity,80);
  assert.deepEqual(lunch.actualEntries,before.plans[0].meals.find(m=>m.id==='lunch').actualEntries);
  assert.deepEqual(ui.state.items,before.items);assert.deepEqual(ui.state.plans[0].accountedDebits,before.plans[0].accountedDebits);
}));
test('increasing a planned portion takes matching food from the chosen meal with no inventory or factual change',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);await ui.click("Edit Lunch · Rice");await ui.click("Move between meals");
  ui.find(node=>node.props?.['aria-label']==="Destination meal").props.onChange({target:{value:'dinner'}});ui.render();
  await ui.click("Take from that meal");
  ui.find(node=>node.props?.['aria-label']==="Amount to move").props.onChange({target:{value:'100'}});ui.render();
  await ui.click("Move to Lunch");await pause();ui.render();
  assert.equal(ui.calls[0].payload.draft.consumed.length,0);assert.equal(ui.calls[0].payload.draft.transfers[0].fromMealId,'dinner');assert.equal(ui.calls[0].payload.draft.transfers[0].quantity,100);
  assert.equal(ui.state.plans[0].meals.find(meal=>meal.id==='lunch').plannedItems.filter(line=>line.itemId==='rice').reduce((sum,line)=>sum+line.quantity,0),300);
  assert.deepEqual(ui.state.items,before.items);assert.equal(ui.state.plans[0].meals.flatMap(meal=>meal.actualEntries).length,0);
}));

function holdFood(ui,mealId,name,{pointerId=1,x=10,y=100,pointerType='mouse'}={}){
  const row=foodCheckbox(ui,mealId,name);assert(row);
  const target={setPointerCapture(){},hasPointerCapture:()=>true,releasePointerCapture(){}};
  let callback;const timeout=globalThis.setTimeout,clear=globalThis.clearTimeout;
  globalThis.setTimeout=fn=>{callback=fn;return 999;};globalThis.clearTimeout=()=>{callback=null;};
  try{row.props.onPointerDown({button:0,pointerId,pointerType,clientX:x,clientY:y,preventDefault(){},currentTarget:target});assert(callback,'a hold timer should be scheduled');callback();}
  finally{globalThis.setTimeout=timeout;globalThis.clearTimeout=clear;}
  ui.render();return{row,target,pointerId};
}

function holdRecipe(ui,id){
  const row=find(recipeNode(ui,id),node=>node.props?.className==='food-recipe-toggle');assert(row);
  const target={setPointerCapture(){},hasPointerCapture:()=>true,releasePointerCapture(){}};
  const timeout=globalThis.setTimeout,clear=globalThis.clearTimeout;let lift;
  globalThis.setTimeout=callback=>(lift=callback,1);globalThis.clearTimeout=()=>{};
  try{row.props.onPointerDown({button:0,isPrimary:true,pointerId:17,pointerType:'touch',clientX:10,clientY:100,currentTarget:target});assert(lift,'the whole dish title supports long press');lift();}
  finally{globalThis.setTimeout=timeout;globalThis.clearTimeout=clear;}
  ui.render();return{row,target,pointerId:17};
}

async function dropHeld(ui,held,toMealId){
  const card={dataset:{checklistMeal:toMealId},closest:()=>({dataset:{checklistPlan:ui.state.plans[0].id}})};
  globalThis.document.elementFromPoint=()=>({closest:()=>card});
  held.row.props.onPointerMove({pointerId:held.pointerId,pointerType:'mouse',clientX:80,clientY:260,preventDefault(){},currentTarget:held.target});ui.render();
  held.row.props.onPointerUp({pointerId:held.pointerId,currentTarget:held.target});held.row.props.onClick();await pause();ui.render();
}

test('checked and fully reported food can be dragged with a pending intake draft while factual intake and stock stay unchanged',withDocument(async()=>{
  let state=fixture();
  state=applyMutation(state,{action:'record_meal_intake',operationId:'demo-layout-reported',expectedRevision:state.revision,planId:state.plans[0].id,mealId:'lunch',mode:'complete',matchesPlannedFood:true,sourceText:'DEMO reported meal'},NOW);
  state=applyMutation(state,{action:'set_food_personal_check',operationId:'demo-layout-marked',expectedRevision:state.revision,planId:state.plans[0].id,mealId:'lunch',lineIds:['lunch-rice'],checked:true},NOW);
  state.plans[0].intakeDraft={id:'demo-preserved-draft',baseFingerprint:'demo-stale',consumed:[],transfers:[],completedMealIds:[]};
  const ui=mount(undefined,state),before=structuredClone(state),held=holdFood(ui,'lunch','Rice');
  await dropHeld(ui,held,'dinner');
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_layout');
  assert.deepEqual(ui.state.plans[0].meals,before.plans[0].meals);assert.deepEqual(ui.state.items,before.items);
  assert.deepEqual(ui.state.plans[0].intakeDraft,before.plans[0].intakeDraft);
  assert.deepEqual(ui.state.plans[0].accountedDebits,before.plans[0].accountedDebits);
  assert.deepEqual(planNutritionTotals(ui.state.plans[0]),planNutritionTotals(before.plans[0]));
  assert(ui.state.plans[0].foodLayoutOverrides.some(move=>move.sourceKind==='actual'&&move.targetMealId==='dinner'));
  assert.equal(foodCheckbox(ui,'dinner','Rice').props['aria-checked'],true,'the moved reminder keeps its original check');
  await ui.click('Uncheck Dinner · Rice');await pause();ui.render();
  assert.equal(ui.calls[1].payload.mealId,'lunch','checking a placed row still addresses its original reminder');
  assert.deepEqual(ui.calls[1].payload.lineIds,['lunch-rice']);
}));

test('a checked collapsed dessert title drags every mixed ingredient together without opening or toggling the dish',withDocument(async()=>{
  const ui=mount(undefined,recipeFixture());await ui.click('Check Breakfast dish Banana chocolate brownies');await pause();ui.render();
  const before=structuredClone(ui.state),held=holdRecipe(ui,'brownie');
  assert.match(text(ui.find(node=>node.props?.className==='food-drag-ghost')),/Banana chocolate brownies/);
  await dropHeld(ui,held,'lunch');
  assert.equal(ui.calls.length,2);assert.equal(ui.calls[1].action,'set_food_layout');
  assert.deepEqual(ui.calls[1].payload.moves.map(move=>move.sourceId),['banana-b','cocoa-b','yogurt-b']);
  assert(ui.calls[1].payload.moves.every(move=>move.sourceMealId==='breakfast'&&move.targetMealId==='lunch'));
  assert.deepEqual(ui.state.plans[0].meals,before.plans[0].meals);assert.deepEqual(ui.state.items,before.items);
  assert.deepEqual(ui.state.plans[0].personalFoodChecks,before.plans[0].personalFoodChecks);
  const placed=ui.find(node=>node.type==='button'&&node.props['aria-label']==='Expand Lunch · Banana chocolate brownies recipe');assert(placed);assert.equal(placed.props['aria-expanded'],false);
  assert(ui.find(node=>node.props?.['aria-label']==='Uncheck Lunch dish Banana chocolate brownies'));
  assert.equal(recipeCheck(ui,'basque').props['aria-checked'],false);
}));

test('an unconfirmed layout write retries the exact operation without another placement audit or stock change',withDocument(async()=>{
  let attempts=0;const ui=mount(ctx=>{ctx.state=applyMutation(ctx.state,{action:ctx.action,...ctx.payload},NOW);return ++attempts>1;});
  const before=structuredClone(ui.state);await dropHeld(ui,holdFood(ui,'lunch','Rice'),'dinner');
  assert.equal(ui.calls.length,1);const saved=structuredClone(ui.state);
  await ui.click('Retry same action');await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.deepEqual(ui.calls[1],ui.calls[0]);assert.deepEqual(ui.state,saved);
  assert.deepEqual(ui.state.items,before.items);assert.deepEqual(ui.state.plans[0].meals,before.plans[0].meals);
}));

test('a moved reminder can be dragged back to its original meal without losing its source or check identity',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);
  await dropHeld(ui,holdFood(ui,'lunch','Rice'),'snack');
  const display=personalFoodChecklistView(ui.state.plans[0],ui.state.items),moved=display.meals.find(meal=>meal.id==='snack').rows.find(row=>row.sourceMealId==='lunch');assert(moved);
  // There are two rice reminders at snack; identify the moved row by its saved
  // source rather than accidentally dragging the original snack serving.
  const placed=find(ui.find(node=>node.props?.['data-checklist-meal']==='snack'),node=>node.props?.['data-source-meal']==='lunch'&&node.props?.['data-source-lines']==='["lunch-rice"]');assert(placed);
  const row=find(placed,node=>node.type==='button'&&node.props.role==='checkbox'),target={setPointerCapture(){},hasPointerCapture:()=>true,releasePointerCapture(){}};
  row.props.onPointerDown({button:0,pointerId:5,pointerType:'mouse',clientX:10,clientY:100,currentTarget:target});
  await dropHeld(ui,{row,target,pointerId:5},'lunch');
  assert.equal(ui.calls[1].payload.moves[0].sourceMealId,'lunch');
  assert.equal(ui.calls[1].payload.moves[0].targetMealId,'lunch');
  assert.deepEqual(ui.state.plans[0].foodLayoutOverrides,[]);
  assert.deepEqual(ui.state.plans[0].meals,before.plans[0].meals);assert.deepEqual(ui.state.items,before.items);
}));

test('long pressing a food selects it for dragging, never opens editing, and suppresses its synthetic click',withDocument(async()=>{
  const ui=mount(),{row,target,pointerId}=holdFood(ui,'lunch',"Rice");
  assert.equal(ui.find(node=>node.props?.role==='dialog'),null);
  assert(ui.find(node=>node.type==='li'&&node.props.className?.includes('is-dragging')));
  assert(ui.find(node=>node.props?.className==='food-drag-ghost'));
  row.props.onPointerUp({pointerId,currentTarget:target});row.props.onClick();await pause();ui.render();assert.equal(ui.calls.length,0);
}));

test('long-press dragging the food row saves its meal layout without rewriting planned food or actual records',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state),{row,target,pointerId}=holdFood(ui,'lunch',"Rice");
  assert.equal(ui.find(node=>node.props?.className==='food-row-drag'),null);
  const card={dataset:{checklistMeal:'dinner'},closest:()=>({dataset:{checklistPlan:ui.state.plans[0].id}})};
  globalThis.document.elementFromPoint=()=>({closest:()=>card});
  row.props.onPointerMove({pointerId,clientX:80,clientY:250,preventDefault(){},currentTarget:target});ui.render();
  assert(ui.find(node=>node.props?.['data-checklist-meal']==='dinner').props.className.includes('is-drop-target'));
  assert.match(text(ui.find(node=>node.props?.className==='food-drag-ghost')),/Rice.*200 g.*Dinner/);
  row.props.onPointerUp({pointerId,currentTarget:target});await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_layout');assert.equal(ui.calls[0].payload.draft,undefined);
  const plan=ui.state.plans[0],display=personalFoodChecklistView(plan,ui.state.items);
  assert.equal(display.meals.find(meal=>meal.id==='dinner').rows.filter(row=>row.itemId==='rice').reduce((sum,row)=>sum+row.plannedQuantity,0),400);
  assert.deepEqual(plan.meals,before.plans[0].meals);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);assert.equal(plan.meals.flatMap(meal=>meal.actualEntries).length,0);
  assert.equal(ui.find(node=>node.type==='li'&&node.props.className?.includes('is-dragging')),null);
}));

test('a desktop mouse can drag the food row immediately without waiting for a long press and never checks it on release',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state),row=foodCheckbox(ui,'dinner',"Rice");
  const target={setPointerCapture(){},hasPointerCapture:()=>true,releasePointerCapture(){}};
  const card={dataset:{checklistMeal:'lunch'},closest:()=>({dataset:{checklistPlan:ui.state.plans[0].id}})};
  globalThis.document.elementFromPoint=()=>({closest:()=>card});
  row.props.onPointerDown({button:0,pointerId:9,pointerType:'mouse',clientX:20,clientY:500,currentTarget:target});ui.render();
  assert.equal(ui.find(node=>node.props?.className==='food-drag-ghost'),null,'pressing alone should still be a regular click');
  row.props.onPointerMove({pointerId:9,pointerType:'mouse',clientX:100,clientY:250,preventDefault(){},currentTarget:target});ui.render();
  assert(ui.find(node=>node.props?.className==='food-drag-ghost'),'moving the mouse lifts the full row immediately');
  assert(ui.find(node=>node.props?.['data-checklist-meal']==='lunch').props.className.includes('is-drop-target'));
  row.props.onPointerUp({pointerId:9,currentTarget:target});row.props.onClick();await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_layout');assert.equal(ui.calls[0].payload.draft,undefined);
  assert.deepEqual(ui.calls[0].payload.moves,[{sourceMealId:'dinner',sourceKind:'planned',sourceId:'dinner-rice',targetMealId:'lunch'}]);
  assert.deepEqual(ui.state.items,before.items);assert.equal(ui.state.plans[0].meals.flatMap(meal=>meal.actualEntries).length,0);
}));

test('normal scrolling before the long-press threshold cancels selection without checking or editing a food',withDocument(async()=>{
  const ui=mount(),row=foodCheckbox(ui,'lunch',"Rice");let callback;const timeout=globalThis.setTimeout,clear=globalThis.clearTimeout;
  globalThis.setTimeout=fn=>{callback=fn;return 123;};globalThis.clearTimeout=()=>{callback=null;};
  try{row.props.onPointerDown({button:0,pointerId:1,pointerType:'touch',clientX:20,clientY:100,currentTarget:{}});
    assert(callback);row.props.onPointerMove({pointerId:1,clientX:20,clientY:125,currentTarget:{}});assert.equal(callback,null);
    row.props.onPointerCancel({pointerId:1,currentTarget:{}});ui.render();
    row.props.onClick();await pause();ui.render();
    assert.equal(ui.find(node=>node.props?.className==='food-drag-ghost'),null);assert.equal(ui.find(node=>node.props?.role==='dialog'),null);assert.equal(ui.calls.length,0);
  }finally{globalThis.setTimeout=timeout;globalThis.clearTimeout=clear;}
}));

function mealNode(ui,mealId){return ui.find(node=>node.props?.['data-checklist-meal']===mealId);}
function foodCheckbox(ui,mealId,name){return find(mealNode(ui,mealId),node=>node.props?.role==='checkbox'&&text(node).includes(name));}
function clickNode(ui,node){assert(node);assert(!node.props.disabled);node.props.onClick();ui.render();return pause();}

test('a personal check toggles off with no actual correction, refund or inventory write',async()=>{
  const ui=mount();await clickNode(ui,foodCheckbox(ui,'lunch',"Rice"));await pause();ui.render();
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],true);
  const actual=structuredClone(ui.state.plans[0].meals[1].actualEntries);
  await clickNode(ui,foodCheckbox(ui,'lunch',"Rice"));await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],false);
  assert.equal(ui.find(node=>node.props?.role==='dialog'),null,'unchecking must not open editing');
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);
  assert.equal(ui.calls[1].action,'set_food_personal_check');assert.equal(ui.calls[1].payload.checked,false);
  assert.deepEqual(ui.state.plans[0].meals[1].actualEntries,actual);
  const undo=ui.calls[1];const revision=ui.state.revision;
  assert.deepEqual(applyMutation(ui.state,{action:undo.action,...undo.payload},NOW),ui.state);
  assert.equal(ui.state.revision,revision);
});

test('the meal header can uncheck every food together and retains other meals and supplements',async()=>{
  const ui=mount();await ui.click("Check Lunch");await pause();ui.render();
  const before=structuredClone(ui.state.plans[0]);
  const header=find(mealNode(ui,'lunch'),node=>node.type==='button'&&node.props.className?.includes('food-meal-check'));
  await clickNode(ui,header);await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.equal(ui.calls[1].payload.lineIds.length,2);assert.equal(ui.calls[1].payload.checked,false);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);assert.equal(ui.state.items.find(item=>item.id==='egg').quantity,1000);
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],false);assert.equal(foodCheckbox(ui,'lunch','Eggs').props['aria-checked'],false);
  assert.deepEqual(ui.state.plans[0].meals.filter(meal=>meal.id!=='lunch'),before.meals.filter(meal=>meal.id!=='lunch'));
  assert.deepEqual(ui.state.plans[0].supplementDoses,before.supplementDoses);
});

test('rapid personal check then uncheck queues both intentions without changing consumption',async()=>{
  let release,count=0;const ui=mount(async ctx=>{if(++count===1)await new Promise(resolve=>{release=resolve;});ctx.state=applyMutation(ctx.state,{action:ctx.action,...ctx.payload},NOW);return true;});
  const checking=clickNode(ui,foodCheckbox(ui,'lunch',"Rice"));ui.render();
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],true);
  const unchecking=clickNode(ui,foodCheckbox(ui,'lunch',"Rice"));ui.render();
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],false);
  assert.equal(ui.calls.length,1);release();await Promise.all([checking,unchecking]);await pause();ui.render();
  assert.equal(ui.calls.length,2);assert.notEqual(ui.calls[0].payload.operationId,ui.calls[1].payload.operationId);
  assert.equal(ui.calls[1].payload.expectedRevision,ui.calls[0].payload.expectedRevision+1);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],false);
});

test('three rapid toggles retain the final checked intention rather than deduplicating away the last click',async()=>{
  let release,count=0;const ui=mount(async ctx=>{if(++count===1)await new Promise(resolve=>{release=resolve;});ctx.state=applyMutation(ctx.state,{action:ctx.action,...ctx.payload},NOW);return true;});
  const clicks=[clickNode(ui,foodCheckbox(ui,'lunch',"Rice")),clickNode(ui,foodCheckbox(ui,'lunch',"Rice")),clickNode(ui,foodCheckbox(ui,'lunch',"Rice"))];
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],true);release();await Promise.all(clicks);await pause();ui.render();
  assert.equal(ui.calls.length,3);assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);
  assert.equal(foodCheckbox(ui,'lunch',"Rice").props['aria-checked'],true);
});

test('the full day ingredients sheet closes via its close control, backdrop and Escape without any writes',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);
  const open=()=>ui.find(node=>node.type==='button'&&text(node).trim()==="Daily ingredients");
  await clickNode(ui,open());
  assert(ui.find(node=>node.props?.role==='dialog'&&text(node).includes("Daily ingredient totals")));
  assert.equal(globalThis.document.body.style.overflow,'hidden');
  await ui.click("Close daily ingredient totals");assert.equal(ui.find(node=>node.props?.role==='dialog'),null);assert.equal(globalThis.document.body.style.overflow,'');
  await clickNode(ui,open());
  const overlay=ui.find(node=>node.props?.className==='food-day-overlay');assert(overlay);
  overlay.props.onPointerDown({target:'sheet-content',currentTarget:'backdrop'});ui.render();
  assert(ui.find(node=>node.props?.role==='dialog'),'touching the list must not close it');
  overlay.props.onPointerDown({target:'backdrop',currentTarget:'backdrop'});ui.render();assert.equal(ui.find(node=>node.props?.role==='dialog'),null);
  await clickNode(ui,open());globalThis.document.dispatchEvent({type:'keydown',key:'Escape'});ui.render();
  assert.equal(ui.find(node=>node.props?.role==='dialog'),null);assert.equal(ui.calls.length,0);assert.deepEqual(ui.state,before);
}));

test('cancelling a held row or dropping outside a meal clears feedback and never changes allocation or inventory',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);
  let held=holdFood(ui,'lunch',"Rice");held.row.props.onPointerCancel({pointerId:held.pointerId,currentTarget:held.target});ui.render();
  assert.equal(ui.find(node=>node.props?.className==='food-drag-ghost'),null);
  held=holdFood(ui,'lunch',"Rice");held.row.props.onPointerMove({pointerId:held.pointerId,clientX:200,clientY:200,preventDefault(){},currentTarget:held.target});ui.render();
  held.row.props.onPointerUp({pointerId:held.pointerId,currentTarget:held.target});await pause();ui.render();
  assert.equal(ui.find(node=>node.props?.className==='food-drag-ghost'),null);assert.equal(ui.calls.length,0);assert.deepEqual(ui.state,before);
}));

test('a changed menu cannot be overwritten by an already-open quantity editor',withDocument(async()=>{
  const ui=mount();await ui.click("Edit Lunch · Rice");await ui.click("Change daily amount");
  const changed=structuredClone(ui.state.plans[0]);changed.meals.find(meal=>meal.id==='lunch').plannedItems[0].quantity=250;
  ui.render({plan:changed});
  const save=ui.find(node=>node.type==='button'&&text(node)==="Save planned amount");assert.equal(save.props.disabled,true);
  assert(ui.find(node=>node.props?.role==='alert'&&text(node).includes('The menu or intake records changed')));
  assert.equal(ui.calls.length,0);
}));
test('English short labels retain food meaning from a bilingual alias with a long brand',()=>{
  const state=fixture();state.items[0].aliases=['Lavish Doses 原味黄油可颂'];
  const html=renderToStaticMarkup(React.createElement(Component,props(state)));
  assert.match(html,/>Butter croissant<\/span>/);assert.doesNotMatch(html,/food-row-name">Lavish/);
});
test('a historical completed marker does not automatically create any personal check',()=>{
  const state=fixture();state.plans[0].meals.find(meal=>meal.id==='lunch').state='completed';
  const html=renderToStaticMarkup(React.createElement(Component,props(state)));
  assert.match(html,/aria-label="Check Lunch"/);assert.doesNotMatch(html,/aria-label="Uncheck Lunch"/);
});
test('real product names keep food meaning rather than baking notes, package weights or long English brands',()=>{
  const products=[
    {id:'bread',category:'bread',name:"Pane Fresco Whole Wheat Pan Bread (Fortinos bakery)"},
    {id:'broccoli',category:'vegetable',name:'PC Broccoli Florets 冷冻西兰花（埃及产，500g袋）',aliases:['PC冷冻西兰花500g']},
    {id:'veg',category:'vegetable',name:"No Name Mixed Garden Vegetables (frozen green beans and carrots)"},
    {id:'cocoa',category:'condiment',name:'No Name Cocoa Powder 无糖可可粉（227g装）',aliases:['No Name可可粉']},
    {id:'whey',category:'protein',name:'ON Gold Standard 100% Whey — Extreme Milk Chocolate'},
    {id:'yogurt',category:'protein',name:'Oikos High Protein Greek Yogurt Plain 0% M.F.（650g）',aliases:['Oikos高蛋白零脂原味希腊酸奶']},
    {id:'croissant',category:'bread',name:"Lavish Doses Almond Chocolate Croissant"},
  ];
  const items=products.map(product=>validateItem({...rawItem(product.id),aliases:[],...product},NOW));
  const state=applyMutation({schemaVersion:1,revision:0,updatedAt:NOW,items,plans:[],events:[],operationIds:[],preferences:[]},
    {action:'save_meal_plan_draft',expectedRevision:0,operationId:'real-names',plan:{id:'real-product-names',date:'2048-03-04',title:'本机真实商品名称显示测试',meals:[
      {id:'lunch',slot:'lunch',title:"Lunch",plannedItems:products.map(product=>({id:product.id,itemId:product.id,quantity:100}))}
    ]}},NOW);
  const html=renderToStaticMarkup(React.createElement(Component,props(state)));
  const labels=[...html.matchAll(/class="food-row-name">([^<]+)/g)].map(match=>match[1]);
  assert.deepEqual(labels,["Whole wheat bread","Frozen broccoli","Frozen mixed vegetables","Unsweetened cocoa powder","Chocolate whey",'Oikos 0% yogurt','Almond chocolate croissant']);
});


test('zero-plan zero-actual rows disappear from the meal checklist without deleting historical data',()=>{
  const state=fixture(),lunch=state.plans[0].meals.find(meal=>meal.id==='lunch');
  lunch.plannedItems.find(line=>line.itemId==='rice').quantity=0;
  const before=structuredClone(state),ui=mount(undefined,state);
  assert.equal(foodCheckbox(ui,'lunch',"Rice"),null);
  assert(foodCheckbox(ui,'lunch','Eggs'));assert.deepEqual(state,before);
});

test('actual-only foods remain preserved outside personal reminders while unknown planned amounts can be checked',async()=>{
  let state=fixture();state=applyMutation(state,{action:'record_meal_intake',operationId:'zero-with-actual',expectedRevision:state.revision,planId:state.plans[0].id,mealId:'lunch',entries:[{id:'chat-rice',itemId:'rice',quantity:20,unit:'g',sourceText:'本机已吃20g'}]},NOW);
  state.plans[0].meals.find(meal=>meal.id==='lunch').plannedItems.find(line=>line.itemId==='rice').quantity=0;
  state.plans[0].meals.find(meal=>meal.id==='dinner').plannedItems.find(line=>line.itemId==='rice').quantity=null;
  const before=structuredClone(state),ui=mount(undefined,state);
  assert.equal(foodCheckbox(ui,'lunch',"Rice"),null,'a zero planned item is not part of the personal planned reminder');
  assert(foodCheckbox(ui,'dinner',"Rice"),'unknown quantities must not be disguised as zero');assert.deepEqual(state,before);
  await clickNode(ui,foodCheckbox(ui,'dinner',"Rice"));await pause();ui.render();
  assert.equal(foodCheckbox(ui,'dinner',"Rice").props['aria-checked'],true);assert.deepEqual(ui.state.items,before.items);
  assert.deepEqual(ui.state.plans[0].meals.flatMap(meal=>meal.actualEntries),before.plans[0].meals.flatMap(meal=>meal.actualEntries));
});


test('actual-only food is movable by tap or drag, has no checkbox and never duplicates calories or a debit',withDocument(async()=>{
  let state=fixture();
  state.items.push(validateItem({...rawItem('sauce'),id:'sauce',name:'Spicy sauce',aliases:[]},NOW));
  state=applyMutation(state,{action:'record_meal_intake',operationId:'extra-report',expectedRevision:state.revision,
    planId:state.plans[0].id,mealId:'lunch',entries:[{id:'lunch-rice',itemId:'sauce',quantity:15,unit:'g',sourceText:'Demo sauce'}]},NOW);
  state.plans[0].intakeDraft={id:'demo-draft',baseFingerprint:'demo',consumed:[],transfers:[],completedMealIds:[]};
  const ui=mount(undefined,state),before=structuredClone(state);
  const extra = meal => find(mealNode(ui,meal),node=>node.props?.className==='food-extra-trigger');
  assert.match(text(extra('lunch')), /Spicy sauce15 g/);assert.equal(foodCheckbox(ui,'lunch','Spicy sauce'),null);
  await clickNode(ui,extra('lunch'));await ui.click('Show in Snack');await pause();ui.render();
  assert.deepEqual(ui.calls[0].payload.moves,[{sourceKind:'actual',sourceMealId:'lunch',sourceId:'lunch-rice',targetMealId:'snack'}]);
  assert.equal(extra('lunch'),null);const row=extra('snack');assert(row);
  let lift;const previous=globalThis.setTimeout,clear=globalThis.clearTimeout,target={setPointerCapture(){},hasPointerCapture:()=>true,releasePointerCapture(){}};
  globalThis.setTimeout=callback=>(lift=callback,1);globalThis.clearTimeout=()=>{};
  try{row.props.onPointerDown({button:0,isPrimary:true,pointerId:9,pointerType:'touch',clientX:20,clientY:120,currentTarget:target});lift();ui.render();}
  finally{globalThis.setTimeout=previous;globalThis.clearTimeout=clear;}
  await dropHeld(ui,{row,target,pointerId:9},'dinner');
  assert.equal(extra('snack'),null);assert(extra('dinner'));assert.equal(foodCheckbox(ui,'dinner','Spicy sauce'),null);
  assert.equal(ui.calls.length,2);assert.deepEqual(ui.calls[1].payload.moves,[{sourceKind:'actual',sourceMealId:'lunch',sourceId:'lunch-rice',targetMealId:'dinner'}]);
  assert.deepEqual(ui.state.items,before.items);
  const plan=ui.state.plans[0],original=before.plans[0];
  for(const key of ['meals','accountedDebits','intakeDraft','personalFoodChecks']) assert.deepEqual(plan[key],original[key]);
  assert.deepEqual(planNutritionTotals(plan),planNutritionTotals(original));
  assert.deepEqual(personalFoodChecklistView(plan,state.items).totals,personalFoodChecklistView(original,state.items).totals);
}));

test('native touch moves prevent scrolling only after a long press and touch end submits the move once',withDocument(async()=>{
  const ui=mount();let prevented=0;
  globalThis.document.dispatchEvent({type:'touchmove',cancelable:true,touches:[{clientX:20,clientY:120}],preventDefault(){prevented++;}});
  assert.equal(prevented,0,'ordinary page scrolling must remain native');
  const {row}=holdFood(ui,'lunch',"Rice",{pointerType:'touch'});
  const card={dataset:{checklistMeal:'breakfast'},closest:()=>({dataset:{checklistPlan:ui.state.plans[0].id}})};
  globalThis.document.elementFromPoint=()=>({closest:()=>card});
  globalThis.document.dispatchEvent({type:'touchmove',cancelable:true,touches:[{clientX:80,clientY:250}],preventDefault(){prevented++;}});ui.render();
  assert.equal(prevented,1);assert(ui.find(node=>node.props?.['data-checklist-meal']==='breakfast').props.className.includes('is-drop-target'));
  globalThis.document.dispatchEvent({type:'touchend'});await pause();ui.render();
  row.props.onPointerUp({});row.props.onClick();await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_layout');assert.equal(ui.calls[0].payload.draft,undefined);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);
  assert.equal(ui.find(node=>node.props?.className==='food-drag-ghost'),null);
}));

test('touch cancellation releases the selected row without changing plans or consuming food',withDocument(async()=>{
  const ui=mount(),before=structuredClone(ui.state);holdFood(ui,'dinner',"Rice",{pointerType:'touch'});
  globalThis.document.dispatchEvent({type:'touchcancel'});ui.render();
  assert.equal(ui.find(node=>node.props?.className==='food-drag-ghost'),null);assert.equal(ui.calls.length,0);assert.deepEqual(ui.state,before);
}));

test('moving all planned food removes its old personal row without creating or erasing actual intake',withDocument(async()=>{
  const ui=mount();await ui.click("Check Lunch · Rice");await pause();ui.render();await ui.click("Uncheck Lunch · Rice");await pause();ui.render();
  const actual=structuredClone(ui.state.plans[0].meals.find(meal=>meal.id==='lunch').actualEntries);
  await ui.click("Edit Lunch · Rice");await ui.click('Move between meals');const target=ui.find(node=>node.props?.['aria-label']==="Destination meal");target.props.onChange({target:{value:'dinner'}});ui.render();
  await ui.click("All");await ui.click('Move to Dinner');await pause();ui.render();
  assert.equal(foodCheckbox(ui,'lunch',"Rice"),null,'a zero-plan zero-actual virtual remainder must disappear');
  assert.deepEqual(ui.state.plans[0].meals.find(meal=>meal.id==='lunch').actualEntries,actual);
  assert.equal(ui.state.items.find(item=>item.id==='rice').quantity,1000);
}));

function recipeFixture(){
  const foods=[['banana',"Banana"],['cocoa',"Unsweetened cocoa powder"],['yogurt','0% yogurt'],['egg',"Eggs"],['berries','蓝莓']].map(([id,name])=>validateItem({id,name,aliases:[name],category:'protein',quantity:1000,unit:'g',nutrition:{basisAmount:100,basisUnit:'g',kcal:100,protein:10,carbs:12,fat:2,source:'label'}},NOW));
  const line=(id,itemId,quantity)=>({id,itemId,quantity,unit:'g'});
  return applyMutation({schemaVersion:1,revision:0,updatedAt:NOW,items:foods,plans:[],events:[],operationIds:[],preferences:[]},
    {action:'save_meal_plan_draft',operationId:'recipe-fixture',expectedRevision:0,plan:{id:'checklist-recipes',date:'2026-10-26',title:'本机菜品清单',meals:[
      {id:'breakfast',slot:'breakfast',title:'布朗尼和巴斯克，另配蓝莓',plannedItems:[line('banana-b','banana',80),line('cocoa-b','cocoa',8),line('yogurt-b','yogurt',75),line('yogurt-k','yogurt',100),line('egg-k','egg',50),line('yogurt-alone','yogurt',30),line('berries-alone','berries',60)],recipeGroups:[{id:'brownie',name:"Banana chocolate brownies",lineIds:['banana-b','cocoa-b','yogurt-b']},{id:'basque',name:"Basque cheesecake",lineIds:['yogurt-k','egg-k']}]},
      {id:'lunch',slot:'lunch',title:"Lunch",plannedItems:[line('yogurt-l','yogurt',120),line('cocoa-l','cocoa',5)]}
    ]}},NOW);
}
const recipeNode=(ui,id)=>ui.find(node=>node.type==='li'&&node.props['data-recipe-id']===id);
const recipeCheck=(ui,id)=>find(recipeNode(ui,id),node=>node.type==='button'&&node.props.role==='checkbox');
const recipeIngredients=(ui,id)=>find(recipeNode(ui,id),node=>node.type==='ul'&&node.props.className==='food-recipe-ingredients');
test('named dishes start collapsed, with separate accessible disclosure and personal check controls, while outside foods stay single',()=>{
  const state=recipeFixture(),before=structuredClone(state),html=renderToStaticMarkup(React.createElement(Component,props(state)));
  for(const name of ["Banana chocolate brownies","Basque cheesecake"])assert.match(html,new RegExp('aria-label="Expand Breakfast · '+name+' recipe"'));
  assert.equal((html.match(/class="food-recipe-ingredients"[^>]*hidden=""/g)||[]).length,2);
  assert.match(html,/3 ingredients/);assert.match(html,/2 ingredients/);
  assert.equal((html.match(/class="food-row-name">0% yogurt<\/span>/g)||[]).length,4,'the same SKU in two dishes, outside the dishes and at lunch stays separate');
  assert.doesNotMatch(html,/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*<button\b/);
  assert.deepEqual(state,before);
});
test('expanding a recipe writes nothing; one recipe check marks only its stable ingredient lines and preserves the expansion',async()=>{
  const ui=mount(undefined,recipeFixture()),before=structuredClone(ui.state);
  await ui.click("Expand Breakfast · Banana chocolate brownies recipe");assert.equal(recipeIngredients(ui,'brownie').props.hidden,false);assert.equal(ui.calls.length,0);
  await ui.click("Check Breakfast dish Banana chocolate brownies");await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_personal_check');assert.deepEqual(ui.calls[0].payload.lineIds,['banana-b','cocoa-b','yogurt-b']);
  assert.equal(recipeCheck(ui,'brownie').props['aria-checked'],true);assert.equal(recipeCheck(ui,'basque').props['aria-checked'],false);
  assert.equal(recipeIngredients(ui,'brownie').props.hidden,false);assert.equal(recipeIngredients(ui,'basque').props.hidden,true);
  assert.deepEqual(ui.state.items,before.items);assert.deepEqual(ui.state.plans[0].meals,before.plans[0].meals);assert.deepEqual(ui.state.plans[0].accountedDebits,before.plans[0].accountedDebits);
assert.equal(ui.state.plans[0].personalFoodChecks.checks.some(check=>check.lineId==='yogurt-alone'&&check.checked),false);
  await ui.click('Uncheck Breakfast dish Banana chocolate brownies');await pause();ui.render();assert.equal(recipeCheck(ui,'brownie').props['aria-checked'],false);
});
test('one ingredient can be personally marked without marking another recipe or the same SKU outside it',async()=>{
  const ui=mount(undefined,recipeFixture());await ui.click("Expand Breakfast · Banana chocolate brownies recipe");
  const yogurt=find(recipeIngredients(ui,'brownie'),node=>node.props?.role==='checkbox'&&text(node).includes('0% yogurt'));await clickNode(ui,yogurt);await pause();ui.render();
  assert.deepEqual(ui.calls[0].payload.lineIds,['yogurt-b']);assert.equal(recipeCheck(ui,'brownie').props['aria-checked'],'mixed');assert.equal(recipeCheck(ui,'basque').props['aria-checked'],false);
  await ui.click("Check Breakfast");await pause();ui.render();
  assert.deepEqual(new Set(ui.calls.at(-1).payload.lineIds),new Set(['banana-b','cocoa-b','yogurt-b','yogurt-k','egg-k','yogurt-alone','berries-alone']));
  assert.equal(ui.calls.at(-1).payload.lineIds.length,7,'a meal check cannot include a grouped ingredient twice');
  assert.equal(recipeCheck(ui,'brownie').props['aria-checked'],true);assert.equal(recipeCheck(ui,'basque').props['aria-checked'],true);
  const reloaded=mount(undefined,structuredClone(ui.state));assert.equal(recipeCheck(reloaded,'brownie').props['aria-checked'],true);assert.equal(recipeIngredients(reloaded,'brownie').props.hidden,true,'reload returns to the compact layout');
});
test('editing a grouped ingredient transfers only that recipe line, with no stock debit or other recipe change',withDocument(async()=>{
  const ui=mount(undefined,recipeFixture()),before=structuredClone(ui.state);await ui.click("Expand Breakfast · Banana chocolate brownies recipe");
  const more=find(recipeIngredients(ui,'brownie'),node=>node.type==='button'&&node.props['aria-label']==="Edit Breakfast · 0% yogurt");await clickNode(ui,more);
  await ui.click("Move between meals");
  assert.equal(ui.find(node=>node.props?.['aria-label']==="Amount to move").props.value,'75');await ui.click("Half portion");await ui.click('Move to Lunch');await pause();ui.render();
  const transfers=ui.calls[0].payload.draft.transfers;assert.equal(transfers.length,1);assert.equal(transfers[0].lineId,'yogurt-b');assert.equal(transfers[0].quantity,37.5);
  assert.equal(ui.calls[0].payload.draft.consumed.length,0);assert.deepEqual(ui.state.items,before.items);
  const breakfast=ui.state.plans[0].meals.find(meal=>meal.id==='breakfast');assert.equal(breakfast.plannedItems.find(line=>line.id==='yogurt-k').quantity,100);assert.equal(breakfast.plannedItems.find(line=>line.id==='yogurt-alone').quantity,30);
  assert.equal(breakfast.recipeGroups.find(group=>group.id==='brownie').lineIds.includes('yogurt-b'),true);
}));
test('an expanded recipe ingredient still supports long-press drag without checking or moving its neighboring recipe',withDocument(async()=>{
  const ui=mount(undefined,recipeFixture()),before=structuredClone(ui.state);await ui.click("Expand Breakfast · Banana chocolate brownies recipe");
  const row=find(recipeIngredients(ui,'brownie'),node=>node.props?.role==='checkbox'&&text(node).includes("Unsweetened cocoa powder"));
  const originalTimeout=globalThis.setTimeout,originalClear=globalThis.clearTimeout;let lift;
  globalThis.setTimeout=callback=>(lift=callback,1);globalThis.clearTimeout=()=>{};
  const target={setPointerCapture(){},hasPointerCapture:()=>true,releasePointerCapture(){}};
  try{row.props.onPointerDown({button:0,isPrimary:true,pointerId:9,pointerType:'touch',clientX:20,clientY:120,currentTarget:target});lift();ui.render();}finally{globalThis.setTimeout=originalTimeout;globalThis.clearTimeout=originalClear;}
  const card={dataset:{checklistMeal:'lunch'},closest:()=>({dataset:{checklistPlan:ui.state.plans[0].id}})};globalThis.document.elementFromPoint=()=>({closest:()=>card});
  row.props.onPointerMove({pointerId:9,clientX:80,clientY:260,preventDefault(){},currentTarget:target});ui.render();row.props.onPointerUp({});row.props.onClick();await pause();ui.render();
  assert.equal(ui.calls.length,1);assert.equal(ui.calls[0].action,'set_food_layout');assert.deepEqual(ui.calls[0].payload.moves,[{sourceMealId:'breakfast',sourceKind:'planned',sourceId:'cocoa-b',targetMealId:'lunch'}]);assert.deepEqual(ui.state.items,before.items);
  assert.equal(ui.state.plans[0].personalFoodChecks,undefined);assert.equal(ui.state.plans[0].meals.find(meal=>meal.id==='breakfast').plannedItems.find(line=>line.id==='yogurt-k').quantity,100);
}));
test('changing only recipe membership cannot retarget an already-open ingredient editor',withDocument(async()=>{
  const ui=mount(undefined,recipeFixture());await ui.click("Expand Breakfast · Banana chocolate brownies recipe");
  await clickNode(ui,find(recipeIngredients(ui,'brownie'),node=>node.type==='button'&&node.props['aria-label']==="Edit Breakfast · 0% yogurt"));
  await ui.click("Move between meals");
  const updated=structuredClone(ui.state.plans[0]);updated.meals.find(meal=>meal.id==='breakfast').recipeGroups.find(group=>group.id==='brownie').lineIds.push('yogurt-alone');
  ui.render({plan:updated});assert.match(text(ui.tree),/The menu or intake records changed/);
  const save=ui.find(node=>node.type==='button'&&text(node)==='Move to Lunch');assert.equal(save.props.disabled,true);save.props.onClick();await pause();assert.equal(ui.calls.length,0);
}));
test('each meal can open its inventory picker without marking food or changing the menu',async()=>{
  const ui=mount(),calls=[],before=structuredClone(ui.state);ui.render({onAddFood:mealId=>calls.push(mealId)});
  await ui.click("Add inventory food to Lunch");await ui.click('Add inventory food to Dinner');
  assert.deepEqual(calls,['lunch','dinner']);assert.equal(ui.calls.length,0);assert.deepEqual(ui.state,before);
  ui.render({busy:true});assert.equal(ui.find(node=>node.props?.['aria-label']==="Add inventory food to Lunch").props.disabled,true);
});
test('the dish more control opens the shared whole-recipe editor without toggling its reminder or expansion',async()=>{
  const ui=mount(undefined,recipeFixture()),before=structuredClone(ui.state);
  await ui.click("Adjust Breakfast recipe Banana chocolate brownies");
  const dialog=ui.find(node=>typeof node.type==='function'&&node.props.groupId==='brownie'&&node.props.mealId==='breakfast');assert(dialog);
  assert.equal(dialog.props.revision,ui.state.revision);assert.equal(dialog.props.plan.id,ui.state.plans[0].id);
  assert.equal(recipeIngredients(ui,'brownie').props.hidden,true);assert.equal(recipeCheck(ui,'brownie').props['aria-checked'],false);assert.equal(ui.calls.length,0);assert.deepEqual(ui.state,before);
  dialog.props.onClose();ui.render();assert.equal(ui.find(node=>typeof node.type==='function'&&node.props.groupId==='brownie'),null);
});
test('the collapsed recipe shows its saved serving value, while legacy names never determine servings',()=>{
  const state=recipeFixture();state.plans[0].meals[0].recipeGroups[0].portion=.5;state.plans[0].meals[0].recipeGroups[1].name='旧名字中的半份巴斯克';
  const ui=mount(undefined,state);
  assert.match(text(recipeNode(ui,'brownie')),/Half portion · 3 ingredients · 163 kcal/);
  assert.match(text(recipeNode(ui,'basque')),/Whole portion · 2 ingredients · 150 kcal/);
  assert.equal(ui.calls.length,0);
});
