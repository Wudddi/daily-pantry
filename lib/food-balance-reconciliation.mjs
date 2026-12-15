import { unitLabel } from './english-display.mjs';
import { dailyMenuAccountingPlan, torontoLocalDate } from './daily-menu-settlement.mjs';

const rows = value => Array.isArray(value) ? value : [];
const clone = value => structuredClone(value);
const round = value => Math.round((value + Number.EPSILON) * 1e6) / 1e6;
const MAX = 1_000_000_000;
const validAmount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX;
const validDate = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const validId = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 100;
function fail(message, status = 400, code = 'INVALID_FOOD_BALANCE_RECONCILIATION') { throw Object.assign(new Error(message), { status, code }); }
const entries = plan => [...rows(plan.meals), ...rows(plan.supplementDoses)].flatMap(entity => rows(entity.actualEntries));
const itemLines = (lines, itemId) => rows(lines).filter(line => line.itemId === itemId);
const reviewable = new Set(['BALANCE_COVERAGE_REQUIRES_REVIEW', 'BASELINE_REQUIRES_REVIEW', 'UNIT_CONFLICT',
  'ATOMIC_ACCOUNTING_PENDING', 'ITEM_UNAVAILABLE', 'INSUFFICIENT_STOCK']);
const packageUnits = new Set(['袋', '包', '罐', '个']);

// Bind a no-movement decision to the exact facts, including the meal. A later
// report, deletion or automatic remainder must never reuse an old decision.
function foodEvidence(plan, itemId) {
  return rows(plan.meals).flatMap(meal => itemLines(meal.actualEntries, itemId)
    .map(line => [meal.id, line.id, line.quantity, line.unit]))
    .sort((a, b) => a[1] === b[1] ? 0 : a[1] < b[1] ? -1 : 1);
}
function reviewableEvidence(plan, itemId, projected) {
  const evidence = foodEvidence(plan, itemId);
  if (!evidence.length || plan.format !== 'meals_v1' || plan.foodAccounting !== 'actual_only'
    || plan.legacyReservations || plan.allocationAdjustments?.[itemId]
    || rows(plan.supplementDoses).some(dose => dose.itemId === itemId || itemLines(dose.actualEntries, itemId).length)
    || !evidence.every(([meal, id, amount, unit]) => validId(meal) && validId(id) && validAmount(amount) && validId(unit))
    || new Set(evidence.map(row => row[3])).size !== 1
    || (plan.dailySettlement?.source === 'automatic_menu' && (plan.dailySettlement.date !== plan.date || !Array.isArray(plan.dailySettlement.plannedMeals)))
    || JSON.stringify(evidence) !== JSON.stringify(foodEvidence(projected ?? dailyMenuAccountingPlan(plan), itemId))) return null;
  return evidence;
}
function snapshot(value, id) {
  return { accountedDebits: clone(itemLines(value.accountedDebits, id)), items: clone(itemLines(value.items, id)),
    inventoryAccounting: value.inventoryAccounting, accountingIssues: clone(rows(value.accountingIssues)),
    ...(value.accountingWarnings ? { accountingWarnings: clone(value.accountingWarnings) } : {}),
    ...(value.dailySettlement ? { dailySettlementAccounting: value.dailySettlement.accounting } : {}) };
}
function clearItemIssues(plan, itemId, at) {
  plan.accountingIssues = rows(plan.accountingIssues).filter(issue => issue.itemId !== itemId);
  plan.inventoryAccounting = plan.accountingIssues.length ? 'pending_reconciliation' : 'settled';
  if (plan.dailySettlement?.source === 'automatic_menu') {
    const foodIds = new Set(rows(dailyMenuAccountingPlan(plan).meals).flatMap(meal => [...rows(meal.plannedItems), ...rows(meal.actualEntries)]).map(entry => entry.itemId).filter(Boolean));
    plan.dailySettlement.accounting = plan.accountingIssues.some(issue => foodIds.has(issue.itemId)) ? 'pending_reconciliation' : 'settled';
    plan.dailySettlement.lastReconciledAt = at;
    if (plan.dailySettlement.accounting === 'settled' && !plan.dailySettlement.settledAt) plan.dailySettlement.settledAt = at;
  }
  plan.updatedAt = at;
}

