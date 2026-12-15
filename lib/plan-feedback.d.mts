import type { InventoryState } from './inventory-types';
import type { MealSlot } from './diet-types';

export type FeedbackScope = 'day' | 'phase' | 'lasting' | 'purpose';
export type FeedbackInput = { scope: FeedbackScope; reason: string; until?: string; itemId?: string };
export type FeedbackItem = { itemId?: string; name: string; quantity?: number; unit?: string };
export type FeedbackChange = {
  kind: 'add' | 'remove' | 'amount' | 'swap' | 'move' | 'time' | 'recipe';
  slot: MealSlot;
  toSlot?: MealSlot;
  before?: FeedbackItem;
  after?: FeedbackItem;
  reviewed?: boolean;
  stockConstrained?: boolean;
};
export type FeedbackEntry = {
  key: string; operationId: string; date: string; at: string; scope: FeedbackScope | 'observation';
  reason?: string; until?: string; itemId?: string; changes: FeedbackChange[];
  omittedChanges?: number; observationOnly?: boolean;
};
export type FeedbackSuggestion = { key: string; dates: string[]; change: FeedbackChange };
export type FeedbackRule = FeedbackInput & { key: string; date: string; change?: FeedbackChange };
export type FeedbackReview = {
  decision: 'accept' | 'dismiss' | 'forget'; key: string; wording?: string;
  scope?: FeedbackScope; until?: string; itemId?: string;
};
export type FeedbackMemory = { feedbackEntries?: FeedbackEntry[]; feedbackRules?: FeedbackRule[] };
export function hasPlanningDecision(active: FeedbackRule[], change: FeedbackChange): boolean;
export function recordPlanFeedback(
  state: InventoryState & { planningMemory?: FeedbackMemory },
  plans: NonNullable<InventoryState['plans']>,
  payload: { action: string; operationId: string; planId?: string; plan?: {id: string}; feedback?: FeedbackInput },
  at: string
): FeedbackMemory | undefined;
export function readPlanFeedback(memory?: FeedbackMemory, date?: string): {
  recent: FeedbackEntry[]; suggestions: FeedbackSuggestion[]; active: FeedbackRule[]; overridden: FeedbackRule[];
};
export function reviewPlanFeedback(memory: FeedbackMemory | undefined, review: FeedbackReview, at: string): FeedbackMemory;
export function clearPurposeFeedback(memory: FeedbackMemory | undefined, itemId: string): FeedbackMemory | undefined;
