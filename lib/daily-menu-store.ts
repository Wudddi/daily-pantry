import { readInventory, mutateInventory } from './inventory-store';
import { currentDaySettlementCandidate, dailyMenuSettlementCandidates } from './daily-menu-runner.mjs';
import type { DietPlan } from './diet-types';

type InventoryState = Awaited<ReturnType<typeof readInventory>>['state'];
type SettlementArguments = { dryRun?: boolean; date?: string; expectedRevision?: number };

function settlementReceipt(state: InventoryState, planId: string, date: string) {
  const plan = state.plans?.find((p: { id: string }) => p.id === planId) as DietPlan | undefined;
  const settlement = plan?.dailySettlement;
  return {
    planId, date, inventoryAccounting: plan?.inventoryAccounting,
    dailySettlement: settlement ? {
      date: settlement.date, source: settlement.source, accounting: settlement.accounting, settledAt: settlement.settledAt,
      basis: settlement.basis, assumedMealIds: settlement.assumedMealIds,
    } : null,
    accountingIssues: plan?.accountingIssues?.slice(0, 10) ?? [], accountingIssueCount: plan?.accountingIssues?.length ?? 0,
    ...(plan?.accountingWarnings?.length ? { accountingWarnings: plan.accountingWarnings.slice(0, 10), accountingWarningCount: plan.accountingWarnings.length } : {}),
  };
}

async function settleDatedMenu(actor: string, state: InventoryState, date: string, args: SettlementArguments) {
  const context = currentDaySettlementCandidate(state, date);
  const preview = { available: true, revision: state.revision, dryRun: args.dryRun !== false, inventoryEffect: 'none', ...context };
  if (!context.ready || args.dryRun !== false || !context.planId || !context.policyStartDate) {
    return context.reason === 'already_processed' && context.planId
      ? { ...preview, result: settlementReceipt(state, context.planId, date) }
      : preview;
  }
  if (args.expectedRevision !== state.revision) throw Object.assign(
    new Error("The inventory changed after this preview. Read a fresh preview before settling."),
    { status: 409, code: 'revision_conflict' },
  );
  const saved = await mutateInventory(actor, {
    action: 'settle_current_daily_menu', operationId: 'evening-food-' + date, expectedRevision: args.expectedRevision,
    planId: context.planId, effectiveDate: date, policyStartDate: context.policyStartDate, confirmed: true,
  });
  const result = settlementReceipt(saved.state, context.planId, date);
  return {
    ...preview, revision: saved.state.revision, inventoryEffect: saved.state.revision === state.revision ? 'none' : 'settlement',
    outcome: result.dailySettlement?.accounting === 'settled' ? 'settled' : 'review_required', result,
  };
}

export async function settleDueDailyMenus(actor: string, rawArgs: unknown = {}) {
  const args = rawArgs as SettlementArguments;
  if (!args || typeof args !== 'object' || Array.isArray(args)
    || Object.keys(args).some(key => !['dryRun', 'date', 'expectedRevision'].includes(key))
    || (args.dryRun !== undefined && typeof args.dryRun !== 'boolean')
    || (args.date !== undefined && (typeof args.date !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(args.date)))
    || (args.expectedRevision !== undefined && (args.date === undefined || !Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0))
    || (args.date !== undefined && args.dryRun === false && args.expectedRevision === undefined)) {
    throw Object.assign(new Error("Provide a boolean dryRun, an optional YYYY-MM-DD date, and the preview revision when applying a dated settlement."), { status: 400 });
  }
  let { state } = await readInventory(actor);
  if (args.date !== undefined) return settleDatedMenu(actor, state, args.date, args);
  const context = dailyMenuSettlementCandidates(state);
  if (args.dryRun !== false || !context.enabled) return { available: true, revision: state.revision, dryRun: true, inventoryEffect: 'none', ...context };
  const results = [];
  for (const candidate of context.candidates) {
    let saved = false;
    for (let attempt = 0; attempt < 3 && !saved; attempt++) {
      try {
        const policy = dailyMenuSettlementCandidates(state).policy;
        if (!policy?.enabled) break;
        const next = await mutateInventory(actor, { action: 'settle_daily_menu', operationId: 'midnight-food-' + candidate.date,
          expectedRevision: state.revision, planId: candidate.planId, effectiveDate: candidate.date, policyStartDate: policy.startsOn, confirmed: true });
        state = next.state;
        results.push(settlementReceipt(state, candidate.planId, candidate.date)); saved = true;
      } catch (error) {
        const value = error as { status?: number; code?: string; message?: string };
        if (value.status === 409 && attempt < 2 && ['revision_conflict', 'REVISION_CONFLICT'].includes(value.code ?? '')) { state = (await readInventory(actor)).state; continue; }
        results.push({ planId: candidate.planId, date: candidate.date, available: false, code: value.code ?? 'SETTLEMENT_FAILED', message: value.message }); break;
      }
    }
  }
  return { available: true, revision: state.revision, dryRun: false, localDate: context.localDate, results, ambiguousDates: context.ambiguousDates, hasMore: context.hasMore,
    note: "Personal checkmarks were not used for settlement. Automatic menu accounting and explicit actual reports remain separate; already deducted amounts are adjusted only by the difference. Pending entries are not reported as successful." };
}
