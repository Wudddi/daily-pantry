"use client";
import { uiText, uiLocale, getUiLanguage } from '@/lib/ui-language.mjs';
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { unitLabel, storageLabel } from '@/lib/english-display.mjs';
import { HeartPulse, Apple, ArrowDownToLine, ArrowRight, Beef, BookOpen, Carrot, Check, CheckCircle2, ChevronDown, ChevronRight, Clock3, CookingPot, Croissant, Database, Dumbbell, Flame, History, IceCreamBowl, Leaf, Loader2, Minus, Nut, Package, Pencil, Pill, Plus, RefreshCw, Scale, Search, SlidersHorizontal, Soup, Star, Upload, Utensils, Wheat, X } from "lucide-react";
import HealthRecords, { LimitedTextarea } from "./health-records";
import DietRecords from "./diet-records";
import AppleHealthPanel from "./apple-health-panel";
import ShortcutInstall from "./shortcut-install";
import type { DietHistoryRecord } from "@/lib/diet-history-types";
import type { DietPlan } from "@/lib/diet-types";
import type { Category, PreferenceHistoryEntry } from "@/lib/inventory-types";
import { projectCurrentDietPlan } from "@/lib/diet-current-plan.mjs";
import { foodDisplayAmount, inventoryDisplayAmount } from "@/lib/food-display-amount.mjs";
import { effectivePantryCategory } from "@/lib/baking-ingredients.mjs";
import { canonicalLocalDate } from "@/lib/calendar-date.mjs";
import { inventoryCapacity, isHistoricalItem } from "@/lib/inventory-capacity.mjs";
import { activePlanningIntent, hasPlanningPriority, PLANNING_INTENT_KINDS, PLANNING_INTENT_LABELS, type PlanningIntent } from "@/lib/planning-intent.mjs";
import { FOOD_CATEGORY_ORDER, SAVORY_CATEGORY_ORDER, categoryScope, groupInventoryItems, inventoryItemInScope, inventoryScopeCounts, inventorySearchSections, inventoryViewItems, type InventoryScope } from "@/lib/inventory-organization.mjs";
import { isReusableProduct, matchExistingProducts } from "@/lib/inventory-product-identity.mjs";
import { pendingFoodReviews, previewFoodBalanceReconciliation, type FoodBalanceReconciliationPreview, type FoodReview } from "@/lib/food-balance-reconciliation.mjs";
import "./stock-review.css";
import "./inventory-organization.css";
import "./inventory-history.css";

type Unit = "g" | "ml" | "袋" | "个" | "片" | "份" | "包" | "罐" | "条" | "粒" | "滴";
type FoodItem = { id:string; name:string; aliases?:string[]; category:Category; categoryPinned?:boolean; manualPackageCount?:true; planningIntent?:PlanningIntent|null; brand:string; quantity:number|null; unit:Unit; status:"available"|"depleted"|"archived"|"pending"; priority:boolean; location:"冷冻"|"冷藏"|"常温"|""; nutrition:{basisAmount:number; basisUnit:Unit; kcal:number|null; protein:number|null; carbs:number|null; fat:number|null; source:"label"|"recipe"|"estimate"|"unknown"; sourceNote:string; sourceText:string; nutrientSources?:Partial<Record<"kcal"|"protein"|"carbs"|"fat","label"|"recipe"|"estimate"|"unknown">>}; gramsPerUnit:number|null; ingredients:string; supplementFacts:string; notes:string; confirmedAt:string; updatedAt:string };
type InventoryEvent = {id:string; at:string; kind?:string; action?:string; itemName?:string; itemId?:string; detail:string};
type Plan = {id:string;title:string;date:string;format?:"meals_v1";supplementOnly?:boolean;status:"draft"|"reserved"|"closed_with_actuals"|"cancelled";items:{itemId:string;name:string;quantity:number;unit:string;unknownQuantity?:boolean}[];meals?:{plannedItems:{name?:string;itemId:string|null;quantity:number;unit:Unit;nutritionSnapshot?:{name:string;unit?:string;gramsPerUnit?:number|null;nutrition?:{basisUnit?:string}}|null}[]}[];createdAt:string;updatedAt:string;notes?:string};
type InventoryState = {inventoryReconciliationHistory?:import('@/lib/food-balance-reconciliation.mjs').InventoryReconciliationHistoryEntry[];planningMemory?:import('@/lib/inventory-types').PlanningMemory; schemaVersion:1; revision:number; updatedAt:string; items:FoodItem[]; events:InventoryEvent[]; eventHistory?:InventoryEvent[]; preferences:string[]; preferenceHistory?:PreferenceHistoryEntry[]; plans?:Plan[];dietHistory?:DietHistoryRecord[]};
type ApiResponse = {state:InventoryState;error?:string;code?:string};
type Filter = "all"|"available"|"priority"|"missing"|"pending"|"archived"|"depleted";
type PageState = { key: string; index: number };

function useRecordPage(total:number, key:string) {
 const [selected, setPage]=useState<PageState>({key, index:0});
 const pageSize=40;
 const count=Math.ceil(total/pageSize);
 const index=selected.key===key?Math.max(0,Math.min(count-1,selected.index)):0;
 const start=index*pageSize, end=Math.min(total,start+pageSize);
 function controls(label:string, bottom=false) {
  if(count<=1) return null;
  function change(next:number, source:HTMLButtonElement|HTMLSelectElement) {
    if(bottom){
      const target=source.closest("[data-record-pages]")?.querySelector<HTMLElement>(".record-pages");
      target?.focus({preventScroll:true});
      target?.scrollIntoView({block:"start"});
    }
    setPage({key,index:next});
  }
  return <nav className="record-pages" aria-label={label} tabIndex={-1}>
    <span aria-live="polite">{num(start+1)}–{num(end)} / {num(total)}</span>
    <div>
      <button type="button" disabled={!index} onClick={event=>change(index-1,event.currentTarget)}>{uiText("Previous page")}</button>
      <label><select aria-label={uiText("Go to page")} value={index} onChange={event=>change(Number(event.target.value),event.currentTarget)}>
        {Array.from({length:count},(_,i)=><option value={i} key={i}>{i+1} / {count}</option>)}
      </select><ChevronDown size={15} aria-hidden="true"/></label>
      <button type="button" disabled={index+1>=count} onClick={event=>change(index+1,event.currentTarget)}>{uiText("Next page")}</button>
    </div>
  </nav>;
 }
 return {start,end,controls};
}
const categories:{id:Category;name:string;icon:typeof Package;color:string}[] = [
  {id:"prepared",name:uiText("Prepared portions"),icon:CookingPot,color:"green"}, {id:"vegetable",name:uiText("Fresh vegetables"),icon:Carrot,color:"orange"}, {id:"fruit",name:uiText("Fruit and berries"),icon:Apple,color:"rose"}, {id:"nuts",name:uiText("Nuts and seeds"),icon:Nut,color:"sand"}, {id:"bread",name:uiText("Bread"),icon:Croissant,color:"sand"}, {id:"dessert",name:uiText("Desserts"),icon:IceCreamBowl,color:"pink"}, {id:"baking",name:uiText("Baking ingredients"),icon:Scale,color:"sand"}, {id:"pickled",name:uiText("Pickled sides"),icon:Carrot,color:"green"}, {id:"spice",name:uiText("Herbs and spices"),icon:Leaf,color:"green"}, {id:"dried_goods",name:uiText("Dried ingredients"),icon:Package,color:"sand"}, {id:"condiment",name:uiText("Sauces and seasonings"),icon:Soup,color:"purple"}, {id:"protein",name:uiText("Meat, eggs and dairy"),icon:Beef,color:"rose"}, {id:"staple",name:uiText("Staples"),icon:Wheat,color:"sand"}, {id:"other",name:uiText("Other"),icon:Package,color:"gray"}, {id:"supplement",name:uiText("Supplements"),icon:Pill,color:"purple"},
];
const units:Unit[]=["g","ml","袋","个","片","份","包","罐","条","粒","滴"];
const scopes:{id:InventoryScope;label:string;icon:typeof Package}[]=[{id:"food",label:uiText("Daily food"),icon:Utensils},{id:"baking",label:uiText("Baking ingredients"),icon:Scale},{id:"condiment",label:uiText("Savory pantry"),icon:Soup},{id:"supplement",label:uiText("Supplements"),icon:Pill},{id:"archive",label:uiText("Inventory history"),icon:History}];
const dailyCategories=FOOD_CATEGORY_ORDER.map(id=>categories.find(cat=>cat.id===id)!);
const savoryCategories=SAVORY_CATEGORY_ORDER.map(id=>categories.find(cat=>cat.id===id)!);

const sourceLabels={label:uiText("Nutrition label"),recipe:uiText("Recipe calculation"),estimate:uiText("Estimated"),unknown:uiText("Not yet provided")};
const num=(value:number|null)=>value===null?"—":new Intl.NumberFormat(uiLocale(),{maximumFractionDigits:1}).format(value);
const missingNutrition=(item:FoodItem)=>item.category!=="supplement"&&[item.nutrition.kcal,item.nutrition.protein,item.nutrition.carbs,item.nutrition.fat].some(value=>value===null);
function time(date:string, full=false){ if(!date) return uiText("Not updated yet");if(/^\d{4}-\d\d-\d\d$/.test(date))return full?date:date.slice(5).replace("-","/"); const value=new Date(date); if(Number.isNaN(value.getTime())) return uiText("Time unknown"); return new Intl.DateTimeFormat(uiLocale(),{month:"2-digit",day:"2-digit",...(full?{year:"numeric"}:{}),hour:"2-digit",minute:"2-digit",hour12:false,timeZone:"America/Toronto"}).format(value); }
function ratioFor(item:FoodItem){if(item.quantity===null)return null;if(item.unit===item.nutrition.basisUnit)return item.quantity/item.nutrition.basisAmount;if(item.nutrition.basisUnit==="g"&&item.unit!=="g"&&item.unit!=="ml"&&item.gramsPerUnit!==null)return item.quantity*item.gramsPerUnit/item.nutrition.basisAmount;if(item.unit==="g"&&item.nutrition.basisUnit!=="g"&&item.nutrition.basisUnit!=="ml"&&item.gramsPerUnit!==null)return item.quantity/item.gramsPerUnit/item.nutrition.basisAmount;return null;}
function blankItem():FoodItem{const now=new Date().toISOString();return{id:crypto.randomUUID(),name:"",category:"prepared",brand:"",quantity:null,unit:"袋",status:"available",priority:false,location:"",nutrition:{basisAmount:1,basisUnit:"袋",kcal:null,protein:null,carbs:null,fat:null,source:"unknown",sourceNote:"",sourceText:""},gramsPerUnit:null,ingredients:"",supplementFacts:"",notes:"",confirmedAt:now,updatedAt:now};}

