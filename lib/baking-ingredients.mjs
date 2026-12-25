// A planning hint about a product's identity. Storage category, availability,
// quantity, nutrition and accounting all continue to come from its saved record.
const ingredientCategories = new Set(['baking', 'condiment', 'staple', 'protein', 'dessert', 'other']);
const specificPantryCategories = new Set(['baking', 'pickled', 'spice', 'dried_goods']);
const normalize = value => typeof value === 'string'
  ? value.normalize('NFKC').toLowerCase().replace(/[-‐‑–—]/gu, ' ').trim()
  : '';

const identities = [
  ['leavener', /\bbaking (?:soda|powder)\b|\bsodium bicarbonate\b|泡打粉|发酵粉|小苏打/u],
  ['yeast', /\b(?:baker['’]?s |active dry |instant |quick rise |rapid rise |dry )?yeast\b|酵母/u],
  ['gelling_agent', /\b(?:unflavou?red gelatine?|gelatine? (?:\w+ ){0,3}unflavou?red|(?:plain|powdered|leaf|sheet) gelatine?|gelatine? (?:powder|sheets?)|agar agar)\b|^gelatine?$|吉利丁|(?:无味|食用)明胶|明胶粉|琼脂粉/u],
  ['matcha', /\bmatcha\b|抹茶粉|^抹茶$/u],
  ['chocolate', /\b(?:dark|white|milk|baking|baker['’]?s|unsweetened|bittersweet|semisweet|semi sweet) chocolate\b|\b(?:chocolate|chocolaty) (?:baking )?(?:chips?|chunks?|bars?|wafers?|discs?|buttons?|callets?)\b|\b(?:butterscotch|chocolate) baking chips\b|^chocolate$|巧克力|黑巧/u],
  ['cocoa', /\b(?:cocoa|cacao) powder\b|\b(?:unsweetened|natural|baking|dutch(?: process(?:ed)?)?) (?:cocoa|cacao)\b|^(?:cocoa|cacao)$|可可粉/u],
  ['butter', /\bbutter\b|黄油|奶油块|牛油磚|牛油砖/u],
  ['flour', /\bflour\b|面粉|低筋粉|高筋粉|中筋粉|面包粉|蛋糕粉|糯米粉/u],
  ['starch', /\b(?:corn|potato|tapioca|wheat|arrowroot) ?starch\b|淀粉|太白粉/u],
  ['sweetener', /\b(?:granulated|icing|powdered|caster|castor|brown|yellow|coconut|cane) sugar\b|^sugar$|\b(?:erythritol|allulose|stevia|sucralose|sweetener)\b|代糖|砂糖|黄糖|糖粉|赤藓糖醇|阿洛酮糖|甜菊糖|三氯蔗糖/u],
  ['vanilla', /\bvanilla (?:extract|essence|paste|beans?)\b|香草(?:精|荚|膏)/u],
];

// Remove expressions where the apparent finished food actually names the type
// of flour or chocolate. Do not classify a finished product by its flavor.
function describesAnotherProduct(label) {
  const product = label.replace(/\b(?:bread|pastry|cake) flour\b|\b(?:whole )?milk chocolate\b/gu, ' ')
    .replace(/面包(?:用)?粉|蛋糕(?:用)?粉|牛奶巧克力/gu, ' ')
    .replace(/\s*\(for (?:baking|brownies|cakes|cookies)[^)]*\)|\((?:用于|用做|适用)[^)]*\)/gu, ' ');
  return /\b(?:mochi|cookies?|cakes?|biscuits?|brownies?|muffins?|croissants?|pastries|pastry|breads?|buns?|waffles?|pancakes?|cereal|granola|popcorn|gelato|ice cream|yogurt|yoghurt|pudding|truffles?|drinks?|latte|sauces?|dressings?|pickles?|pickled|mustard|soup|curry|noodles?|frosting|spread|chicken|shrimps?|fish|protein (?:bars?|powder)|(?:cake|baking|beverage|dessert) mix)\b/u.test(product)
    || /蛋糕|曲奇|饼干|布朗尼|巴斯克|面包|可颂|麦片|燕麦片|酸奶|冰淇淋|布丁|饮料|拿铁|调味酱|辣酱|酱菜|腌菜|芥末|咖喱|蛋白棒|蛋白粉|预拌粉/u.test(product)
    || /\u5e74\u7cd5|\u9ebb\u7cec/u.test(product)
    || /\b(?:peanut|nut|almond|cashew|sunflower|pumpkin|seed|apple|cocoa|cacao|garlic|herb) butter\b|\bnutritional yeast\b|\b(?:hot chocolate|hot cocoa|chocolate milk|chocolate covered|butter flavou?red|butter beans?|flour tortillas?|garlic butter)\b|酵母片|营养酵母|可可脂|花生酱|坚果酱|蒜香黄油|巧克力牛奶|巧克力酱/u.test(product);
}

function classifyLabel(label) {
  if (describesAnotherProduct(label)) return null;
  return identities.find(([, pattern]) => pattern.test(label))?.[0] ?? null;
}

export function bakingIngredientKind(item) {
  if (item?.categoryPinned === true && item.category !== 'baking') return null;
  if (!ingredientCategories.has(item?.category)) return null;
  const name = normalize(item.name);
  if (describesAnotherProduct(name)) return item.category === 'baking' ? 'other_baking' : null;
  const kind = classifyLabel(name);
  if (kind) return kind;
  for (const alias of Array.isArray(item.aliases) ? item.aliases : []) {
    const aliasKind = classifyLabel(normalize(alias));
    if (aliasKind) return aliasKind;
  }
  return item.category === 'baking' ? 'other_baking' : null;
}

// An explicit specific category always wins. Only legacy products with clear
// ingredient names are grouped automatically. Inspecting ingredient lists would
// turn a prepared dish containing a spice into the spice itself.
const driedGoods = /\b(?:dried|dehydrated) (?:shiitake|porcini|oyster|black|wood ear|morel|sea|kelp|wakame|nori|mushrooms?|fungus|fungi|seaweed)\b|\b(?:dried (?:small )?shrimp|bonito flakes|kombu|wakame|nori sheets)\b|干香菇|香菇干|干木耳|干银耳|干海带|海带干|干紫菜|紫菜干|干裙带菜|虾皮|海米/u;
const pickledVegetables = /\b(?:pickles?|gherkins?|kimchi|sauerkraut)\b|\bpickled (?:cucumbers?|cabbage|onions?|radish(?:es)?|peppers?|beets?|turnips?|vegetables?|beans?|garlic|ginger)\b|泡菜|咸菜|腌菜|酸菜|榨菜|雪菜|酸黄瓜|腌黄瓜|腌萝卜|糖蒜/u;
const drySeasonings = /\b(?:basil|oregano|thyme|rosemary|sage|cumin|paprika|turmeric|coriander|cinnamon|cloves|nutmeg|anise|cardamom|allspice|sumac|saffron|marjoram|tarragon|parsley|bay leaves|black pepper|white pepper|cayenne pepper|peppercorns?|chili flakes?|chilli flakes?|curry powder|garlic powder|onion powder|ginger powder|five spice|mixed herbs|herbes de provence|spice blend|dip seasoning|seasoning powder)\b|罗勒|牛至|百里香|迷迭香|孜然|姜黄粉|肉桂|丁香|肉豆蔻|八角|豆蔻|花椒|胡椒(?:粉|粒)|辣椒(?:粉|碎)|咖喱粉|蒜粉|洋葱粉|姜粉|五香粉|香叶|调味粉|蘸料粉|干碟(?:粉)?/u;
const finishedPantryProduct = /\b(?:sauces?|dressings?|soups?|stews?|pastas?|noodles?|chips?|crackers?|sandwich(?:es)?|flavou?red|marinade|oil|vinegar|mustard|relish|mix for|seasoning for)\b|酱汁|沙拉酱|调味汁|薯片|饼干|三明治|风味|腌制料|酸菜鱼|榨菜肉丝|汤料|蘸料|精油|辣椒油|罗勒酱/u;

function pantryGroupForLabel(label, storedCategory) {
  if (driedGoods.test(label)) return 'dried_goods';
  if (storedCategory !== 'condiment') return null;
  if (pickledVegetables.test(label)) return 'pickled';
  if (drySeasonings.test(label) || /混合香草|\bitalian (?:herb )?seasoning\b/u.test(label)) return 'spice';
  return null;
}

export function effectivePantryCategory(item) {
  const category = item?.category;
  if (item?.categoryPinned === true || specificPantryCategories.has(category)) return category;
  if (bakingIngredientKind(item)) return 'baking';
  if (!['condiment', 'vegetable', 'other'].includes(category)) return category;
  const name = normalize(item.name);
  if (isPantryDish(name)) return category;
  const group = pantryGroupForLabel(name, category);
  if (group) return group;
  for (const alias of Array.isArray(item.aliases) ? item.aliases : []) {
    const label = normalize(alias);
    if (isPantryDish(label)) continue;
    const aliasGroup = pantryGroupForLabel(label, category);
    if (aliasGroup) return aliasGroup;
  }
  return category;
}

function isPantryDish(label) {
  return finishedPantryProduct.test(label.replace(/蘸料粉|干碟蘸料/gu, ''));
}

// Ingredient-name searches keep their product-specific meaning. These terms
// instead request ingredients suitable for a baking task or a named dessert.
export function isBakingQuery(query) {
  const value = normalize(query);
  return /^(?:(?:home )?baking(?: (?:ingredients?|supplies|materials|pantry))?|(?:chocolate |banana |matcha )*(?:brownies?|basque(?: cheesecake)?|cheesecakes?)(?: (?:recipe|ingredients?))?)$/u.test(value)
    || /^(?:烘焙(?:用料|原料|材料|食材)?|(?:香蕉|巧克力|黑巧|可可|抹茶|迷你)*(?:布朗尼|巴斯克(?:芝士蛋糕)?)(?:配方|原料|材料|食材)?)$/u.test(value);
}
