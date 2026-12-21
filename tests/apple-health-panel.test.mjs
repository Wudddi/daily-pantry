import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { applyHealthMutation } from '../lib/health.mjs';

// Exercise the panel's callbacks without a browser, storage, a phone or a running server.
const moduleUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const hooks = moduleUrl(`
let cells, i;
export function start(store){cells=store; i=0}
export function useState(value){
  const k=i++;
  if(!(k in cells)) cells[k]=value;
  return [cells[k], next=>cells[k]=next];
}
export function useRef(value){return cells[i++]??={current:value}}
export function useEffect(fn,deps){const k=i++; if(!deps.length && !cells[k]){ cells[k]=true; fn() }}
`);
const { start } = await import(hooks);
const source = await readFile(new URL('../app/apple-health-panel.tsx', import.meta.url), 'utf8');
const output = ts.transpileModule(source, { fileName: 'apple-health-panel.tsx',
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText.replace(/^import ["'][^"']+\.css["'];?/gm,'')
  .replace(/(?<=^import[^\n]*)from\s+(["'])([^"']+)\1/gm, (_match, _quote, specifier) => 'from ' + JSON.stringify(
    specifier === 'react' ? hooks :
    specifier.startsWith('@/') ? new URL('../' + specifier.slice(2), import.meta.url).href : import.meta.resolve(specifier)));
const { default: Panel } = await import(moduleUrl(output));
const sample = {date:'2025-12-05', capturedAt:'2025-12-05T15:00:00Z', weightKg:68.5, steps:0, sleepMinutes:425, activeKcal:68.4};
const raw = (row = sample) => JSON.stringify(row);
const tick = () => new Promise(resolve => setImmediate(resolve));
const find = (node, fn) => Array.isArray(node) ? node.map(child => find(child, fn)).find(Boolean)
  : !node?.props ? null : fn(node) ? node : find(node.props.children,fn);
async function mount(t, {denyClipboard = false, conflict = false, auth = false, measurements = []} = {}) {
  const cells = [], requests = [];
  let state = {schemaVersion:1, revision:4, measurements, sessions:[], events:[], operationIds:[], updatedAt:sample.capturedAt};
  let tree, reads=0, clipboard=raw();
  const descriptor = Object.getOwnPropertyDescriptor(navigator,'clipboard');
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{async readText(){
    reads++;
    if(denyClipboard) throw Error('Denied');
    return clipboard;
  }}});
  t.after(()=>{ if(descriptor) Object.defineProperty(navigator,'clipboard',descriptor); else delete navigator.clipboard; });
  t.mock.method(globalThis,'fetch',async (url, options) => {
    requests.push({url, ...options});
    if(auth) return Response.json({error:'Sign in'}, {status:401});
    if(options.method === 'POST') {
      if(conflict) { state.revision++; conflict=false; return Response.json({}, {status:409}); }
      state = applyHealthMutation(state,JSON.parse(options.body));
    }
    return Response.json({state});
  });
  function render(){ start(cells); tree=Panel({shortcutAction:'Install on iPhone'}); }
  render(); await tick(); render();
  const button = label => find(tree, el => el.type === 'button' && [el.props.children].flat().includes(label));
  const activity = label => find(tree, el => el.type === 'input' && el.props['aria-label'] === label);
  return {
    requests, button, activity, get reads(){return reads;}, set clipboard(value){clipboard=value;},
    get text(){return renderToStaticMarkup(tree);},
    async click(label, twice=false){
      const action=button(label);
      assert.ok(action,'Missing button '+label); assert.ok(!action.props.disabled,label);
      action.props.onClick(); if(twice) action.props.onClick();
      await tick(); render();
    },
    paste(text){ find(tree,el=>el.type==='textarea').props.ref.current={value:text}; },
    edit(label,value){ activity(label).props.onChange({target:{value}}); render(); },
    classify(label,value){
      const field=find(tree,el=>el.type==='label' && el.key===label);
      assert.ok(field,'Missing sleep choice');
      find(field,el=>el.type==='select').props.onChange({target:{value}});
      render();
    },
  };
}

test('the clipboard is read on demand and only confirmed daily aggregates reach the health endpoint once',async t=>{
  const panel=await mount(t);
  assert.equal(panel.reads,0);
  assert.match(panel.text,/Install on iPhone/);
  await panel.click('Paste and preview');
  assert.equal(panel.reads,1);
  assert.match(panel.text,/Review the daily summary/);
  assert.doesNotMatch(panel.text,/Check or adjust activity/);
  assert.match(panel.text,/No reading/);
  assert.match(panel.text,/>0<\/dd>/);
  assert.match(panel.text,/7<small> h<\/small> 5<small> min<\/small>/);
  assert.equal(panel.requests.length,1);
  await panel.click('Cancel');
  assert.equal(panel.requests.length,1);
  await panel.click('Paste and preview');
  await panel.click('Confirm import',true);
  assert.equal(panel.requests.length,2);
  assert.ok(panel.requests.every(call=>call.url==='/api/health'));
  const payload=JSON.parse(panel.requests[1].body);
  assert.equal(payload.expectedRevision,4);
  assert.equal(payload.action,'import_apple_health');
  assert.equal(payload.snapshots.length,1);
  assert.equal(payload.snapshots[0].weightKg,sample.weightKg);
  assert.equal(payload.snapshots[0].steps,0);
  assert.match(panel.text,/Apple Health summary saved/);
  await panel.click('Paste and preview');
  assert.match(panel.text,/already saved/);
  assert.ok(!panel.button('Confirm import'));
  await panel.click('Back to summaries');
  panel.clipboard=raw({date:sample.date,capturedAt:'2025-12-05T18:00:00Z',steps:6500});
  await panel.click('Paste and preview');
  assert.match(panel.text,/Kept from /);
  assert.match(panel.text,/Previously 0/);
  assert.match(panel.text,/6,500/);
});

const activityText='DP3|2025-12-05T15:00:00Z\n|energy\n2025-12-05T05:00:00Z\n|\n123\n|END';
const energyLabel='2025-12-05 Active energy (kcal)', exerciseLabel='2025-12-05 Exercise minutes';
const stageRows='|sleep\n2025-12-05T06:00:00Z\n|\n2025-12-05T08:00:00Z\n|\nTest stage\n|END';
const mixedSleep=activityText.replace('|END',stageRows);
const onlySleep='DP3|2025-12-05T15:00:00Z\n'+stageRows;
const fill='DP5|2025-12-05T15:00:00Z|week|weight exercise\n|weight\n2025-12-05T10:00:00Z\n|\n68\n|END';

test('DP5 shows missing and out-of-range readings without creating an empty upload', async t=>{
  const panel=await mount(t);
  assert.match(panel.text,/Daily-Pantry-Health-v5.shortcut/);
  assert.match(panel.text,/Sync all/);
  assert.match(panel.text,/within 5 minutes to recover/);
  panel.clipboard=fill.replace('2025-12-05T10','2025-11-28T10');
  await panel.click('Paste and preview');
  assert.match(panel.text,/No readings to import/);
  assert.match(panel.text,/outside the selected dates in Toronto/);
  assert.match(panel.text,/The shortcut returned no readings/);
  assert.match(panel.text,/Fill weight and exercise \(7 days\)/);
  assert.doesNotMatch(panel.text,/already saved/);
  assert.ok(!panel.button('Confirm import'));
  await panel.click('Cancel');
  panel.clipboard=fill.split('\n')[0]+'\n|PAUSE:weight';
  await panel.click('Paste and preview');
  assert.match(panel.text,/weight query stopped first/);
  assert.match(panel.text,/check read access for Shortcuts/);
  assert.ok(!panel.button('Confirm import'));
  await panel.click('Cancel');
  panel.clipboard=fill.replace('|END','|PAUSE:exercise');
  await panel.click('Paste and preview');
  assert.match(panel.text,/shortcut stopped before this reading/);
  assert.match(panel.text,/Exercise minutes only \(7 days\)/);
  assert.doesNotMatch(panel.text,/outside the selected dates/);
  assert.equal(panel.requests.length,1);
  await panel.click('Confirm import');
  assert.equal(JSON.parse(panel.requests[1].body).snapshots[0].weightKg,68);
  assert.doesNotMatch(panel.requests[1].body,/DP5|exercise|coverage|interrupted/);
  assert.doesNotMatch(panel.text,/shortcut stopped before this reading/);
});

test('DP5 retains coverage, independent weights and edits through stage decisions and refresh',async t=>{
  const measurements=[
    {date:sample.date,weightKg:71.25,source:'manual'},
    {date:sample.date,weightKg:85,archived:true},
    {date:'2025-12-04',weightKg:93},
  ];
  const panel=await mount(t,{measurements,conflict:true});
  panel.clipboard=mixedSleep.replace('DP3','DP5').replace('15:00:00Z','15:00:00Z|daily|energy sleep weight');
  await panel.click('Paste and preview');
  assert.match(panel.text,/Separate manual entry · 71.25/);
  assert.doesNotMatch(panel.text,/85<small>|93<small>/);
  panel.classify('Test stage','asleep');
  panel.edit(energyLabel,'81.5');
  await panel.click('Confirm import');
  await panel.click('Refresh and review');
  assert.match(panel.text,/Skipped by the selected shortcut/);
  assert.match(panel.text,/The shortcut returned no readings/);
  assert.equal(panel.activity(energyLabel).props.value,'81.5');
  await panel.click('Confirm import');
  for (const call of panel.requests.filter(r=>r.body)) {
    assert.doesNotMatch(call.body,/71.25|weightKg|coverage|skipped|missing|Test stage/);
    assert.equal(JSON.parse(call.body).snapshots[0].sleepMinutes,120);
  }
  assert.match(panel.text,/Separate manual entry · 71.25/);
  assert.match(panel.text,/How to fill missing readings/);
  panel.clipboard=fill.replace('15:00:00Z','18:00:00Z').replace('|END','|exercise\n2025-12-05T05:00:00Z\n|\n12\n|END');
  await panel.click('Paste and preview');
  assert.equal(panel.activity(exerciseLabel).props.value,'12');
  assert.doesNotMatch(panel.text,/Separate manual entry|How to fill missing readings/);
  await panel.click('Confirm import');
  assert.doesNotMatch(panel.text,/Separate manual entry|How to fill missing readings/);
});

test('an unknown stage skips all sleep, preserves saved values and sends no raw data or classification', async t=>{
  const panel=await mount(t);
  panel.clipboard=raw({...sample,capturedAt:'2025-12-05T12:00:00Z'});
  await panel.click('Paste and preview');
  await panel.click('Confirm import');
  panel.clipboard=mixedSleep;
  await panel.click('Paste and preview');
  assert.match(panel.text,/All sleep is skipped/);
  assert.match(panel.text,/Nothing is sent until you confirm/);
  assert.match(panel.text,/Kept from /);
  assert.match(panel.text,/Test stage/);
  assert.equal(panel.requests.length,2);
  await panel.click('Confirm import');
  const body=panel.requests[2].body;
  assert.equal(JSON.parse(body).snapshots[0].activeKcal,123);
  assert.doesNotMatch(body,/sleepMinutes|Test stage|06:00|08:00|DP3|decision/);
  assert.match(panel.text,/7<small> h<\/small> 5<small> min<\/small>/);
  assert.doesNotMatch(panel.text,/Test stage/);
});

test('a sleep-only paste requires explicit local choices and never carries choices to another import',async t=>{
  const panel=await mount(t);
  panel.clipboard=onlySleep;
  await panel.click('Paste and preview');
  assert.match(panel.text,/no other readings to import/);
  assert.doesNotMatch(panel.text,/already saved/);
  assert.ok(!panel.button('Confirm import'));
  panel.classify('Test stage','exclude');
  assert.match(panel.text,/No sleep duration to import/);
  assert.ok(!panel.button('Confirm import'));
  panel.classify('Test stage','asleep');
  assert.match(panel.text,/2<small> h<\/small>/);
  await panel.click('Cancel');
  assert.doesNotMatch(panel.text,/Test stage/);
  await panel.click('Paste and preview');
  assert.ok(!panel.button('Confirm import'));
  panel.classify('Test stage','asleep');
  assert.equal(panel.requests.length,1);
  await panel.click('Confirm import');
  assert.equal(JSON.parse(panel.requests[1].body).snapshots[0].sleepMinutes,120);
  assert.doesNotMatch(panel.requests[1].body,/Test stage|asleep|exclude|decisions|DP3/);
});

test('sleep reclassification preserves corrections and validation through a health revision conflict',async t=>{
  const panel=await mount(t,{conflict:true});
  panel.clipboard=mixedSleep;
  await panel.click('Paste and preview');
  panel.edit(energyLabel,'-2');
  panel.classify('Test stage','asleep');
  assert.ok(panel.button('Confirm import').props.disabled);
  panel.edit(energyLabel,'86.5');
  panel.classify('Test stage','');
  assert.match(panel.text,/All sleep is skipped/);
  panel.classify('Test stage','asleep');
  await panel.click('Confirm import');
  await panel.click('Refresh and review');
  assert.match(panel.text,/Sleep recalculated/);
  assert.equal(panel.activity(energyLabel).props.value,'86.5');
  await panel.click('Confirm import');
  const row=JSON.parse(panel.requests[3].body).snapshots[0];
  assert.equal(row.sleepMinutes,120);
  assert.equal(row.activeKcal,86.5);
});

test('unsafe stage strings are hidden and never included in the upload',async t=>{
  const panel=await mount(t);
  panel.clipboard=mixedSleep.replace('Test stage','<unsafe-stage>');
  await panel.click('Paste and preview');
  assert.match(panel.text,/Check the stage names/);
  assert.doesNotMatch(panel.text,/unsafe-stage|<select/);
  await panel.click('Confirm import');
  assert.doesNotMatch(panel.requests[1].body,/unsafe-stage|sleepMinutes/);
});

test('DP3 activity is optional, guarded when blank or invalid, and saved only after reviewing the adjusted totals',async t=>{
  const panel=await mount(t,{conflict:true});
  panel.clipboard='  '+activityText;
  await panel.click('Paste and preview');
  assert.match(panel.text,/Check or adjust activity/);
  assert.match(panel.text,/Multiple sources/);
  assert.equal(panel.activity(energyLabel).props.value,'123');
  assert.ok(!panel.activity(exerciseLabel));
  assert.ok(!panel.button('Confirm import').props.disabled);
  for(const input of ['-12','1.2.3','40000','']) {
    panel.edit(energyLabel,input);
    assert.ok(panel.button('Confirm import').props.disabled);
    assert.match(panel.text,/role="alert"/);
  }
  assert.match(panel.text,/Keep at least one reading/);
  panel.edit(energyLabel,'85.5');
  assert.match(panel.text,/>85\.5<small>/);
  assert.equal(panel.requests.length,1);
  await panel.click('Confirm import');
  await panel.click('Refresh and review');
  assert.equal(panel.activity(energyLabel).props.value,'85.5');
  await panel.click('Confirm import');
  const payload=JSON.parse(panel.requests[3].body);
  assert.equal(payload.snapshots[0].activeKcal,85.5);
  assert.doesNotMatch(panel.requests[3].body,/DP3|exerciseMinutes/);
  assert.match(panel.text,/summary saved/);
});

test('DP3 skips an individually cleared field and preserves prior saved readings while accepting zero',async t=>{
  const panel=await mount(t);
  panel.clipboard=raw({...sample,capturedAt:'2025-12-05T13:00:00Z'});
  await panel.click('Paste and preview');
  await panel.click('Confirm import');
  panel.clipboard=activityText.replace('|END','|exercise\n2025-12-05T05:00:00Z\n|\n12\n|END');
  await panel.click('Paste and preview');
  assert.equal(panel.activity(exerciseLabel).props.value,'12');
  panel.edit(energyLabel,'');
  assert.match(panel.text,/Kept from /);
  assert.match(panel.text,/>68\.4<small>/);
  panel.edit(exerciseLabel,'0');
  await panel.click('Confirm import');
  const row=JSON.parse(panel.requests[2].body).snapshots[0];
  assert.ok(!('activeKcal' in row));
  assert.equal(row.exerciseMinutes,0);
  assert.match(panel.text,/>68\.4<small>/);
});

test('DP3 edits stay attached to the selected day and cannot bypass a different invalid day',async t=>{
  const panel=await mount(t);
  panel.clipboard=activityText.replace('2025-12-05T05','2025-12-04T05:00:00Z\n2025-12-05T05').replace('\n123','\n200\n123');
  const previous='2025-12-04 Active energy (kcal)';
  await panel.click('Paste and preview');
  panel.edit(previous,'');
  panel.edit(energyLabel,'91,5');
  assert.ok(panel.button('Confirm import').props.disabled);
  assert.equal(panel.activity(energyLabel).props.value,'91,5');
  panel.edit(previous,'185');
  await panel.click('Confirm import');
  const rows=JSON.parse(panel.requests[1].body).snapshots;
  assert.deepEqual(rows.map(row=>[row.date,row.activeKcal]),[['2025-12-04',185],['2025-12-05',91.5]]);
});

test('the iPhone text is converted on device, excluding all source names and raw intervals from the request',async t=>{
  const panel=await mount(t);
  panel.clipboard='DP1|2025-12-05T15:00:00.000Z\nsteps|2025-12-05T12:31:00.000Z|2025-12-05T12:33:00.000Z|100|example-device|count';
  await panel.click('Paste and preview');
  assert.equal(panel.requests.length,1);
  assert.doesNotMatch(panel.text,/example-device/);
  await panel.click('Confirm import');
  assert.equal(JSON.parse(panel.requests[1].body).snapshots[0].steps,100);
  assert.doesNotMatch(panel.requests[1].body,/DP1|example-device|12:31|12:33/);
});

test('denied clipboard access allows native paste, partial summaries and conflict recovery with another review', async t=>{
  const panel=await mount(t,{denyClipboard:true,conflict:true});
  await panel.click('Paste and preview');
  assert.match(panel.text,/textarea/);
  panel.paste(raw({...sample,steps:-1}));
  await panel.click('Preview summary');
  assert.ok(!panel.button('Confirm import'));
  panel.paste(raw());
  await panel.click('Preview summary');
  await panel.click('Confirm import');
  assert.match(panel.text,/changed elsewhere/);
  assert.ok(panel.button('Confirm import').props.disabled);
  await panel.click('Refresh and review');
  assert.match(panel.text,/Review the daily summary/);
  assert.equal(panel.requests.length,3);
  await panel.click('Confirm import');
  assert.equal(JSON.parse(panel.requests[3].body).expectedRevision,5);
  assert.match(panel.text,/summary saved/);
});

test('unauthenticated readers cannot import or auto-read the clipboard', async t=>{
  const panel=await mount(t,{auth:true});
  assert.match(panel.text,/Sign in and retry/);
  assert.ok(panel.button('Paste and preview').props.disabled);
  assert.equal(panel.reads,0);
  assert.equal(panel.requests.length,1);
});

test('a pasted setup URL explains how to recover without uploading the link or creating a preview', async t=>{
  const panel=await mount(t);
  assert.match(panel.text, /<details[^>]*open/);
  panel.clipboard=' \nhttps://example.invalid/#apple-health   \r\n';
  await panel.click('Paste and preview');
  assert.match(panel.text,/You pasted the setup link/);
  assert.match(panel.text,/wait for it to finish, then paste again without copying the link/);
  assert.doesNotMatch(panel.text,/example\.invalid|<details[^>]*open/);
  assert.ok(!panel.button('Confirm import'));
  assert.equal(panel.requests.length,1);
  panel.clipboard='DP2|2025-12-05T15:00:00Z\n|steps|1\n2025-12-05T11:00:00Z\n|\n2025-12-05T11:03:00Z\n|\n123\n|\nPrivate Device\n|END';
  await panel.click('Paste and preview');
  assert.doesNotMatch(panel.text,/You pasted the setup link/);
  assert.ok(panel.button('Confirm import'));
  assert.equal(panel.requests.length,1);
  await panel.click('Confirm import');
  assert.equal(JSON.parse(panel.requests[1].body).snapshots[0].steps,123);
  assert.doesNotMatch(panel.requests[1].body,/example\.invalid|Private Device|DP2|11:03/);
});

test('native paste also detects the copied page address in both locales', async t=>{
  const language=process.env.PANTRY_UI_LANGUAGE;
  process.env.PANTRY_UI_LANGUAGE='zh-CN';
  t.after(()=>{ if(language===undefined) delete process.env.PANTRY_UI_LANGUAGE; else process.env.PANTRY_UI_LANGUAGE=language; });
  const panel=await mount(t);
  await panel.click('手动粘贴');
  panel.paste('https://example.invalid/#apple-health  ');
  await panel.click('预览摘要');
  assert.match(panel.text,/粘贴的是安装用链接/);
  assert.match(panel.text,/不要再次复制链接/);
  assert.ok(!panel.button('确认导入'));
  assert.equal(panel.requests.length,1);
  panel.paste(fill.replace('|END','|PAUSE:exercise'));
  await panel.click('预览摘要');
  assert.match(panel.text,/快捷指令中断/);
  assert.match(panel.text,/仅锻炼分钟（近7天）/);
  assert.ok(panel.button('确认导入'));
  await panel.click('取消');
  await panel.click('手动粘贴');
  panel.paste(raw());
  await panel.click('预览摘要');
  assert.ok(panel.button('确认导入'));
});
