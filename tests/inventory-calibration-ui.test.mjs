import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { previewFoodBalanceReconciliation } from '../lib/food-balance-reconciliation.mjs';

let source=await readFile(new URL('../app/page.tsx',import.meta.url),'utf8');
source=source.replace('import HealthRecords, { LimitedTextarea } from "./health-records";','import React from "react"; const HealthRecords=()=>null; const LimitedTextarea=(props:any)=>React.createElement("textarea",props);');
source=source.replace('import DietRecords from "./diet-records";','const DietRecords=()=>null;').replace(/import\s+["'][^"']+\.css["'];?/g,'');
source = source.replace('import AppleHealthPanel from "./apple-health-panel";', 'const AppleHealthPanel=()=>null;').replace('import ShortcutInstall from "./shortcut-install";', 'const ShortcutInstall=()=>null;');
source+='\nexport {FoodRow,ConsumeModal,CalibrateModal,IntentModal,PlanningIntentFields,foodBalanceCalibrationPayload,FoodReviewCenter,EventList,InventoryJournal};';
function compile(react=import.meta.resolve('react')){
 const output=ts.transpileModule(source,{fileName:'inventory-calibration.tsx',compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
 return 'data:text/javascript;base64,'+Buffer.from(output.replace(/(?<=^import[^;\n]*\s)from\s+(["'])([^"']+)\1/gm,(_m,_q,specifier)=>'from '+JSON.stringify(specifier==='react'?react:specifier.startsWith('@/')?new URL('../'+specifier.slice(2),import.meta.url).href:import.meta.resolve(specifier)))).toString('base64');
}
const {FoodRow,CalibrateModal,foodBalanceCalibrationPayload}=await import(compile());
const AT='2026-10-20T17:00:00.000Z',LATER='2026-10-21T17:00:00.000Z';
const food=patch=>validateItem({id:'kensington',name:'Kensington Sourdough 酸面包',category:'bread',quantity:null,unit:'g',nutrition:{basisAmount:100,basisUnit:'g',kcal:240,protein:8,carbs:48,fat:1,source:'estimate'},...patch},AT);
function fixture(){
 let state={schemaVersion:1,revision:0,updatedAt:AT,items:[food(),food({id:'broccoli',name:"Broccoli",quantity:500})],plans:[],events:[],operationIds:[],preferences:[]};
 state=applyMutation(state,{action:'save_meal_plan_draft',operationId:'calibration-fixture-menu',expectedRevision:state.revision,plan:{id:'calibration-day',date:'2026-10-20',title:'本机余量校准',meals:[{id:'lunch',slot:'lunch',title:"Lunch",plannedItems:[{id:'bread',itemId:'kensington',quantity:60,unit:'g'}]}]}},AT);
 state=applyMutation(state,{action:'record_meal_intake',operationId:'calibration-fixture-actual',expectedRevision:state.revision,planId:'calibration-day',mealId:'lunch',mode:'complete',entries:[{id:'bread-actual',itemId:'kensington',quantity:60,unit:'g',sourceText:'用户此前明确报告：酸面包60g已吃'}]},AT);
 state=applyMutation(state,{action:'set_quantity',operationId:'calibration-fixture-book',expectedRevision:state.revision,id:'kensington',quantity:680},LATER);
 // Keep an unrelated unresolved ledger issue in this same old plan. Calibrating
 // the bread cannot mark the entire plan settled or erase its original report.
 state.plans[0].inventoryAccounting='pending_reconciliation';
 state.plans[0].accountingIssues=[{code:'BASELINE_REQUIRES_REVIEW',itemId:'broccoli',message:'西兰花旧记录待单独核对'}];
 return state;
}
const modalProps=state=>({item:state.items[0],preview:previewFoodBalanceReconciliation(state,'kensington',LATER),saving:false,blocked:false,error:'',onClose(){},async onSave(){}});
test('food row offers a separate balance calibration operation; supplements do not',()=>{
 const props={item:food({quantity:680}),disabled:false,onEdit(){},onConsume(){},onPriority(){},onDeplete(){},onCalibrate(){}};
 assert.match(renderToStaticMarkup(React.createElement(FoodRow,props)),/Reconcile balance/);
 assert.doesNotMatch(renderToStaticMarkup(React.createElement(FoodRow,{...props,item:food({category:'supplement'})})),/Reconcile balance/);
});
test('row shortcuts show on the food itself, long labels stay closed and original text is retained',()=>{
 const item=food({quantity:25,notes:'Original note',ingredients:'Flour and salt'});
 const props={item,disabled:false,onEdit(){},onConsume(){},onPriority(){},onDeplete(){},onCalibrate(){},onRestock(){},onIntent(){}};
 const html=renderToStaticMarkup(React.createElement(FoodRow,props));
 const actions=html.split('class="food-actions"')[1].split('<details')[0];
 for(const label of ['Restock','Reconcile balance','Planning'])assert.ok(actions.includes(label),label);
 assert.match(html,/<details class="inventory-note-details"><summary>Label and notes<\/summary>/);
 assert.match(html,/Flour and salt/);
 assert.match(html,/Original note/);
 const supplement=renderToStaticMarkup(React.createElement(FoodRow,{...props,item:food({category:'supplement'})}));
 assert.doesNotMatch(supplement,/Reconcile balance|>Planning</);
});
test('calibration asks for current total, previews prior intake and automatically covers every related plan',()=>{
 const state=fixture(),before=structuredClone(state),props=modalProps(state),html=renderToStaticMarkup(React.createElement(CalibrateModal,props));
 assert.equal(props.preview.recordedQuantity,60);
 assert.match(html,/aria-label="Reconciled actual total balance"[^>]*value=""/);
 assert.match(html,/Previously recorded intake/);assert.match(html,/60 g/);assert.match(html,/will not be deducted again/);
 assert.match(html,/Automatically checks 1 linked menus/);assert.match(html,/maxLength="1000"/i);
 assert.doesNotMatch(html,/<select|type="checkbox"/);assert.deepEqual(state,before);
});

const hooksUrl='data:text/javascript;base64,'+Buffer.from(`
export { default } from ${JSON.stringify(import.meta.resolve('react'))};
let active;export const host=()=>({cells:[],cursor:0});export function begin(h){active=h;h.cursor=0;}
export function useState(initial){const h=active,i=h.cursor++;if(!(i in h.cells))h.cells[i]=typeof initial==='function'?initial():initial;return[h.cells[i],next=>h.cells[i]=typeof next==='function'?next(h.cells[i]):next];}
export function useRef(initial){const h=active,i=h.cursor++;return h.cells[i]??={current:initial};}
export function useMemo(fn){active.cursor++;return fn();}export function useEffect(){active.cursor++;}
`).toString('base64');
const hooks=await import(hooksUrl),Interactive=await import(compile(hooksUrl));
function find(node,predicate){if(!node||typeof node!=='object')return null;if(!Array.isArray(node)&&predicate(node))return node;for(const child of Array.isArray(node)?node:[node.props?.children]){const result=find(child,predicate);if(result)return result;}return null;}
const text=node=>typeof node==='string'||typeof node==='number'?String(node):Array.isArray(node)?node.map(text).join(''):node&&typeof node==='object'?text(node.props?.children):'';
test('recent activity lists new reviews first without changing the original journal order',()=>{
 const item=food({quantity:640}),events=[{id:'past',at:AT,action:'upsert',detail:'Original purchase'},
   {id:'intake',at:LATER,action:'confirm_checklist_intake',detail:'Internal checklist report'},
   {id:'now',at:LATER,action:'acknowledge_food_history',itemId:item.id,detail:'Server audit text'}];
 const markup=renderToStaticMarkup(React.createElement(Interactive.EventList,{events,items:[item],loading:false}));
 assert.match(markup,/Review saved. Stock and intake are unchanged/);
 assert.ok(markup.indexOf('Kensington')>=0&&markup.indexOf('Kensington')<markup.indexOf('Original purchase'));
 assert.match(markup,/Intake confirmed from the checklist/);
 assert.doesNotMatch(markup,/Internal checklist report/);
 assert.deepEqual(events.map(event=>event.id),['past','intake','now']);
});
test('balance reviews, physical checks and saved history open independently even for the same product',()=>{
 const state=fixture(),host=hooks.host(),edits=[];
 Object.assign(state.items[1],{status:'pending',location:'冷冻',notes:'Inspect packaging',manualPackageCount:true});
 const item=state.items[1],entry={at:AT,operationId:'earlier',itemBefore:item,itemAfter:item,reviewOnly:true,sourceText:'Count still valid',planCreditBeforeAfter:[{date:'2026-10-10'}]};
 state.inventoryReconciliationHistory=[entry,{...entry,at:LATER,operationId:'latest',reviewOnly:undefined,itemBefore:{...item,quantity:600},sourceText:'Weighed again'}];
 const initial=structuredClone(state);
 const render=()=>{hooks.begin(host);return Interactive.FoodReviewCenter({state,saving:false,blocked:false,error:'',onEdit:food=>edits.push(food.id)});};
 const tree=render(),panel=name=>find(tree,node=>node.type==='details'&&node.props.className?.includes(name));
 const stock=panel('balance-checks'),physical=panel('physical-checks'),history=panel('review-history');
 assert.ok(stock&&physical&&history);
 assert.equal(find(stock,node=>node===physical||node===history),null);
 assert.equal(find(physical,node=>node===history||node===stock),null);
 assert.match(text(stock),/Stock discrepancies1/);
 assert.match(text(physical),/Item status to confirm1/);
 assert.match(text(physical),/Storage location alone cannot confirm/);
 assert.match(text(physical),/Inspect packaging/);
 assert.doesNotMatch(text(tree),/Needs attention|safe to eat/);
 assert.match(text(history),/Weighed again.*Balance reconciled600 g → 500 g.*Count still valid.*Balance kept/);
 find(physical,node=>node.type==='button'&&text(node)==='Check status').props.onClick();
 assert.deepEqual(edits,['broccoli']);
 assert.deepEqual(state,initial);
 state.plans=[];item.status='available';
 const historyOnly=render();
 assert.match(text(historyOnly),/Stock review history/);
 assert.doesNotMatch(text(historyOnly),/Stock discrepancies|Item status to confirm/);
});
test('review displays earlier credits and requires fresh evidence before closing',async()=>{
 const state=fixture(),host=hooks.host(),requests=[];
 state.plans[0].accountingIssues[0].itemId='kensington';
 const render=()=>{hooks.begin(host);return Interactive.FoodReviewCenter({state,saving:false,blocked:false,error:'',onReview:async(...args)=>{requests.push(args);return true;}});};
 const button=(tree,name)=>find(tree,node=>node.type==='button'&&text(node)===name);
 let tree=render();
 assert.match(text(tree),/Stock discrepancies/);
 button(tree,'Review records').props.onClick();
 tree=render();
 assert.match(text(tree),/Reported intakeEarlier credit/);
 assert.equal(button(tree,'Confirm without changing stock').props.disabled,true);
 find(tree,node=>node.type==='textarea').props.onChange({target:{value:'Count includes this meal.'}});
 tree=render();
 assert.equal(button(tree,'Confirm without changing stock').props.disabled,false);
 state.revision++; tree=render();
 assert.equal(button(tree,'Confirm without changing stock').props.disabled,true);
 await find(tree,node=>node.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(requests.length,0);
 button(tree,'Keep pending').props.onClick();
 button(render(),'Review records').props.onClick();
 find(render(),node=>node.type==='textarea').props.onChange({target:{value:'Verified'}});
 await find(render(),node=>node.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(requests.length,1);assert.equal(requests[0][0],state.revision);
 assert.deepEqual(requests[0][1].planIds,['calibration-day']);
 assert.equal(requests[0][1].itemId,'kensington');assert.equal(requests[0][1].sourceText,'Verified');
 assert.equal('quantity' in requests[0][1],false);
 assert.equal('keepPackageCount' in requests[0][1],false);
});
test('keeping package counts needs an explicit choice, fresh evidence and a current revision',async()=>{
 const state=fixture(),host=hooks.host(),calls=[];
 const target=state.items[0],plan=state.plans[0];
 Object.assign(target,{unit:'袋',quantity:1.5,status:'available'});
 Object.assign(plan,{accountingIssues:[{code:'UNIT_CONFLICT',itemId:target.id,message:'Units differ'}],items:[],accountedDebits:[]});
 const render=()=>{hooks.begin(host);return Interactive.FoodReviewCenter({state,saving:false,blocked:false,error:'',onReview:async(revision,payload)=>{calls.push({revision,payload});return true;}});};
 const click=label=>find(render(),node=>node.type==='button'&&text(node)===label).props.onClick();
 const checkbox=()=>find(render(),node=>node.type==='input'&&node.props.type==='checkbox');
 const note=value=>find(render(),node=>node.type==='textarea').props.onChange({target:{value}});
 const submit=()=>find(render(),node=>node.type==='form').props.onSubmit({preventDefault(){}});
 click('Review records');
 assert.equal(checkbox()?.props.checked,false);
 assert.match(text(render()),/Keep this package count/);
 note('Package count verified.');await submit();assert.equal(calls.length,0);
 checkbox().props.onChange({target:{checked:true}});note('   ');await submit();assert.equal(calls.length,0);
 note('Checked again.');state.revision++;await submit();assert.equal(calls.length,0);
 click('Keep pending');click('Review records');
 assert.equal(checkbox().props.checked,false);
 checkbox().props.onChange({target:{checked:true}});note('Weighed use, keeping package count.');await submit();
 assert.equal(calls.length,1);
 assert.deepEqual(calls[0],{revision:state.revision,payload:{itemId:target.id,planIds:[plan.id],unit:'袋',bookQuantity:1.5,
   sourceText:'Weighed use, keeping package count.',confirmed:true,keepPackageCount:true}});
 const markup=renderToStaticMarkup(React.createElement(FoodRow,{item:{...target,manualPackageCount:true},disabled:false}));
 assert.match(markup,/Manual package count/);
});
test('inventory defaults to available, search reaches archive and clearing restores the selected filter',()=>{
 const host=hooks.host(),state=fixture();
 state.items.push(food({id:'old',name:'Pudding mix',category:'baking',status:'archived',quantity:85}),
   food({id:'pending',name:'Pudding portions',category:'prepared',status:'pending',quantity:null}));
 host.cells[0]=state;host.cells[1]=false;
 const render=()=>{hooks.begin(host);return Interactive.default();};
 const hasRow=(tree,id)=>Boolean(find(tree,node=>node.type===Interactive.FoodRow&&node.props.item.id===id));
 const search=(tree,value)=>find(tree,node=>node.props?.['aria-label']==='Search all inventory and archives').props.onChange({target:{value}});
 let tree=render();
 assert.ok(hasRow(tree,'kensington'));assert.ok(!hasRow(tree,'pending'));assert.ok(!hasRow(tree,'old'));
 find(tree,node=>node.props?.role==='tab'&&text(node).startsWith('Pending portioning')).props.onClick();
 tree=render();assert.ok(hasRow(tree,'pending'));assert.ok(!hasRow(tree,'kensington'));
 search(tree,'Pudding');tree=render();
 const archive=find(tree,node=>node.props?.className==='inventory-results inventory-results-archive');
 assert.ok(archive&&hasRow(archive,'old'));assert.ok(!hasRow(archive,'pending'));
 assert.ok(text(archive).includes('Retained balance'));assert.ok(hasRow(tree,'pending'));
 search(tree,'');tree=render();assert.ok(!hasRow(tree,'old'));assert.ok(hasRow(tree,'pending'));assert.ok(!hasRow(tree,'kensington'));
});
test('capacity, history filters and page jumps keep every record accessible without changing stock',()=>{
 const host=hooks.host(),state=fixture(),template=food({status:'depleted',quantity:0});
 state.items.push(...Array.from({length:9996},(_,index)=>({...template,id:'old-'+index,name:'Old bread '+index})),
   {...template,id:'matcha',category:'baking',name:'Label reused',status:'archived',quantity:11},
   {...template,id:'oil',category:'supplement',name:'Oil capsule',status:'depleted'});
 const before=structuredClone(state);
 host.cells[0]=state;host.cells[1]=false;
 const render=()=>{hooks.begin(host);return Interactive.default();};
 const click=(tree,label)=>find(tree,node=>node.props?.role==='tab'&&text(node).startsWith(label)).props.onClick();
 const rows=tree=>{const ids=[];find(tree,node=>{if(node.type===Interactive.FoodRow)ids.push(node.props.item.id);return false;});return ids;};
 let tree=render();
 assert.match(text(tree),/Current inventory 2Inventory history 9,998Space left 0 \/ 10,000/);
 assert.deepEqual(rows(tree),['broccoli','kensington']);
 assert.equal(find(tree,node=>node.props?.className==='button primary add-button').props.disabled,true);
 click(tree,'Inventory history');tree=render();
 assert.equal(rows(tree).length,40);
 const page=find(tree,node=>node.props?.['aria-label']==='Go to page');
 page.props.onChange({target:{value:'249'}});
 tree=render();assert.equal(rows(tree).length,38);assert.ok(rows(tree).includes('oil'));
 click(tree,'Archived');tree=render();assert.deepEqual(rows(tree),['matcha']);
 click(tree,'Depleted');tree=render();
 find(tree,node=>node.props?.['aria-label']==='Search inventory history').props.onChange({target:{value:'capsule'}});
 tree=render();assert.deepEqual(rows(tree),['oil']);
 const previous=find(tree,node=>node.props?.['aria-label']==='Clear search');
 previous.props.onClick();tree=render();
 find(tree,node=>node.props?.className==='category-pill '&&text(node)==='Supplements').props.onClick();
 assert.deepEqual(rows(render()),['oil']);
 assert.deepEqual(state,before);
});

test('activity search and pages reach archived activity beyond the recent window in reverse order',()=>{
 const host=hooks.host(),state=fixture();
 const rows=Array.from({length:127},(_,index)=>({id:'evt-'+index,detail:'Entry '+index,at:AT}));
 state.eventHistory=rows.slice(0,27);state.events=rows.slice(27);
 const before=structuredClone(state);
 const render=()=>{hooks.begin(host);return Interactive.InventoryJournal({state,loading:false});};
 const shown=tree=>find(tree,node=>node.type===Interactive.EventList).props.events;
 let tree=render();assert.deepEqual(shown(tree),rows.slice(-40));
 find(tree,node=>node.props?.['aria-label']==='Go to page').props.onChange({target:{value:'3'}});
 tree=render();assert.deepEqual(shown(tree),rows.slice(0,7));
 find(tree,node=>node.props?.['aria-label']==='Search activity').props.onChange({target:{value:'Entry 0'}});
 tree=render();assert.deepEqual(shown(tree),[rows[0]]);
 assert.deepEqual(state,before);
});

test('retrying extra consumption after a lost response debits the original quantity once',async()=>{
 const originalFetch=globalThis.fetch,host=hooks.host(),calls=[];
 let state=fixture();
 const originalRevision=state.revision;
 host.cells[0]=state;host.cells[1]=false;
 const render=()=>{hooks.begin(host);return Interactive.default();};
 globalThis.fetch=async(_url,options)=>{
  const payload=JSON.parse(options.body);
  calls.push(payload);
  state=applyMutation(state,payload,LATER);
  if(calls.length===1)throw new Error('Response lost');
  return {ok:true,status:200,json:async()=>({state})};
 };
 try{
  const tree=render(),stateRef=host.cells.filter(cell=>cell&&typeof cell==='object'&&'current' in cell&&cell.current===null).at(-1);
  stateRef.current=state;
  find(tree,node=>node.type===Interactive.FoodRow&&node.props.item.id==='broccoli').props.onConsume();
  const submit=()=>find(render(),node=>node.type===Interactive.ConsumeModal).props.onSave(75,'Extra serving');
  await submit();
  stateRef.current=state;
  await submit();
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0],calls[1]);
  assert.equal(state.revision,originalRevision+1);
  assert.equal(state.items.find(item=>item.id==='broccoli').quantity,425);
  assert.equal(state.events.filter(event=>event.id===calls[0].operationId).length,1);
  assert.equal(find(render(),node=>node.type===Interactive.ConsumeModal),null);
 }finally{globalThis.fetch=originalFetch;}
});

test('quick planning editor saves only intent and priority and rejects a stale modal',async()=>{
 const originalFetch=globalThis.fetch,host=hooks.host(),calls=[];
 let state=fixture();
 const old=structuredClone(state);
 host.cells[0]=state;host.cells[1]=false;
 const render=()=>{hooks.begin(host);return Interactive.default();};
 globalThis.fetch=async(_url,options)=>{const payload=JSON.parse(options.body);calls.push(payload);state=applyMutation(state,payload,LATER);return{ok:true,status:200,json:async()=>({state})};};
 try{
  const tree=render(),stateRef=host.cells.filter(cell=>cell&&typeof cell==='object'&&'current' in cell&&cell.current===null).at(-1);
  stateRef.current=state;
  const row=tree=>find(tree,node=>node.type===Interactive.FoodRow&&node.props.item.id==='kensington');
  row(tree).props.onIntent();
  const modal=find(render(),node=>node.type===Interactive.IntentModal),formHost=hooks.host();
  const form=()=>{hooks.begin(formHost);return Interactive.IntentModal(modal.props);};
  const fields=find(form(),node=>node.type===Interactive.PlanningIntentFields);
  const select=find(Interactive.PlanningIntentFields(fields.props),node=>node.type==='select');
  select.props.onChange({target:{value:'reserve'}});
  find(form(),node=>node.type==='form').props.onSubmit({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].item,{id:'kensington',planningIntent:{kind:'reserve'},priority:false});
  for(const key of ['quantity','quantityBaselineToken','nutrition','notes','confirmedAt'])assert.deepEqual(state.items[0][key],old.items[0][key]);
  assert.equal(state.items[0].planningIntent.kind,'reserve');assert.deepEqual(state.plans,old.plans);
  row(render()).props.onIntent();
  const stale=find(render(),node=>node.type===Interactive.IntentModal);
  stateRef.current={...state,revision:state.revision+1};
  await stale.props.onSave({planningIntent:null,priority:false});
  assert.equal(calls.length,1);
 }finally{globalThis.fetch=originalFetch;}
});
function mount(props){const host=hooks.host();let tree;const render=patch=>{Object.assign(props,patch);hooks.begin(host);return tree=Interactive.CalibrateModal(props);};render();return{render,get tree(){return tree;},input(label,value){const input=find(tree,node=>node.type==='input'&&node.props['aria-label']===label);assert(input,label);input.props.onChange({target:{value}});render();},submit(){find(tree,node=>node.type==='form').props.onSubmit({preventDefault(){}});}};}
test('saving a typed 620g balance with a recorded 60g report never consumes 60g again or drops pending old evidence',async()=>{
 let state=fixture();const actualBefore=structuredClone(state.plans[0].meals),calls=[];
 const ui=mount({...modalProps(state),async onSave(quantity,note){const payload=foodBalanceCalibrationPayload(state,'kensington',quantity,note);calls.push(payload);state=applyMutation(state,{action:'reconcile_food_inventory',operationId:'calibration-ui-save',expectedRevision:state.revision,...payload},LATER);}});
 ui.input("Reconciled actual total balance",'620');ui.input("Balance reconciliation source",'用户核对：原680g减去已吃60g，现存620g');ui.submit();
 assert.equal(calls.length,1);assert.deepEqual(calls[0].planIds,['calibration-day']);assert.equal(calls[0].confirmed,true);
 assert.equal(state.items[0].quantity,620,'must not become 560 from a second debit');
 assert.deepEqual(state.plans[0].meals,actualBefore,'original amount, report source and IDs are retained');
 assert.equal(state.plans[0].inventoryAccounting,'pending_reconciliation');
 assert.deepEqual(state.plans[0].accountingIssues,[{code:'BASELINE_REQUIRES_REVIEW',itemId:'broccoli',message:'西兰花旧记录待单独核对'}]);
 assert.equal(state.inventoryReconciliationHistory.at(-1).sourceText,calls[0].sourceText);
});
test('stale or saving modal cannot submit; unknown prior quantities show exact preview errors and never write',()=>{
 const state=fixture();let saves=0;const ui=mount({...modalProps(state),onSave:async()=>{saves++;}});ui.input("Reconciled actual total balance",'620');
 ui.render({blocked:true});ui.submit();assert.equal(saves,0);
 ui.render({blocked:false,saving:true});ui.submit();assert.equal(saves,0);
 state.plans[0].meals[0].actualEntries[0].quantity=null;
 const preview=previewFoodBalanceReconciliation(state,'kensington',LATER),props={...modalProps(state),preview};
 const html=renderToStaticMarkup(React.createElement(CalibrateModal,props));
 assert.equal(preview.canReconcile,false);assert.match(html,/Existing actual quantities are unknown/);assert.match(html,/Reconciliation unavailable; inventory unchanged/);
 assert.throws(()=>foodBalanceCalibrationPayload(state,'kensington',620,'用户核对余量'),/Existing actual quantities are unknown/);
 const bad=mount({...props,onSave:async()=>{saves++;}});bad.input("Reconciled actual total balance",'620');bad.submit();assert.equal(saves,0);
});
test('zero current balance is allowed but blank, negative, nonfinite and missing sources cannot submit',()=>{
 const state=fixture();let saves=0;const ui=mount({...modalProps(state),onSave:async()=>{saves++;}});
 ui.submit();ui.input("Reconciled actual total balance",'-1');ui.submit();ui.input("Reconciled actual total balance",'Infinity');ui.submit();
 ui.input("Reconciled actual total balance",'0');ui.input("Balance reconciliation source",'');ui.submit();assert.equal(saves,0);
 ui.input("Balance reconciliation source",'已全部用完，包含此前已记录摄入');ui.submit();assert.equal(saves,1);
 assert.equal(foodBalanceCalibrationPayload(state,'kensington',0,'确认已用完').quantity,0);
 assert.throws(()=>foodBalanceCalibrationPayload(state,'kensington',-1,'确认余量'),/nonnegative/);
 assert.throws(()=>foodBalanceCalibrationPayload(state,'kensington',620,'x'.repeat(1001)),/1–1000/);
});
test('the Home save path uses reconciliation and refuses a stale open modal before dispatch',async()=>{
 const originalFetch=globalThis.fetch;let state=fixture();const host=hooks.host(),calls=[];
 host.cells[0]=state;host.cells[1]=false;
 const render=()=>{hooks.begin(host);return Interactive.default();};
 globalThis.fetch=async(_url,options)=>{const payload=JSON.parse(options.body);calls.push(payload);state=applyMutation(state,payload,LATER);return{ok:true,status:200,json:async()=>({state})};};
 try{
  let tree=render();const stateRef=host.cells.filter(cell=>cell&&typeof cell==='object'&&'current' in cell&&cell.current===null).at(-1);assert(stateRef);stateRef.current=state;
  let row=find(tree,node=>node.type===Interactive.FoodRow&&node.props.item.id==='kensington');assert(row);row.props.onCalibrate();tree=render();
  const modal=find(tree,node=>node.type===Interactive.CalibrateModal);assert(modal);await modal.props.onSave(620,'明确核对：现存620g，已包含旧摄入');render();
  assert.equal(calls.length,1);assert.equal(calls[0].action,'reconcile_food_inventory');assert.equal(calls[0].quantity,620);assert.deepEqual(calls[0].planIds,['calibration-day']);
  tree=render();row=find(tree,node=>node.type===Interactive.FoodRow&&node.props.item.id==='kensington');row.props.onCalibrate();tree=render();
  const stale=find(tree,node=>node.type===Interactive.CalibrateModal);state={...state,revision:state.revision+1};host.cells[0]=state;stateRef.current=state;render();
  await stale.props.onSave(600,'旧弹窗');assert.equal(calls.length,1,'stale calibration cannot dispatch after another record update');
 }finally{globalThis.fetch=originalFetch;}
});
