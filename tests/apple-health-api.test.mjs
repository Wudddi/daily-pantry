import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { validateItem } from '../lib/inventory.mjs';

// Compile the real route and storage implementations against an in-memory
// conditional bucket. Nothing in this fixture reads or writes a hosted site.
const moduleURL = source => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const worker = moduleURL(`
  const records = new Map();
  let conflict = false;
  export const reset = () => { records.clear(); conflict = false; };
  export const blockNextWrite = () => { conflict = true; };
  export const env = { BUCKET: {
    async get(key) {
      const record = records.get(key);
      return record ? { etag: record.etag, json: async () => JSON.parse(record.text) } : null;
    },
    async put(key, text, options) {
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
const { env, reset, blockNextWrite } = await import(worker);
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
  const detail = await rpc('read_health_records', { from: date, to: date });
  assert.equal(detail.structuredContent.appleHealth[0].activeKcal, 350);
  const byId = await rpc('read_health_records', { recordType: 'apple_health', recordId: detail.structuredContent.appleHealth[0].id });
  assert.equal(byId.structuredContent.record.sleepMinutes, 428);
  assert.deepEqual(await (await env.BUCKET.get('inventory/v1/fixture.json')).json(), inventory);
});
