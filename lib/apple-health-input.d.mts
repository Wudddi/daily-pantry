import type { AppleHealthSnapshot } from './health-types';

export type ShortcutReading = 'received' | 'skipped' | 'missing' | 'outside' | 'interrupted';
export type ShortcutCoverage = { weight: ShortcutReading; exercise: ShortcutReading };

export function parseAppleHealth(text: string): AppleHealthSnapshot[];
export function parseAppleHealthImport(text: string, decisions?: ReadonlyMap<string, boolean>): {
  snapshots: AppleHealthSnapshot[];
  unrecognizedSleep: string[];
  coverage?: ShortcutCoverage;
};