/** Only explicit historical actuals are eligible. This is independent of
 * physical calibration, which still requires every plan and compatible units. */
export function pendingFoodReviews(state, at = new Date().toISOString()) {
  const byId = new Map(), today = torontoLocalDate(at);
  for (const plan of rows(state?.plans)) {
    if (plan.inventoryAccounting !== 'pending_reconciliation') continue;
    const issues = rows(plan.accountingIssues), projected = dailyMenuAccountingPlan(plan);
    for (const id of new Set(issues.map(issue => issue.itemId).filter(Boolean))) {
      const item = rows(state.items).find(row => row.id === id);
      if (!item || item.category === 'supplement') continue;
      const review = byId.get(id) ?? { item, canConfirm: ['available', 'depleted'].includes(item.status), days: [] };
      const evidence = reviewableEvidence(plan, id, projected), actuals = foodEvidence(plan, id);
      const credit = itemLines(plan.accountedDebits, id), saved = itemLines(plan.items, id);
      const codes = issues.filter(issue => issue.itemId === id).map(issue => issue.code);
      const quantity = evidence ? round(evidence.reduce((total, row) => total + row[2], 0)) : null;
      const unit = evidence?.[0][3] ?? null;
      const prior = credit[0];
      // Keep the ordinary review strict. A separate explicit decision may keep
      // a package count for weighed food; it cannot provide a conversion ratio.
      if (!validId(plan.id) || !validDate(plan.date) || plan.date >= today || !codes.every(code => reviewable.has(code))
        || !evidence || !validAmount(quantity)
        || credit.length > 1 || saved.length !== credit.length
        || prior && (!validAmount(prior.quantity) || !validId(prior.unit) || prior.unit !== saved[0].unit || prior.quantity !== saved[0].quantity)) review.canConfirm = false;
      review.days.push({ planId: plan.id, date: plan.date, codes, quantity, unit,
        credited: prior ? { quantity: prior.quantity, unit: prior.unit } : null, actualEntryIds: actuals.map(row => row[1]) });
      byId.set(id, review);
    }
  }
  for (const review of byId.values()) {
    const ids = review.days.flatMap(day => day.actualEntryIds);
    if (new Set(ids).size !== ids.length || new Set(review.days.map(day => day.planId)).size !== review.days.length) review.canConfirm = false;
    const { item } = review;
    if (item.quantity !== 0 && review.days.some(day => day.unit !== item.unit)) {
      if (review.canConfirm && item.status === 'available' && packageUnits.has(item.unit)
        && validAmount(item.quantity) && item.quantity > 0 && review.days.every(day => day.unit === 'g'
          && !day.credited && day.codes.includes('UNIT_CONFLICT'))) review.canKeepPackageCount = true;
      review.canConfirm = false;
    }
    review.days.sort((a,b) => String(a.date).localeCompare(String(b.date)));
  }
  return [...byId.values()];
}

