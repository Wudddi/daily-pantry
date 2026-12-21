import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseAppleHealth, parseAppleHealthImport } from '../lib/apple-health-input.mjs';
import { applyHealthMutation } from '../lib/health.mjs';
import templates from '../lib/apple-shortcut.json' with { type: 'json' };

const at = '2025-06-21T15:00:00.000-04:00';
const read = (...rows) => parseAppleHealth(['DP1|' + at, ...rows].join('\r\n'));
const recording = (key, start, end, value, unit, source = 'Test Watch') =>
  [key, '2025-06-21T' + start + ':00-04:00', '2025-06-21T' + end + ':00-04:00', value, source, unit].join('|');

const bulk = (...blocks) => ['DP2|' + at, ...blocks, '|END'].join('\r\n');
const batch = (kind, ...columns) => '|' + kind + '|' + columns[0].length + '\n'
  + columns.map(column => column.join('\n')).join('\n|\n');

const v3 = (...blocks) => ['DP3|' + at, ...blocks, '|END'].join('\n');
const columns = (kind, ...lists) => '|' + kind + '\n' + lists.map(list=>list.join('\n')).join('\n|\n');
const v5 = (scope, ...blocks) => ['DP5|' + at + '|' + scope, ...blocks, '|END'].join('\n');

test('weekly weight and exercise recovery only imports the last seven Toronto dates, without carry-forward', () => {
  const midnight = day => '2025-06-' + day + 'T00:00:00-04:00';
  const dates = Array.from({length:8}, (_, i) => midnight(14 + i));
  const payload = v5('week|weight exercise',
    columns('weight', [at,midnight(21),midnight(19),midnight(15),midnight(14)], ['69.15 kg','70','154 lb','71.3 公斤','71']),
    columns('exercise', dates, ['51','30','0','15.5','300 秒','1 小时 2 分钟','1 hr, 7 min','20 min']));
  const { snapshots, coverage } = parseAppleHealthImport(payload);
  assert.deepEqual(coverage,{weight:'received',exercise:'received'});
  assert.deepEqual(snapshots.map(d=>d.date),dates.slice(1).map(date=>date.slice(0,10)));
  assert.deepEqual(snapshots.map(d=>d.weightKg),[71.3,undefined,undefined,undefined,69.85,undefined,69.15]);
  assert.deepEqual(snapshots.map(d=>d.exerciseMinutes),[30,0,15.5,5,62,67,20]);
  assert.equal(snapshots.every(d=>Object.keys(d).every(k=>['date','capturedAt','weightKg','exerciseMinutes'].includes(k))),true);
});

test('v5 reports skipped, missing, and out-of-range readings locally without inventing any zeros', () => {
  const older = columns('weight',['2025-06-19T17:00:00-04:00'],['66.6']);
  const energy = columns('energy',[at],['58']);
  const daily = parseAppleHealthImport(v5('daily|energy weight',energy,older));
  assert.deepEqual(daily.coverage,{weight:'outside',exercise:'skipped'});
  assert.equal(daily.snapshots.length,1);
  assert.equal(daily.snapshots[0].weightKg,undefined);
  assert.equal(daily.snapshots[0].exerciseMinutes,undefined);
  const retry = parseAppleHealthImport(v5('week|weight exercise',older));
  assert.deepEqual(retry.coverage,{weight:'received',exercise:'missing'});
  assert.equal(retry.snapshots[0].date,'2025-06-19');
  assert.equal(retry.snapshots[0].weightKg,66.6);
  assert.deepEqual(parseAppleHealthImport(v5('week|exercise')),{
    coverage:{weight:'skipped',exercise:'missing'},snapshots:[],unrecognizedSleep:[]});
  assert.throws(()=>parseAppleHealth(v5('week|exercise')),/No recent/);
});

