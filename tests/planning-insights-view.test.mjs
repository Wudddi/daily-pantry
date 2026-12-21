import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const url = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const hooks = url([
  'let state, effects, index, day;',
  'export function start(date){ if(date){state=[];effects=[];day=date;} index=0; }',
  'export function canonicalLocalDate(){return day;}',
  'export function useState(initial){const k=index++;if(!(k in state))state[k]=typeof initial==="function"?initial():initial;return [state[k], v=>state[k]=typeof v==="function"?v(state[k]):v];}',
  'export function useEffect(effect,deps){const k=index++;const prior=effects[k];if(prior && deps.every((v,i)=>v===prior.deps[i]))return;prior?.cleanup();effects[k]={deps,cleanup:effect()};}',
].join('\n'));
const { start } = await import(hooks);
const source = await readFile(new URL('../app/planning-insights.tsx',import.meta.url),'utf8');
const code = ts.transpileModule(source,{fileName:'planning-insights.tsx', compilerOptions:{
  jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.ESNext, target:ts.ScriptTarget.ES2022,
}}).outputText.replace(/^import ["'][^"']+\.css["'];?/gm,'')
  .replace(/(?<=^import[^\n]*)from\s+(["'])([^"']+)\1/gm, (_match, _quote, specifier) => 'from ' + JSON.stringify(
    specifier==='react' || specifier==='@/lib/calendar-date.mjs' ? hooks :
      specifier.startsWith('@/') ? new URL('../'+specifier.slice(2),import.meta.url).href : import.meta.resolve(specifier)));
const { default: Panel } = await import(url(code));
function language(t,locale){
  const initial=process.env.PANTRY_UI_LANGUAGE;
  process.env.PANTRY_UI_LANGUAGE=locale;
  t.after(()=>{if(initial===undefined)delete process.env.PANTRY_UI_LANGUAGE;else process.env.PANTRY_UI_LANGUAGE=initial;});
}
const date='2025-12-31', next='2026-01-01';
const summary = {
  available:true, targetDate:date, asOf:date,healthRevision:1,
  strength:{comparisons:[{name:'Test lift',equipment:'',loadBasis:'single_hand',trend:'up',
    previous:{date:'2025-12-24',kg:12,reps:8,rir:0},latest:{date:'2025-12-30',kg:12,reps:10,rpe:9}}]},
  recovery:{status:'review', sleepMinutes:355, baselineSleepMinutes:425,sleepDate:date, consecutiveDays:4, signals:['training_streak','shorter_sleep']},
  energy:{available:true,status:'review',averageKcal:2010,intakeDays:11,intakeChangeKcal:220,weightPeriodDays:7,weightChangeKg:-0.22},
  guidance:{trainingStatus:'planned',meal:'training'},
};
function mount(t) {
  const calls=[];
  const browser=globalThis.window;
  globalThis.window=Object.assign(new EventTarget(),{setInterval(){},clearInterval(){}});
  t.after(()=>{if(browser===undefined)delete globalThis.window;else globalThis.window=browser;});
  t.mock.method(globalThis,'fetch',(path,opts)=>new Promise(resolve=>calls.push({path,opts,resolve})));
  start(date);
  let tree;
  function render(revision=1){start();tree=Panel({revision});return renderToStaticMarkup(tree);}
  render();
  return {calls,render, toggle(){tree.props.children[0].props.children[1].props.children[1].props.onClick();},
    async respond(i,body,status=200){calls[i].resolve(Response.json(body,{status}));await new Promise(resolve=>setImmediate(resolve));}};
}

test('planning summary refetches by date and revision and ignores superseded or unavailable data',async t=>{
  language(t,'en');
  const p=mount(t);
  assert.equal(p.calls[0].path,'/api/planning-insights?targetDate='+date);
  assert.equal(p.calls[0].opts.cache,'no-store');
  await p.respond(0,summary);
  const first=p.render();
  assert.match(first,/Test lift/);
  assert.match(first,/RIR 0/);
  assert.match(first,/RPE 9/);
  assert.match(first,/11\/14 days/);
  assert.match(first,/Sleep below usual by 70 min/);
  assert.match(first,/prior 14 days \+220 kcal\/day/);
  assert.match(first,/7-day average weight -0.22/);
  assert.match(first,/Supplements are excluded/);
  assert.doesNotMatch(p.render(2),/Test lift/);
  p.toggle();
  p.render(2);
  assert.equal(p.calls[1].opts.signal.aborted,true);
  assert.equal(p.calls[2].path,'/api/planning-insights?targetDate='+next);
  await p.respond(2,{...summary,healthRevision:2,targetDate:next,strength:{comparisons:[]},energy:{available:true,status:'insufficient',intakeDays:0,averageKcal:null}});
  await p.respond(1,summary);
  const current=p.render(2);
  assert.doesNotMatch(current,/Test lift|0 kcal\/day/);
  assert.match(current,/Too few records/);
  assert.match(current,/Records through 2025-12-31/);
  p.render(3);
  await p.respond(3,{...summary,healthRevision:3});
  assert.match(p.render(3),/unavailable/);
  p.render(4);
  await p.respond(4,{available:false},503);
  assert.match(p.render(4),/unavailable/);
  p.render(5);
  const row=summary.strength.comparisons[0];
  await p.respond(5,{...summary,healthRevision:5,targetDate:next,strength:{comparisons:[{...row,latest:{...row.latest,date:next}}]}});
  assert.match(p.render(5),/unavailable/);
  p.render(6);
  await p.respond(6,{available:false});
  assert.match(p.render(6),/unavailable/);
  p.render(7);
  await p.respond(7,{...summary,targetDate:next});
  assert.match(p.render(7),/unavailable/);
  window.dispatchEvent(new Event('focus'));
  p.render(7);
  await p.respond(8,{...summary,healthRevision:7,targetDate:next,energy:{...summary.energy,averageKcal:2158}});
  assert.match(p.render(7),/2,158 kcal/);
});

test('Chinese planning notes keep user names, separate a planned day from prior results, and omit unsupported claims',async t=>{
  language(t,'zh-CN');
  const p=mount(t);
  await p.respond(0,summary);
  const text=p.render();
  assert.match(text,/排餐参考/);
  assert.match(text,/Test lift/);
  assert.match(text,/单手/);
  assert.match(text,/不含补给/);
  assert.match(text,/当天已安排训练/);
  assert.match(text,/表现提升/);
  p.render(2);
  await p.respond(1,{...summary,healthRevision:2,energy:{available:false,status:'insufficient',intakeDays:null},strength:{comparisons:[]},guidance:{meal:'insufficient',trainingStatus:'none'},recovery:{signals:[],status:'insufficient'}});
  const sparse=p.render(2);
  assert.match(sparse,/没有足够依据/);
  assert.match(sparse,/暂时无法读取饮食记录/);
  assert.doesNotMatch(sparse,/休息日|训练日|表现提升/);
});
