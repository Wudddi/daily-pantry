import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { reviewPlanFeedback } from '../lib/plan-feedback.mjs';

const source = await readFile(new URL('../app/plan-feedback.tsx', import.meta.url), 'utf8');
const module = ts.transpileModule(source + '\nexport {FeedbackEditor};', {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/import\s+["'][^"']+\.css["'];?/g, '')
  .replace(/(?<=^import[^;\n]*\s)from\s+(["'])([^"']+)\1/gm, (_match, _quote, specifier) =>
    'from ' + JSON.stringify(specifier.startsWith('@/') ? new URL('../' + specifier.slice(2), import.meta.url).href : import.meta.resolve(specifier)));
const { default: PlanFeedback, FeedbackEditor } = await import('data:text/javascript;base64,' + Buffer.from(module).toString('base64'));
const items = [{ id: 'flour', name: 'Cake flour', category: 'baking' }, { id: 'milk', name: 'Milk', category: 'protein' }];
const oldAmount = { itemId: 'flour', name: 'Cake flour', quantity: 45, unit: 'g' };
const change = { kind: 'amount', slot: 'snack', before: oldAmount, after: { ...oldAmount, quantity: 25 } };
const edit = day => ({ key: 'edit-' + day, date: '2026-02-' + day, scope: 'observation', changes: [change] });
const memory = { feedbackEntries: [edit('11'), edit('10')] };
const now = '2026-02-11T18:00:00Z';
const render = (planningMemory, date = '2026-02-11') => renderToStaticMarkup(React.createElement(PlanFeedback, {
  state: { items, planningMemory }, date, busy: false, mutate: () => assert.fail('Rendering must never write feedback'),
}));

test('menu feedback presents distinct-day suggestions, recent amounts and separate review controls', () => {
  const copy = structuredClone(memory);
  assert.match(render(undefined), /After you adjust a saved menu/);
  const html = render(memory);
  assert.match(html, /2 menu days with this change/);
  assert.match(html, /Snack · Cake flour 45 g → 25 g/);
  assert.match(html, /Dismiss suggestion/);
  assert.match(html, /Set preference/);
  assert.match(html, /Forget edit/);
  assert.doesNotMatch(html, /Preferences in effect/);
  assert.deepEqual(memory, copy);
});

test('reviewed patterns stay out of the suggestion queue and temporary notes expire on the right date', () => {
  const review = { key: 'pattern-edit-11-0', decision: 'accept', scope: 'phase', wording: 'Small batch for one' };
  const saved = reviewPlanFeedback(memory, review, now);
  const html = render(saved, '2026-02-24');
  assert.match(html, /Temporary preference/);
  assert.match(html, /Through 2026-02-24/);
  assert.match(html, /Small batch for one/);
  assert.match(html, /Forget preference/);
  assert.doesNotMatch(html, /Repeated changes|Set preference/);
  assert.doesNotMatch(render(saved, '2026-02-25'), /Small batch for one/);
  assert.doesNotMatch(render(reviewPlanFeedback(memory, { ...review, decision: 'dismiss' }, now)), /Dismiss suggestion/);
});

test('the editor starts with an editable short-term observation and offers only valid scopes', () => {
  const editor = source => renderToStaticMarkup(React.createElement(FeedbackEditor, {
    source, items, busy: false, onSave: () => assert.fail('Rendering must never save'), onCancel() {},
  }));
  const html = editor(edit('11'));
  assert.match(html, /value="phase" selected/);
  assert.match(html, /14 days if blank/);
  assert.match(html, /This menu date only · 2026-02-11/);
  assert.match(html, /Ongoing preference/);
  assert.match(html, /Ingredient purpose/);
  assert.match(html, /Snack · Cake flour 45 g → 25 g/);
  const timeOnly = editor({ ...edit('11'), changes: [{ kind: 'time', slot: 'dinner', after: { name: '19:30' } }] });
  assert.match(timeOnly, /Dinner · Unscheduled → 19:30/);
  assert.doesNotMatch(timeOnly, /Ingredient purpose/);
});