test('only explicit v5 checkpoints recover earlier complete blocks and never authorize the pending fields', () => {
  const earlier = columns('weight',[at],['72']);
  const activity = columns('energy',[at],['141']);
  const pause = (kind, text) => text.replace('|END','|PAUSE:' + kind);
  const first = pause('weight',v5('daily|energy weight exercise',activity));
  const second = pause('exercise',v5('week|weight exercise',earlier));
  assert.deepEqual(parseAppleHealthImport(first).coverage,{weight:'interrupted',exercise:'interrupted'});
  assert.equal(parseAppleHealthImport(first).snapshots[0].activeKcal,141);
  assert.deepEqual(parseAppleHealthImport(second).coverage,{weight:'received',exercise:'interrupted'});
  assert.equal(parseAppleHealthImport(second).snapshots[0].weightKg,72);
  assert.throws(()=>parseAppleHealth(first));
  for (const broken of [first.replace('|PAUSE:weight',''),first.replace('PAUSE:weight','PAUSE:unknown'),
    pause('weight',v5('week|weight',earlier)),pause('exercise',v5('week|weight')),
    pause('weight',v5('week|weight exercise',columns('exercise',[at],['12']))),
    v5('week|exercise',earlier),v5('week|energy',activity),v5('wrong|exercise'),v5('daily|steps steps'),
    v5('daily|weight',earlier,earlier),v5('week|exercise',columns('exercise',[at],['1 hr 72 min'])),
    pause('weight',v3(activity))]) assert.throws(()=>parseAppleHealthImport(broken));
});

test('weekly fill and replay preserve manual weight and existing sleep, energy and steps for Chat', () => {
  const apply = (state,raw) => applyHealthMutation(state,{action:'import_apple_health',operationId:'v5-'+state.revision,
    expectedRevision:state.revision,snapshots:parseAppleHealthImport(raw).snapshots});
  const state = {schemaVersion:1,revision:0,measurements:[],sessions:[],events:[],operationIds:[]};
  const first = apply(state, v3(columns('energy',[at],['100']),columns('steps',[at],[at],['93'],['Watch']),
    columns('sleep',['2025-06-21T02:00:00-04:00'],['2025-06-21T09:00:00-04:00'],['核心睡眠'])));
  const manual = applyHealthMutation(first,{action:'upsert_measurement',expectedRevision:first.revision,operationId:'manual-day',
    measurement:{id:'manual-record',source:'manual',date:'2025-06-21',weightKg:65}});
  const fill = v5('week|weight exercise',columns('weight',[at],['66']),columns('exercise',[at],['34'])).replace('15:00:00','15:01:00');
  const saved = apply(manual,fill);
  assert.strictEqual(apply(saved,fill),saved);
  const [day]=saved.appleHealth;
  assert.deepEqual([day.weightKg,day.exerciseMinutes,day.activeKcal,day.steps,day.sleepMinutes],[66,34,100,93,420]);
  assert.equal(saved.measurements[0].weightKg,65);
  assert.equal(saved.sessions.length,0);
  assert.doesNotMatch(JSON.stringify(saved),/DP5|coverage|PAUSE:|Watch/);
});

test('v4 reads Simplified Chinese sleep stages overnight and excludes time awake or in bed', () => {
  const f = hour => '2025-06-21T0' + hour + ':00:00-04:00';
  const before = '2025-06-20T23:00:00-04:00';
  const result = parseAppleHealthImport(v3(columns('sleep',
    [before,before,f(1),f(2),f(3),f(4),f(5)], [f(8),f(1),f(2),f(3),f(4),f(6),f(7)],
    ['在床上时间','核心睡眠','深度睡眠','清醒','快速动眼睡眠','核心睡眠','快速动眼睡眠']),
    columns('energy',[f(0)],['115'])));
  assert.deepEqual(result, {unrecognizedSleep:[], snapshots:[{date:'2025-06-21',
    capturedAt:'2025-06-21T19:00:00.000Z',activeKcal:115,sleepMinutes:420}]});
});

