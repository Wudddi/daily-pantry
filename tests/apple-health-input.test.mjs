import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseAppleHealth } from '../lib/apple-health-input.mjs';
import { applyHealthMutation } from '../lib/health.mjs';
import templates from '../lib/apple-shortcut.json' with { type: 'json' };

const at = '2025-06-21T15:00:00.000-04:00';
const read = (...rows) => parseAppleHealth(['DP1|' + at, ...rows].join('\r\n'));
const recording = (key, start, end, value, unit, source = 'Test Watch') =>
  [key, '2025-06-21T' + start + ':00-04:00', '2025-06-21T' + end + ':00-04:00', value, source, unit].join('|');

test('the signed English and Chinese downloads retain the reviewed bytes', () => {
  const expected = {
    en: '26e4af927fe7d97735204fefc4aa879c1719e82c166cf965f9363a0fdf4a4ed8',
    'zh-CN': '0bfd134c0724093494f225d14c008d38c3363afc29c9e4d886e0a5e7d61bf799',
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
