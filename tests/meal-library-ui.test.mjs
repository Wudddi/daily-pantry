import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { canonicalLocalDate } from '../lib/calendar-date.mjs';
import { buildMealLibrary } from '../lib/meal-library.mjs';

const source = await readFile(new URL('../app/meal-library.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/import\s+["'][^"']+\.css["'];?/g, '')
  .replace(/(?<=^import[^\n]*)from\s+(["'])([^"']+)\1/gm, (_match, _quote, specifier) => {
    const url = specifier.startsWith('@/') ? new URL('../' + specifier.slice(2), import.meta.url).href : import.meta.resolve(specifier);
    return 'from ' + JSON.stringify(url);
  });
const { default: MealLibrary } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));

function fixture() {
  const items = [
    { id: 'flour', name: 'Oat flour', unit: 'g', quantity: 80, status: 'available', planningIntent: { kind: 'reserve', note: 'For pancakes' } },
    { id: 'milk', name: 'Milk', quantity: 350, unit: 'ml', status: 'available' },
  ];
  return { items, plans: [{
    id: 'day', format: 'meals_v1', date: canonicalLocalDate(), inventoryAccounting: 'pending_reconciliation',
    accountingIssues: [{ itemId: 'milk', code: 'ACTUAL_QUANTITY_UNKNOWN' }],
    meals: [{ slot: 'breakfast', state: 'completed',
      actualRecipeGroups: [{ name: 'Oat cake', portion: 0.5, actualEntryIds: ['line-flour', 'line-milk'] }],
      actualEntries: items.map(item => ({ ...item, itemId: item.id, id: 'line-' + item.id, quantity: 25 })),
    }],
  }] };
}

function render(state, busy = false, date) {
  return renderToStaticMarkup(React.createElement(MealLibrary, {
    state, busy, date, mutate: async () => { throw Error('Rendering must never edit a meal.'); },
  }));
}

test('familiar meals disclose exact recipe servings, use restrictions and unreliable stock', () => {
  const state = fixture();
  const html = render(state, true);
  assert.match(html, /<details><summary>/);
  assert.match(html, /Half portion/);
  assert.match(html, /For pancakes/);
  assert.match(html, /Check stock/);
  assert.match(html, /25 mL/);
  assert.match(html, /aria-label="Add to favorites · Oat cake" aria-pressed="false" disabled/);
  assert.match(html, /aria-label="Hide from familiar meals · Oat cake"/);
  state.items[0].planningIntent.until = canonicalLocalDate();
  assert.match(render(state, false, canonicalLocalDate()), /For pancakes/);
  assert.doesNotMatch(render(state, false, '9999-12-31'), /For pancakes/);
});

test('saved meal choices and the empty state are visible without a write', () => {
  const state = fixture();
  const [meal] = buildMealLibrary(state);
  let html = render({ ...state, planningMemory: { mealChoices: { [meal.key]: 'favorite' } } });
  assert.match(html, /aria-label="Remove from favorites · Oat cake" aria-pressed="true"/);
  assert.match(html, /Favorites \(1\)/);
  html = render({ ...state, planningMemory: { mealChoices: { [meal.key]: 'hidden' } } });
  assert.match(html, /Hidden meals \(1\)/);
  assert.doesNotMatch(html, /Oat cake/);
  assert.match(render({}), /Report a completed meal/);
});