export default function Home(){
 const [state,setState]=useState<InventoryState|null>(null),[loading,setLoading]=useState(true),[saving,setSaving]=useState(false),[error,setError]=useState(""),[auth,setAuth]=useState(false),[notice,setNotice]=useState(""),[conflict,setConflict]=useState(false);
 const [view,setView]=useState<"inventory"|"history"|"weight"|"training"|"diet"|"apple-health">("inventory"),[filter,setFilter]=useState<Filter>("available"),[category,setCategory]=useState<Category|"all">("all"),[query,setQuery]=useState("");
 const [scope,setScope]=useState<InventoryScope>("food"),[restock,setRestock]=useState<FoodItem|null>(null),[restockRevision,setRestockRevision]=useState<number|null>(null);
 const [editRevision,setEditRevision]=useState<number|null>(null);
 const [intentEdit,setIntentEdit]=useState<{item:FoodItem;revision:number}|null>(null);
 const [calibrate,setCalibrate]=useState<{item:FoodItem;revision:number;preview:FoodBalanceReconciliationPreview}|null>(null);
 const [edit,setEdit]=useState<FoodItem|null>(null),[consume,setConsume]=useState<{item:FoodItem;operationId:string;expectedRevision:number}|null>(null),[prefsOpen,setPrefsOpen]=useState(false),[prefs,setPrefs]=useState(""),[prefsDirty,setPrefsDirty]=useState(false);
 const [restore,setRestore]=useState<{items:FoodItem[];preferences:string[]}|null>(null),[cancelPlan,setCancelPlan]=useState<Plan|null>(null);const importRef=useRef<HTMLInputElement>(null);
 const stateRef=useRef<InventoryState|null>(null),savingRef=useRef(false),conflictRef=useRef(false),checkBlockedRef=useRef(false),checkChain=useRef<Promise<unknown>>(Promise.resolve()),ownCheckRevisions=useRef(new Set<number>());
 async function load(){setLoading(true);setError("");try{const response=await fetch("/api/inventory",{cache:"no-store"});const data=await response.json() as ApiResponse;if(response.status===401)setAuth(true);if(!response.ok)throw new Error(data.error||uiText("Unable to read inventory. Try again."));setAuth(false);if(data.state.revision>=(stateRef.current?.revision??0)){stateRef.current=data.state;setState(data.state);}conflictRef.current=false;checkBlockedRef.current=false;setConflict(false);if(!prefsDirty)setPrefs(data.state.preferences.join("\n"));}catch(cause){setError(cause instanceof Error?uiText(cause.message):uiText("Inventory could not be loaded. Try again."));}finally{setLoading(false);}}
 useEffect(()=>{
   const goToHealth=()=>{
     if(window.location.hash!=="#apple-health") return;
     setView("apple-health");
     window.history.replaceState(window.history.state,"",window.location.pathname+window.location.search);
   };
   goToHealth();
   window.addEventListener("hashchange",goToHealth);
   return ()=>window.removeEventListener("hashchange",goToHealth);
 },[]);
 useEffect(()=>{void load();},[]);// eslint-disable-line react-hooks/exhaustive-deps
 useEffect(()=>{if(!notice)return;const timer=setTimeout(()=>setNotice(""),4500);return()=>clearTimeout(timer);},[notice]);
 async function performMutation(action:string,payload:Record<string,unknown>,success:string){const current=stateRef.current;if(!current||savingRef.current||conflictRef.current)return {ok:false,revision:current?.revision??0};savingRef.current=true;setSaving(true);setError("");try{const response=await fetch("/api/inventory",{method:"POST",headers:{"Content-Type":"application/json",...(action==="restore"?{"X-Pantry-Restore":"1"}:{})},body:JSON.stringify({operationId:payload.operationId??crypto.randomUUID(),expectedRevision:current.revision,action,...payload})});const data=await response.json() as ApiResponse;if(response.status===401)setAuth(true);if(response.status===409){conflictRef.current=true;setConflict(true);throw new Error(data.error||uiText("Inventory changed on another page. Refresh, review and save your changes again."));}if(!response.ok)throw new Error(data.error||uiText("Saving failed. Try again."));if(data.state.revision>=(stateRef.current?.revision??0)){stateRef.current=data.state;setState(data.state);}if(action==='set_daily_supplement_check'&&data.state.revision===current.revision+1)ownCheckRevisions.current.add(data.state.revision);if(success)setNotice(success);return {ok:true,revision:data.state.revision};}catch(cause){setError(cause instanceof Error?uiText(cause.message):uiText("Saving failed. Refresh to check whether it was saved."));return {ok:false,revision:stateRef.current?.revision??0};}finally{savingRef.current=false;setSaving(false);}}
 async function mutate(action:string,payload:Record<string,unknown>,success:string){return (await performMutation(action,payload,success)).ok;}
 function dispatchSupplementCheck(payload:{date:string;doseId:string;checked:boolean;expectedRevision:number},message:string){const task=checkChain.current.then(async()=>{const current=stateRef.current;if(!current||checkBlockedRef.current)return {ok:false,revision:current?.revision??0};let ownAdvance=payload.expectedRevision<=current.revision;for(let rev=payload.expectedRevision+1;ownAdvance&&rev<=current.revision;rev++)ownAdvance=ownCheckRevisions.current.has(rev);if(!ownAdvance){checkBlockedRef.current=true;setError(uiText("Supplement records changed elsewhere. Refresh and review before checking again."));return {ok:false,revision:current.revision};}const result=await performMutation('set_daily_supplement_check',{...payload,expectedRevision:current.revision},'');if(!result.ok)checkBlockedRef.current=true;return result;});checkChain.current=task.catch(()=>undefined);return task;}
 const allItems=useMemo(()=>state?.items??[],[state]);
 const {capacity,scopeCounts,categoryCounts,currentItems,historyItems}=useMemo(()=>{
   const capacity=inventoryCapacity(allItems);
   const currentItems:FoodItem[]=[],historyItems:FoodItem[]=[];
   const categoryCounts=new Map<string,number>();
   for(const item of allItems){
     if(isHistoricalItem(item)){historyItems.push(item);continue;}
     currentItems.push(item);
     if(item.status!=="available")continue;
     const id=effectivePantryCategory(item);
     categoryCounts.set(id,(categoryCounts.get(id)??0)+1);
   }
   return {capacity,scopeCounts:inventoryScopeCounts(allItems),categoryCounts,currentItems,historyItems};
 },[allItems]);
 const inventoryDate = canonicalLocalDate();
 const historical=scope==="archive";
 const scopedItems=useMemo(()=>(historical?historyItems:currentItems).filter(item=>
   inventoryItemInScope(item,scope)&&(category==="all"||effectivePantryCategory(item)===category)),
   [scope,category,historical,currentItems,historyItems]);
 const available=scopedItems.filter(item=>item.status==="available"),priority=available.filter(item=>hasPlanningPriority(item,inventoryDate)),missing=available.filter(missingNutrition);
 const archivedCount=historical?scopedItems.filter(item=>item.status==="archived").length:0;
 const searching = query.trim().length > 0;
 const globalSearch=searching&&!historical;
 const results=useMemo(()=>globalSearch?inventorySearchSections(allItems,query,inventoryDate):[],[globalSearch,allItems,query,inventoryDate]);
 const visible=useMemo(()=>{
   if(globalSearch)return [];
   if(historical){
     const rows=scopedItems.filter(item=>filter==="all"||(item.status==="archived"?"archived":"depleted")===filter);
     return inventoryViewItems(rows,{scope:"archive",query,date:inventoryDate});
   }
   return inventoryViewItems(scopedItems,{scope,filter:filter==="archived"||filter==="depleted"?"all":filter,date:inventoryDate});
 },[globalSearch,historical,scopedItems,scope,filter,query,inventoryDate]);
 const totalResults=globalSearch?results.reduce((sum,section)=>sum+section.items.length,0):visible.length;
 const page=useRecordPage(totalResults,JSON.stringify([scope,filter,category,query]));
 const resultPage=results.map((section,index)=>{
   const offset=results.slice(0,index).reduce((sum,row)=>sum+row.items.length,0);
   return {...section,total:section.items.length,items:section.items.slice(Math.max(0,page.start-offset),Math.max(0,page.end-offset))};
 }).filter(section=>section.items.length>0);
 const searchLabel=historical?uiText("Search inventory history"):uiText("Search all inventory and archives");
 const resultNames = { available:uiText("Available"), pending:uiText("Pending portioning / review"), archive:uiText("Depleted and archived") };

 const shownCategories=scope==="archive"?categories:scope==="condiment"?savoryCategories:dailyCategories;
 const categoryName=(id:string)=>categories.find(cat=>cat.id===id)?.name??uiText("Other");
 const scopeTitle={food:uiText("My food inventory"),baking:uiText("Baking ingredients"),supplement:uiText("My supplements"),condiment:uiText("Savory pantry"),archive:uiText("Inventory history")}[scope];
 const disabled=saving||!state||conflict;
 const menuPlans=useMemo(()=>(state?.plans??[]).map(plan=>plan.format==='meals_v1'?projectCurrentDietPlan(plan as unknown as DietPlan,allItems):plan).filter(plan=>!plan.supplementOnly),[state,allItems]);
 const planFoodSummary=(plan:Plan)=>plan.format==='meals_v1'?(plan.meals??[]).flatMap(meal=>meal.plannedItems).map(line=>`${line.name||line.nutritionSnapshot?.name||line.itemId||uiText("Food")} ${foodDisplayAmount(line).text}`).join(" · "):plan.items.map(item=>`${item.name} ${item.unknownQuantity?uiText("(balance unknown; usage recorded only)"):`${num(item.quantity)} ${unitLabel(item.unit, item.quantity ?? 1)}`}`).join(" · ");
 function exportBackup(){if(!state)return;const url=URL.createObjectURL(new Blob([JSON.stringify({exportedAt:new Date().toISOString(),state},null,2)],{type:"application/json"}));const link=document.createElement("a");link.href=url;link.download=`${uiText("daily-pantry-")}${new Date().toISOString().slice(0,10)}.json`;link.click();URL.revokeObjectURL(url);setNotice(uiText("Inventory backup exported"));}
 async function importBackup(file:File|undefined){if(!file)return;try{if(file.size>64*1024*1024)throw new Error(uiText("Choose a JSON backup up to 64 MB."));const data=JSON.parse(await file.text()),backup=data.state||data;if(!Array.isArray(backup.items)||!Array.isArray(backup.preferences)||!backup.preferences.every((value:unknown)=>typeof value==="string"))throw new Error(uiText("Invalid backup. Food items and preferences are required."));if(new Blob([JSON.stringify({items:backup.items,preferences:backup.preferences})]).size>12*1024*1024-512)throw new Error(uiText("Inventory and preferences exceed the 12 MB restore limit. Your existing records are unchanged."));setRestore({items:backup.items,preferences:backup.preferences});}catch(cause){setError(cause instanceof Error?uiText(cause.message):uiText("Unable to read the backup file."));}if(importRef.current)importRef.current.value="";}

 function openScope(next:InventoryScope){setView("inventory");setScope(next);setFilter(next==="archive"?"all":"available");setCategory("all");setQuery("");}
 function openCategory(next:Category){const section=categoryScope(next);openScope(section);if(section==="food"||section==="condiment")setCategory(next);}
 function addItem(){const item=blankItem();if(scope==="supplement"){item.category="supplement";item.unit="粒";item.nutrition.basisUnit="粒";}else if(scope==="condiment"||scope==="baking"||scope==="food"&&category!=="all"){item.category=category==="all"?(scope==="baking"?"baking":"condiment"):category;item.unit="g";item.nutrition.basisUnit="g";item.nutrition.basisAmount=100;}openEdit(item);}
 function openIntent(item: FoodItem) {
   const current=stateRef.current, latest=current?.items.find(existing=>existing.id===item.id);
   if (!current || !latest) { setError(uiText("Inventory version changed. Close the dialog, refresh and review.")); return; }
   setIntentEdit({item:structuredClone(latest),revision:current.revision});
 }
 function openEdit(item:FoodItem){const current=stateRef.current;setEditRevision(current?.revision??null);setEdit(structuredClone(current?.items.find(existing=>existing.id===item.id)??item));}
 function openRestock(item:FoodItem){const current=stateRef.current,latest=current?.items.find(existing=>existing.id===item.id);if(!latest){setError(uiText("This inventory item changed. Refresh before selecting it for restocking."));return;}setRestockRevision(current?.revision??null);setEdit(null);setRestock(structuredClone(latest));}
 function openCalibrate(item:FoodItem){const current=stateRef.current,latest=current?.items.find(existing=>existing.id===item.id);if(!current||!latest){setError(uiText("This inventory item changed. Refresh before reviewing its balance."));return;}try{setCalibrate({item:structuredClone(latest),revision:current.revision,preview:previewFoodBalanceReconciliation(current,latest.id)});}catch(cause){setError(cause instanceof Error?uiText(cause.message):uiText("Unable to reconcile recorded intake. Refresh and try again."));}}
 function renderInventoryRows(items:FoodItem[], status:"available"|"pending"|"archive") {
   const supplements = items.every(item=>item.category==="supplement");
   return <>
     <div className="table-head"><span>{supplements?uiText("Supplement / format"):uiText("Food / batch")}</span><span>{status==="archive"?uiText("Retained balance"):status==="pending"?uiText("Pending review"):uiText("Available balance")}</span><span>{supplements?uiText("Supplement format and ingredients"):uiText("Nutrition")}<small>{supplements?uiText("Package format · dose"):uiText("Calories · protein · carbs · fat")}</small></span><span>{uiText("Actions")}</span></div>
     <div className="inventory-group-list">{groupInventoryItems(items).map(group=><section className="inventory-category-group" key={group.category} aria-label={categoryName(group.category)+uiText(" inventory")}><div className="inventory-group-heading"><h2>{categoryName(group.category)}</h2><span>{group.items.length}{totalResults>page.end-page.start?uiText(" on this page"):uiText(" items")}</span></div>{group.items.map(item=><FoodRow key={item.id} item={item} disabled={disabled} onEdit={()=>openEdit(structuredClone(item))} onConsume={()=>setConsume({item,operationId:crypto.randomUUID(),expectedRevision:stateRef.current!.revision})} onCalibrate={item.category!=="supplement"?()=>openCalibrate(item):undefined} onIntent={item.category!=="supplement"?()=>openIntent(item):undefined} onRestock={isReusableProduct(item)?()=>openRestock(item):undefined} onPriority={()=>void mutate("upsert",{item:{id:item.id,priority:!item.priority}},item.priority?uiText("Priority cleared"):uiText("Marked to use first"))} onDeplete={()=>void mutate("set_quantity",{id:item.id,quantity:0},uiText("Marked depleted; labels and history retained"))}/>)}</section>)}</div>
   </>;
 }
 const healthView=view==="weight"||view==="training";
 return <div className="app-shell">
  <aside className="sidebar"><a className="brand" href="/" aria-label={uiText("Daily Pantry home")}><span className="brand-mark"><Leaf size={24} strokeWidth={1.8}/></span><span>{uiText("Daily Pantry")}<span className="brand-en">{uiText("PANTRY NOTES")}</span></span></a><div className="workspace-label">{uiText("My food space ")}<span>{uiText("Personal")}</span></div>
   <nav className="main-nav" aria-label={uiText("Main navigation")}><button className={`nav-item ${view==="inventory"?"active":""}`} onClick={()=>openScope("food")}><Package size={19}/>{uiText("Food inventory")}<span className="nav-count">{capacity.current}</span></button><button className={`nav-item ${view==="diet"?"active":""}`} onClick={()=>setView("diet")}><Utensils size={19}/>{uiText("Daily meals")}</button><button className={`nav-item ${view==="apple-health"?"active":""}`} onClick={()=>setView("apple-health")}><HeartPulse size={19}/>{uiText("Apple Health")}</button><button className={`nav-item ${view==="weight"?"active":""}`} onClick={()=>setView("weight")}><Scale size={19}/>{uiText("Weight progress")}</button><button className={`nav-item ${view==="training"?"active":""}`} onClick={()=>setView("training")}><Dumbbell size={19}/>{uiText("Training records")}</button><button className={`nav-item ${view==="history"?"active":""}`} onClick={()=>setView("history")}><History size={19}/>{uiText("Activity history")}</button><button className="nav-item" onClick={()=>{setView("inventory");setPrefsOpen(true);setTimeout(()=>document.getElementById("preferences")?.scrollIntoView({behavior:"smooth",block:"center"}),50);}}><BookOpen size={19}/>{uiText("Meal preferences")}</button></nav><div className="sidebar-divider"/><p className="nav-section-label">{uiText("Inventory categories")}</p>
   <nav className="category-nav" aria-label={uiText("Inventory categories")}>{categories.map(cat=>{const Icon=cat.icon,count=categoryCounts.get(cat.id);return <button key={cat.id} className={`category-nav-item ${view==="inventory"&&!historical&&(category===cat.id||(scope==="supplement"&&cat.id==="supplement")||(scope==="baking"&&cat.id==="baking"))?"selected":""}`} onClick={()=>openCategory(cat.id)}><Icon size={17}/><span>{cat.name}</span><span className="category-count">{count||"—"}</span></button>;})}</nav>
   <div className="sidebar-bottom"><div className="connection-card"><Database size={19}/><div><strong>{uiText("A shared inventory memory")}</strong><p>{uiText("Connect the pantry plugin so AI can read")}<br/>{uiText("your latest records here.")}</p></div></div><button className="backup-btn" onClick={exportBackup} disabled={!state}><ArrowDownToLine size={16}/>{uiText("Export inventory backup")}<ArrowRight size={15}/></button><button className="backup-btn import-button" onClick={()=>importRef.current?.click()} disabled={disabled}><Upload size={15}/>{uiText("Restore from backup")}</button><div className="sidebar-footer"><span className="tiny-avatar">{uiText("Me")}</span><div>{uiText("My pantry")}<span>{uiText("Less tracking for every meal")}</span></div><Leaf size={15}/></div></div>
  </aside><input ref={importRef} type="file" accept="application/json,.json" hidden onChange={event=>void importBackup(event.target.files?.[0])}/>
  <div className="main-shell"><header className="topbar"><div className="breadcrumb">{uiText("My food space")}<ChevronRight size={14}/><span>{{inventory:uiText("Food inventory"),history:uiText("Activity history"),weight:uiText("Weight progress"),training:uiText("Training records"),"apple-health":uiText("Apple Health"),diet:uiText("Daily meals")}[view]}</span></div><div className="topbar-right"><span className={`sync-label ${error?"sync-error":""}`}><span className="status-dot"/>{loading?uiText("Loading inventory"):error?uiText("Review required"):state?uiText("Inventory synced"):uiText("Waiting for connection")}</span><button className="icon-button" aria-label={uiText("Refresh inventory")} title={uiText("Refresh inventory")} onClick={()=>void load()} disabled={loading||saving}><RefreshCw size={16} className={loading?"spin":""}/></button><span className="tiny-avatar">{uiText("Me")}</span></div></header>
   <main className={"main-content"+(healthView||view==="apple-health"?" health-main-content":"")+(view==="inventory"?" inventory-workspace":"")}>{view==="apple-health"?<AppleHealthPanel shortcutAction={<ShortcutInstall/>}/>:healthView?<HealthRecords view={view==="weight"?"weight":"training"}/>:view==="diet"?<DietRecords state={state} getLatest={() => stateRef.current} loading={loading} saving={saving} error={uiText(error)} refresh={load} mutate={mutate} dispatchCheck={dispatchSupplementCheck}/>:<><div className="page-heading"><div><div className="eyebrow"><span/>{uiText("DAILY PANTRY")}</div><h1>{view==="inventory"?scopeTitle:uiText("Inventory activity")}<span className="heading-dot">.</span></h1>{view==="inventory"&&state?
     <div className="record-capacity" aria-label={uiText("Inventory capacity")} role="group">
       <span>{uiText("Current inventory")} <b>{num(capacity.current)}</b></span>
       <span>{uiText("Inventory history")} <b>{num(capacity.history)}</b></span>
       <span className={capacity.remaining===0?"capacity-full":""}>{uiText("Space left")} <b>{num(capacity.remaining)}</b> / {num(capacity.limit)}</span>
     </div>
     :<p>{view==="inventory"?uiText("What you have, what remains and its nutrition, all in one place."):uiText("Every addition, use and correction leaves a record.")}</p>}</div>{view==="inventory"&&!historical&&<button className="button primary add-button" onClick={addItem} disabled={disabled||capacity.remaining===0}><Plus size={18}/>{scope==="supplement"?uiText("Add supplement"):scope==="baking"?uiText("Add baking ingredient"):scope==="condiment"?uiText("Add pantry ingredient"):uiText("Add food")}</button>}</div>
    {error&&<div className="error-banner" role="alert"><span>{uiText(error)}</span>{auth?<a href="/signin-with-chatgpt?return_to=%2F" target="_top">{uiText("Sign in to view inventory")}<ArrowRight size={14}/></a>:<button onClick={()=>void load()} disabled={loading||saving}>{uiText("Refresh inventory")}<RefreshCw size={14}/></button>}</div>}
    {view==="history"?<InventoryJournal state={state} loading={loading}/>:<>
     <div className="inventory-scope-tabs" role="tablist" aria-label={uiText("Inventory sections")}>{scopes.map(tab=><button key={tab.id} role="tab" aria-selected={scope===tab.id} className={scope===tab.id?"selected":""} onClick={()=>openScope(tab.id)}><tab.icon size={18}/><span>{tab.label}</span><small>{scopeCounts[tab.id]}</small></button>)}</div>
     {state&&capacity.remaining===0&&<p className="inventory-retention-note" role="status">{uiText("Inventory is full. You can still edit existing records and restock matching products. Archiving keeps the record and uses the same space.")}</p>}
     {historical&&<p className="inventory-retention-note">{uiText("Depleted and archived foods keep their labels and history. Reuse a matching product to restock. Record newly prepared food as a separate batch.")}</p>}
     {state&&!historical&&<FoodReviewCenter state={state} saving={saving} blocked={conflict} error={uiText(error)} onEdit={openEdit} onCalibrate={openCalibrate} onReview={async(revision,payload)=>{
      if(stateRef.current?.revision!==revision){setError(uiText("Inventory or intake changed. Close and reopen the balance reconciliation."));return false;}
      return mutate("acknowledge_food_history",payload,uiText("Review saved. Stock and intake are unchanged."));
     }}/>}
     <section className="inventory-panel panel" data-record-pages>
      <div className="inventory-toolbar">
       <div className="search-field">
        <Search size={17}/>
        <input aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={event=>setQuery(event.target.value)}/>
        {query&&<button aria-label={uiText("Clear search")} onClick={()=>setQuery("")}><X size={16}/></button>}
       </div>
       {globalSearch?<span className="inventory-search-total" role="status">{uiText("All sections")} · {num(totalResults)}{uiText(" items")}</span>:
        <div className="inventory-tabs" role="tablist" aria-label={uiText("Inventory status")}>{(historical?[
         {key:"all" as const,label:uiText("All"),count:scopedItems.length},
         {key:"depleted" as const,label:uiText("Depleted"),count:scopedItems.length-archivedCount},
         {key:"archived" as const,label:uiText("Archived"),count:archivedCount}
       ]:[{key:"available" as const,label:resultNames.available,count:available.length},...(scope==="supplement"?[]:[{key:"priority" as const,label:uiText("Use first"),count:priority.length},{key:"missing" as const,label:uiText("Nutrition incomplete"),count:missing.length}]),{key:"pending" as const,label:uiText("Pending portioning / review"),count:scopedItems.filter(item=>item.status==="pending").length}]).map(tab=><button key={tab.key} role="tab" aria-selected={filter===tab.key} className={"inventory-tab "+(filter===tab.key?"selected":"")} onClick={()=>setFilter(tab.key)}>{tab.label}<span>{tab.count}</span></button>)}</div>}
      </div>
      {!globalSearch&&(scope==="food"||scope==="archive"||scope==="condiment")&&<div className="category-pills"><button className={"category-pill "+(category==="all"?"selected":"")} onClick={()=>setCategory("all")}>{uiText("All categories")}</button>{shownCategories.map(cat=><button key={cat.id} className={"category-pill "+(category===cat.id?"selected":"")} onClick={()=>setCategory(cat.id)}>{cat.name}</button>)}</div>}

      {historical&&searching&&<div className="history-matches" role="status">{num(totalResults)}{uiText(" matching records")}</div>}
      {page.controls(uiText("Inventory pages"))}
      {loading&&!state?<div className="empty-state"><Loader2 size={28} className="spin"/><h3>{uiText("Loading your inventory")}</h3><p>{uiText("Every record uses the latest saved data.")}</p></div>
       : globalSearch && resultPage.length ? resultPage.map(section=><section className={"inventory-results inventory-results-"+section.key} key={section.key} aria-label={resultNames[section.key]}>
         <h2>{resultNames[section.key]} <small>{num(section.total)}</small></h2>
         {renderInventoryRows(section.items,section.key)}
       </section>) :
       visible.length ? renderInventoryRows(visible.slice(page.start,page.end),scope==="archive"?"archive":filter==="pending"?"pending":"available")
       :<div className="empty-state"><div className="empty-art"><span/><CookingPot size={43} strokeWidth={1.25}/><Leaf className="empty-leaf" size={20}/></div><h3>{searching?uiText("No matching inventory records"):(category!=="all"||historical&&filter!=="all")?uiText("No matching records in this section"):filter==="priority"?uiText("No priority foods yet"):filter==="missing"?uiText("No missing nutrition information"):filter==="pending"?uiText("No items pending portioning or review"):scope==="archive"?uiText("No depleted or archived records yet"):uiText("Start with the food you have")}</h3><p>{searching?uiText("Try a product name, brand or ingredient."):scope==="archive"?uiText("Labels remain after food runs out, ready to reuse when the same product is restocked."):filter==="available"?uiText("Search existing records first and reuse matching product labels when restocking."):uiText("Inventory updates with every record you save.")}</p>{filter==="available"&&!searching&&category==="all"&&scope!=="archive"?<button className="button primary" onClick={addItem} disabled={disabled||capacity.remaining===0}><Plus size={17}/>{scope==="supplement"?uiText("Add supplement"):scope==="condiment"?uiText("Add seasoning"):uiText("Add food")}</button>:<button className="button secondary" onClick={()=>{if(searching)setQuery("");else openScope(scope);}}>{searching?uiText("Clear search"):uiText("View this section")}<ArrowRight size={15}/></button>}<span className="empty-note">{uiText("Look in Inventory history for depleted products and archived labels.")}</span></div>}
      {page.controls(uiText("Inventory pages"),true)}
      <div className="inventory-footer"><span>{state?`${uiText("Last updated ")}${time(state.updatedAt)}`:uiText("Waiting for first sync")}</span></div>
     </section>
     {!historical&&<><section className="plans-panel panel"><div className="recent-heading"><h2><Utensils size={18}/>{uiText("Menu records")}</h2><span className="soft-tag">{menuPlans.filter(plan=>['draft','reserved'].includes(plan.status)).length}{uiText(" current menus")}</span></div><p className="plans-caption">{uiText("View and edit immediately after saving. Consumption is recorded separately; historical menus and intake reports are retained.")}</p>{menuPlans.length?<div className="plans-list">{[...menuPlans].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,5).map(plan=><div className={`plan-row ${plan.status==="cancelled"?"cancelled":""}`} key={plan.id}><div className="plan-date">{time(plan.date)}<small>{plan.status==="closed_with_actuals"?uiText("Finished"):plan.status==="cancelled"?uiText("Cancelled"):plan.format==='meals_v1'?uiText("Current menu · saved"):plan.status==='reserved'?uiText("Legacy reserved menu"):uiText("Draft · inventory unchanged")}</small></div><div className="plan-details"><strong>{plan.title}</strong><p>{planFoodSummary(plan)}</p>{plan.notes&&<small>{plan.notes}</small>}</div>{['draft','reserved'].includes(plan.status)&&<button className="button secondary small" onClick={()=>setCancelPlan(plan)} disabled={disabled}>{plan.format==='meals_v1'?uiText("Cancel remaining plan"):uiText("Cancel and return reservation")}</button>}</div>)}</div>:<div className="plans-empty">{uiText("Saved menus appear here. View meals and intake records under Daily meals.")}</div>}</section>
     <div className="bottom-grid"><section className="preferences-panel panel" id="preferences"><button className="preferences-heading" onClick={()=>setPrefsOpen(!prefsOpen)} aria-expanded={prefsOpen}><BookOpen size={20}/><span><strong>{uiText("Meal preferences")}</strong><small>{uiText("Keep long-term preferences beside your inventory")}</small></span><span className="soft-tag">{state?.preferences.length||0}{uiText(" records")}</span><ChevronDown size={18} className={prefsOpen?"rotate":""}/></button>{prefsOpen?<div className="preferences-body"><label htmlFor="preferences-text">{uiText("One lasting preference per line")}</label>{state?.preferenceHistory?.length?<p className="footer-hint">{uiText("Last saved: ")}{time(state.preferenceHistory[state.preferenceHistory.length-1].at,true)}{uiText(" · Previous versions remain in the backup")}</p>:null}<textarea id="preferences-text" rows={5} placeholder={uiText("For example: Prioritize prepared main dishes for weekday lunches\nMention one-day changes when planning that date")} value={prefs} onChange={event=>{setPrefs(event.target.value);setPrefsDirty(true);}}/><div className="preferences-save"><span>{uiText("Chat saves explicit long-term preferences. One-day menu changes do not become lasting preferences.")}</span><button className="button primary small" disabled={disabled||!prefsDirty} onClick={async()=>{if(await mutate("preferences",{preferences:prefs.split("\n").map(line=>line.trim()).filter(Boolean)},uiText("Meal preferences saved")))setPrefsDirty(false);}}><Check size={15}/>{uiText("Save preferences")}</button></div></div>:<div className="preferences-preview">{state?.preferences.length?<><p>{state.preferences[0]}</p>{state.preferences.length>1&&<small>{uiText("Plus ")}{state.preferences.length-1}{uiText(" more preferences")}</small>}</>:<p>{uiText("Record familiar combinations, tastes and prep habits to reduce repetition.")}</p>}</div>}</section><section className="recent-panel panel"><div className="recent-heading"><h2><Clock3 size={18}/>{uiText("Latest activity")}</h2><button onClick={()=>setView("history")}>{uiText("View all")}<ArrowRight size={14}/></button></div>{state?.events.length?state.events.slice(-2).reverse().map(event=><div className="recent-event" key={event.id}><span className="event-dot"/><div><strong>{eventTitle(event,state.items)}</strong><p>{eventDescription(event)}</p></div><time>{time(event.at)}</time></div>):<div className="recent-empty"><Clock3 size={22}/><p>{uiText("Your first inventory record will appear here")}</p></div>}</section></div>
     </>}
     <div className="page-footnote"><Leaf size={14}/><span>{uiText("Keep food organized. Save your energy for living.")}</span><div className="mobile-backup"><button onClick={exportBackup} disabled={!state}><ArrowDownToLine size={13}/>{uiText("Export")}</button><button onClick={()=>importRef.current?.click()} disabled={disabled}><Upload size={13}/>{uiText("Restore")}</button></div><span className="revision">{state?`${uiText("Inventory revision ")}${state.revision}`:""}</span></div>
    </>}
   </> }</main>
  </div>
  {notice&&<div className="toast" role="status"><CheckCircle2 size={18}/>{notice}<button aria-label={uiText("Dismiss notice")} onClick={()=>setNotice("")}><X size={15}/></button></div>}
  {edit&&<FoodModal item={edit} saving={saving} blocked={conflict||editRevision!==stateRef.current?.revision} error={editRevision!==stateRef.current?.revision?uiText("Inventory changed elsewhere. Close and reopen the latest food before saving; your current draft is retained."):error} onClose={()=>setEdit(null)} existingItems={state?.items??[]} onReuse={openRestock} onSave={async item=>{if(editRevision!==stateRef.current?.revision){setError(uiText("Inventory changed. Reopen the latest food to avoid overwriting changes just saved by Chat."));return;}if(await mutate("upsert",{item},uiText("Food record saved")))setEdit(null);}} onArchive={stateRef.current?.items.some(item=>item.id===edit.id)?async()=>{if(editRevision!==stateRef.current?.revision){setError(uiText("Inventory changed. Reopen the latest food before continuing."));return;}if(await mutate("archive",{id:edit.id},uiText("Archived; labels and history retained")))setEdit(null);}:undefined}/>}
  {intentEdit&&<IntentModal item={intentEdit.item} saving={saving} blocked={conflict||intentEdit.revision!==state?.revision}
    error={uiText(error)} onClose={()=>setIntentEdit(null)}
    onSave={async ({planningIntent,priority})=>{
      if(intentEdit.revision!==stateRef.current?.revision){setError(uiText("Inventory version changed. Close the dialog, refresh and review."));return;}
      if(await mutate("upsert",{item:{id:intentEdit.item.id,planningIntent:planningIntent??null,priority}},uiText("Meal planning preference saved")))setIntentEdit(null);
    }}/>}
  {restock&&<RestockModal item={restock} saving={saving} blocked={conflict||restockRevision!==state?.revision} error={restockRevision!==state?.revision?uiText("Inventory changed elsewhere. Close and reopen the latest record before restocking."):error} onClose={()=>setRestock(null)} onSave={async quantity=>{if(restockRevision!==stateRef.current?.revision){setError(uiText("Inventory changed. Reopen the latest record before restocking."));return;}if(await mutate("restock",{itemId:restock.id,quantity},uiText("Restocked balance saved; original nutrition label retained")))setRestock(null);}}/>}
  {calibrate&&<CalibrateModal item={calibrate.item} preview={calibrate.preview} saving={saving} blocked={conflict||calibrate.revision!==state?.revision} error={uiText(error)} onClose={()=>setCalibrate(null)} onSave={async(quantity,sourceText)=>{const current=stateRef.current;if(!current||calibrate.revision!==current.revision){setError(uiText("Inventory or intake changed. Close and reopen the balance reconciliation."));return;}try{const payload=foodBalanceCalibrationPayload(current,calibrate.item.id,quantity,sourceText);if(await mutate("reconcile_food_inventory",payload,uiText("Balance reconciled; intake and sources retained without duplicate deduction")))setCalibrate(null);}catch(cause){setError(cause instanceof Error?uiText(cause.message):uiText("Unable to reconcile recorded intake. Refresh and try again."));}}}/>}
  {consume&&<ConsumeModal item={consume.item} saving={saving} blocked={conflict} error={uiText(error)} onClose={()=>setConsume(null)} onSave={async(quantity,note)=>{if(await mutate("consume",{id:consume.item.id,quantity,note,outsidePlan:true,operationId:consume.operationId,expectedRevision:consume.expectedRevision},uiText("Extra consumption recorded; inventory updated")))setConsume(null);}}/>}
  {restore&&<Modal title={uiText("Restore inventory from backup")} subtitle={uiText("Review the backup before restoring.")} onClose={()=>setRestore(null)} saving={saving}><div className="modal-body restore-body"><p>{uiText("The backup contains ")}<strong>{restore.items.length}</strong>{uiText(" foods and ")}<strong>{restore.preferences.length}</strong>{uiText(" meal preferences.")}</p><p>{uiText("A restore can replace current balances and preferences. It cannot drop existing items, overwrite history or replace recorded meal deductions. Export a backup first.")}</p>{error&&<p className="form-error">{uiText(error)}</p>}</div><div className="modal-footer"><button className="text-button" onClick={exportBackup}>{uiText("Export current backup first")}</button><div className="modal-footer-right"><button className="button secondary" onClick={()=>setRestore(null)} disabled={saving}>{uiText("Cancel")}</button><button className="button primary" disabled={disabled} onClick={async()=>{if(await mutate("restore",restore,uiText("Inventory restored from backup"))){setPrefs(restore.preferences.join("\n"));setPrefsDirty(false);setRestore(null);}}}>{saving?<Loader2 size={15} className="spin"/>:<Check size={15}/>}{uiText("Restore backup")}</button></div></div></Modal>}
  {cancelPlan&&<Modal title={cancelPlan.format==='meals_v1'?uiText("Cancel remaining menu"):uiText("Cancel legacy reserved menu")} subtitle={uiText("Only cancels the remaining plan. Reported intake is retained.")} onClose={()=>setCancelPlan(null)} saving={saving}><div className="modal-body restore-body"><p><strong>{cancelPlan.title}</strong>{" · "}{cancelPlan.date}</p><p>{cancelPlan.format==='meals_v1'?uiText("Intake reports and consumption are retained. New menus do not reserve stock; legacy reservations follow their existing ledger."):uiText("Legacy reserved amounts are returned according to their original ledger. Review amounts already consumed first.")}</p><p>{planFoodSummary(cancelPlan)}</p>{error&&<p className="form-error">{uiText(error)}</p>}</div><div className="modal-footer"><span className="footer-hint">{uiText("Reported completed intake will not be treated as uneaten.")}</span><div className="modal-footer-right"><button className="button secondary" onClick={()=>setCancelPlan(null)} disabled={saving}>{uiText("Keep menu")}</button><button className="button primary" disabled={disabled} onClick={async()=>{if(await mutate(cancelPlan.format==='meals_v1'?'cancel_remaining_meals':'cancel_plan',{planId:cancelPlan.id,confirmed:true},uiText("Remaining menu cancelled; reported intake retained")))setCancelPlan(null);}}>{saving?<Loader2 size={15} className="spin"/>:<Check size={15}/>}{uiText("Cancel remaining plan")}</button></div></div></Modal>}
 </div>;
}