export function acknowledgeFoodHistory(state, payload, at) {
  const allowed = new Set(['action', 'operationId', 'expectedRevision', 'itemId', 'confirmed', 'sourceText', 'planIds', 'bookQuantity', 'unit', 'keepPackageCount']);
  if (Object.keys(payload).some(key => !allowed.has(key)) || !validId(payload.itemId)
    || typeof payload.sourceText !== 'string' || !payload.sourceText.trim() || payload.sourceText.length > 1000
    || !Array.isArray(payload.planIds) || !payload.planIds.every(validId)) fail("Review the listed dates and provide the evidence for keeping this balance.");
  if (payload.confirmed !== true) fail("Confirm that the listed records require no further stock change.", 403, 'RECONCILIATION_CONFIRMATION_REQUIRED');
  const review = pendingFoodReviews(state, at).find(row => row.item.id === payload.itemId);
  const keepPackages = payload.keepPackageCount === true;
  if (!(keepPackages ? review?.canKeepPackageCount : review?.canConfirm) || payload.bookQuantity !== review.item.quantity || payload.unit !== review.item.unit
    || JSON.stringify([...payload.planIds].sort()) !== JSON.stringify(review.days.map(day => day.planId).sort()))
    fail("The review no longer matches the pending records. Refresh and check the dates and balance.", 409, 'RECONCILIATION_PLAN_COVERAGE_CONFLICT');
  const { item, days } = review, credits = [];
  const plans = state.plans.map(original => {
    const day = days.find(row => row.planId === original.id);
    if (!day) return original;
    const plan = clone(original);
    clearItemIssues(plan, item.id, at);
    credits.push({ planId: plan.id, date: plan.date, unit: day.unit, recordedQuantity: day.quantity, actualEntryIds: day.actualEntryIds,
      evidence: foodEvidence(original, item.id), before: snapshot(original, item.id), after: snapshot(plan, item.id) });
    return plan;
  });
  const updated = keepPackages ? { ...item, manualPackageCount: true, updatedAt: at } : item;
  return { items: keepPackages ? state.items.map(row => row.id === item.id ? updated : row) : state.items, plans,
    historyEntry: { reviewOnly: true, ...(keepPackages ? { keepPackageCount: true } : {}), operationId: payload.operationId, at, sourceText: payload.sourceText,
    revisionBefore: state.revision, revisionAfter: state.revision + 1, itemBefore: clone(item), itemAfter: clone(updated), planCreditBeforeAfter: credits },
    detail: `Reviewed earlier food records without changing stock: ${item.name} (${days.length}).` };
}

/** Full, explicit calibration supersedes prior no-movement reviews for the
 * plans it actually aligned. Until then, unchanged facts are inert and changed
 * ones go back to review, including a correction which deletes the last row. */
export function reviewedFoodDecisions(state, plan, projected) {
  const latest = new Map();
  for (const event of rows(state?.inventoryReconciliationHistory)) {
    const record = event.planCreditBeforeAfter.find(row => row?.planId === plan.id);
    if (!record) continue;
    if (event.reviewOnly) latest.set(event.itemAfter.id, { record, keepPackages: event.keepPackageCount === true });
    else latest.delete(event.itemAfter.id);
  }
  const result = new Map();
  for (const [id, { record, keepPackages }] of latest) {
    // Later manual servings on the same day have their own immutable
    // nutrition-only marker. Do not reopen a previously checked package
    // solely because the user reported a separate serving.
    const source = keepPackages ? { ...plan, meals: rows(plan.meals).map(meal => ({ ...meal,
      actualEntries: rows(meal.actualEntries).filter(entry => entry.inventoryEffect !== 'manual_package_count') })) } : plan;
    const evidence = reviewableEvidence(source, id, projected);
    result.set(id, !!evidence && record.date === plan.date && JSON.stringify(evidence) === JSON.stringify(record.evidence));
  }
  return result;
}

