import test from 'node:test';
import assert from 'node:assert/strict';
import { bakingIngredientKind, effectivePantryCategory, isBakingQuery } from '../lib/baking-ingredients.mjs';

const item = (name, category = 'condiment', extra = {}) => ({ name, category, ...extra });

test('English and Chinese product identities identify recipe ingredients across stored categories', () => {
  for (const [name, category, kind] of [
    ['Sea Salted Butter', 'protein', 'butter'],
    ['发酵无盐黄油', 'condiment', 'butter'],
    ['70% Cocoa Dark Chocolate Chips', 'dessert', 'chocolate'],
    ['黑巧克力豆', 'other', 'chocolate'],
    ['Unsweetened Cocoa Powder', 'condiment', 'cocoa'],
    ['Cocoa Powder (for brownies)', 'other', 'cocoa'],
    ['有机抹茶粉', 'condiment', 'matcha'],
    ['全麦面包粉', 'staple', 'flour'],
    ['Cake Flour', 'staple', 'flour'],
    ['Vanilla Bean Paste', 'other', 'vanilla'],
    ['Quick-Rise Yeast', 'condiment', 'yeast'],
    ['Baking Soda', 'condiment', 'leavener'],
    ['马铃薯淀粉', 'condiment', 'starch'],
    ['Unflavored Gelatin', 'other', 'gelling_agent'],
    ['Gelatine Original Unflavoured', 'condiment', 'gelling_agent'],
    ['Soft Yellow Sugar', 'condiment', 'sweetener'],
    ['Stevia packets', 'condiment', 'sweetener'],
  ]) {
    assert.equal(bakingIngredientKind(item(name, category)), kind, name);
    assert.equal(effectivePantryCategory(item(name, category)), 'baking', name);
  }
  assert.equal(bakingIngredientKind(item('Batch A', 'other', { aliases: ['可可粉'] })), 'cocoa');
  assert.equal(bakingIngredientKind(item('Specialty nibs', 'baking')), 'other_baking');
});

test('finished foods, flavored foods and incidental references never become baking ingredients', () => {
  for (const name of ['Cocoa Butter', 'Hot Cocoa Mix', 'Chocolate Milk', 'Chocolate Covered Almonds',
    'Dark Chocolate Brownie Mix', 'Cocoa Protein Powder', 'Matcha Latte', 'Butter Croissant', 'Nut Butter',
    'Cocoa Roasted Almonds', 'Dill Pickle Chips', '含可可粉的布朗尼', '蒜香黄油酱', '抹茶味酸奶', 'Nutritional Yeast']) {
    assert.equal(bakingIngredientKind(item(name)), null, name);
  }
  for (const name of ['Matcha mochi', 'Dark Chocolate Mochi', '\u9ed1\u5de7\u70e4\u5e74\u7cd5']) {
    const dessert = item(name, 'dessert', { aliases: ['chocolate chips'] });
    assert.equal(bakingIngredientKind(dessert), null);
    assert.equal(effectivePantryCategory(dessert), 'dessert');
  }
  assert.equal(bakingIngredientKind(item('Chocolate chip cookie', 'dessert', { aliases: ['chocolate chips'] })), null);
  for (const category of ['supplement', 'prepared', 'bread', 'pickled', 'spice', 'dried_goods']) {
    assert.equal(bakingIngredientKind(item('Cocoa Powder', category)), null, category);
  }
  assert.equal(bakingIngredientKind(item('Vegetable blend', 'other', { ingredients: 'butter', notes: 'try in a brownie' })), null);
});

test('specific categories, manual choices and unambiguous legacy pantry products have stable display groups', () => {
  for (const [name, from, to] of [
    ['French Herb Mustard', 'condiment', 'condiment'], ['Spiced Pickle Relish', 'condiment', 'condiment'],
    ['Dill Pickles', 'condiment', 'pickled'], ['韩式泡菜', 'condiment', 'pickled'], ['Pickled Beet Salad Dressing', 'condiment', 'condiment'],
    ['Jamaican Style Curry Powder', 'condiment', 'spice'], ['Rubbed Basil', 'condiment', 'spice'],
    ['Paprika', 'condiment', 'spice'], ['Curry Sauce', 'condiment', 'condiment'],
    ['Italian Herb Seasoning', 'condiment', 'spice'], ['香辣干碟蘸料', 'condiment', 'spice'],
    ['Dried Shiitake Mushrooms', 'vegetable', 'dried_goods'], ['干木耳', 'other', 'dried_goods'],
    ['Fresh Mushrooms', 'vegetable', 'vegetable'], ['Dried Cranberries', 'fruit', 'fruit'],
    ['Dark Chocolate', 'spice', 'spice'], ['Kimchi', 'other', 'other'],
  ]) assert.equal(effectivePantryCategory(item(name, from)), to, name);
  const pinned = item('Dutch Cocoa Powder', 'condiment', { categoryPinned: true });
  assert.equal(effectivePantryCategory(pinned), 'condiment');
  assert.equal(bakingIngredientKind(pinned), null);
  assert.equal(effectivePantryCategory(item('Batch X', 'condiment', { aliases: ['黑胡椒粒'] })), 'spice');
});

test('recipe searches recognize dish and usage names without broadening searches for an individual product', () => {
  for (const query of ['Baking Ingredients', 'baking', 'banana brownies', 'Basque cheesecake ingredients', '布朗尼配方', '烘焙原料', '抹茶巴斯克']) {
    assert.equal(isBakingQuery(query), true, query);
  }
  for (const query of ['baking soda', 'butter', '烘焙巧克力', '酸黄瓜', 'brownie protein bar', '']) {
    assert.equal(isBakingQuery(query), false, query);
  }
});