function PlanningIntentFields({ item, update }: { item: FoodItem; update: (patch: Partial<FoodItem>) => void }) {
  // The classic priority shortcut and its saved values remain editable here.
  const intent: PlanningIntent | null = item.planningIntent ?? (item.priority ? { kind: "use_first" } : null);
  const save = (planningIntent: PlanningIntent | null) => update({
    planningIntent,
    priority: planningIntent ? item.priority : false,
  });
  return <div className="full meal-intent-fields">
    <label className="field">
      {uiText("How should Chat plan this food?")}
      <span className="meal-intent-control">
        <select value={intent?.kind ?? ""} onChange={event => {
          const kind = event.target.value as PlanningIntent["kind"] | "";
          save(kind ? { kind } : null);
        }}>
          <option value="">{uiText("No special preference")}</option>
          {PLANNING_INTENT_KINDS.map(kind => <option key={kind} value={kind}>{uiText(PLANNING_INTENT_LABELS[kind])}</option>)}
        </select>
        <ChevronDown size={16} aria-hidden="true" />
      </span>
    </label>
    {intent && <>
      <label className="field">
        {uiText("Apply through (optional)")}
        <input type="date" value={intent.until ?? ""} onChange={event => save({ ...intent, until: event.target.value || undefined })} />
      </label>
      <label className="field full">
        {uiText("Dish or reason (optional)")}
        <input maxLength={240} placeholder={uiText("For example, save this for cheesecake")} value={intent.note ?? ""}
          onChange={event => save({ ...intent, note: event.target.value })} />
      </label>
      {intent.until && intent.until < canonicalLocalDate() && <p className="full">{uiText("This preference has expired.")}</p>}
    </>}
  </div>;
}