/** Read-only preview of all existing credits and reports, never a new intake. */
export function previewFoodBalanceReconciliation(state, itemId, at = new Date().toISOString()) {
  if (!state || !Array.isArray(state.items) || (state.plans !== undefined && !Array.isArray(state.plans))) fail("Invalid inventory or menu data. Reconciliation is unavailable.", 503);
  if (!validId(itemId)) fail("Select a valid inventory ID.");
  const item = state.items.find(value => value.id === itemId);
  if (!item) fail("The food item to reconcile was not found.", 404, 'ITEM_NOT_FOUND');
  const today = torontoLocalDate(at), errors = [], issues = [], planIds = [], planDetails = [];
  const actualIds = new Set();
  const addError = (code, message, planId) => { if (!errors.some(e => e.code === code && e.planId === planId)) errors.push({ code, message, ...(planId ? { planId } : {}) }); };
  if (item.category === 'supplement') addError('FOOD_RECONCILIATION_ONLY', "This action reconciles food only. Review supplement doses separately.");
  let recordedQuantity = 0, unknownQuantity = false;
  for (const plan of state.plans ?? []) {
    const actual = entries(plan).filter(entry => entry.itemId === itemId);
    const credits = itemLines(plan.accountedDebits, itemId), savedLines = itemLines(plan.items, itemId);
    if (!actual.length && !credits.length && !savedLines.length) continue;
    if (!validId(plan.id)) { addError('PLAN_ID_INVALID', "A related menu lacks a valid ID."); continue; }
    planIds.push(plan.id);
    if (plan.format !== 'meals_v1') addError('LEGACY_PLAN_REQUIRES_REVIEW', "Legacy flat reservations cannot be automatically rewritten. Review them separately first.", plan.id);
    if (!validDate(plan.date) || plan.date > today) addError('PLAN_DATE_REQUIRES_REVIEW', "Related records must have an explicit date no later than today.", plan.id);
    if (plan.foodAccounting !== 'actual_only' && !rows(plan.meals).every(meal => ['completed', 'cancelled'].includes(meal.state))) addError('OPEN_RESERVATION_REQUIRES_REVIEW', "The historical reserved menu is not fully completed. Reservations cannot be treated as actuals.", plan.id);
    if (credits.length > 1 || savedLines.length > 1) addError('DUPLICATE_ACCOUNTING_LINE', "The same menu contains duplicate historical credit lines. Review them first.", plan.id);
    for (const line of [...credits, ...savedLines]) {
      if (!validAmount(line.quantity) || line.unit !== item.unit) addError('UNIT_CONFLICT', "The historical credit unit differs from current inventory, or its quantity is invalid. Do not convert and rewrite the account.", plan.id);
      if (line.shortfallQuantity !== undefined && (!validAmount(line.shortfallQuantity) || line.shortfallQuantity > line.quantity)) addError('INVALID_ACCOUNTING_SHORTFALL', "The original shortfall format is invalid. A stock count cannot erase its refund protection.", plan.id);
    }
    let actualQuantity = 0;
    for (const entry of actual) {
      if (entry.inventoryEffect === 'manual_package_count') addError('MANUAL_PACKAGE_COUNT', "Manual package records are nutrition only. Set the current count directly instead of recalculating old intake.", plan.id);
      if (!validId(entry.id) || actualIds.has(entry.id)) addError('ACTUAL_ID_CONFLICT', "Actual record IDs are missing or duplicated. The same intake cannot be counted twice in reconciliation.", plan.id);
      actualIds.add(entry.id);
      if (!validAmount(entry.quantity)) { unknownQuantity = true; addError('ACTUAL_QUANTITY_UNKNOWN', "Existing actual quantities are unknown. Do not assume zero or planned quantities.", plan.id); }
      else if (entry.unit !== item.unit) { unknownQuantity = true; addError('UNIT_CONFLICT', "Actual and current inventory units differ. Explicitly correct the original record first.", plan.id); }
      else actualQuantity = round(actualQuantity + entry.quantity);
    }
    if (actualQuantity > MAX || round(recordedQuantity + actualQuantity) > MAX) addError('QUANTITY_OVERFLOW', "Existing actual quantities exceed the supported reconciliation range.", plan.id);
    recordedQuantity = round(recordedQuantity + actualQuantity);
    if (!actual.length && credits.some(line => line.quantity > 0)) addError('ACTUAL_QUANTITY_UNKNOWN', "Historical credits lack explicit actual quantities. A missing actual report is not zero.", plan.id);
    if (plan.dailySettlement?.source === 'automatic_menu') {
      if (plan.dailySettlement.date !== plan.date || !Array.isArray(plan.dailySettlement.plannedMeals)) addError('AUTOMATIC_BASIS_REQUIRES_REVIEW', "Automatic menu settlement evidence is incomplete. Historical credits cannot be silently rewritten.", plan.id);
      const automatic = entries(dailyMenuAccountingPlan(plan)).filter(entry => entry.itemId === itemId);
      if (automatic.some(entry => !validAmount(entry.quantity) || entry.unit !== item.unit)
        || round(automatic.reduce((sum, entry) => sum + (validAmount(entry.quantity) ? entry.quantity : 0), 0)) !== actualQuantity) addError('AUTOMATIC_BASIS_REQUIRES_REVIEW', "The automatic menu still contains assumed consumption without actual reports. An actual-only subtotal cannot replace it.", plan.id);
    }
    for (const issue of rows(plan.accountingIssues).filter(issue => issue.itemId === itemId)) issues.push({ code: issue.code, message: issue.message ?? '', planId: plan.id });
    planDetails.push({ planId: plan.id, actualQuantity, actualEntryIds: actual.map(entry => entry.id) });
  }
  if (new Set(planIds).size !== planIds.length) addError('PLAN_ID_CONFLICT', "Related menu IDs are duplicated. Automatic reconciliation is unavailable.");
  const reviews = rows(state.inventoryReconciliationHistory).filter(event => event.reviewOnly && event.itemAfter.id === itemId)
    .map(event => ({ at: event.at, inventoryEffect: 'none', ...(event.keepPackageCount ? { keepPackageCount: true } : {}),
      planIds: event.planCreditBeforeAfter.map(row => row.planId) }));
  return { itemId, ...(reviews.length ? { reviews } : {}), planIds: [...new Set(planIds)].sort(), recordedQuantity: unknownQuantity ? null : recordedQuantity,
    unit: item.unit, bookQuantity: item.quantity, issues, errors, canReconcile: errors.length === 0, planDetails };
}