test('recognized sleep aliases use full labels and keep awake codes and in-bed intervals out', () => {
  const stage = value=>recording('sleep','03:00','03:30',value,'');
  for (const value of ['快速眼动睡眠','快速動眼期','快速眼動期','已入睡（快速动眼睡眠）','睡眠：核心睡眠',
    '深層睡眠','REM Sleep','Asleep (REM)','Asleep - Unspecified','HKCategoryValueSleepAnalysisAsleepDeep',
    'HKCategoryValueSleepAnalysis.asleepCore','1','3','4.0','5']) {
    assert.equal(read(stage(value))[0].sleepMinutes,30,value);
  }
  for (const value of ['清醒時間','臥床時間','躺在床上','在床上时间','HKCategoryValueSleepAnalysisInBed',
    'HKCategoryValueSleepAnalysisAwake','Time in Bed','0','2.0']) {
    assert.equal(read(stage(value),recording('weight','04:00','04:00','71','kg'))[0].sleepMinutes,undefined,value);
  }
});

test('unclassified sleep never saves a partial night or erases a prior reading in any supported format', () => {
  const first='2025-06-21T05:00:00Z', middle='2025-06-21T06:00:00Z', end='2025-06-21T07:00:00Z';
  const stages=[[first,middle],[middle,end],['Core','Test stage']];
  const raw = v3(columns('weight',[end],['71']),columns('sleep',...stages));
  const store = {schemaVersion:1,revision:0,measurements:[],sessions:[],events:[]};
  const apply=(state,snapshots)=>applyHealthMutation(state,{action:'import_apple_health',
    expectedRevision:state.revision,operationId:'unknown-sleep-'+state.revision,snapshots});
  const prior=apply(store,[{date:'2025-06-21',capturedAt:'2025-06-21T15:00:00Z',sleepMinutes:496}]);
  for (const text of [raw, bulk(batch('weight',[end],['71']),batch('sleep',...stages)),
    ['DP1|'+at,recording('weight','03:00','03:00','71','kg'),recording('sleep','01:00','02:00','Core',''),
      recording('sleep','02:00','03:00','Test stage','')].join('\n')]) {
    const {snapshots,unrecognizedSleep}=parseAppleHealthImport(text);
    assert.deepEqual(unrecognizedSleep,['Test stage']);
    assert.equal(snapshots.length,1);
    assert.equal(Object.hasOwn(snapshots[0],'sleepMinutes'),false);
    const saved=apply(prior,snapshots);
    assert.equal(saved.appleHealth[0].sleepMinutes,496);
    assert.equal(saved.appleHealth[0].earlierAsOf.sleepMinutes,'2025-06-21T15:00:00.000Z');
    assert.equal(saved.appleHealth[0].weightKg,71);
    assert.doesNotMatch(JSON.stringify(saved),/Test stage/);
    assert.throws(()=>parseAppleHealth(text),/stage/);
  }
  const confirm = decision=>parseAppleHealthImport(raw,new Map([['Test stage',decision]]));
  assert.equal(confirm(true).snapshots[0].sleepMinutes,120);
  assert.equal(confirm(false).snapshots[0].sleepMinutes,60);
  assert.deepEqual(parseAppleHealthImport(raw).unrecognizedSleep,['Test stage']);
});