function IntentModal({item,saving,blocked,error,onClose,onSave}:{
  item:FoodItem; saving:boolean; blocked:boolean; error:string; onClose:()=>void;
  onSave:(patch:Pick<FoodItem,"planningIntent"|"priority">)=>Promise<void>;
}) {
  const [draft,setDraft] = useState(item);
  return <Modal title={uiText("Meal planning")} subtitle={item.name} saving={saving} onClose={onClose}>
    <form onSubmit={event=>{
      event.preventDefault();
      if(!blocked&&!saving)void onSave({planningIntent:draft.planningIntent,priority:draft.priority});
    }}>
      <div className="modal-body">
        <PlanningIntentFields item={draft} update={patch=>setDraft(current=>({...current,...patch}))}/>
        {(error||blocked)&&<p className="form-error" role="alert">{blocked?uiText("Inventory version changed. Close the dialog, refresh and review."):error}</p>}
      </div>
      <div className="modal-footer">
        <button type="button" className="button secondary" onClick={onClose} disabled={saving}>{uiText("Cancel")}</button>
        <button type="submit" className="button primary" disabled={blocked||saving}>{uiText("Save preference")}</button>
      </div>
    </form>
  </Modal>;
}

function FoodRow({item,disabled,onEdit,onConsume,onPriority,onDeplete,onRestock,onCalibrate,onIntent}:{item:FoodItem;disabled:boolean;onEdit:()=>void;onConsume:()=>void;onPriority:()=>void;onDeplete:()=>void;onRestock?:()=>void;onCalibrate?:()=>void;onIntent?:()=>void}){
 const cat=categories.find(category=>category.id===effectivePantryCategory(item))||categories.find(category=>category.id==="other")!,Icon=cat.icon,n=item.nutrition,unavailable=isHistoricalItem(item);
 const stockDisplay=inventoryDisplayAmount(item);
 const intent = activePlanningIntent(item);
 const labelRows = [
   ...(item.category==="supplement"?[]:[
     [uiText("Ingredients / excipients / allergens"),item.ingredients],
     [uiText("Original label and data sources"),n.sourceText],
     [uiText("Source notes"),n.sourceNote],
   ]),
   [uiText("Notes"),item.notes],
 ].filter(([,content])=>content);
 const discreteUnit=item.unit!=="g"&&item.unit!=="ml";
 const recordedWeight=discreteUnit&&item.gramsPerUnit!==null?`${new Intl.NumberFormat(uiLocale(),{maximumFractionDigits:6}).format(item.gramsPerUnit)}${uiText("g · recorded value")}`:null;
 const weightPending=discreteUnit&&item.category==="prepared"&&item.gramsPerUnit===null;
 const nutritionWeight=n.basisAmount===1&&n.basisUnit===item.unit?(recordedWeight??(weightPending?uiText("Weight unmeasured"):null)):null;
 return <article className={`food-row ${unavailable?"is-depleted":""}`}>
  <div className="food-identity"><span className={`food-icon ${cat.color}`}><Icon size={24} strokeWidth={1.6}/></span><div><button className="food-name" onClick={onEdit}>{item.name}</button><div className="food-meta"><span>{item.brand||cat.name}</span>{item.location&&<><i/>{storageLabel(item.location)}</>}{!unavailable&&!intent&&item.priority&&<span className="priority-badge"><Flame size={10}/>{uiText("Use first")}</span>}</div>
   {!unavailable&&intent && <button className="meal-intent-chip" type="button" onClick={onIntent??onEdit} disabled={disabled}>
     <strong>{uiText(PLANNING_INTENT_LABELS[intent.kind])}</strong>
     {intent.note && <span>{intent.note}</span>}
     {intent.until && <span>{uiText("Through ")}{intent.until}</span>}
   </button>}
   {labelRows.length>0&&<details className="inventory-note-details">
     <summary>{labelRows.length===1&&item.notes?uiText("Notes"):uiText("Label and notes")}</summary>
     <dl>{labelRows.map(([title,content])=><div key={title}><dt>{title}</dt><dd>{content}</dd></div>)}</dl>
   </details>}</div></div>
  <div className="quantity-cell"><strong>{item.quantity===null?uiText("Balance unknown"):<>{num(stockDisplay.quantity)}<small>{unitLabel(stockDisplay.unit,stockDisplay.quantity ?? 1)}</small></>}</strong>{item.manualPackageCount===true&&<span className="manual-package-count">{uiText("Manual package count")}</span>}{recordedWeight?<span title={`${uiText("Recorded weight per ")}${unitLabel(item.unit, item.quantity ?? 1)}${uiText(", not a new measurement.")}`}>{uiText("Per ")}{unitLabel(item.unit)}{recordedWeight}</span>:weightPending?<span>{uiText("Weight per ")}{unitLabel(item.unit)}{uiText(" unmeasured")}</span>:null}<span>{item.status==="archived"?uiText("Archived; label retained"):unavailable?uiText("Depleted; label retained"):item.status==="pending"?uiText("Pending portioning / review"):`${uiText("Confirmed ")}${time(item.confirmedAt).split(" ")[0]}`}</span></div>
  {item.category==="supplement"?<div className="nutrition-cell supplement-cell"><div className="supplement-heading"><Pill size={14}/><strong>{item.brand||uiText("Brand not provided")}</strong></div><span className="supplement-basis">{uiText("Recorded basis: per ")}{n.basisAmount} {unitLabel(n.basisUnit,n.basisAmount)}</span><p className="supplement-preview">{item.supplementFacts||item.ingredients||uiText("Package format, ingredients and dose not provided")}</p>{n.kcal!==null&&<span className="supplement-energy">{uiText("Recorded energy: ")}{num(n.kcal)} kcal / {n.basisAmount} {unitLabel(n.basisUnit,n.basisAmount)}<span className={`source-label ${(n.nutrientSources?.kcal??n.source)==="estimate"?"estimated":""}`}>{sourceLabels[n.nutrientSources?.kcal??n.source]}</span></span>}<details className="supplement-details"><summary>{uiText("View full format and ingredients")}<ChevronDown size={14}/></summary><dl><dt>{uiText("Brand / range")}</dt><dd>{item.brand||uiText("Not yet provided")}</dd><dt>{uiText("Format, ingredients and dose")}</dt><dd>{item.supplementFacts||uiText("Not yet provided")}</dd><dt>{uiText("Ingredients / excipients / allergens")}</dt><dd>{item.ingredients||uiText("Not yet provided")}</dd>{n.sourceText&&<><dt>{uiText("Original label and data sources")}</dt><dd>{n.sourceText}</dd></>}{n.sourceNote&&<><dt>{uiText("Source notes")}</dt><dd>{n.sourceNote}</dd></>}</dl></details></div>:<div className="nutrition-cell"><span className="nutrition-basis">{uiText("Per ")}{n.basisAmount} {unitLabel(n.basisUnit,n.basisAmount)}{nutritionWeight&&` (${nutritionWeight})`}<span className={`source-label ${n.source==="estimate"?"estimated":""}`}>{sourceLabels[n.source]}</span></span><div className="macro-values"><strong>{num(n.kcal)}<small>kcal</small></strong><span><b>P</b>{num(n.protein)}<small>g</small></span><span><b>C</b>{num(n.carbs)}<small>g</small></span><span><b>F</b>{num(n.fat)}<small>g</small></span></div>{missingNutrition(item)&&<span className="incomplete-note">{uiText("Some nutrition needs estimation; other foods remain available for planning")}</span>}{discreteUnit&&n.basisUnit==="g"&&item.gramsPerUnit===null&&<span className="portion-pending-note">{uiText("Weight per ")}{unitLabel(item.unit)}{uiText(" unrecorded; estimate a portion or weigh before planning")}</span>}</div>}
  <div className="food-actions">
   {onRestock?<button className="restock-button" title={uiText("Restock / update balance")} onClick={onRestock} disabled={disabled}>{uiText("Restock")}</button>:
    unavailable&&<button className="restock-button" onClick={onEdit} disabled={disabled}>{uiText("View record")}</button>}
   {onCalibrate&&item.category!=="supplement"&&<button className="inventory-shortcut" title={uiText("Reconcile balance")} aria-label={uiText("Reconcile balance")} onClick={item.manualPackageCount?onEdit:onCalibrate} disabled={disabled}>{uiText("Balance")}</button>}
   {onIntent&&item.category!=="supplement"&&!unavailable&&<button className="inventory-shortcut" title={uiText("How should Chat plan this food?")} onClick={onIntent} disabled={disabled}>{uiText("Planning")}</button>}
   <details className="action-menu">
    <summary aria-label={item.name+uiText(" more actions")}><ChevronDown size={16}/></summary>
    <div className="action-dropdown">
     {!unavailable&&!item.manualPackageCount&&<button title={uiText("Extra consumption outside the menu")} onClick={onConsume} disabled={disabled||item.status!=="available"}><Minus size={14}/>{uiText("Use extra")}</button>}
     <button onClick={onEdit}><Pencil size={14}/>{uiText("Edit record")}</button>
     {!intent&&<button onClick={onPriority} disabled={disabled||unavailable}><Star size={14}/>{item.priority?uiText("Clear priority"):uiText("Mark to use first")}</button>}
     {!unavailable&&<button onClick={onDeplete} disabled={disabled}><CheckCircle2 size={14}/>{uiText("Set available balance to 0")}</button>}
    </div>
   </details>
  </div>
 </article>;
}
function InventoryJournal({state,loading}:{state:InventoryState|null;loading:boolean}){
 const [search,setSearch]=useState("");
 const journal=useMemo(()=>[...(state?.eventHistory??[]),...(state?.events??[])],[state]);
 const normalized=search.trim().normalize("NFKC").toLowerCase();
 const matches=useMemo(()=>{
   if(!normalized)return journal;
   const names=new Map(state?.items.map(item=>[item.id,item.name]));
   return journal.filter(event=>[event.itemName,event.itemId&&names.get(event.itemId),eventDescription(event),
     event.action==="preferences"?uiText("Meal preferences"):""].join(" ").normalize("NFKC").toLowerCase().includes(normalized));
 },[state,journal,normalized]);
 const page=useRecordPage(matches.length,normalized);
 // EventList renders each slice newest first. Keep the stored order intact.
 const shown=matches.slice(matches.length-page.end,matches.length-page.start);
 return <section className="history-panel panel inventory-journal" data-record-pages>
   <div className="panel-title">
     <div><h2>{uiText("All changes")}</h2><p>{uiText("Times shown in Toronto time")}</p></div>
     <span className="soft-tag" role="status">{num(matches.length)}{normalized?" / "+num(journal.length):""}{uiText(" records")}</span>
   </div>
   <div className="search-field">
     <Search size={17} aria-hidden="true"/>
     <input aria-label={uiText("Search activity")} placeholder={uiText("Search activity")} value={search} onChange={event=>setSearch(event.target.value)}/>
     {search&&<button aria-label={uiText("Clear search")} onClick={()=>setSearch("")}><X size={16}/></button>}
   </div>
   {page.controls(uiText("Activity pages"))}
   {normalized&&!matches.length?<p className="history-matches">{uiText("No matching activity")}</p>:
     <EventList items={state?.items??[]} events={shown} loading={loading}/>}
   {page.controls(uiText("Activity pages"),true)}
 </section>;
}
function eventTitle(event:InventoryEvent,items:FoodItem[]){
 return event.itemName||(event.action==="acknowledge_food_history"&&items.find(item=>item.id===event.itemId)?.name)||(event.action==="preferences"?uiText("Meal preferences"):uiText("Inventory update"));
}
function eventDescription(event:InventoryEvent){
 if(event.action==="confirm_checklist_intake")return uiText("Intake confirmed from the checklist");
 if(event.action==="acknowledge_food_history")return uiText("Review saved. Stock and intake are unchanged.");
 return event.action==="review_plan_feedback"||event.action==="set_meal_choice"?uiText(event.detail):event.detail;
}
function EventList({events,items,loading}:{events:InventoryEvent[];items:FoodItem[];loading:boolean}){if(loading&&!events.length)return <div className="history-empty"><Loader2 className="spin"/><p>{uiText("Loading activity history")}</p></div>;if(!events.length)return <div className="history-empty"><History size={34} strokeWidth={1.4}/><h3>{uiText("Inventory changes will appear here")}</h3><p>{uiText("Add food or record consumption to create the first entry.")}</p></div>;return <div>{events.slice().reverse().map(event=><div className="event-row" key={event.id}><span className="event-symbol"><Clock3 size={17}/></span><div><strong>{eventTitle(event,items)}</strong><p>{eventDescription(event)}</p></div><time>{time(event.at,true)}</time></div>)}</div>;}
function Modal({children,title,subtitle,onClose,saving}:{children:ReactNode;title:string;subtitle:string;onClose:()=>void;saving:boolean}){const box=useRef<HTMLDivElement>(null),closeRef=useRef(onClose);closeRef.current=onClose;useEffect(()=>{const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;document.body.style.overflow="hidden";box.current?.focus();function keydown(event:KeyboardEvent){if(event.key==="Escape"&&!saving)closeRef.current();if(event.key==="Tab"){const focusables=box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled])');if(!focusables?.length)return;const first=focusables[0],last=focusables[focusables.length-1];if(event.shiftKey&&(document.activeElement===first||document.activeElement===box.current)){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}}}document.addEventListener("keydown",keydown);return()=>{document.body.style.overflow=overflow;document.removeEventListener("keydown",keydown);previous?.focus();};},[saving]);return <div className="modal-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!saving)onClose();}}><div className="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabIndex={-1} ref={box}><div className="modal-header"><div><span className="eyebrow">{uiText("PANTRY NOTES")}</span><h2 id="modal-title">{title}</h2><p>{subtitle}</p></div><button className="icon-button" aria-label={uiText("Close dialog")} onClick={onClose} disabled={saving}><X size={20}/></button></div>{children}</div></div>;}


function foodBalanceCalibrationPayload(state:InventoryState,itemId:string,quantity:number,sourceText:string){
 const preview=previewFoodBalanceReconciliation(state,itemId),source=sourceText.trim();
 if(!preview.canReconcile)throw new Error(preview.errors.map(issue=>issue.message).join("; ")||uiText("Existing intake could not be reconciled accurately. Balance was not changed."));
 if(!Number.isFinite(quantity)||quantity<0)throw new Error(uiText("Enter a nonnegative actual total balance."));
 if(!source||source.length>1000)throw new Error(uiText("Enter a reconciliation note of 1–1000 characters."));
 return {itemId,quantity,planIds:preview.planIds,confirmed:true,sourceText:source};
}
function reviewAmount(quantity:number|null,unit:string|null){
 return quantity===null||unit===null?uiText("Unknown"):`${quantity} ${unitLabel(unit,quantity)}`;
}
function reviewReason(review:FoodReview){
 const codes=review.days.flatMap(day=>day.codes);
 if(codes.includes("UNIT_CONFLICT"))return uiText("Different units. No conversion applied.");
 if(codes.includes("BALANCE_COVERAGE_REQUIRES_REVIEW")||codes.includes("BASELINE_REQUIRES_REVIEW"))return uiText("A count or restock may already include this meal.");
 if(codes.includes("INSUFFICIENT_STOCK"))return uiText("Recorded use exceeded the earlier stock.");
 return uiText("Earlier intake and posted usage differ.");
}
function pendingItemHelp(item:FoodItem) {
 if (item.quantity===null) return uiText("Amount unconfirmed. Check what remains and update its status.");
 if (item.category==="prepared") return uiText("Confirm the portions and current condition before making this batch available.");
 return uiText("Check the item and set its status to available only when confirmed.");
}

function FoodReviewCenter({state,saving,blocked,error,onReview,onCalibrate,onEdit}:{state:InventoryState;saving:boolean;blocked:boolean;error:string;onReview:(revision:number,payload:Record<string,unknown>)=>Promise<boolean>;onCalibrate:(item:FoodItem)=>void;onEdit:(item:FoodItem)=>void}){
 const today=canonicalLocalDate();
 const reviews=useMemo(()=>pendingFoodReviews(state),[state,today]);
 // A balance dispute and a pending physical check can apply to the same item.
 const pending=useMemo(()=>state.items.filter(item=>item.status==="pending"&&!isHistoricalItem(item)),[state]);
 const history=useMemo(()=>state.inventoryReconciliationHistory?.slice().reverse()??[],[state]);
 const reviewsPage=useRecordPage(reviews.length,"reviews");
 const pendingPage=useRecordPage(pending.length,"pending");
 const historyPage=useRecordPage(history.length,"review-history");
 const [selection,setSelection]=useState<{review:FoodReview;revision:number}|null>(null);
 const [note,setNote]=useState("");
 const [keepPackages,setKeepPackages]=useState(false);
 const selected=selection?.review, item=selected?.item;
 const stale=blocked||selection?.revision!==state.revision;
 const needsPackageChoice=selected?.canKeepPackageCount===true&&!selected.canConfirm;
 const canSubmit=Boolean(!stale&&!saving&&note.trim()&&(selected?.canConfirm||(needsPackageChoice&&keepPackages)));
 const onClose=()=>{setSelection(null);setNote("");setKeepPackages(false);};
 if(!reviews.length&&!pending.length&&!history.length)return null;
 return <>
 <div className="stock-review-list">
  {reviews.length>0&&<details className="stock-review panel balance-checks" data-record-pages>
   <summary>
    <span className="review-icon"><Scale size={18} aria-hidden="true"/></span>
    <span>{uiText("Stock discrepancies")}</span><b>{reviews.length}</b>
    <ChevronDown size={17} aria-hidden="true"/>
   </summary>
   {reviewsPage.controls(uiText("Stock discrepancies"))}
   {reviews.slice(reviewsPage.start,reviewsPage.end).map(row=><div className="review-row" key={row.item.id}>
    <div className="review-product">
     <strong>{row.item.name}</strong>
     <p>{reviewReason(row)}</p>
     <small>{row.days.map(day=>day.date).join(", ")}</small>
    </div>
    <div className="review-amount">
     <span>{uiText("On the books")}</span>
     <strong>{reviewAmount(row.item.quantity,row.item.unit)}</strong>
     {row.item.manualPackageCount===true&&<small className="manual-package-count">{uiText("Manual package count")}</small>}
    </div>
    <button className="button secondary" disabled={saving} aria-label={uiText("Review records")+" · "+row.item.name}
      onClick={()=>{setSelection({review:row,revision:state.revision});setNote("");setKeepPackages(false);}}>
      {uiText("Review records")}<ChevronRight size={15} aria-hidden="true"/>
    </button>
   </div>)}
  </details>}
  {pending.length>0&&<details className="stock-review panel physical-checks" data-record-pages>
   <summary>
    <span className="review-icon"><Package size={18} aria-hidden="true"/></span>
    <span>{uiText("Item status to confirm")}</span><b>{pending.length}</b>
    <ChevronDown size={17} aria-hidden="true"/>
   </summary>
   <p className="review-help">{uiText("Pending items stay out of meal plans. Storage location alone cannot confirm their condition.")}</p>
   {pendingPage.controls(uiText("Item status to confirm"))}
   {pending.slice(pendingPage.start,pendingPage.end).map(food=><div className="review-row" key={food.id}>
    <div className="review-product">
     <strong>{food.name}</strong>
     <p>{pendingItemHelp(food)}</p>
     {food.notes&&<details className="pending-notes"><summary>{uiText("Notes")}</summary><p>{food.notes}</p></details>}
    </div>
    <div className="review-amount"><span>{uiText("On the books")}</span><strong>{reviewAmount(food.quantity,food.unit)}</strong></div>
    <button className="button secondary" disabled={saving||blocked} aria-label={uiText("Check status")+" · "+food.name} onClick={()=>onEdit(food)}>
      {uiText("Check status")}<Pencil size={14} aria-hidden="true"/>
    </button>
   </div>)}
  </details>}
  {history.length>0&&<details className="stock-review review-history" data-record-pages>
   <summary><History size={16} aria-hidden="true"/><span>{uiText("Stock review history")}</span><b>{history.length}</b><ChevronDown size={15} aria-hidden="true"/></summary>
   {historyPage.controls(uiText("Stock review history"))}
   {history.slice(historyPage.start,historyPage.end).map(entry=><div className="review-row" key={entry.operationId}>
    <div className="review-product">
     <strong>{entry.itemAfter.name}</strong>
     <p>{entry.sourceText}</p>
     {entry.planCreditBeforeAfter.length>0&&<small>{entry.planCreditBeforeAfter.map(day=>day.date).join(", ")}</small>}
    </div>
    <div className="review-amount">
     <span>{entry.reviewOnly?uiText("Balance kept"):uiText("Balance reconciled")}</span>
     <strong>{!entry.reviewOnly&&reviewAmount(entry.itemBefore.quantity,entry.itemBefore.unit)+" → "}{reviewAmount(entry.itemAfter.quantity,entry.itemAfter.unit)}</strong>
     {entry.itemAfter.manualPackageCount===true&&<small className="manual-package-count">{uiText("Manual package count")}</small>}
    </div>
    <time dateTime={entry.at}>{time(entry.at,true)}</time>
   </div>)}
  </details>}
 </div>
 {selection&&selected&&item&&<Modal title={uiText("Review records")} subtitle={item.name} saving={saving} onClose={onClose}>
  <form className="stock-review-form" onSubmit={async event=>{
    event.preventDefault();
    if(!canSubmit)return;
    if(await onReview(selection.revision,{
      itemId:item.id,planIds:selected.days.map(day=>day.planId),confirmed:true,sourceText:note.trim(),bookQuantity:item.quantity,unit:item.unit,
      ...(needsPackageChoice?{keepPackageCount:true}:{}),
    }))onClose();
  }}>
  <div className="modal-body review-dialog">
   <div className="review-summary">
    <Scale size={22} aria-hidden="true"/>
    <div><span>{uiText("On the books")}</span><strong>{reviewAmount(item.quantity,item.unit)}</strong></div>
    <p>{reviewReason(selected)}</p>
   </div>
   <table><thead><tr><th scope="col">{uiText("Date")}</th><th scope="col">{uiText("Reported intake")}</th><th scope="col">{uiText("Earlier credit")}</th></tr></thead>
    <tbody>{selected.days.map(day=><tr key={day.planId}><td>{day.date}</td><td>{reviewAmount(day.quantity,day.unit)}</td><td>{day.credited?reviewAmount(day.credited.quantity,day.credited.unit):uiText("None posted")}</td></tr>)}</tbody>
   </table>
   {selected.canConfirm||needsPackageChoice?<>{needsPackageChoice?
      <label className="review-package-choice"><input type="checkbox" required disabled={saving||stale} checked={keepPackages} onChange={event=>setKeepPackages(event.target.checked)}/>
       <span>{uiText("Keep this package count. Record intake without subtracting packages until I report a new count or finish.")}</span>
      </label>:
      <p>{item.quantity===null?uiText("Confirm only if you intentionally leave this balance untracked."):uiText("Confirm only if this balance already includes all the listed intake.")} {uiText("This preserves stock, credits and intake. Changes to these records will require another review.")}</p>}
     <label>{uiText("How did you verify this?")}<textarea required disabled={saving||stale} maxLength={1000} rows={3} value={note} onChange={event=>setNote(event.target.value)}/></label></>:
    <p>{uiText("Leave this pending until the quantities, date and units can be verified. A plan alone cannot confirm consumption.")}</p>}
   {item.category!=="supplement"&&<button className="review-count" disabled={saving||stale} type="button" onClick={()=>{onClose();onCalibrate(item as FoodItem);}}>{uiText("Have a new count? Review balance calibration")}<ChevronRight size={16} aria-hidden="true"/></button>}
   {(stale||error)&&<p className="form-error" role="alert">{stale?uiText("Inventory or intake changed. Close and reopen the balance reconciliation."):error}</p>}
  </div>
  <div className="modal-footer"><button className="button secondary" type="button" disabled={saving} onClick={onClose}>{uiText("Keep pending")}</button>
   {(selected.canConfirm||needsPackageChoice)&&<button className="button primary" type="submit" disabled={!canSubmit}>{uiText("Confirm without changing stock")}</button>}
  </div></form>
 </Modal>}
 </>;
}
function CalibrateModal({item,preview,saving,blocked,error,onClose,onSave}:{item:FoodItem;preview:FoodBalanceReconciliationPreview;saving:boolean;blocked:boolean;error:string;onClose:()=>void;onSave:(quantity:number,sourceText:string)=>Promise<void>}){
 const [quantity,setQuantity]=useState(""),[sourceText,setSourceText]=useState(uiText("Reconcile the actual remaining balance. Previously recorded intake is covered by this balance and will not be deducted again."));
 const amount=Number(quantity),valid=quantity.trim()!==""&&Number.isFinite(amount)&&amount>=0&&sourceText.trim().length>0&&sourceText.length<=1000&&preview.canReconcile;
 return <Modal title={uiText("Reconcile balance")} subtitle={uiText("Enter what actually remains now. Existing intake and sources are retained to prevent deducting the same food twice.")} saving={saving} onClose={onClose}><form onSubmit={event=>{event.preventDefault();if(valid&&!saving&&!blocked)void onSave(amount,sourceText.trim());}}><div className="modal-body consume-modal-body"><div className="consume-food"><span className="food-icon green"><Scale size={24}/></span><div><strong>{item.name}</strong><p>{uiText("Inventory unit: ")}{unitLabel(item.unit)}</p></div></div><label className="field">{uiText("Actual total remaining now")}<div className="input-with-suffix"><input autoFocus required aria-label={uiText("Reconciled actual total balance")} type="number" min="0" step="any" value={quantity} disabled={saving||blocked} onChange={event=>setQuantity(event.target.value)} placeholder={uiText("Enter the total amount remaining now")}/><span>{unitLabel(item.unit)}</span></div></label><div className="consume-preview" aria-label={uiText("Recorded intake reconciliation")}><span>{uiText("Previously recorded intake")}</span><strong>{preview.recordedQuantity===null?uiText("Cannot yet convert accurately"):`${num(preview.recordedQuantity)} ${unitLabel(preview.unit,preview.recordedQuantity)}`}</strong><p>{uiText("Covered by this remaining balance; it will not be deducted again.")}{preview.planIds.length>0&&`${uiText("Automatically checks ")}${preview.planIds.length}${uiText(" linked menus; no need to select them individually.")}`}</p></div><label className="field">{uiText("Source / notes")}<input aria-label={uiText("Balance reconciliation source")} required maxLength={1000} value={sourceText} disabled={saving||blocked} onChange={event=>setSourceText(event.target.value)} placeholder={uiText("For example: Weighed the current balance; includes previously recorded intake")}/></label>{!preview.canReconcile&&<div className="form-error" role="alert"><strong>{uiText("Reconciliation unavailable; inventory unchanged")}</strong>{preview.errors.length?preview.errors.map((issue,index)=><p key={`${issue.code}${"-"}${index}`}>{uiText(issue.message)}</p>):<p>{uiText("Existing intake cannot be converted accurately. Review the records first.")}</p>}</div>}{(blocked||error)&&<p className="form-error" role="alert">{blocked?uiText("Inventory or intake changed. Close and reopen the balance reconciliation."):error}</p>}</div><div className="modal-footer"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>{uiText("Cancel")}</button><button type="submit" className="button primary" disabled={!valid||saving||blocked}>{saving?<Loader2 size={16} className="spin"/>:<Check size={16}/>}{uiText("Save reconciled balance")}</button></div></form></Modal>;
}
function RestockModal({item,saving,blocked,error,onClose,onSave}:{item:FoodItem;saving:boolean;blocked:boolean;error:string;onClose:()=>void;onSave:(quantity:number|null)=>Promise<void>}){
 const [quantity,setQuantity]=useState(""),[uncounted,setUncounted]=useState(false);
 const amount=Number(quantity),valid=uncounted||(quantity.trim()!==""&&Number.isFinite(amount)&&amount>0);
 return <Modal title={uiText("Restock with the original label")} subtitle={uiText("Reuse the record for the same brand and format. Add a separate item for a different recipe or size.")} saving={saving} onClose={onClose}><form onSubmit={event=>{event.preventDefault();if(valid&&!blocked&&!saving)void onSave(uncounted?null:amount);}}><div className="modal-body restock-modal-body"><div className="restock-product"><Package size={24}/><div><strong>{item.name}</strong><p>{item.brand||uiText("Original product")}{uiText(" · Current record: ")}{item.status==="archived"?uiText("Archived"):item.status==="depleted"?uiText("Depleted"):item.quantity===null?uiText("Balance unknown"):num(item.quantity)+" "+unitLabel(item.unit,item.quantity)}</p></div></div><label className="field">{uiText("Current total balance after restocking (")}{unitLabel(item.unit)})<input autoFocus aria-label={uiText("Current total balance after restocking")} type="number" min="0.000001" step="any" value={quantity} disabled={uncounted} placeholder={uiText("Enter the total remaining now, not just the amount purchased")} onChange={event=>setQuantity(event.target.value)}/><small>{uiText("The nutrition label is retained. Package weight is not assumed to be the remaining balance.")}</small></label><label className="checkbox-field restock-unknown"><input type="checkbox" checked={uncounted} onChange={event=>setUncounted(event.target.checked)}/><span><strong>{uiText("Restocked; exact balance not tracked")}</strong><small>{uiText("Marks it available while keeping the exact balance unknown.")}</small></span></label>{(error||blocked)&&<p className="form-error" role="alert">{blocked?uiText("Inventory changed. Close and reopen the latest record before restocking."):error}</p>}</div><div className="modal-footer"><button type="button" className="button secondary" onClick={onClose} disabled={saving}>{uiText("Cancel")}</button><button type="submit" className="button primary" disabled={!valid||blocked||saving}>{saving?<Loader2 size={16} className="spin"/>:<Check size={16}/>}{uiText("Save restocked balance")}</button></div></form></Modal>;
}
function FoodModal({item,saving,blocked,error,onClose,onSave,onArchive,existingItems,onReuse}:{item:FoodItem;saving:boolean;blocked:boolean;error:string;onClose:()=>void;onSave:(item:FoodItem)=>Promise<void>;onArchive?:()=>Promise<void>;existingItems:FoodItem[];onReuse:(item:FoodItem)=>void}){
 const [draft,setDraft]=useState<FoodItem>(()=>({...item,nutrition:{...item.nutrition,nutrientSources:Object.fromEntries((["kcal","protein","carbs","fat"] as const).map(key=>[key,item.nutrition[key]===null?"unknown":item.nutrition.nutrientSources?.[key]??item.nutrition.source]))}})),[inputSource,setInputSource]=useState(item.nutrition.source),[archive,setArchive]=useState(false),[localError,setLocalError]=useState("");const update=(patch:Partial<FoodItem>)=>setDraft(previous=>({...previous,...patch})),updateNutrition=(patch:Partial<FoodItem["nutrition"]>)=>setDraft(previous=>({...previous,nutrition:{...previous.nutrition,...patch}})),toValue=(value:string)=>value.trim()===""?null:Number(value),ratio=ratioFor(draft),isSupplement=draft.category==="supplement";
 const [aliasesText,setAliasesText]=useState((item.aliases??[]).join("\n")),[catalogQuery,setCatalogQuery]=useState("");
 const catalogMatches=useMemo(()=>{const query=catalogQuery.trim().toLowerCase();return query?existingItems.filter(existing=>isReusableProduct(existing)&&[existing.name,existing.brand,...(existing.aliases??[])].join(" ").toLowerCase().includes(query)).sort((a,b)=>a.name.localeCompare(b.name,uiLocale())).slice(0,5):[];},[existingItems,catalogQuery]);
 const matches=useMemo(()=>onArchive?[]:matchExistingProducts(existingItems,draft),[existingItems,draft,onArchive]);
 const preservedUnavailable=Boolean(onArchive&&(item.status==="archived"||item.status==="depleted"));
 async function submit(event:FormEvent){event.preventDefault();if(matches.length){setLocalError(uiText("A matching record exists. Reuse it to avoid creating a duplicate label."));return;}if((draft.aliases??[]).length>20||(draft.aliases??[]).some(alias=>alias.length>120)){setLocalError(uiText("Use up to 20 aliases, each up to 120 characters."));return;}if(!draft.name.trim()){setLocalError(uiText("Enter a food name."));return;}if(draft.nutrition.basisAmount<=0){setLocalError(uiText("The nutrition basis amount must be greater than 0."));return;}setLocalError("");const now=new Date().toISOString();await onSave({...draft,name:draft.name.trim(),brand:draft.brand.trim(),quantity:preservedUnavailable?item.quantity:draft.quantity,unit:preservedUnavailable?item.unit:draft.unit,status:preservedUnavailable?item.status:draft.status==="pending"?"pending":draft.quantity===0?"depleted":"available",confirmedAt:preservedUnavailable?item.confirmedAt:!onArchive||draft.quantity!==item.quantity||draft.unit!==item.unit?now:item.confirmedAt,updatedAt:now});}
 return <Modal title={isSupplement?(onArchive?uiText("Edit supplement"):uiText("Add supplement")):(onArchive?uiText("Edit food"):uiText("Add food"))} subtitle={isSupplement?uiText("Record brand, format, ingredients and dose from the package. Calories and macronutrients are optional."):uiText("Start with what you know. Leave uncertain balances and nutrition blank.")} onClose={onClose} saving={saving}><form onSubmit={submit}><div className="modal-body">{!onArchive&&<details className="catalog-reuse-search"><summary>{uiText("Restocking a product? Find its existing label first")}</summary><label className="field">{uiText("Search existing products")}<input aria-label={uiText("Search reusable product labels")} value={catalogQuery} placeholder={uiText("Enter a name or alias, such as yogurt")} onChange={event=>setCatalogQuery(event.target.value)}/></label>{catalogQuery.trim()&&<div className="catalog-reuse-results">{catalogMatches.length?catalogMatches.map(match=><div key={match.id}><span>{match.name}<small>{match.status==="archived"?uiText("Archived"):match.status==="depleted"?uiText("Depleted"):uiText("Existing record")}</small></span><button type="button" className="button secondary small" disabled={saving||blocked} onClick={()=>onReuse(match)}>{uiText("Reuse label")}</button></div>):<p>{uiText("No reusable label found. You can add a new product. Create a separate batch for newly prepared food.")}</p>}</div>}</details>}{matches.length>0&&<div className="existing-product-notice" role="status"><strong>{uiText("A matching label is ready to reuse")}</strong><p>{uiText("Reuse the same record when restocking; labels and history are retained.")}</p>{matches.map(match=><div key={match.id}><span>{match.name}<small>{match.status==="archived"?uiText("Archived"):match.status==="depleted"?uiText("Depleted"):uiText("Existing record")}</small></span><button type="button" className="button secondary small" disabled={saving||blocked} onClick={()=>onReuse(match)}>{uiText("Restock this item")}</button></div>)}</div>}<section className="form-section"><h3>{isSupplement?<Pill size={16}/>:<Package size={16}/>}{isSupplement?uiText("Supplement details"):uiText("Food details")}</h3><div className="form-grid"><label className="field full">{isSupplement?uiText("Supplement name (required)"):uiText("Food name (required)")}<input required maxLength={120} placeholder={isSupplement?uiText("For example: Vitamin D3 · brand and format"):uiText("For example: Beef meal prep · this week batch")} value={draft.name} onChange={event=>update({name:event.target.value})}/></label><label className="field">{uiText("Category")}<select value={effectivePantryCategory(draft)} onChange={event=>update({category:event.target.value as Category,categoryPinned:true})}>{categories.map(cat=><option value={cat.id} key={cat.id}>{cat.name}</option>)}</select></label><label className="field">{isSupplement?uiText("Brand / range"):uiText("Brand / batch notes")}<input maxLength={120} placeholder={uiText("Optional; distinguishes products or batches")} value={draft.brand} onChange={event=>update({brand:event.target.value})}/></label><label className="field full">{uiText("Matching aliases (one per line, optional)")}<textarea aria-label={uiText("Matching aliases (one per line, optional)")} rows={2} maxLength={2420} value={aliasesText} placeholder={uiText("For example: 0% Greek yogurt; confirmed matching brand and format only")} onChange={event=>{setAliasesText(event.target.value);update({aliases:event.target.value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean)});}}/><small>{uiText("Helps identify the same product without duplicates. Different recipes and meal-prep batches are separate records, not aliases.")}</small></label><label className="field">{uiText("Current balance")}<div className="input-with-unit"><input aria-label={uiText("Edit current record balance")} disabled={preservedUnavailable} type="number" min="0" step="any" placeholder={uiText("Blank = balance unknown")} value={draft.quantity??""} onChange={event=>update({quantity:toValue(event.target.value)})}/><select aria-label={uiText("Inventory unit")} disabled={preservedUnavailable} value={unitLabel(draft.unit)} onChange={event=>update({unit:event.target.value as Unit})}>{units.map(unit=><option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></div></label><label className="field">{uiText("Storage location")}<select value={draft.location} onChange={event=>update({location:event.target.value as FoodItem["location"]})}><option value="">{uiText("Not specified")}</option><option value="冷冻">{uiText("Frozen")}</option><option value="冷藏">{uiText("Refrigerated")}</option><option value="常温">{uiText("Room temperature")}</option></select></label><label className="field full">{uiText("Availability")}{preservedUnavailable?<span className="preserved-stock-status">{item.status==="archived"?uiText("Archived"):uiText("Depleted")}{uiText(" · Editing details does not reactivate it; ")}{isReusableProduct(item)?uiText("use Restock existing for new stock"):uiText("add a new batch for newly prepared food")}</span>:<select value={draft.status==="pending"?"pending":"available"} onChange={event=>update({status:event.target.value as FoodItem["status"]})}><option value="available">{uiText("Available inventory")}</option><option value="pending">{uiText("Pending portioning / review (not for planning)")}</option></select>}</label>
   {isSupplement ? <label className="checkbox-field full"><input type="checkbox" checked={draft.priority} onChange={event=>update({priority:event.target.checked})}/><span><strong>{uiText("Use first")}</strong><small>{uiText("Prioritize this food when planning meals")}</small></span><Flame size={17}/></label>
     : <PlanningIntentFields item={draft} update={update} />}
  </div></section>
  {isSupplement&&<section className="form-section supplement-form-section"><h3><Pill size={16}/>{uiText("Format, ingredients and dose")}</h3><p className="supplement-form-note">{uiText("Retain label units and pieces per dose. Do not infer calories from ingredient doses. This section records packaging information only.")}</p><div className="form-grid"><label className="field full">{uiText("Product format / active ingredients / dose")}<LimitedTextarea rows={7} maxLength={12000} placeholder={uiText("For example: 90 capsules per bottle; ingredient mg, µg or IU per 2 capsules. Use the package wording; leave unprovided values blank.")} value={draft.supplementFacts??""} onChange={event=>update({supplementFacts:event.target.value})}/></label><label className="field full">{uiText("Ingredients / excipients / allergens")}<LimitedTextarea rows={4} maxLength={12000} placeholder={uiText("Retain original ingredients, capsule excipients and allergens")} value={draft.ingredients??""} onChange={event=>update({ingredients:event.target.value})}/></label></div><details className="inventory-label-details supplement-package-text"><summary>{uiText("Complete original package label (optional)")}</summary><label className="field"><LimitedTextarea rows={6} maxLength={16000} placeholder={uiText("Retain complete package text and line breaks")} value={draft.nutrition.sourceText??""} onChange={event=>updateNutrition({sourceText:event.target.value})}/></label></details></section>}
  <section className="form-section"><details className={isSupplement?"supplement-macros inventory-label-details":"food-macro-details"} open={isSupplement?undefined:true}><summary hidden={!isSupplement}>{uiText("Calories and macros (optional; existing data retained)")}</summary><div className="macro-editor-content"><div className="form-section-title"><h3><Flame size={16}/>{isSupplement?uiText("Optional nutrition"):uiText("Nutrition information")}</h3><span>{isSupplement?uiText("Missing P / C / F does not flag this as incomplete"):uiText("Unfilled values remain unknown")}</span></div><div className="nutrition-basis-form"><span>{uiText("Nutrition below is per")}</span><input type="number" aria-label={uiText("Nutrition basis amount")} min="0.0001" step="any" required value={draft.nutrition.basisAmount} onChange={event=>updateNutrition({basisAmount:Number(event.target.value)})}/><select aria-label={uiText("Nutrition basis unit")} value={draft.nutrition.basisUnit} onChange={event=>updateNutrition({basisUnit:event.target.value as Unit})}>{units.map(unit=><option key={unit} value={unit}>{unitLabel(unit)}</option>)}</select></div><div className="macro-form-grid">{([{key:"kcal",label:uiText("Calories"),unit:"kcal"},{key:"protein",label:uiText("Protein"),unit:"g"},{key:"carbs",label:uiText("Carbs"),unit:"g"},{key:"fat",label:uiText("Fat"),unit:"g"}] as const).map(macro=><label className={`field macro-field ${macro.key}`} key={macro.key}><span><i/>{macro.label}</span><div><input type="number" min="0" step="any" placeholder={uiText("Unknown")} value={draft.nutrition[macro.key]??""} onChange={event=>{const value=toValue(event.target.value);updateNutrition({[macro.key]:value,nutrientSources:{...draft.nutrition.nutrientSources,[macro.key]:value===null?"unknown":inputSource}});}}/><span>{macro.unit}</span></div></label>)}</div><div className="form-grid"><label className="field">{uiText("Source for the next values you edit")}<select value={inputSource} onChange={event=>setInputSource(event.target.value as FoodItem["nutrition"]["source"])}>{Object.entries(sourceLabels).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label><label className="field">{uiText("Source notes")}<input maxLength={1000} placeholder={uiText("For example: Package label or verified recipe")} value={draft.nutrition.sourceNote} onChange={event=>updateNutrition({sourceNote:event.target.value})}/></label>{draft.unit!=="g"&&draft.unit!=="ml"&&<label className="field full">{uiText("Weight per ")}{unitLabel(draft.unit)}{uiText(" (optional)")}<div className="input-with-suffix"><input type="number" min="0.0001" step="any" placeholder={uiText("Enter only a confirmed weight per unit")} value={draft.gramsPerUnit??""} onChange={event=>update({gramsPerUnit:toValue(event.target.value)})}/><span>g / {unitLabel(draft.unit)}</span></div><small>{uiText("Portions are not assumed equal in weight; used only for weight-based nutrition conversion.")}</small></label>}</div><details className="inventory-nutrient-sources"><summary>{uiText("View / edit each nutrient source")}</summary><p>{uiText("The source above applies to the next edited values only. Sources for existing values are retained individually here.")}</p><div className="form-grid">{([{key:"kcal",label:uiText("Calories")},{key:"protein",label:uiText("Protein")},{key:"carbs",label:uiText("Carbs")},{key:"fat",label:uiText("Fat")}] as const).map(macro=><label className="field" key={macro.key}>{macro.label}{" · "}{num(draft.nutrition[macro.key])}<select disabled={draft.nutrition[macro.key]===null} value={draft.nutrition[macro.key]===null?"unknown":draft.nutrition.nutrientSources?.[macro.key]??draft.nutrition.source} onChange={event=>updateNutrition({nutrientSources:{...draft.nutrition.nutrientSources,[macro.key]:event.target.value as FoodItem["nutrition"]["source"]}})}>{Object.entries(sourceLabels).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>)}</div></details><div className="nutrition-total"><span>{uiText("Nutrition of the current available balance")}</span>{ratio===null?<p>{draft.quantity===null?uiText("Balance unknown; total nutrition is not calculated."):uiText("Inventory and nutrition units cannot be converted yet.")}</p>:<p><strong>{num(draft.nutrition.kcal===null?null:draft.nutrition.kcal*ratio)}</strong>{uiText(" kcal")}<span>{uiText("Protein ")}{num(draft.nutrition.protein===null?null:draft.nutrition.protein*ratio)} g</span><span>{uiText("Carbs ")}{num(draft.nutrition.carbs===null?null:draft.nutrition.carbs*ratio)} g</span><span>{uiText("Fat ")}{num(draft.nutrition.fat===null?null:draft.nutrition.fat*ratio)} g</span></p>}</div></div></details></section>
  {!isSupplement&&<section className="form-section inventory-label-section"><details className="inventory-label-details"><summary>{uiText("Ingredients, supplement facts and original label")}</summary><p>{uiText("Retain complete package wording and line breaks. Select Estimated above for estimates.")}</p><div className="form-grid"><label className="field full">{uiText("Ingredients")}<LimitedTextarea rows={4} maxLength={12000} placeholder={uiText("Retain original ingredients and allergens; leave blank if not provided")} value={draft.ingredients??""} onChange={event=>update({ingredients:event.target.value})}/></label>{draft.supplementFacts&&<label className="field full">{uiText("Supplement facts / dose")}<LimitedTextarea rows={5} maxLength={12000} placeholder={uiText("For example: Ingredient amounts per 2 capsules, retaining package units such as mg, µg and IU")} value={draft.supplementFacts??""} onChange={event=>update({supplementFacts:event.target.value})}/></label>}<label className="field full">{uiText("Original nutrition label")}<LimitedTextarea rows={6} maxLength={16000} placeholder={uiText("Retain the complete nutrition label; leave unclear wording for review")} value={draft.nutrition.sourceText??""} onChange={event=>updateNutrition({sourceText:event.target.value})}/></label></div></details></section>}
  <section className="form-section"><details className="inventory-label-details"><summary>{uiText("Notes")}<ChevronDown size={14}/></summary><label className="field"><textarea aria-label={uiText("Notes")} rows={2} maxLength={2000} placeholder={uiText("For example: Portions in this batch vary in weight; remaining balance is estimated")} value={draft.notes} onChange={event=>update({notes:event.target.value})}/></label></details></section>{(localError||blocked||error)&&<p className="form-error" role="alert">{blocked?uiText("Inventory version changed. Close the dialog, refresh and review."):localError||error}</p>}{archive&&<div className="archive-confirm"><span>{uiText("This food will move to Inventory history and stay out of meal plans. Its label, balance and past use are retained. Archiving does not free space.")}</span><button type="button" className="danger-text" disabled={saving||blocked} onClick={()=>void onArchive?.()}>{uiText("Archive item")}</button><button type="button" onClick={()=>setArchive(false)}>{uiText("Cancel")}</button></div>}</div><div className="modal-footer">{onArchive&&<button type="button" className="text-button danger-text" onClick={()=>setArchive(true)} disabled={saving||blocked}>{uiText("Archive record")}</button>}<div className="modal-footer-right"><button type="button" className="button secondary" onClick={onClose} disabled={saving}>{uiText("Cancel")}</button><button type="submit" className="button primary" disabled={saving||blocked}>{saving?<Loader2 size={16} className="spin"/>:<Check size={16}/>}{isSupplement?uiText("Save supplement"):uiText("Save food")}</button></div></div></form></Modal>;
}
function ConsumeModal({item,saving,blocked,error,onClose,onSave}:{item:FoodItem;saving:boolean;blocked:boolean;error:string;onClose:()=>void;onSave:(quantity:number,note:string)=>Promise<void>}){const [quantity,setQuantity]=useState(""),[note,setNote]=useState(""),parsed=Number(quantity),valid=quantity!==""&&Number.isFinite(parsed)&&parsed>0&&(item.quantity===null||parsed<=item.quantity);return <Modal title={uiText("Record extra food consumption")} subtitle={uiText("Do not deduct already reported intake again. Record only extra consumption that has not been settled.")} onClose={onClose} saving={saving}><form onSubmit={event=>{event.preventDefault();if(valid)void onSave(parsed,note);}}><div className="modal-body consume-modal-body"><div className="consume-food"><span className="food-icon green"><Utensils size={24}/></span><div><strong>{item.name}</strong><p>{uiText("Current available balance: ")}{item.quantity===null?uiText("Unknown"):`${num(item.quantity)} ${unitLabel(item.unit, item.quantity ?? 1)}`}</p></div></div><label className="field">{uiText("Extra amount consumed outside the menu (required)")}<div className="input-with-suffix"><input required type="number" min="0.0001" step="any" max={item.quantity??undefined} value={quantity} onChange={event=>setQuantity(event.target.value)} placeholder={uiText("Enter the actual consumed amount")}/><span>{unitLabel(item.unit)}</span></div></label><label className="field">{uiText("Additional notes (optional)")}<input value={note} maxLength={500} onChange={event=>setNote(event.target.value)} placeholder={uiText("For example: Lunch, recorded from actual weight")}/></label><div className="consume-preview"><span>{uiText("Available balance after this entry")}</span><strong>{item.quantity===null?uiText("Balance remains unknown"):valid?`${num(item.quantity-parsed)} ${unitLabel(item.unit, item.quantity ?? 1)}`:`${num(item.quantity)} ${unitLabel(item.unit, item.quantity ?? 1)}`}</strong>{item.quantity===null&&<p>{uiText("Consumption is recorded without guessing the current balance.")}</p>}</div>{(blocked||error)&&<p className="form-error" role="alert">{blocked?uiText("Inventory version changed. Close the dialog, refresh and review."):error}</p>}</div><div className="modal-footer"><span className="footer-hint"><CheckCircle2 size={14}/>{uiText("Deducts from this batch only")}</span><div className="modal-footer-right"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>{uiText("Cancel")}</button><button className="button primary" disabled={!valid||saving||blocked}>{saving?<Loader2 size={16} className="spin"/>:<Check size={16}/>}{uiText("Record extra consumption")}</button></div></div></form></Modal>;}