/** Set an explicit present balance and acknowledge already-recorded intake as
 * covered by that balance. This never performs a second inventory subtraction. */
export function reconcileFoodInventoryBalance(state, payload, at) {
  const allowed = new Set(['action', 'operationId', 'expectedRevision', 'itemId', 'quantity', 'confirmed', 'sourceText', 'planIds']);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Reflect.ownKeys(payload).some(key => !allowed.has(key))) fail("Inventory reconciliation contains unsupported fields.");
  if (payload.confirmed !== true) fail("Inventory reconciliation requires the user's explicit confirmation of the current balance and the historical consumption already covered.", 403, 'RECONCILIATION_CONFIRMATION_REQUIRED');
  if (!validAmount(payload.quantity)) fail("The current balance must be an explicit number from 0 to 1000000000. Unknown and negative values are not accepted.");
  if (typeof payload.sourceText !== 'string' || !payload.sourceText.trim() || payload.sourceText.length > 1000) fail("Save the explicit stock count or calculation evidence in source text, up to 1000 characters.");
  if (!Array.isArray(payload.planIds) || payload.planIds.length > 1000 || payload.planIds.some(id => !validId(id)) || new Set(payload.planIds).size !== payload.planIds.length) fail("planIds must list all related menu IDs without duplicates.");
  const preview = previewFoodBalanceReconciliation(state, payload.itemId, at);
  if (!preview.canReconcile) fail(preview.errors[0].message, 409, preview.errors[0].code);
  if (JSON.stringify(payload.planIds.slice().sort()) !== JSON.stringify(preview.planIds)) fail("The related menu or credit scope is incomplete. Preview again; historical consumption must not be omitted.", 409, 'RECONCILIATION_PLAN_COVERAGE_CONFLICT');
  const before = state.items.find(item => item.id === payload.itemId), quantity = round(payload.quantity);
  const token = `${payload.operationId}@${at}`;
  const after = { ...clone(before), quantity, status: quantity === 0 ? 'depleted' : 'available', quantityBaselineToken: token,
    quantityBaselineAt: at, quantityBaselineSource: 'reconcile_food_inventory', confirmedAt: at, updatedAt: at };
  delete after.manualPackageCount;
  const selected = new Map(preview.planDetails.map(detail => [detail.planId, detail])), credits = [];
  const plans = (state.plans ?? []).map(original => {
    const detail = selected.get(original.id); if (!detail) return original;
    const plan = clone(original);
    const prior = snapshot(plan, before.id);
    const previousLine = itemLines(original.accountedDebits, before.id)[0];
    const shortfall = previousLine?.shortfallQuantity > 0 ? round(Math.min(detail.actualQuantity, Math.max(0, previousLine.shortfallQuantity + detail.actualQuantity - previousLine.quantity))) : 0;
    const line = detail.actualQuantity > 0 ? { itemId: before.id, name: before.name, quantity: detail.actualQuantity, unit: before.unit, unknownBalance: false, baselineToken: token, ...(shortfall > 0 ? { shortfallQuantity: shortfall } : {}) } : null;
    const align = lines => {
      const values = rows(lines), index = values.findIndex(value => value.itemId === before.id);
      const result = values.filter(value => value.itemId !== before.id);
      if (line) result.splice(index < 0 ? result.length : index, 0, clone(line));
      return result;
    };
    plan.accountedDebits = align(plan.accountedDebits); plan.items = align(plan.items);
    if (plan.accountingWarnings || shortfall > 0) plan.accountingWarnings = [...rows(plan.accountingWarnings).filter(w => w.itemId !== before.id), ...(shortfall > 0 ? [{ code: 'STOCK_SHORTFALL_RECORDED', itemId: before.id, quantity: shortfall, unit: before.unit, message: "The shortfall between actual usage and the historical book balance was preserved. Corrections offset it before any refund; no inventory is fabricated." }] : [])];
    clearItemIssues(plan, before.id, at);
    credits.push({ planId: plan.id, date: plan.date, unit: before.unit, recordedQuantity: detail.actualQuantity, actualEntryIds: detail.actualEntryIds.slice(), before: prior, after: snapshot(plan, before.id) });
    return plan;
  });
  return { items: state.items.map(item => item.id === before.id ? after : item), plans,
    historyEntry: { operationId: payload.operationId, at, sourceText: payload.sourceText, revisionBefore: state.revision, revisionAfter: state.revision + 1,
      itemBefore: clone(before), itemAfter: clone(after), planCreditBeforeAfter: credits },
    detail: `Reconciled to the explicitly reported current balance of ${before.name}: ${quantity} ${unitLabel(before.unit, quantity)}; ${preview.planIds.length} earlier records had credits aligned to recorded consumption without another deduction.` };
}