test('sleep-only review waits for all choices and protects against unsafe or excessive labels',()=>{
  const f='2025-06-21T05:00:00Z', t='2025-06-21T06:00:00Z';
  const incoming=labels=>v3(columns('sleep',labels.map(()=>f),labels.map(()=>t),labels));
  const raw=incoming(['Test stage','Test stage','Not asleep']);
  const decisions=new Map([['Test stage',true]]);
  assert.deepEqual(parseAppleHealthImport(raw,decisions),{snapshots:[],unrecognizedSleep:['Not asleep']});
  decisions.set('Not asleep',false);
  assert.equal(parseAppleHealthImport(raw,decisions).snapshots[0].sleepMinutes,60);
  decisions.set('Test stage',false);
  assert.deepEqual(parseAppleHealthImport(raw,decisions),{snapshots:[],unrecognizedSleep:[]});
  for(const label of ['<img>','a'.repeat(120),'a@b.com','\u202ePrivate','https://example.invalid','-1']) {
    assert.deepEqual(parseAppleHealthImport(incoming([label]),new Map([['',true],[label,true]])),{snapshots:[],unrecognizedSleep:['']});
  }
  assert.deepEqual(parseAppleHealthImport(incoming(['a','b','c','d','e','f','g'])).unrecognizedSleep,['a','b','c','d','e','']);
  assert.throws(()=>parseAppleHealthImport(raw.replace('|END','')),/incomplete/);
  assert.throws(()=>parseAppleHealthImport(raw.replace(f,'broken')),/time zone/);
  assert.throws(()=>parseAppleHealthImport('[]'));
});

test('v3 uses each daily activity total once, retaining time-based overlap handling for steps', () => {
  const day='2025-06-21T04:00:00Z', prior='2025-06-20T04:00:00Z', previous='2025-06-19T04:00:00Z';
  const from='2025-06-21T08:00:00-04:00', to='2025-06-21T09:00:00-04:00';
  const result=parseAppleHealth(v3('',columns('energy',[day, prior, previous],['230.3 千卡','677','280']),
    columns('exercise',[prior,day],['44','21 分钟']),columns('weight',[from],['72.1']),
    columns('steps',[from,from],[to,to],['2,200','2,000'],['iPhone','Watch']),
    columns('sleep',['2025-06-20T23:30:00-04:00'],[from],['核心睡眠'])));
  const capturedAt='2025-06-21T19:00:00.000Z';
  assert.deepEqual(result,[{date:'2025-06-20',capturedAt,activeKcal:677,exerciseMinutes:44},
    {date:'2025-06-21',capturedAt,steps:2000,weightKg:72.1,activeKcal:230.3,exerciseMinutes:21,sleepMinutes:510}]);
});

test('v3 skip and energy-only imports preserve each other and never add the activity twice', () => {
  const day='2025-06-21T04:00:00Z';
  const energy=v3(columns('energy',[day],['252']));
  const first=v3(columns('exercise',[day],['24']),columns('weight',[at],['75.5']));
  const initial={schemaVersion:1,revision:0,measurements:[],sessions:[],events:[]};
  const apply=(state, text)=>applyHealthMutation(state,{action:'import_apple_health',expectedRevision:state.revision,
    operationId:'only-'+state.revision,snapshots:parseAppleHealth(text)});
  const later=energy.replace('15:00:00','15:10:00');
  const state=apply(apply(apply(initial,first),later),later.replace('15:10:00','15:20:00'));
  assert.equal(state.appleHealth.length,1);
  const [row]=state.appleHealth;
  assert.deepEqual([row.activeKcal,row.exerciseMinutes,row.weightKg,row.steps],[252,24,75.5,null]);
  assert.equal(row.earlierAsOf.weightKg,'2025-06-21T19:00:00.000Z');
  assert.equal(row.earlierAsOf.exerciseMinutes,row.earlierAsOf.weightKg);
});

test('v4 can skip exercise, then fill just that field without replacing any other reading', () => {
  const start='2025-06-21T04:00:00Z', end='2025-06-21T12:00:00Z';
  const other=v3(columns('weight',[end],['74']),columns('steps',[start],[end],['1350'],['Watch']),
    columns('energy',[start],['211']),columns('sleep',[start],[end],['Asleep']));
  const only=v3(columns('exercise',[start],['20 min'])).replace('15:00:00','15:15:00');
  const initial={schemaVersion:1,revision:0,measurements:[],sessions:[],events:[]};
  const apply=(state,text)=>applyHealthMutation(state,{action:'import_apple_health',expectedRevision:state.revision,
    operationId:'skip-exercise-'+state.revision,snapshots:parseAppleHealth(text)});
  const first=apply(initial,other);
  assert.equal(first.appleHealth[0].exerciseMinutes,null);
  const second=apply(first,only);
  const last=apply(second,other.replace('15:00:00','15:30:00'));
  for (const state of [second,last]) {
    assert.equal(state.appleHealth.length,1);
    const [day]=state.appleHealth;
    assert.deepEqual([day.weightKg,day.steps,day.activeKcal,day.sleepMinutes,day.exerciseMinutes],[74,1350,211,480,20]);
  }
  assert.equal(last.appleHealth[0].earlierAsOf.exerciseMinutes,'2025-06-21T19:15:00.000Z');
});

