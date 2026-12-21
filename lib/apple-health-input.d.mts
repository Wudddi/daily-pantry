import type { AppleHealthSnapshot } from './health-types';

export function parseAppleHealth(text: string): AppleHealthSnapshot[];
export function parseAppleHealthImport(text: string, decisions?: ReadonlyMap<string, boolean>): {
  snapshots: AppleHealthSnapshot[];
  unrecognizedSleep: string[];
};
