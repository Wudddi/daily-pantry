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

function amount(kind, value, unit, displayUnit = false) {
  // Shortcuts sometimes renders the value as a Measurement, with its own unit.
  const text = value.normalize('NFKC').trim();
  if (displayUnit && kind === 'exercise') {
    const duration = /^(\d+)\s*(?:h|hrs?|hours?|小时|小時)\s*,?\s*(\d+(?:[.,]\d+)?)\s*(?:m|mins?|minutes?|分钟|分鐘|分)$/iu.exec(text);
    if (duration) {
      const minutes = Number(duration[2].replace(',', '.'));
      if (minutes >= 60) fail(badUnit);
      return Number(duration[1]) * 60 + minutes;
    }
  }
  const match = text.match(/^(\d(?:[\d ,.'’]*\d)?)([^\d,.]*)$/u);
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
  if (!scale || (!displayUnit && inline && unit && factor(unit) !== scale)) fail(badUnit);
  const result = Number(numeric) * scale;
  if (!Number.isFinite(result) || kind === 'steps' && !Number.isInteger(result)) fail(badUnit);
  return result;
}

// Match complete stage names. In particular, "not asleep" must never match
// "asleep". Apple's Simplified and Traditional labels differ in word order.
function asleep(value) {
  const normalized = value.normalize('NFKC').trim().toLowerCase();
  if (/^[0-5](?:\.0+)?$/.test(normalized)) return ![0, 2].includes(Number(normalized));
  const label = normalized.replace(/[\s·_:()–—-]/gu, '')
    .replace(/^hkcategoryvaluesleepanalysis\.?/, '');
  if (/^(?:awake|inbed|timeinbed|timeawake)$/.test(label)) return false;
  if (/^(?:asleep|timeasleep|(?:asleep)?(?:unspecified|core|deep|rem)(?:sleep)?)$/.test(label)) return true;
  if (/^(?:睡眠)?(?:清醒|醒着|醒著|[卧臥]床|在床上?|躺在床上)(?:时[间間]|時間|期)?$/.test(label)) return false;
  if (/^(?:睡眠|已?入睡|睡着|睡著|未指定)(?:时间|時間)?$/.test(label)) return true;
  if (/^(?:已?入睡|睡眠)?(?:浅睡|淺睡|深睡|深[层層度]|核心|快速(?:[动動]眼|眼[动動])|rem|未指定)(?:睡眠)?(?:期|阶段|階段)?$/.test(label)) return true;
  return undefined;
}

// Only short stage-like text can be shown or classified on this device.
// The empty marker means at least one value cannot be presented safely.
function sleepChoice(value) {
  const label = value.normalize('NFKC').trim();
  if (label.length > 48 || !/^[\p{L}\p{M} ()_·:–—-]+$/u.test(label) || !/\p{L}/u.test(label)) return '';
  return label.replace(/ +/g, ' ');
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

// V2 attaches the sample count. Later versions use equally sized columns.
function* batchRows(lines, version, scope) {
  const incomplete = 'The shortcut result is incomplete. Run the shortcut again and paste its full output.';
  const useColumns = version !== 'DP2';
  const defaults = { weight: 'kg', steps: 'count', energy: 'kcal', exercise: 'min', sleep: '' };
  const seen = new Set();
  if (lines.pop() !== (scope?.pause ? '|PAUSE:' + scope.pause : '|END')) fail(incomplete);
  let i = 0;
  while (i < lines.length) {
    const header = /^\|(weight|steps|energy|exercise|sleep)(?:\|(.{1,12}))?$/.exec(lines[i++]);
    if (!header || seen.has(header[1])) fail(incomplete);
    const kind = header[1];
    if (scope && (!scope.selected.has(kind) || scope.pending.has(kind))) fail(incomplete);
    seen.add(kind);
    const grouped = useColumns && (kind === 'energy' || kind === 'exercise');
    if (useColumns !== (header[2] === undefined)) fail(incomplete);
    const raw = header[2]?.normalize('NFKC').trim();
    if (!useColumns && !/^(?:\d+|\d{1,3}(?:[, .’']\d{3})+)$/.test(raw)) fail(incomplete);
    const columns = [[]];
    while (i < lines.length) {
      const line = lines[i];
      if (line === '|') {
        if (columns.length >= 4) fail(incomplete);
        columns.push([]);
      } else if (line.startsWith('|')) break;
      else {
        if (line.length > 2048 || line.includes('|')) fail(incomplete);
        columns.at(-1).push(line);
      }
      i++;
    }
    const count = useColumns ? columns[0].length : Number(raw.replace(/\D/g, ''));
    if (count < 1 || count > lines.length || (grouped && count > (scope?.week ? 9 : 4))) fail(incomplete);
    const required = grouped || kind === 'weight' ? 2 : kind === 'sleep' ? 3 : 4;
    if (columns.length !== required) fail(incomplete);
    const sources = required === 4 ? columns.pop() : [];
    if (columns.some(column => column.length !== count)) fail(incomplete);
    const starts = columns[0], ends = required === 2 ? starts : columns[1], values = columns.at(-1);
    for (let j = 0; j < count; j++) {
      // A device name may have been omitted or contain newlines. If source
      // alignment is uncertain, use time overlaps without device preference.
      const source = sources.length === count ? sources[j] : '';
      yield [kind, starts[j], ends[j], values[j], source, defaults[kind]];
    }
  }
}

function* legacyRows(lines) {
  for (const line of lines) {
    if (line.length > 2048) fail(badData);
    yield line.split('|').map(s => s.trim());
  }
}

// The local envelope records what was requested, even when a query returned
// no samples. A checkpoint precedes its named query and contains only earlier
// completed blocks. No selection or interruption metadata leaves the browser.
function readScope(header, end) {
  const week = header[2] === 'week';
  const kinds = header[3].trim().split(/\s+/);
  const selected = new Set(kinds);
  const allowed = week ? ['weight', 'exercise'] : ['steps', 'energy', 'sleep', 'weight', 'exercise'];
  if ((!week && header[2] !== 'daily') || selected.size !== kinds.length || kinds.some(k => !allowed.includes(k))) fail(badData);
  const pause = /^\|PAUSE:(weight|exercise)$/.exec(end)?.[1];
  if (pause && !selected.has(pause)) fail(badData);
  const pending = new Set(pause ? allowed.slice(allowed.indexOf(pause)) : []);
  const status = kind => !selected.has(kind) ? 'skipped' : pending.has(kind) ? 'interrupted' : 'missing';
  return { week, selected, pending, pause, coverage: { weight: status('weight'), exercise: status('exercise') } };
}

function fromSamples(text, decisions, unresolved) {
  const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  const header = lines.shift()?.split('|');
  const version = header?.[0];
  if (!['DP1', 'DP2', 'DP3', 'DP5'].includes(version) || header.length !== (version === 'DP5' ? 4 : 2)) fail(badData);
  const scope = version === 'DP5' ? readScope(header, lines.at(-1)) : null;
  const grouped = version === 'DP3' || version === 'DP5';
  const captured = instant(header[1].trim());
  const capturedAt = new Date(captured).toISOString();
  const today = canonicalLocalDate(captured);
  const dayCount = scope?.week ? 7 : 2;
  const dates = Array.from({length: dayCount + 1}, (_, i) =>
    new Date(Date.parse(today) + (i + 1 - dayCount) * DAY).toISOString().slice(0, 10));
  const days = dates.slice(0, -1).map((date, i) => ({
    start: midnight(date), end: midnight(dates[i + 1]),
    snapshot: { date, capturedAt },
  }));
  const readings = { weight: [], sleep: [], steps: [], energy: [], exercise: [] };
  let classified = false;
  for (const parts of version === 'DP1' ? legacyRows(lines) : batchRows(lines, version, scope)) {
    const [kind, rawStart, rawEnd, value, source, unit] = parts;
    if (parts.length !== 6 || !Object.hasOwn(readings, kind)) fail(badData);
    const start = instant(rawStart), end = instant(rawEnd);
    if (end < start || start > captured + 5 * MINUTE || end > captured + 5 * MINUTE || end - start > 2 * DAY) fail(badData);
    if (scope && (kind === 'weight' || kind === 'exercise')) scope.coverage[kind] = 'outside';
    if (grouped && (kind === 'energy' || kind === 'exercise')) {
      // Grouped values are whole snapshots. Never prorate across midnight or
      // sum multiple groups mapped to the same Toronto calendar day.
      const day = days.find(d => start >= d.start && start < d.end);
      if (!day) continue;
      const key = metricNames[kind];
      if (Object.hasOwn(day.snapshot, key)) fail('More than one activity total was received for one day. Check the shortcut grouping.');
      // DP3 and DP5 have no separate unit column. Exercise Time may render
      // a duration with an explicit unit instead of a number of minutes.
      day.snapshot[key] = rounded(amount(kind, value, unit, kind === 'exercise'));
      continue;
    }
    if (kind === 'sleep') {
      if (end === start) continue;
      let include = asleep(value);
      if (include === undefined) {
        const choice = sleepChoice(value);
        const decision = choice ? decisions?.get(choice) : undefined;
        if (typeof decision !== 'boolean') {
          unresolved.add(unresolved.size < 5 || unresolved.has(choice) ? choice : '');
          continue;
        }
        classified = true;
        include = decision;
      }
      if (include) readings.sleep.push({ start, end });
      continue;
    }
    if (end < days[0].start) continue;
    const n = amount(kind, value, unit, grouped && kind === 'weight');
    if (kind === 'weight') {
      readings.weight.push({ start, value: n });
    } else {
      const rank = /watch|手表|手錶/i.test(source) ? 2 : /iphone|手机|手機/i.test(source) ? 1 : 0;
      const duration = Math.max(1, end - start);
      readings[kind].push({ start, end: start + duration, rate: n / duration, rank });
    }
  }
  // A partial night could overwrite a complete one. Omit all incoming
  // sleep until each unfamiliar stage is resolved, leaving saved data alone.
  if (!unresolved.size) sleepByWakeDate(readings.sleep, days, captured);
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
  if (scope) {
    if (snapshots.some(day => day.weightKg != null)) scope.coverage.weight = 'received';
    if (snapshots.some(day => day.exerciseMinutes != null)) scope.coverage.exercise = 'received';
    return { snapshots, coverage: scope.coverage };
  }
  if (!snapshots.length && !unresolved.size && !classified) fail(noSamples);
  return { snapshots };
}

/** Local preview only. Only snapshots may be submitted to the health route. */
export function parseAppleHealthImport(text, decisions) {
  if (typeof text !== 'string' || !text.trim()) fail(badData);
  if (text.length > 2 * 1024 * 1024 || new TextEncoder().encode(text).length > 2 * 1024 * 1024) fail(tooLarge);
  const raw = text.trim();
  const unresolved = new Set();
  let result;
  if (raw.startsWith('[') || raw.startsWith('{')) {
    let input;
    try { input = JSON.parse(raw); } catch { fail(badData); }
    result = { snapshots: Array.isArray(input) ? input : [input] };
  } else {
    result = fromSamples(raw, decisions, unresolved);
    if (!result.snapshots.length) return { ...result, unrecognizedSleep: [...unresolved] };
  }
  previewAppleHealth({ measurements: [], sessions: [] }, result.snapshots);
  return { ...result, unrecognizedSleep: [...unresolved] };
}

/** Callers without a review UI must not silently import incomplete results. */
export function parseAppleHealth(text) {
  const { snapshots, unrecognizedSleep, coverage } = parseAppleHealthImport(text);
  if (unrecognizedSleep.length) fail(invalidSleep);
  if (coverage && Object.values(coverage).includes('interrupted')) fail(badData);
  if (!snapshots.length && coverage) fail(noSamples);
  return snapshots;
}