test('v3 rejects duplicate totals, missing values, broken delimiters and ungrouped blocks',()=>{
  const day='2025-06-21T04:00:00Z';
  const energy=columns('energy',[day],['100']);
  for(const bad of [v3(energy,energy),v3(columns('energy',[day,at],['100','110'])),
    v3(columns('exercise',[day],[])),v3(batch('energy',[day],['100'])),
    v3(energy).replace('|END',''),v3(columns('energy',[day],[at],['123'],['Watch'])),
    v3(columns('steps',[day],['123'])),v3(columns('weight',[day,at],['70'])),
    bulk(energy)]) assert.throws(()=>parseAppleHealth(bad));
});

test('v2 typed columns preserve overlapping intervals, wake date, units and the latest weight', () => {
  const first = '2025-06-21T11:00:00Z', last = '2025-06-21T12:00:00Z';
  const days = parseAppleHealth(bulk(
    batch('weight', [first,last], ['75.5','75.2 kg']),
    batch('steps', [first,first], [last,last], ['2,600','3,000'], ['iPhone','Watch']),
    batch('energy', [first], [last], ['65.2'], ['Watch']),
    batch('exercise', [first], [last], ['32'], ['Watch']),
    batch('sleep', ['2025-06-20T23:00:00-04:00'], [first], ['核心睡眠'])));
  assert.deepEqual(days, [{date:'2025-06-21',capturedAt:'2025-06-21T19:00:00.000Z',
    weightKg:75.2, steps:3000, activeKcal:65.2, exerciseMinutes:32, sleepMinutes:480}]);
});

test('v2 handles a large batch with no loop in Shortcuts, allowing missing metrics and grouped digits', () => {
  const time=i=>new Date(Date.parse('2025-06-21T04:00:00Z')+i*10000).toISOString();
  const list = Array.from({length:4000},(_,i)=>i);
  const steps = batch('steps',list.map(time),list.map(i=>time(i+1)),list.map(()=>1),list.map(()=>'iPhone'));
  const [day] = parseAppleHealth(bulk('',steps.replace('4000\n','4,000\n'),''));
  assert.equal(day.steps,4000);
  assert.equal(day.activeKcal,undefined);
  assert.equal(day.weightKg,undefined);
});

test('v2 rejects a truncated result, mismatched values, unexpected sections or duplicate queries', () => {
  const weights = batch('weight',[at,at],[78,80]);
  for (const invalid of [bulk(weights).replace('|END',''),bulk(weights).replace('\n80',''),
    bulk(weights,weights), bulk(weights.replace('|2','|1')),bulk('|unknown|1\n100'),
    bulk(batch('energy',[at],[at],[],['10'])),bulk(weights,'|')]) {
    assert.throws(()=>parseAppleHealth(invalid),/incomplete/);
  }
});

test('the signed English and Chinese downloads retain the reviewed bytes', () => {
  const expected = {
    en: 'd6181cbcedbb41f763647b75e726a01b9b4b46b08719a6f103bbc532c59fabc6',
    'zh-CN': '1145cff64f214f13452a571d50c3f4b352d198de5dc93890c68e3a5661cb4d40',
  };
  for (const [lang, sha] of Object.entries(expected)) {
    const bytes = Buffer.from(templates[lang].base64, 'base64');
    assert.equal(bytes.subarray(0, 4).toString(), 'AEA1');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha);
    assert.equal(templates[lang].sha256, sha);
  }
});

