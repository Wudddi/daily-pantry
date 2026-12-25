import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { validateItem } from '../lib/inventory.mjs';
import { validateMeasurement, validateTrainingSession } from '../lib/health.mjs';
import { fixture, ID, DAY, AT } from './fixtures/sync-food-plan.mjs';

// Compile the real route and storage implementations against an in-memory
// conditional bucket. Nothing in this fixture reads or writes a hosted site.
const moduleURL = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const worker = moduleURL(`
  const records = new Map();
  let conflict = false;
  let writes = 0;
  export const reset = () => { records.clear(); conflict = false; writes = 0; };
  export const writeCount = () => writes;
  export const blockNextWrite = () => { conflict = true; };
  export const env = { BUCKET: {
    async get(key) {
      const record = records.get(key);
      return record ? { etag: record.etag, json: async () => JSON.parse(record.text) } : null;
    },
    async put(key, text, options) {
      writes++;
      if (conflict) { conflict = false; return null; }
      const old = records.get(key);
      if (old ? options.onlyIf.etagMatches !== old.etag : options.onlyIf.etagDoesNotMatch !== '*') return null;
      const record = { etag: 'v' + (Number(old?.etag.slice(1) ?? 0) + 1), text };
      records.set(key, record);
      return { etag: record.etag };
    },
  } };
`);
const compiled = new Map();
async function routeModule(relative) {
  if (compiled.has(relative)) return compiled.get(relative);
  const source = await readFile(new URL('../' + relative, import.meta.url), 'utf8');
  let js = ts.transpileModule(source, {
    fileName: relative, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const [, clause, spec] of js.matchAll(/from\s+(['"])([^'"]+)\1/g)) {
    let target = worker;
    if (spec !== 'cloudflare:workers') {
      assert.ok(spec.startsWith('@/lib/') || spec.startsWith('./'));
      const path = 'lib/' + spec.split('/').at(-1);
      target = spec.endsWith('.mjs') ? new URL('../' + path, import.meta.url).href : await routeModule(path + '.ts');
    }
    js = js.replaceAll(clause + spec + clause, JSON.stringify(target));
  }
  const url = moduleURL(js);
  compiled.set(relative, url);
  return url;
}
const { GET, POST } = await import(await routeModule('app/api/health/route.ts'));
const { POST: mcp } = await import(await routeModule('app/mcp/route.ts'));
const { env, reset, blockNextWrite, writeCount } = await import(worker);
const origin = 'https://test.invalid', actor = 'fixture';
const headers = { 'oai-authenticated-user-id': actor, 'content-type': 'application/json', origin };
const date = '2025-01-20', capturedAt = '2025-01-21T03:00:00Z';
const summary = { date, capturedAt, weightKg: 72, steps: 5297, activeKcal: 350, sleepMinutes: 428, exerciseMinutes: 35 };
const payload = { action: 'import_apple_health', operationId: 'fixture-import', expectedRevision: 0, snapshots: [summary] };
const post = (body = payload, h = {}) => POST(new Request(origin + '/api/health', {
  method: 'POST', headers: { ...headers, ...h }, body: JSON.stringify(body),
}));
const get = (owner = actor) => GET(new Request(origin + '/api/health', { headers: { 'oai-authenticated-user-id': owner } }));
async function rpc(name, args = {}) {
  const message = { jsonrpc: '2.0', id: 1, method: name ? 'tools/call' : 'tools/list', params: name ? { name, arguments: args } : {} };
  const res = await mcp(new Request(origin + '/mcp', { method: 'POST', headers, body: JSON.stringify(message) }));
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  return (await res.json()).result;
}

test('Apple Health import enforces the existing private identity, origin, data limits, R2 revision and account isolation', async () => {
  reset();
  assert.equal((await post(payload, { 'oai-authenticated-user-id': '' })).status, 401);
  assert.equal((await post(payload, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post(payload, { origin: '' })).status, 403);
  assert.equal((await post(payload, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal((await post(payload, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ ...payload, snapshots: [{ ...summary, samples: ['RAW'] }] })).status, 400);
  assert.equal(await env.BUCKET.get('health/v1/fixture.json'), null);
  const saved = await post();
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get('cache-control'), 'private, no-store');
  const receipt = await saved.json();
  assert.equal(receipt.state.operationIds, undefined);
  assert.equal(receipt.state.appleHealth[0].steps, 5297);
  assert.equal(receipt.state.revision, 1);
  assert.equal((await (await get('other')).json()).state.appleHealth, undefined);
  assert.deepEqual(await (await get()).json(), receipt);
  assert.deepEqual(await (await post()).json(), receipt);
  const newer = { ...payload, operationId: 'separate', snapshots: [{ date, capturedAt: '2025-01-21T03:15:00Z', steps: 5564 }] };
  assert.equal((await post(newer)).status, 409);
  blockNextWrite();
  assert.equal((await post({ ...newer, expectedRevision: 1 })).status, 409);
  assert.deepEqual(await (await get()).json(), receipt);
  assert.equal(await env.BUCKET.get('inventory/v1/fixture.json'), null);
});

test('MCP discovery and runtime separate imported readings from manual and Chat writes', async () => {
  reset();
  const { tools } = await rpc();
  const schema = name => tools.find(tool => tool.name === name).inputSchema.properties;
  assert.ok(schema('read_health_records').recordType.enum.includes('apple_health'));
  assert.ok(!tools.some(tool => tool.name === 'import_apple_health'));
  for (const [tool, field] of [['record_body_measurement', 'measurement'], ['record_training_session', 'session']]) {
    assert.deepEqual(schema(tool)[field].properties.source.enum, ['user_note', 'chat', 'manual']);
    const response = await rpc(tool, {
      operationId: 'reject-write', expectedRevision: 0,
      [field]: { id: 'example', date, source: 'apple_health', weightKg: 61, title: 'Example', status: 'completed' },
    });
    assert.equal(response.isError, true);
    assert.equal(response.structuredContent.status, 400);
  }
  assert.equal(await env.BUCKET.get('health/v1/fixture.json'), null);
});

test('the first MCP inventory page keeps health even for large paginated stock, later pages omit private context', async () => {
  reset();
  const items = Array.from({ length: 180 }, (_, i) => validateItem({
    id: 'fruit-' + i, name: 'Fruit ' + i + ' description'.repeat(9), category: 'fruit', unit: 'g', quantity: 100,
    notes: 'Test label '.repeat(50),
  }, capturedAt));
  const inventory = { schemaVersion: 1, revision: 5, updatedAt: capturedAt, preferences: [], plans: [], events: [], operationIds: [], items };
  await env.BUCKET.put('inventory/v1/fixture.json', JSON.stringify(inventory), { onlyIf: { etagDoesNotMatch: '*' } });
  assert.equal((await post()).status, 200);
  const first = await rpc('read_food_inventory', { limit: 100 });
  assert.equal(first.isError, false);
  const page = first.structuredContent;
  assert.equal(page.hasMore, true);
  assert.equal(page.planningInsights.available, true);
  assert.equal(page.planningInsights.inventoryRevision, inventory.revision);
  assert.equal(page.planningInsights.healthRevision, 1);
  assert.equal(page.healthContext.appleHealth.recentDays[0].exerciseMinutes, 35);
  assert.equal(JSON.parse(first.content[0].text).healthContext.appleHealth.recentDays[0].steps, 5297);
  assert.ok(first.content[0].text.indexOf('"appleHealth"') < first.content[0].text.indexOf('"items"'));
  assert.ok(page.items.every(item => item.textTruncated));
  assert.equal(page.healthContext.revision, 1);
  assert.equal(page.revision, 5);
  assert.ok(JSON.stringify(page.healthContext).length <= page.healthContext.charBudget);
  const next = await rpc('read_food_inventory', { expectedRevision: page.revision, cursor: page.nextCursor });
  assert.equal(next.isError, false);
  assert.equal(next.structuredContent.healthContext, undefined);
  assert.equal(next.structuredContent.planningInsights, undefined);
  const detail = await rpc('read_health_records', { from: date, to: date });
  assert.equal(detail.structuredContent.appleHealth[0].activeKcal, 350);
  const byId = await rpc('read_health_records', { recordType: 'apple_health', recordId: detail.structuredContent.appleHealth[0].id });
  assert.equal(byId.structuredContent.record.sleepMinutes, 428);
  assert.equal(byId.structuredContent.planningInsights, undefined);
  assert.deepEqual(await (await env.BUCKET.get('inventory/v1/fixture.json')).json(), inventory);
});

async function insights(targetDate = DAY, owner = actor) {
  const { GET: read } = await import(await routeModule('app/api/planning-insights/route.ts'));
  const request = new Request(origin + '/api/planning-insights?targetDate=' + encodeURIComponent(targetDate), {
    headers: owner ? { 'oai-authenticated-user-id': owner } : {},
  });
  const response = await read(request);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  return response;
}

function planningFixture() {
  const inventory = fixture();
  inventory.preferences.push('PRIVATE_PREFERENCE');
  inventory.plans[0].notes = 'PRIVATE_MENU_NOTE';
  const session = (id, day, status, reps) => validateTrainingSession({
    id, date: day, title: 'Fixture workout', status, notes: 'PRIVATE_WORKOUT_NOTE', sourceText: 'PRIVATE_WORKOUT_REPORT',
    exercises: [{ name: 'Demo row', equipment: 'Dumbbell', notes: 'PRIVATE_MOVEMENT_NOTE',
      sets: [{ weight: 10, unit: 'kg', reps, loadBasis: 'single_hand', kind: 'working', notes: 'PRIVATE_SET_NOTE', sourceText: 'PRIVATE_SET_REPORT' }] }],
  }, AT);
  const health = {
    schemaVersion: 1, revision: 20, updatedAt: AT, events: [], operationIds: [],
    sessions: [session('previous', '2026-02-10', 'completed', 7), session('target', DAY, 'planned', 10)],
    measurements: [validateMeasurement({ id: 'weight', date: DAY, weightKg: 71, condition: 'PRIVATE_CONDITION',
      notes: 'PRIVATE_MEASUREMENT_NOTE', sourceText: 'PRIVATE_MEASUREMENT_REPORT' }, AT)],
  };
  return { inventory, health };
}

// Replace only the in-memory fixtures to simulate a separate device saving records.
async function seedPlanning(records, owner = actor) {
  for (const [kind, data] of Object.entries(records)) {
    const key = kind + '/v1/' + owner + '.json';
    const current = await env.BUCKET.get(key);
    const onlyIf = current ? { etagMatches: current.etag } : { etagDoesNotMatch: '*' };
    assert.ok(await env.BUCKET.put(key, JSON.stringify(data), { onlyIf }));
  }
}

test('current stock, history and product lookup keep ID and revision without leaking meal or health context', async () => {
  reset();
  const { inventory, health } = planningFixture();
  const old = validateItem({ id: 'prior-lot', name: 'Fixture snack', category: 'prepared', quantity: 0, unit: 'g',
    aliases: ['Demo cookies'] }, AT);
  inventory.items.push(old);
  await seedPlanning({ inventory, health });
  const before = writeCount();
  const { tools } = await rpc();
  const schema = tools.find(tool => tool.name === 'read_food_inventory').inputSchema.properties;
  assert.deepEqual(schema.scope.enum, ['current', 'history', 'all']);
  assert.equal(schema.query.maxLength, 160);
  const read = async options => (await rpc('read_food_inventory', options)).structuredContent;
  const daily = await read({ targetDate: DAY });
  assert.equal(daily.scope, 'current');
  assert.equal(daily.capacity.total, inventory.items.length);
  assert.ok(daily.contextIncluded && daily.planningInsights.available);
  assert.ok(!daily.items.some(item => item.id === old.id));
  assert.equal((await read({ query: 'demo cookies' })).total, 0);
  for (const params of [{ scope: 'all', query: 'demo cookies' }, { scope: 'history' }]) {
    const found = await read({ ...params, expectedRevision: daily.revision });
    assert.equal(found.contextIncluded, false);
    assert.equal(found.items.find(item => item.id === old.id).restockMode, 'new_batch_only');
    assert.doesNotMatch(JSON.stringify(found), /PRIVATE_|"planningInsights"|"healthContext"|"preferences"|"dietContext"/);
  }
  const complete = await read({ itemId: old.id, expectedRevision: daily.revision });
  assert.deepEqual(JSON.parse(complete.text), old);
  assert.equal(writeCount(), before);
});

test('large inventory backups are isolated from normal writes and failed requests preserve all receipts', async () => {
  reset();
  const { GET: read, POST: save } = await import(await routeModule('app/api/inventory/route.ts'));
  const inventory = { schemaVersion: 1, revision: 5, updatedAt: AT, items: [], preferences: [], events: [], plans: [],
    operationIds: [], operationHistory: [{ id: 'archived-receipt', at: AT }], eventHistory: [{ id: 'original', detail: 'Original' }] };
  await seedPlanning({ inventory });
  const endpoint = origin + '/api/inventory';
  const items = Array.from({ length: 1000 }, (_, n) => validateItem({ id: 'demo-' + n, name: 'Lot ' + n,
    category: 'prepared', unit: 'g', quantity: n % 2 ? 20 : 0, notes: 'Fixture '.repeat(32) }, AT));
  const restore = { operationId: 'large', expectedRevision: 5, action: 'restore', items, preferences: [] };
  assert.ok(JSON.stringify(restore).length > 512000);
  const write = (value, fields = {}) => save(new Request(endpoint, { method: 'POST',
    headers: { ...headers, ...fields }, body: JSON.stringify(value) }));
  const mark = { 'x-pantry-restore': '1' };
  assert.equal((await write(restore)).status, 413);
  assert.equal((await write({ ...restore, action: 'consume' }, mark)).status, 400);
  assert.equal((await write(restore, { ...mark, origin: 'https://example.invalid' })).status, 403);
  blockNextWrite();
  assert.equal((await write(restore, mark)).status, 409);
  const stored = async () => (await env.BUCKET.get('inventory/v1/fixture.json')).json();
  assert.deepEqual(await stored(), inventory);
  const result = await write(restore, mark);
  assert.equal(result.status, 200);
  const saved = await result.json();
  assert.equal(saved.state.items.length, 1000);
  assert.equal(saved.state.operationHistory, undefined);
  assert.equal(saved.state.operationIds, undefined);
  const count = writeCount();
  assert.equal((await write(restore, mark)).status, 200);
  assert.equal(writeCount(), count);
  assert.deepEqual(await (await read(new Request(endpoint, { headers }))).json(), saved);
  const after = await stored();
  assert.deepEqual(after.operationHistory, inventory.operationHistory);
  assert.deepEqual(after.eventHistory, inventory.eventHistory);
  assert.equal(after.revision, 6);
});

test('planning insights require a valid date and signed-in owner with isolated read-only responses', async () => {
  reset();
  const original = planningFixture(), other = planningFixture();
  other.health.sessions = [];
  other.health.revision = 55;
  other.inventory.revision = 99;
  await seedPlanning(original);
  await seedPlanning(other, 'other');
  const before = writeCount();
  assert.equal((await insights(DAY, '')).status, 401);
  assert.equal((await insights('2026-02-30')).status, 400);
  assert.equal((await insights('tomorrow')).status, 400);
  const privateResult = await insights(DAY, 'other');
  assert.equal(privateResult.status, 200);
  const body = await privateResult.json();
  assert.equal(body.inventoryRevision, 99);
  assert.equal(body.healthRevision, 55);
  assert.equal(body.guidance.trainingStatus, 'none');
  assert.doesNotMatch(JSON.stringify(body), /PRIVATE_/);
  assert.equal(writeCount(), before);
});

test('web and Chat read the same fresh planning insights without copying notes, mutating records or repeating context', async t => {
  reset();
  // Feb 13 in Toronto, Feb 14 in UTC. The selected plan is Feb 12.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-02-14T02:00:00Z') });
  const state = planningFixture();
  const { tools } = await rpc();
  assert.ok(tools.find(tool => tool.name === 'read_health_records').inputSchema.properties.targetDate);
  for (const change of ['initial', 'health', 'inventory']) {
    if (change === 'initial') await seedPlanning(state);
    if (change === 'health') {
      state.health.sessions[1].status = 'completed';
      state.health.revision++;
      await seedPlanning({ health: state.health });
    }
    if (change === 'inventory') {
      state.inventory.revision++;
      await seedPlanning({ inventory: state.inventory });
    }
    const status = state.health.sessions[1].status;
    const before = writeCount();
    const response = await insights();
    assert.equal(response.status, 200);
    const expected = await response.json();
    assert.equal(expected.available, true);
    assert.equal(expected.asOf, DAY);
    assert.equal(expected.targetDate, DAY);
    assert.equal(expected.inventoryRevision, state.inventory.revision);
    assert.equal(expected.healthRevision, state.health.revision);
    assert.equal(expected.guidance.trainingStatus, status);
    assert.equal(expected.guidance.meal, 'training');
    assert.ok(['review', 'compare', 'baseline'].includes(expected.guidance.training));
    assert.equal(expected.energy.available, true);
    assert.equal(expected.energy.basis, 'reported_food_only');
    assert.ok(Array.isArray(expected.recovery.signals));
    assert.equal(expected.strength.comparisons.length, status === 'completed' ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(expected), /PRIVATE_|"notes"|"sourceText"|"operationIds"/);
    const future = await (await insights('2026-02-14')).json();
    assert.equal(future.asOf, '2026-02-13');
    assert.equal(future.guidance.trainingStatus, 'none');
    for (const [name, args] of [
      ['read_food_inventory', { targetDate: DAY, limit: 1 }],
      ['read_health_records', { targetDate: DAY, limit: 1 }],
      ['read_food_plan_edit_context', { planId: ID, mealIds: ['breakfast'] }],
      ['read_planning_memory', { date: DAY }],
      ['check_food_plan', { planId: ID, expectedRevision: state.inventory.revision }],
    ]) {
      const result = await rpc(name, args);
      assert.equal(result.isError, false, name + ': ' + (result.isError ? result.content[0].text : ''));
      const page = result.structuredContent;
      assert.deepEqual(page.planningInsights, expected, name);
      assert.deepEqual(JSON.parse(result.content[0].text).planningInsights, expected, name);
      if (args.limit === 1) {
        assert.ok(page.hasMore && page.nextCursor);
        const next = await rpc(name, { ...args, cursor: page.nextCursor,
          ...(name === 'read_food_inventory' ? { expectedRevision: page.revision } : {}) });
        assert.equal(next.isError, false);
        assert.equal(next.structuredContent.planningInsights, undefined);
        assert.equal(JSON.parse(next.content[0].text).planningInsights, undefined);
      }
    }
    const detail = await rpc('read_health_records', { recordType: 'session', recordId: 'target' });
    const aim = { weightGoal: 'maintain', foodKcalRange: [1800, 2100] };
    const meal = await rpc('check_food_plan', { ...aim, planId: ID, expectedRevision: state.inventory.revision, trainingTime: '12:00' });
    const training = await rpc('read_health_records', { ...aim, targetDate: DAY });
    assert.deepEqual(meal.structuredContent.planningInsights.guidance.goal, { ...aim, direction: null, food: null });
    assert.deepEqual(training.structuredContent.planningInsights.guidance.goal, meal.structuredContent.planningInsights.guidance.goal);
    assert.equal(meal.structuredContent.trainingMeals.trainingTime, '12:00');
    assert.equal(meal.structuredContent.planningInsights.guidance.trainingTime, '12:00');
    assert.equal((await rpc('read_health_records', { targetDate: '2026-04-31' })).structuredContent.status, 400);
    assert.equal(detail.isError, false);
    assert.equal(detail.structuredContent.record.notes, 'PRIVATE_WORKOUT_NOTE');
    assert.equal(detail.structuredContent.planningInsights, undefined);
    assert.equal(writeCount(), before);
    for (const [kind, data] of Object.entries(state)) {
      assert.deepEqual(await (await env.BUCKET.get(kind + '/v1/fixture.json')).json(), data);
    }
  }
});
