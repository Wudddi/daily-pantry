import test from 'node:test';
import assert from 'node:assert/strict';
import { inventoryViewItems, inventorySearchSections, inventoryScopeCounts, groupInventoryItems, isInventoryArchived } from '../lib/inventory-organization.mjs';
import { applyMutation, validateItem } from '../lib/inventory.mjs';
import { matchExistingProducts } from '../lib/inventory-product-identity.mjs';
const food=(id,category='protein',patch={})=>({id,name:id,category,quantity:1,status:'available',priority:false,nutrition:{kcal:100,protein:10,carbs:5,fat:3},...patch});
test('global matches keep available, pending and retained labels separate across all scopes',()=>{
 const items=[
   food('bread','bread',{aliases:['chocolate chip']}),
   food('mix','baking',{ingredients:'Dark chocolate'}),
   food('supp','supplement',{supplementFacts:'Chocolate flavour'}),
   food('spice','spice',{notes:'For chocolate pudding'}),
   food('portions','prepared',{status:'pending',quantity:null,planningIntent:{kind:'reserve',note:'chocolate cake'}}),
   food('archive','dessert',{status:'archived',quantity:85,brand:'Chocolate'}),
   food('empty','dessert',{status:'available',quantity:0,name:'Chocolate'}),
 ];
 const before=structuredClone(items);
 assert.deepEqual(inventoryViewItems(items,{filter:'available'}).map(i=>i.id),['bread']);
 assert.deepEqual(inventoryViewItems(items,{filter:'pending'}).map(i=>i.id),['portions']);
 const sections=inventorySearchSections(items,'  ＣhoCoLate  ');
 assert.deepEqual(sections.map(s=>[s.key,s.items.map(i=>i.id)]),[
   ['available',['bread','mix','spice','supp']],['pending',['portions']],['archive',['archive','empty']]
 ]);
 assert.deepEqual(inventorySearchSections(items,'   '),[]);
 assert.deepEqual(inventorySearchSections(items,'no-matches'),[]);
 assert.deepEqual(items,before);
});
test('daily foods, supplements, condiments and reusable archive are disjoint and retain all records',()=>{
 const items=[food('beef'),food('pending','prepared',{status:'pending',quantity:null}),food('fishoil','supplement'),food('mustard','condiment'),food('finished','protein',{status:'depleted',quantity:0}),food('old','bread',{status:'archived'}),food('legacy-zero','vegetable',{quantity:0})];
 assert.deepEqual(inventoryScopeCounts(items),{food:2,baking:0,supplement:1,condiment:1,archive:3});
 const ids=['food','supplement','condiment','archive'].flatMap(scope=>inventoryViewItems(items,{scope}).map(item=>item.id));
 assert.equal(new Set(ids).size,items.length);assert.equal(ids.length,items.length);
 assert.deepEqual(inventoryViewItems(items).map(x=>x.id),['pending','beef']);
 assert.ok(isInventoryArchived(items.at(-1)));
});
test('category groups stay stable after label edits and manual priorities only order their group',()=>{
 const items=[food('bread','bread',{priority:true}),food('z-beef'),food('a-beef'),food('veg','vegetable'),food('batch','prepared')];
 const before=structuredClone(items);
 assert.deepEqual(inventoryViewItems(items).map(x=>x.id),['batch','a-beef','z-beef','veg','bread']);
 items[1].priority=true;
 assert.deepEqual(inventoryViewItems(items).map(x=>x.id),['batch','z-beef','a-beef','veg','bread']);
 items.forEach((item,index)=>{item.updatedAt=String(100-index);item.confirmedAt=String(index);});
 assert.deepEqual(inventoryViewItems(items).map(x=>x.id),['batch','z-beef','a-beef','veg','bread']);
 assert.deepEqual(groupInventoryItems(inventoryViewItems(before)).map(g=>[g.category,g.items.length]),[['prepared',1],['protein',2],['vegetable',1],['bread',1]]);
});
test('filters and alias search stay in scope, exclude unknown supplements from missing macros, and never mutate saved items',()=>{
 const items=[food('yogurt','protein',{aliases:["0% Greek yogurt"],nutrition:{kcal:50,protein:10,carbs:null,fat:0}}),food('caffeine','supplement',{status:'pending',quantity:null,nutrition:{kcal:null,protein:null,carbs:null,fat:null}}),food('butter','condiment'),food('old-yogurt','protein',{status:'archived',aliases:['旧标签']})];
 const original=structuredClone(items);
 assert.deepEqual(inventoryViewItems(items,{query:"0% Greek yogurt"}).map(x=>x.id),['yogurt']);
 assert.deepEqual(inventoryViewItems(items,{filter:'missing'}).map(x=>x.id),['yogurt']);
 assert.equal(inventoryViewItems(items,{scope:'supplement',filter:'missing'}).length,0);
 assert.deepEqual(inventoryViewItems(items,{scope:'supplement',filter:'pending'}).map(x=>x.id),['caffeine']);
 assert.equal(inventoryViewItems(items,{query:'旧标签'}).length,0);
 assert.deepEqual(inventoryViewItems(items,{scope:'archive',query:'旧标签'}).map(x=>x.id),['old-yogurt']);
 assert.deepEqual(items,original);
});

