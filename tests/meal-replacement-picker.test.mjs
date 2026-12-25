import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { uiText } from '../lib/ui-language.mjs';

// Exercise the real picker handlers with local state. No browser or inventory writes.
const moduleUrl = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
const hooks = moduleUrl(`
  let cells, index;
  export function begin(values) { cells = values; index = 0; }
  export function useState(value) {
    const slot = index++, state = cells;
    if (!(slot in state)) state[slot] = value;
    return [state[slot], next => { state[slot] = next; }];
  }
  export function useRef(value) { return cells[index++] ??= { current: value }; }
  export const useEffect = () => {}, useId = () => 'heading', useMemo = fn => fn();
`);
const { begin } = await import(hooks);
const code = ts.transpileModule(await readFile(new URL('../app/meal-inventory-picker.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText.replace(/import\s+["'][^"']+\.css["'];?/g, '')
  .replace(/from\s+['"]([^'"]+)['"]/g, (_, name) => 'from ' + JSON.stringify(name === 'react' ? hooks
    : name.startsWith('@/') ? new URL('../' + name.slice(2), import.meta.url).href : import.meta.resolve(name)));
const Picker = (await import(moduleUrl(code))).default;
const descendants = node => Array.isArray(node) ? node.flatMap(descendants)
  : node?.props ? [node, ...descendants(node.props.children)] : [];
const update = (control, value) => control.props.onChange({ target: { value } });
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture(onSave = async () => true) {
  const food = (id, extra = {}) => ({ id, name: id, status: 'available', quantity: 10, unit: 'g', category: 'protein', ...extra });
  const cells = [], saves = [], mutations = [], closes = [];
  const props = {
    plan: { id: 'menu', status: 'draft', meals: [{ id: 'meal', slot: 'lunch', state: 'reserved' }] },
    revision: 1, mealId: 'meal', busy: false, onClose: () => closes.push(true),
    items: [food('original'), food('bread', { unit: '袋', gramsPerUnit: 250, aliases: ['Loaf'],
      nutrition: { basisAmount: 100, basisUnit: 'g', kcal: 200, protein: 5, carbs: 30, fat: 2, source: 'label' } }),
    food('milk', { unit: 'ml' }), food('empty', { quantity: 0 }), food('vitamin', { category: 'supplement' }),
    food('pending', { status: 'pending' }), food('old', { status: 'archived' })],
    replacement: { name: 'Original food', itemId: 'original', onSave: input => { saves.push(input); return onSave(); } },
    mutate: async (...args) => { mutations.push(args); return false; },
  };
  function render() {
    begin(cells);
    const nodes = descendants(Picker(props));
    return {
      choices: nodes.filter(node => Object.hasOwn(node.props, 'aria-pressed')),
      search: nodes.find(node => node.props.type === 'search'),
      amount: nodes.find(node => node.props.type === 'number'),
      unit: nodes.find(node => node.type === 'select'),
      submit: nodes.find(node => node.props.className === 'button primary'),
      alert: nodes.find(node => node.props.role === 'alert'),
      text: nodes.flatMap(node => node.props.children).filter(value => typeof value === 'string' || typeof value === 'number').join(''),
    };
  }
  return { props, render, saves, closes, mutations };
}

test('replacement excludes the original and unavailable foods, searches aliases and submits the explicit display unit once', async () => {
  const { props, render, saves, closes, mutations } = fixture();
  const before = structuredClone(props.items);
  assert.deepEqual(render().choices.map(node => node.key), ['bread', 'milk']);
  assert.ok(render().text.includes(uiText('Replace food')));
  assert.ok(render().text.includes('Original food'));
  update(render().search, 'LOAF');
  assert.deepEqual(render().choices.map(node => node.key), ['bread']);
  render().choices[0].props.onClick();
  assert.equal(render().amount.props.value, '');
  assert.equal(render().unit.props.value, 'g');
  assert.equal(render().submit.props.disabled, true);
  update(render().amount, '125');
  assert.ok(render().text.includes('250'), 'nutrition preview uses half the 250 g bag');
  const submit = render().submit;
  assert.equal(submit.props.disabled, false);
  submit.props.onClick();
  submit.props.onClick();
  await flush();
  assert.deepEqual(saves, [{ itemId: 'bread', quantity: 125, unit: 'g' }]);
  assert.deepEqual(mutations, []);
  assert.equal(closes.length, 1);
  assert.deepEqual(props.items, before);
});

test('replacement clears amounts across unit, food and search changes, and preserves unconfirmed input', async () => {
  const { props, render, saves, closes, mutations } = fixture(async () => false);
  props.replacement.itemId = null;
  assert.ok(render().choices.some(node => node.key === 'original'));
  render().choices[0].props.onClick();
  update(render().amount, '125');
  update(render().unit, '袋');
  assert.equal(render().amount.props.value, '');
  update(render().amount, '0.5');
  render().submit.props.onClick();
  await flush();
  assert.ok(render().alert);
  assert.equal(render().amount.props.value, '0.5');
  render().choices.find(node => node.key === 'milk').props.onClick();
  assert.equal(render().amount.props.value, '');
  assert.equal(render().unit, undefined);
  update(render().amount, '180');
  update(render().search, 'missing');
  assert.equal(render().amount, undefined);
  assert.equal(render().submit.props.disabled, true);
  assert.deepEqual(saves, [{ itemId: 'bread', quantity: 0.5, unit: '袋' }]);
  assert.deepEqual(mutations, []);
  assert.deepEqual(closes, []);
});

test('invalid amounts, unavailable items and blocked menus cannot submit or fall through to addition', async () => {
  const { props, render, saves, mutations, closes } = fixture();
  render().choices[0].props.onClick();
  const blocked = () => {
    const button = render().submit;
    assert.equal(button.props.disabled, true);
    button.props.onClick();
  };
  for (const value of ['', '-1', '0', 'NaN', '0.000000001', '1e10']) {
    update(render().amount, value);
    blocked();
  }
  update(render().amount, '100');
  props.busy = true; blocked();
  props.busy = false;
  props.plan.status = 'closed_with_actuals'; blocked();
  props.plan.status = 'draft';
  props.replacement.itemId = 'bread'; blocked();
  props.replacement.itemId = 'original';
  props.items[1].status = 'archived'; blocked();
  props.items[1].status = 'available';
  props.replacement.onSave = undefined; blocked();
  await flush();
  assert.deepEqual([saves, mutations, closes], [[], [], []]);
});
