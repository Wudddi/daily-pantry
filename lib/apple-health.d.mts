import type { AppleHealthDay, AppleHealthSnapshot, BodyMeasurement, HealthState } from './health-types';

export type AppleHealthPreview = {
  days: AppleHealthDay[];
  changedCount: number;
  manualWeightDates: string[];
  manualTrainingDates: string[];
};
export function previewAppleHealth(state: HealthState, snapshots: readonly AppleHealthSnapshot[], now?: string | number | Date): AppleHealthPreview;
export function effectiveMeasurements(state: HealthState | undefined | null): BodyMeasurement[];
export function appleHealthBrief(state: HealthState): {
  recentDays: (AppleHealthDay & { manualWeightKg?: number })[];
  omittedDayCount: number;
  lastImportAt: string;
  instructions: string;
} | null;
export function validateAppleHealthStore(days: unknown): void;