export function checkFoodBalanceReconciliationHistory(state) {
  if (state.inventoryReconciliationHistory === undefined) return;
  const invalid = () => fail("Inventory reconciliation history has an invalid format. Original evidence was preserved; review it first.", 503, 'INVALID_INVENTORY_RECONCILIATION_HISTORY');
  if (!Array.isArray(state.inventoryReconciliationHistory)) invalid();
  const seen = new Set(); let priorRevision = 0;
  for (const entry of state.inventoryReconciliationHistory) {
    if (!entry || !validId(entry.operationId) || seen.has(entry.operationId) || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))
      || typeof entry.sourceText !== 'string' || !entry.sourceText.trim() || entry.sourceText.length > 1000
      || !Number.isSafeInteger(entry.revisionBefore) || entry.revisionBefore < priorRevision || entry.revisionAfter !== entry.revisionBefore + 1 || entry.revisionAfter > state.revision
      || !entry.itemBefore || !entry.itemAfter || entry.itemBefore.id !== entry.itemAfter.id || entry.itemBefore.unit !== entry.itemAfter.unit
      || !(validAmount(entry.itemAfter.quantity) || entry.reviewOnly === true && entry.itemAfter.quantity === null)
      || !Array.isArray(entry.planCreditBeforeAfter) || typeof entry.fingerprint !== 'string' || !/^v1:[a-f\d]{32}$/.test(entry.fingerprint)
      || !Number.isSafeInteger(entry.fingerprintLength) || entry.fingerprintLength < 0) invalid();
    if (entry.reviewOnly !== undefined && (entry.reviewOnly !== true || entry.itemBefore.quantity !== entry.itemAfter.quantity
      || !entry.planCreditBeforeAfter.length || entry.planCreditBeforeAfter.some(line => !line || !validId(line.planId) || !validDate(line.date)
        || !Array.isArray(line.evidence) || !line.evidence.length || line.evidence.some(row => !Array.isArray(row) || row.length !== 4
          || !validId(row[0]) || !validId(row[1]) || !validAmount(row[2]) || !validId(row[3]))))) invalid();
    seen.add(entry.operationId); priorRevision = entry.revisionAfter;
  }
}