test('legacy pantry foods share groups and counts with manually classified products', () => {
  const cocoa = food('cocoa','condiment',{ name:'Cocoa powder' });
  const basil = food('basil','condiment',{ name:'Rubbed basil' });
  const kimchi = food('kimchi','pickled');
  const dried = food('dried','dried_goods');
  const flour = food('flour','baking',{ quantity:null });
  const empty = food('old cocoa','baking',{ quantity:0,status:'depleted' });
  const items = [cocoa,basil,kimchi,dried,flour,empty];
  assert.deepEqual(inventoryScopeCounts(items),{food:0,baking:2,condiment:3,supplement:0,archive:1});
  assert.deepEqual(inventoryViewItems(items,{scope:'baking'}).map(i=>i.id),['cocoa','flour']);
  assert.deepEqual(groupInventoryItems(inventoryViewItems(items,{scope:'condiment'})).map(g=>g.category),['pickled','spice','dried_goods']);
  assert.deepEqual(inventoryViewItems(items,{scope:'condiment',category:'spice'}).map(i=>i.id),['basil']);
  assert.deepEqual(inventoryViewItems(items,{scope:'archive',category:'baking'}),[empty]);
  assert.equal(cocoa.category,'condiment');
  assert.deepEqual(matchExistingProducts([cocoa],{...cocoa,id:'repurchase',category:'baking'}).map(i=>i.id),['cocoa']);
});

test('category edits preserve inventory baseline and honor explicit selection on later updates', () => {
  const at='2026-12-08T16:00:00.000Z';
  for (const category of ['baking','pickled','spice','dried_goods']) {
    assert.equal(validateItem(food(category,category,{unit:'g'}),at).category, category);
  }
  const cocoa=validateItem(food('cocoa','condiment',{name:'Cocoa powder',unit:'g',quantityBaselineToken:'count-original'}),at);
  let state={schemaVersion:1,items:[cocoa],revision:0,events:[],operationIds:[],preferences:[],plans:[],updatedAt:at};
  const edit=(operationId,fields)=>applyMutation(state,{action:'upsert',operationId,expectedRevision:state.revision,item:{id:cocoa.id,...fields}},at);
  assert.deepEqual(inventoryViewItems(state.items,{scope:'baking'}).map(i=>i.id),[cocoa.id]);
  state=edit('choose-condiment',{category:'condiment',categoryPinned:true});
  state=edit('change-priority',{priority:true});
  assert.equal(state.items[0].categoryPinned,true);
  assert.equal(inventoryViewItems(state.items,{scope:'baking'}).length,0);
  assert.deepEqual(inventoryViewItems(state.items,{scope:'condiment'}).map(i=>i.id),[cocoa.id]);
  assert.equal(state.items[0].quantityBaselineToken,cocoa.quantityBaselineToken);
  assert.deepEqual(state.items[0].nutrition,cocoa.nutrition);
  assert.equal(state.items[0].quantity,cocoa.quantity);
});
