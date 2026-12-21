import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

// Render the actual inventory editors. Other page views are outside these
// tests, so their CSS/browser-only implementations are omitted from the load.
let source = await readFile(new URL('../app/page.tsx', import.meta.url), 'utf8');
source = source.replace('import HealthRecords, { LimitedTextarea } from "./health-records";', 'import React from "react"; const HealthRecords=()=>null; const LimitedTextarea=(props:any)=>React.createElement("textarea",props);');
source = source.replace('import DietRecords from "./diet-records";', 'const DietRecords=()=>null;');
source = source.replace(/import\s+["'][^"']+\.css["'];?/g, '');
source = source.replace('import AppleHealthPanel from "./apple-health-panel";', 'const AppleHealthPanel=()=>null;').replace('import ShortcutInstall from "./shortcut-install";', 'const ShortcutInstall=()=>null;');
source += '\nexport {FoodModal, RestockModal, FoodRow, PlanningIntentFields};';
let compiled = ts.transpileModule(source, { fileName:'inventory-editors.tsx', compilerOptions:{ jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022 } }).outputText;
compiled = compiled.replace(/(?<=^import[^;\n]*\s)from\s+(["'])([^"']+)\1/gm, (_match,_quote,specifier) => 'from '+JSON.stringify(specifier.startsWith('@/')?new URL('../'+specifier.slice(2),import.meta.url).href:import.meta.resolve(specifier)));
const { FoodModal, RestockModal, FoodRow, PlanningIntentFields } = await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const food = patch => ({ id:'yogurt',name:'原味酸奶',category:'protein',brand:'PC',quantity:0,unit:'g',status:'depleted',priority:false,location:'冷藏',nutrition:{basisAmount:100,basisUnit:'g',kcal:60,protein:10,carbs:5,fat:0,source:'label',sourceNote:'原标签',sourceText:'原包装全文'},gramsPerUnit:null,ingredients:"Milk",supplementFacts:'',notes:'旧记录',confirmedAt:'2026-10-20',updatedAt:'2026-10-20',...patch });
const props = item => ({ item,saving:false,blocked:false,error:'',onClose(){},async onSave(){},async onArchive(){},existingItems:[],onReuse(){} });
function input(html,label) { const element=html.match(new RegExp('<(?:input|select)(?=[^>]*aria-label="'+label+'")[^>]*>'));assert.ok(element,label+' should exist');return element[0]; }

test('editing a depleted label locks both stock amount and unit instead of offering implicit replenishment',()=>{
 const html=renderToStaticMarkup(React.createElement(FoodModal,props(food())));
 assert.match(input(html,"Edit current record balance"),/disabled=""/);
 assert.match(input(html,"Edit current record balance"),/value="0"/);
 assert.match(input(html,"Inventory unit"),/disabled=""/);
 assert.match(html,/Editing details does not reactivate it/);
 assert.match(html,/Restock existing/);
 assert.match(html,/原包装全文/);
});

test('the inventory row and food editor show the same purpose and clear it explicitly', () => {
  const item = food({ status:'available', quantity:100, planningIntent:{ kind:'reserve', note:'Birthday cake', until:'2099-01-03' } });
  const row = renderToStaticMarkup(React.createElement(FoodRow, { item }));
  const editor = renderToStaticMarkup(React.createElement(FoodModal, props(item)));
  for (const html of [row, editor]) {
    assert.match(html, /Birthday cake/);
    assert.match(html, /2099-01-03/);
    assert.match(html, /Save for a specific dish/);
  }
  assert.match(editor, /value="reserve" selected=""/);
  let patch;
  const fields = PlanningIntentFields({ item, update: value => { patch = value; } });
  function findSelector(node) {
    if (node?.type === 'select') return node;
    return React.Children.toArray(node?.props?.children).map(findSelector).find(Boolean);
  }
  const selector = findSelector(fields);
  selector.props.onChange({ target:{ value:'' } });
  assert.deepEqual(patch, { planningIntent:null, priority:false });
});
test('an archived record with old positive amount remains locked while aliases and nutrition stay editable',()=>{
 const html=renderToStaticMarkup(React.createElement(FoodModal,props(food({status:'archived',quantity:250,aliases:["0% Greek yogurt"]}))));
 assert.match(input(html,"Edit current record balance"),/disabled=""/);
 assert.match(input(html,"Edit current record balance"),/value="250"/);
 assert.match(input(html,"Inventory unit"),/disabled=""/);
 assert.match(html,/<textarea[^>]*aria-label="Matching aliases \(one per line, optional\)"[^>]*>0% Greek yogurt<\/textarea>/);
 assert.match(html,/Archived/);
});
test('active stock remains editable and depleted recipe batches direct the user to a new batch',()=>{
 const active=renderToStaticMarkup(React.createElement(FoodModal,props(food({status:'available',quantity:350}))));
 assert.doesNotMatch(input(active,"Edit current record balance"),/disabled=/);
 assert.doesNotMatch(input(active,"Inventory unit"),/disabled=/);
 const batch=renderToStaticMarkup(React.createElement(FoodModal,props(food({category:'prepared',unit:'袋',nutrition:{...food().nutrition,source:'recipe'}}))));
 assert.match(batch,/add a new batch for newly prepared food/);
});
test('restock never pre-fills old or package quantity and cannot save until a current amount or explicit unknown choice',()=>{
 const html=renderToStaticMarkup(React.createElement(RestockModal,props(food({quantity:500,status:'archived'}))));
 assert.match(input(html,"Current total balance after restocking"),/value=""/);
 assert.match(html,/<button[^>]*type="submit"[^>]*disabled=""[^>]*>/);
 assert.match(html,/Current total balance/);
 assert.match(html,/Restocked; exact balance not tracked/);
 assert.doesNotMatch(html,/<input[^>]*type="checkbox"[^>]*checked=/);
});
