import { canonicalLocalDate } from './calendar-date.mjs';
import { previewAppleHealth } from './apple-health.mjs';

const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const badData = 'Paste the complete Daily Pantry shortcut result. Check that dates include a time zone.';
const badUnit = 'Check the units in the shortcut result. A measurement could not be converted safely.';
const noSamples = 'No recent readings were found. Unlock your iPhone and allow Health access for Shortcuts.';
const invalidSleep = 'A sleep stage was not recognized. Check the Sleep sample values in the shortcut.';
const tooLarge = 'Choose a shortcut result up to 2 MB.';
function fail(message) { throw new Error(message); }

const units = {
  weight: [
    [/^(kg|kgs|kilograms?|公斤|千克)$/, 1], [/^(lbs?|pounds?|磅)$/, 0.45359237],
    [/^(g|grams?|克)$/, 0.001], [/^(st|stones?|英石)$/, 6.35029318],
  ],
  steps: [[/^(count|counts|steps?|次|步|步数|個|个|#)$/, 1]],
  energy: [[/^(kcal|calories?|kilocalories?|千卡|大卡|千卡路里|卡路里)$/, 1],
    [/^(kj|kilojoules?|千焦|千焦耳)$/, 1 / 4.184]],
  exercise: [[/^(min|mins|minutes?|分钟|分鐘|分)$/, 1],
    [/^(s|secs?|seconds?|秒)$/, 1 / 60], [/^(h|hrs?|hours?|小时|小時)$/, 60]],
};

function amount(kind, value, unit) {
  // Shortcuts sometimes renders the value as a Measurement, with its own unit.
  const match = value.normalize('NFKC').trim().match(/^(\d(?:[\d ,.'’]*\d)?)([^\d,.]*)$/u);
  if (!match) fail(badUnit);
  let numeric = match[1].replace(/[ '’]/g, '');
  if (kind !== 'steps' && /^\d{1,3},\d{3}$/.test(numeric)) {
    // Use the phone's regional settings for a lone ambiguous separator.
    const decimal = new Intl.NumberFormat().formatToParts(1.1).find(part => part.type === 'decimal')?.value;
    numeric = numeric.replace(',', decimal === ',' || numeric.startsWith('0,') ? '.' : '');
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(numeric)) numeric = numeric.replaceAll(',', '');
  else if (/^\d{1,3}(?:\.\d{3})+,\d+$/.test(numeric)) numeric = numeric.replaceAll('.', '').replace(',', '.');
  else if (/^\d+,\d+$/.test(numeric)) numeric = numeric.replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(numeric)) fail(badUnit);
  const factor = raw => {
    const label = raw.normalize('NFKC').toLowerCase().replace(/\s/g, '');
    return units[kind].find(([pattern]) => pattern.test(label))?.[1];
  };
  const inline = match[2].trim();
  const scale = inline ? factor(inline) : factor(unit);
  if (!scale || (inline && unit && factor(unit) !== scale)) fail(badUnit);
  const result = Number(numeric) * scale;
  if (!Number.isFinite(result) || kind === 'steps' && !Number.isInteger(result)) fail(badUnit);
  return result;
}

function asleep(value) {
  const label = value.normalize('NFKC').trim().toLowerCase().replace(/[\s·_:()-]/g, '');
  if (/^(?:0|2|awake|inbed|清醒(?:时间)?|醒着|卧床(?:时间)?|在床(?:上|时间)?|躺在床上|臥床(?:時間)?|在床上時間)$/.test(label)) return false;
  if (/^(?:1|3|4|5|asleep(?:unspecified|core|deep|rem)?|rem(?:sleep)?|core(?:sleep)?|deep(?:sleep)?|睡眠|已?入睡(?:时间)?|睡着|浅睡|深睡|深层睡眠|深度睡眠|核心睡眠|快速眼动(?:睡眠|期)?|快速動眼(?:期|睡眠)?|深層睡眠|睡眠未指定|未指定)$/.test(label)) return true;
  fail(invalidSleep);
}

function instant(raw) {
  const text = raw.replace(/([+-]\d\d)(\d\d)$/, '$1:$2');
  const time = Date.parse(text);
  if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(text)
    || !Number.isFinite(time) || new Date(text.slice(0, 10)).toISOString().slice(0, 10) !== text.slice(0, 10)) fail(badData);
  return time;
}

// Day boundaries are derived from Toronto calendar keys, including 23/25-hour days.
function midnight(date) {
  const noon = Date.parse(date + 'T12:00:00Z');
  const formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', hour: '2-digit', hourCycle: 'h23' });
  const offset = time => Number(formatter.format(time)) - new Date(time).getUTCHours();
  const candidate = noon - (12 + offset(noon)) * 60 * MINUTE;
  const clock = Number(formatter.format(candidate));
  return candidate - (clock > 12 ? clock - 24 : clock) * 60 * MINUTE;
}

const metricNames = { steps: 'steps', energy: 'activeKcal', exercise: 'exerciseMinutes' };
const rounded = n => Math.round(n * 100) / 100;

// Choose one source for each overlapping period. Preserve non-overlapping
// phone-only activity. This local estimate cannot see Apple's source order.
function total(rows, from, until) {
  const boundaries = [];
  for (const row of rows) {
    if (row.start >= until || row.end <= from) continue;
    boundaries.push([Math.max(row.start, from), 1, row], [Math.min(row.end, until), -1, row]);
  }
  if (!boundaries.length) return null;
  boundaries.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const active = new Set();
  let last = from, sum = 0;
  for (const [time, direction, row] of boundaries) {
    if (time > last && active.size) {
      let best = null;
      for (const sample of active) {
        if (!best || sample.rank > best.rank || (sample.rank === best.rank && sample.rate > best.rate)) best = sample;
      }
      sum += (time - last) * best.rate;
    }
    if (direction === 1) active.add(row);
    else active.delete(row);
    if (active.size > 512) fail(badData);
    last = time;
  }
  return sum;
}

// Group sleep stages into nights, union overlaps, and exclude awake intervals.
// A night split by short awakenings belongs to the last stage's wake date.
function sleepByWakeDate(intervals, days, captured) {
  intervals.sort((a, b) => a.start - b.start || b.end - a.end);
  let end = 0, duration = 0;
  function finish() {
    const day = days.find(d => end >= d.start && end < d.end);
    // A rolling 48-hour query can omit the start of the earlier night.
    if (day && duration > 0 && captured - 2 * DAY <= day.start - 6 * 60 * MINUTE) {
      day.snapshot.sleepMinutes = (day.snapshot.sleepMinutes ?? 0) + duration / MINUTE;
    }
  }
  for (const row of intervals) {
    if (row.start - end > 90 * MINUTE) { finish(); duration = 0; }
    duration += Math.max(0, row.end - Math.max(row.start, end));
    end = Math.max(end, row.end);
  }
  finish();
}

function fromSamples(text) {
  const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  const header = lines.shift()?.split('|');
  if (header?.length !== 2 || header[0] !== 'DP1') fail(badData);
  const captured = instant(header[1].trim());
  const capturedAt = new Date(captured).toISOString();
  const today = canonicalLocalDate(captured);
  const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.parse(today) + DAY).toISOString().slice(0, 10);
  const days = [yesterday, today].map((date, i) => ({
    start: midnight(date), end: midnight(i === 0 ? today : tomorrow),
    snapshot: { date, capturedAt },
  }));
  const readings = { weight: [], sleep: [], steps: [], energy: [], exercise: [] };
  for (const line of lines) {
    if (line.length > 2048) fail(badData);
    const parts = line.split('|').map(s => s.trim());
    const [kind, rawStart, rawEnd, value, source, unit] = parts;
    if (parts.length !== 6 || !Object.hasOwn(readings, kind)) fail(badData);
    const start = instant(rawStart), end = instant(rawEnd);
    if (end < start || start > captured + 5 * MINUTE || end > captured + 5 * MINUTE || end - start > 2 * DAY) fail(badData);
    if (kind === 'sleep') {
      if (end > start && asleep(value)) readings.sleep.push({ start, end });
      continue;
    }
    if (end < days[0].start) continue;
    const n = amount(kind, value, unit);
    if (kind === 'weight') {
      readings.weight.push({ start, value: n });
    } else {
      const rank = /watch|手表|手錶/i.test(source) ? 2 : /iphone|手机|手機/i.test(source) ? 1 : 0;
      const duration = Math.max(1, end - start);
      readings[kind].push({ start, end: start + duration, rate: n / duration, rank });
    }
  }
  sleepByWakeDate(readings.sleep, days, captured);
  const snapshots = [];
  for (const { start, end, snapshot } of days) {
    const weights = readings.weight.filter(w => w.start >= start && w.start < end).sort((a, b) => b.start - a.start);
    if (weights.length) snapshot.weightKg = rounded(weights[0].value);
    if (snapshot.sleepMinutes != null) snapshot.sleepMinutes = rounded(snapshot.sleepMinutes);
    for (const [type, key] of Object.entries(metricNames)) {
      const n = total(readings[type], start, end);
      if (n !== null) snapshot[key] = type === 'steps' ? Math.round(n) : rounded(n);
    }
    if (Object.keys(snapshot).length > 2) snapshots.push(snapshot);
  }
  if (!snapshots.length) fail(noSamples);
  return snapshots;
}

/** Only return validated daily values. Never echo raw sample text in errors. */
export function parseAppleHealth(text) {
  if (typeof text !== 'string' || !text.trim()) fail(badData);
  if (text.length > 2 * 1024 * 1024 || new TextEncoder().encode(text).length > 2 * 1024 * 1024) fail(tooLarge);
  const raw = text.trim();
  let snapshots;
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let input;
    try { input = JSON.parse(raw); } catch { fail(badData); }
    snapshots = Array.isArray(input) ? input : [input];
  } else snapshots = fromSamples(raw);
  previewAppleHealth({ measurements: [], sessions: [] }, snapshots);
  return snapshots;
}