test('five localized readings produce only the daily summary, including sleep by wake day', () => {
  const input = read('',
    recording('weight','05:00','05:00','79','公斤'),
    recording('weight','06:00','06:00','77.6 kg','kg'),
    recording('steps','06:00','07:00','1,200','步'),
    recording('energy','06:00','07:00','418.4','kJ'),
    recording('exercise','06:00','07:00','30 分钟','min'),
    'sleep|2025-06-20T22:00:00-04:00|2025-06-21T08:00:00-04:00|卧床|Test|',
    'sleep|2025-06-20T22:30:00-04:00|2025-06-20T23:50:00-04:00|核心睡眠|Test|',
    'sleep|2025-06-20T23:50:00-04:00|2025-06-21T00:10:00-04:00|Awake|Test|',
    recording('sleep','00:10','07:10','Asleep (Core)',''),
    recording('sleep','00:20','01:20','REM',''));
  assert.deepEqual(input, [{date:'2025-06-21',capturedAt:'2025-06-21T19:00:00.000Z',
    weightKg:77.6, steps:1200, activeKcal:100, exerciseMinutes:30, sleepMinutes:500}]);
  const state = applyHealthMutation({schemaVersion:1,revision:0,measurements:[],sessions:[],events:[]},
    {action:'import_apple_health',expectedRevision:0,operationId:'import-test',snapshots:input});
  assert.doesNotMatch(JSON.stringify(state),/Test Watch|DP1|06:00:00-04/);
});

test('overlapping sources contribute once, retaining the phone-only part and the latest weight', () => {
  const row = recording('steps','07:00','08:00','500','count');
  const [day] = read(row,row,recording('steps','06:00','08:00','1400','count','iPhone'),
    recording('weight','06:00','06:00','154','lb'),recording('energy','11:00','11:01','0,125','kcal'));
  assert.equal(day.steps,1200);
  assert.equal(day.weightKg,69.85);
  assert.equal(day.activeKcal,0.13);
  assert.equal(day.exerciseMinutes,undefined);
});

test('Toronto midnight clips rolling queries, splits a crossing interval and handles both DST transitions', () => {
  for (const [date,previous,utc] of [['2025-03-09','2025-03-08','05'],['2025-11-02','2025-11-01','04']]) {
    const start=Date.parse(date+'T'+utc+':00:00Z');
    const iso=n=>new Date(start+n*60000).toISOString();
    const data=parseAppleHealth(['DP1|'+iso(460),'steps|'+iso(-15)+'|'+iso(15)+'|600|demo|steps',
      'weight|'+iso(-1600)+'|'+iso(-1600)+'|50|demo|kg',
      'sleep|'+iso(-60)+'|'+iso(360)+'|Asleep|demo|'].join('\n'));
    assert.deepEqual(data.map(d=>[d.date,d.steps,d.sleepMinutes,d.weightKg]),[[previous,300,undefined,undefined],[date,300,420,undefined]]);
  }
});

test('invalid samples or extra fields cannot be accidentally uploaded, and blanks never become zero', () => {
  for (const row of ['weight|invalid|invalid|55|Test|kg',recording('weight','01:00','01:00','140 lb','kg'),
    recording('exercise','12:00','10:00','1','min'),recording('energy','09:00','10:00','','kcal'),
    recording('weight','12:00','12:00','71',''),recording('steps','10:00','11:00','20.5','count'),
    recording('sleep','02:00','02:30','unknown',''),recording('sleep','02:00','02:30','In Bed','')]) {
    assert.throws(()=>read(row));
  }
  assert.throws(()=>parseAppleHealth('x'.repeat(2*1024*1024+1)),/2 MB/);
  assert.throws(()=>parseAppleHealth(JSON.stringify({date:'2025-06-21',capturedAt:at,steps:10,source:'private'})),/unrecognized fields/);
  assert.throws(()=>parseAppleHealth('DP1|2025-06-21\n'));
});
