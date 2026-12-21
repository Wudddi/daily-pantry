"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity, Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardPaste, Copy,
  FileText, Flame, Footprints, Loader2, Moon, RefreshCw, Scale, Smartphone,
} from "lucide-react";
import { previewAppleHealth, validateAppleHealthStore } from "@/lib/apple-health.mjs";
import { parseAppleHealthImport, type ShortcutCoverage, type ShortcutReading } from "@/lib/apple-health-input.mjs";
import type { AppleHealthDay, AppleHealthMetrics, AppleHealthSnapshot, HealthResponse, HealthState } from "@/lib/health-types";
import { uiLocale, uiText } from "@/lib/ui-language.mjs";
import "./health.css";
import "./apple-health.css";

const maxBytes = 2 * 1024 * 1024;
const fields = [
  { key: "weightKg", label: "Body weight", icon: Scale, unit: " kg" },
  { key: "steps", label: "Steps", icon: Footprints, unit: "" },
  { key: "activeKcal", label: "Active energy", icon: Flame, unit: " kcal" },
  { key: "exerciseMinutes", label: "Exercise minutes", icon: Activity, unit: " min" },
  { key: "sleepMinutes", label: "Sleep", icon: Moon, unit: " min" },
] as const;

function clock(at: string) {
  return new Intl.DateTimeFormat(uiLocale(), {
    timeZone: "America/Toronto", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(at));
}

function amount(key: keyof AppleHealthMetrics, value: number, unit: string) {
  if (key === "sleepMinutes" && value >= 60) {
    const total = Math.round(value), minutes = total % 60;
    return <>{Math.floor(total / 60)}<small>{uiText(" h")}</small>{minutes > 0 && <> {minutes}<small>{uiText(" min")}</small></>}</>;
  }
  return <>{value.toLocaleString(uiLocale(), { maximumFractionDigits: 2 })}{unit && <small>{uiText(unit)}</small>}</>;
}

function DayMetrics({ day, prior, measurements }: { day: AppleHealthDay; prior?: AppleHealthDay; measurements?: HealthState["measurements"] }) {
  const manual = day.weightKg == null ? measurements?.findLast(row =>
    !row.archived && row.source !== "apple_health" && row.date === day.date && row.weightKg != null)?.weightKg : null;
  return <dl className="ah-metrics">
    {fields.map(({ key, label, icon: Icon, unit }) => {
      const value = day[key], previous = prior?.[key], earlier = day.earlierAsOf?.[key];
      return <div key={key}>
        <dt><Icon aria-hidden size={16}/>{uiText(label)}</dt>
        <dd>{value === null ? <span className="ah-unknown">{uiText("No reading")}</span> : amount(key, value, unit)}</dd>
        {key === "weightKg" && manual != null && <dd className="ah-earlier">{uiText("Separate manual entry · ")}{amount(key, manual, unit)}</dd>}
        {earlier ? <dd className="ah-earlier">{uiText("Kept from ")}<time dateTime={earlier}>{clock(earlier)}</time></dd>
          : previous != null && previous !== value && <dd className="ah-earlier">{uiText("Previously ")}{amount(key, previous, unit)}</dd>}
      </div>;
    })}
  </dl>;
}

function FillHelp({ weight, exercise, expanded = false }: { weight: boolean; exercise: boolean; expanded?: boolean }) {
  if (!weight && !exercise) return null;
  return <details className="ah-fill" open={expanded}>
    <summary>{uiText("How to fill missing readings")}<ChevronDown size={16} aria-hidden/></summary>
    <p>{uiText("Check the readings for that date in Health. Under your profile, open Apps and check read access for Shortcuts.")}
      {" "}{weight && exercise ? uiText("Run “Fill weight and exercise (7 days)” and paste the result here.")
        : weight ? uiText("Run “Weight only (7 days)” and paste the result here.")
          : uiText("Run “Exercise minutes only (7 days)” and paste the result here.")}</p>
  </details>;
}

function Coverage({ coverage, empty }: { coverage: ShortcutCoverage; empty: boolean }) {
  const reason: Record<Exclude<ShortcutReading, "received">, string> = {
    skipped: "Skipped by the selected shortcut option.",
    missing: "The shortcut returned no readings.",
    outside: "Readings fall outside the selected dates in Toronto.",
    interrupted: "The shortcut stopped before this reading was available.",
  };
  const { weight, exercise } = coverage;
  if (weight === "received" && exercise === "received") return null;
  return <div className="ah-coverage" role="status">
    {empty && <strong>{uiText("No readings to import. Nothing was saved.")}</strong>}
    {weight !== "received" && <p><b>{uiText("Body weight")}</b> · {uiText(reason[weight])}</p>}
    {exercise !== "received" && <p><b>{uiText("Exercise minutes")}</b> · {exercise === "interrupted" && weight === "interrupted"
      ? uiText("The weight query stopped first. Try “Exercise minutes only (7 days)” separately.")
      : uiText(reason[exercise])}</p>}
    <FillHelp weight={weight !== "received"} exercise={exercise !== "received"} expanded={empty}/>
  </div>;
}

function Setup({ shortcutAction, firstUse }: { shortcutAction: ReactNode; firstUse: boolean }) {
  const [url, setUrl] = useState(""), [copied, setCopied] = useState(false);
  async function copy() {
    const link = window.location.origin + "/#apple-health";
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true); setUrl("");
    } catch {
      setUrl(link); setCopied(false);
    }
  }
  return <details className="ah-setup" open={firstUse}>
    <summary><Smartphone aria-hidden size={18}/>{uiText("Set up the iPhone shortcut")}<ChevronDown aria-hidden size={17}/></summary>
    <div className="ah-guide">
      <ol>
        <li>
          {uiText("For a shortcut back to this page, copy its link before installing. You can also leave the URL blank and open this page yourself.")}
          <div><button type="button" className="health-button" onClick={copy}><Copy aria-hidden size={16}/>{uiText("Copy setup link")}</button>
            {copied && <span role="status">{uiText("Link copied for shortcut setup. After setup, run the shortcut to copy your readings.")}</span>}
            {url && <input aria-label={uiText("Select and copy this link")} readOnly value={url} onFocus={event => event.target.select()}/>}
          </div>
        </li>
        <li>{uiText("Tap the download button in Safari on your iPhone. Open Daily-Pantry-Health-v5.shortcut in Safari Downloads or Files → Downloads. Review the actions, enter the optional link and add the shortcut.")}
          <div>{shortcutAction}</div>
        </li>
        <li>{uiText("Unlock your iPhone and choose “Sync all” for today and yesterday. Allow only the Health categories you want to share. Paste here within 5 minutes.")}</li>
      </ol>
      <p>{uiText("Choose “Skip exercise minutes” only if you want to omit exercise. To skip active energy too, choose “Weight, steps and sleep”.")}</p>
      <p>{uiText("For the past week, choose “Fill weight and exercise (7 days)”, “Weight only (7 days)” or “Exercise minutes only (7 days)”.")}</p>
    </div>
  </details>;
}

const activityFields = [
  { key: "activeKcal", label: "Active energy (kcal)" },
  { key: "exerciseMinutes", label: "Exercise minutes" },
] as const;
type ActivityKey = typeof activityFields[number]["key"];
type ActivityInputs = Record<string, Partial<Record<ActivityKey, string>>>;

function initialActivity(snapshots: AppleHealthSnapshot[]) {
  const inputs: ActivityInputs = {};
  for (const row of snapshots) {
    for (const { key } of activityFields) {
      if (row[key] != null) (inputs[row.date] ??= {})[key] = String(row[key]);
    }
  }
  return inputs;
}

function applyActivity(row: AppleHealthSnapshot, inputs: ActivityInputs[string]) {
  const next = { ...row };
  for (const { key } of activityFields) {
    const input = inputs[key]?.trim();
    if (input === undefined) continue;
    if (!input) { delete next[key]; continue; }
    if (!/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(input)) throw new Error("Enter a nonnegative number or leave the field blank.");
    next[key] = Number(input.replace(",", "."));
  }
  if (!fields.some(({ key }) => next[key] != null)) throw new Error("Keep at least one reading for this day.");
  return next;
}

type SleepReview = { labels: string[]; decisions: Map<string, boolean>; unresolved: boolean };

function prepare(state: HealthState, snapshots: AppleHealthSnapshot[], activity: ActivityInputs = {}, issues: Record<string, string> = {}) {
  // A sleep-only preview can be empty until the user identifies the stages.
  const result = snapshots.length ? previewAppleHealth(state, snapshots) : {
    days: [], changedCount: 0, manualWeightDates: [], manualTrainingDates: [],
  };
  const dates = new Set(snapshots.map(day => day.date));
  return { ...result, days: result.days.filter(day => dates.has(day.date)).reverse(), snapshots, activity, issues,
    revision: state.revision, operationId: crypto.randomUUID() };
}

function isSetupLink(raw: string) {
  const text = raw.trim();
  if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?\/?#apple-health$/i.test(text)) return true;
  return typeof window !== "undefined" && text.replace(/\/$/, "") === window.location.origin;
}
type Review = ReturnType<typeof prepare>;
type Busy = "load" | "read" | "save";

export default function AppleHealthPanel({ shortcutAction }: { shortcutAction: ReactNode }) {
  const [state, setState] = useState<HealthState | null>(null), [review, setReview] = useState<Review | null>(null);
  const [busy, setBusy] = useState<Busy | null>("load"), [blocked, setBlocked] = useState(false);
  const [manual, setManual] = useState(false), [date, setDate] = useState("");
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [sleep, setSleep] = useState<SleepReview | null>(null);
  const [coverage, setCoverage] = useState<ShortcutCoverage>();
  const sleepSource = useRef("");
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [auth, setAuth] = useState(false);
  const pasteBox = useRef<HTMLTextAreaElement>(null), filePicker = useRef<HTMLInputElement>(null);
  const lock = useRef(false), reviewHeading = useRef<HTMLHeadingElement>(null), feedback = useRef<HTMLDivElement>(null);
  const days = state?.appleHealth ?? [];
  const selectedIndex = date ? days.findIndex(row => row.date === date) : -1;
  const index = selectedIndex < 0 ? days.length - 1 : selectedIndex;
  const selected = days[index];
  const disabled = !state || !!busy || blocked;
  const editingActivity = review && Object.keys(review.activity).length > 0;
  const invalid = review && Object.keys(review.issues).length > 0;
  const noSleep = !!sleep && !review?.snapshots.some(row => row.sleepMinutes != null);

  function closeReview() {
    sleepSource.current = "";
    setSleep(null); setCoverage(undefined); setReview(null);
  }

  function classify(label: string, choice: string) {
    if (!review || !state || !sleep || !sleepSource.current || !sleep.labels.includes(label) || disabled || lock.current) return;
    const decisions = new Map(sleep.decisions);
    if (choice === "asleep" || choice === "exclude") decisions.set(label, choice === "asleep");
    else decisions.delete(label);
    try {
      const { snapshots, unrecognizedSleep } = parseAppleHealthImport(sleepSource.current, decisions);
      // The parser recomputes sleep across days. Keep current activity corrections,
      // including skipped fields, instead of reintroducing the phone's totals.
      const issues: Record<string, string> = {};
      const updated = snapshots.map(row => {
        const inputs = review.activity[row.date];
        if (!inputs) return row;
        try {
          const next = applyActivity(row, inputs);
          previewAppleHealth(state, [next]);
          return next;
        } catch (cause) {
          issues[row.date] = cause instanceof Error ? uiText(cause.message) : uiText("Check the daily totals.");
          return row;
        }
      });
      setReview(prepare(state, updated, review.activity, issues));
      setSleep({ ...sleep, decisions, unresolved: unrecognizedSleep.length > 0 });
    } catch (cause) {
      closeReview();
      setError(cause instanceof Error ? uiText(cause.message) : uiText("Run the shortcut again and paste the new result."));
    }
  }

  function adjust(date: string, field: ActivityKey, text: string) {
    if (!review || !state || disabled || lock.current || review.activity[date]?.[field] === undefined) return;
    const inputs = { ...review.activity[date], [field]: text };
    const activity = { ...review.activity, [date]: inputs };
    const issues = { ...review.issues };
    delete issues[date];
    try {
      const snapshots = review.snapshots.map(row => row.date === date ? applyActivity(row, inputs) : row);
      setReview(prepare(state, snapshots, activity, issues));
    } catch (cause) {
      issues[date] = cause instanceof Error ? uiText(cause.message) : uiText("Check the daily totals.");
      setReview({ ...review, activity, issues });
    }
  }

  // A refresh invalidates the reviewed revision. Always re-preview before retrying.
  async function request(submission?: Review) {
    if (lock.current || (submission && (disabled || invalid || !submission.changedCount || submission.revision !== state?.revision))) return;
    lock.current = true;
    setBusy(submission ? "save" : "load"); setError(""); setNotice("");
    try {
      const response = await fetch("/api/health", submission ? {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import_apple_health", operationId: submission.operationId,
          expectedRevision: submission.revision, snapshots: submission.snapshots }),
      } : { cache: "no-store" });
      setAuth(response.status === 401);
      if (!response.ok) {
        const details = await response.json().catch(() => null) as Pick<HealthResponse, "error"> | null;
        setBlocked(true);
        if (response.status !== 409 && sleep) closeReview();
        setError(response.status === 409 ? uiText("Health records changed elsewhere. Refresh and try again.")
          : uiText(details?.error || "Unable to load health records. Try again."));
        return;
      }
      const latest = (await response.json() as HealthResponse).state;
      if (!latest || !Number.isSafeInteger(latest.revision) || !Array.isArray(latest.sessions) || !Array.isArray(latest.measurements))
        throw new Error();
      validateAppleHealthStore(latest.appleHealth);
      setState(latest); setBlocked(false);
      if (submission) {
        if (previewAppleHealth(latest, submission.snapshots).changedCount !== 0) throw new Error();
        setDate(submission.days[0].date); closeReview();
        setNotice(uiText("Apple Health summary saved. Chat can read it when planning meals."));
      } else if (review) {
        try { setReview(prepare(latest, review.snapshots, review.activity, review.issues)); }
        catch (cause) {
          closeReview();
          setError(cause instanceof Error ? uiText(cause.message) : uiText("Run the shortcut again and paste the new result."));
        }
      }
    } catch {
      if (sleep) closeReview();
      setBlocked(true);
      setError(submission ? uiText("Save result is unconfirmed. Refresh to verify.") : uiText("Unable to load health records. Try again."));
    } finally { setBusy(null); lock.current = false; }
  }
  useEffect(() => { void request(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const reviewing = !!review;
  useEffect(() => { if (reviewing) reviewHeading.current?.focus(); }, [reviewing]);
  useEffect(() => { if (error || notice) feedback.current?.scrollIntoView({ block: "nearest" }); }, [error, notice]);

  // Keep raw input out of requests, storage and URLs. Clipboard reads always follow a tap.
  async function read(source: "clipboard" | "manual" | File) {
    if (disabled || lock.current || !state) return;
    lock.current = true;
    setBusy("read"); setError(""); setNotice("");
    try {
      let raw: string;
      try {
        if (typeof source !== "string" && source.size > maxBytes) { setError(uiText("Choose a shortcut result up to 2 MB.")); return; }
        raw = source === "clipboard" ? await navigator.clipboard.readText()
          : source === "manual" ? pasteBox.current?.value ?? "" : await source.text();
      } catch {
        setManual(true); setError(uiText("Paste the shortcut result in the text box instead.")); return;
      }
      if (isSetupLink(raw)) {
        setSetupDismissed(true);
        if (source === "manual" && pasteBox.current) pasteBox.current.value = "";
        setError(uiText("You pasted the setup link. Run the shortcut on your iPhone, wait for it to finish, then paste again without copying the link."));
        return;
      }
      const { snapshots, unrecognizedSleep, coverage } = parseAppleHealthImport(raw);
      setReview(prepare(state, snapshots, /^DP[35]\|/.test(raw.trimStart()) ? initialActivity(snapshots) : {}));
      setCoverage(coverage);
      if (unrecognizedSleep.length) {
        // An empty label marks hidden or excess stages. Never guess their meaning.
        const labels = unrecognizedSleep.includes("") || unrecognizedSleep.length > 5 ? [] : unrecognizedSleep;
        sleepSource.current = labels.length ? raw : "";
        setSleep({ labels, decisions: new Map(), unresolved: true });
      }
      setManual(false);
    } catch (cause) {
      closeReview();
      setError(cause instanceof Error ? uiText(cause.message) : uiText("Run the shortcut again and paste the new result."));
    } finally { lock.current = false; setBusy(null); }
  }

  return <div className="health-module apple-health">
    <header className="health-heading">
      <div><span className="health-eyebrow">{uiText("MY HEALTH NOTES")}</span>
        <h1>{uiText("Apple Health")}<span>.</span></h1>
        <p>{uiText("Share daily readings with Chat for meal planning. Food inventory stays unchanged.")}</p>
      </div>
      <button type="button" className="health-button quiet" aria-label={uiText("Refresh health records")} disabled={!!busy} onClick={() => void request()}>
        <RefreshCw size={17} aria-hidden className={busy === "load" ? "spin" : ""}/>
      </button>
    </header>
    {error && <div className="health-alert" role="alert" ref={feedback}>
      <span>{error}</span>
      {auth ? <a href="/signin-with-chatgpt?return_to=%2F%23apple-health" target="_top">{uiText("Sign in and retry")}</a>
        : blocked && <button type="button" disabled={!!busy} onClick={() => void request()}>{uiText("Refresh and review")}</button>}
    </div>}
    {notice && <div className="health-notice" role="status" ref={feedback}><Check aria-hidden size={17}/>{notice}</div>}
    {busy === "load" && !state && <div className="health-sync" role="status"><Loader2 className="spin" aria-hidden size={18}/>{uiText("Loading health records…")}</div>}
    {review ? <section className="health-panel ah-review">
      <h2 tabIndex={-1} ref={reviewHeading}>{uiText("Review the daily summary")}</h2>
      {coverage && <Coverage coverage={coverage} empty={!review.snapshots.length && !sleep}/>}
      {sleep && <div className="ah-sleep">
        <div role="status">
          <strong>{sleep.unresolved ? uiText("Unknown sleep stage. All sleep is skipped for now.")
            : noSleep ? uiText("No sleep duration to import.") : uiText("Sleep recalculated for this import.")}</strong>
          {noSleep && <p>{review.snapshots.length
            ? uiText("Saved sleep stays unchanged. You can confirm the other readings separately.")
            : uiText("Saved sleep stays unchanged. There are no other readings to import.")}</p>}
          <p>{uiText("Nothing is sent until you confirm.")}</p>
        </div>
        {sleep.labels.length ? <details>
          <summary>{uiText("Identify sleep stages on this device")}<ChevronDown size={16} aria-hidden/></summary>
          <p>{uiText("Identify every stage to include sleep. If unsure, leave it undecided. Labels and choices stay on this device for this import only.")}</p>
          {sleep.labels.map(label => <label key={label}>
            <bdi>{label}</bdi>
            <select disabled={disabled} autoComplete="off" value={!sleep.decisions.has(label) ? "" : sleep.decisions.get(label) ? "asleep" : "exclude"}
              onChange={event => classify(label, event.target.value)}>
              <option value="">{uiText("Undecided")}</option>
              <option value="asleep">{uiText("Count as asleep")}</option>
              <option value="exclude">{uiText("Exclude (awake or in bed)")}</option>
            </select>
          </label>)}
        </details> : <p>{uiText("Check the stage names in Apple Health and run the shortcut again.")}</p>}
      </div>}
      {editingActivity && <p className="ah-activity-note">{uiText("Daily activity totals come from Shortcuts. Multiple sources can affect totals. Check them against Apple Health.")}</p>}
      {review.days.map(day => <article key={day.date}>
        <header><h3>{day.date}</h3><span>{uiText("Read on ")}{clock(day.capturedAt)} · {uiText("Toronto time")}</span></header>
        <DayMetrics day={day} prior={days.find(item => item.date === day.date)} measurements={state?.measurements}/>
        {review.activity[day.date] && <details className="ah-activity">
          <summary>{uiText("Check or adjust activity")}<ChevronDown size={16} aria-hidden/></summary>
          <div>
            {activityFields.map(({ key, label }) => review.activity[day.date][key] !== undefined && <label key={key}>
              {uiText(label)}
              <input type="text" inputMode="decimal" autoComplete="off" disabled={disabled}
                aria-label={day.date + " " + uiText(label)} value={review.activity[day.date][key]}
                onChange={event => adjust(day.date, key, event.target.value)}/>
            </label>)}
          </div>
          <p>{uiText("Clear a field to skip it and keep any saved reading.")}</p>
        </details>}
        {review.issues[day.date] && <p className="ah-activity-error" role="alert">{day.date} · {review.issues[day.date]}</p>}
      </article>)}
      {!noSleep && review.snapshots.length > 0 && <p>{editingActivity ? uiText("Sleep uses the wake date. Exercise minutes do not create workouts.")
        : uiText("Overlapping device readings are estimated and can differ from Apple Health. Sleep uses the wake date. Exercise minutes do not create workouts.")}</p>}
      {review.manualWeightDates.length > 0 && <p>{uiText("The weight chart keeps existing measurements for ")}{review.manualWeightDates.join(", ")}</p>}
      {review.manualTrainingDates.length > 0 && <p>{uiText("Exercise minutes can overlap existing training. Your sessions stay separate.")}</p>}
      {!invalid && review.snapshots.length > 0 && <p>{review.changedCount ? uiText("Only the daily summary is sent. New readings replace earlier values for that date. Missing readings keep their previous values.")
        : uiText("This summary is already saved.")}</p>}
      <footer>
        <button className="health-button" type="button" disabled={!!busy} onClick={() => { closeReview(); if (!blocked) setError(""); }}>
          {review.changedCount || !review.snapshots.length ? uiText("Cancel") : uiText("Back to summaries")}
        </button>
        {review.changedCount > 0 && <button type="button" className="health-button primary" disabled={disabled || !!invalid} onClick={() => void request(review)}>
          <Check aria-hidden size={17}/>{busy === "save" ? uiText("Saving…") : uiText("Confirm import")}
        </button>}
      </footer>
    </section> : <section className="health-panel ah-import">
      <div className="ah-intro">
        <div><h2>{uiText("Import from iPhone")}</h2>
          <p>{uiText("Run the shortcut on your iPhone. It copies the readings for you. Once it finishes, tap Paste and preview.")}</p>
          <p>{uiText("If it stops at Weight or Exercise Time, paste here within 5 minutes to recover earlier readings.")}</p></div>
        <button className="health-button primary" type="button" disabled={disabled} onClick={() => void read("clipboard")}>
          <ClipboardPaste aria-hidden size={18}/>{uiText("Paste and preview")}
        </button>
      </div>
      <div className="ah-options">
        <button className="health-button quiet" aria-expanded={manual} type="button" disabled={disabled} onClick={() => setManual(!manual)}>
          {uiText("Paste manually")}<ChevronDown aria-hidden size={15}/>
        </button>
        <button className="health-button quiet" type="button" disabled={disabled} onClick={() => filePicker.current?.click()}>
          <FileText aria-hidden size={16}/>{uiText("Choose file")}
        </button>
        <input hidden type="file" ref={filePicker} accept=".txt,.json,text/plain,application/json" onChange={event => {
          const file = event.target.files?.[0]; event.target.value = "";
          if (file) void read(file);
        }}/>
      </div>
      {manual && <div className="ah-manual">
        <textarea ref={pasteBox} aria-label={uiText("Shortcut result")} disabled={disabled} rows={3} autoComplete="off"
          spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={uiText("Paste the text copied by the shortcut")}/>
        <button type="button" className="health-button" disabled={disabled} onClick={() => void read("manual")}>{uiText("Preview summary")}</button>
      </div>}
      <Setup shortcutAction={shortcutAction} firstUse={!!state && !days.length && !setupDismissed}/>
    </section>}
    {selected && !review && <section className="health-panel ah-history">
      <header>
        <h2>{uiText("Saved summaries")}</h2>
        <div>
          <button type="button" aria-label={uiText("Previous saved day")} disabled={index <= 0} onClick={() => setDate(days[index - 1].date)}><ChevronLeft aria-hidden size={18}/></button>
          <time dateTime={selected.date}>{selected.date}</time>
          <button type="button" aria-label={uiText("Next saved day")} disabled={index < 0 || index >= days.length - 1} onClick={() => setDate(days[index + 1].date)}><ChevronRight aria-hidden size={18}/></button>
        </div>
      </header>
      <DayMetrics day={selected} measurements={state?.measurements}/>
      <p>{uiText("Read on ")}{clock(selected.capturedAt)} · {uiText("Saved on ")}{clock(selected.updatedAt)} · {uiText("Toronto time")}</p>
      <FillHelp weight={selected.weightKg == null} exercise={selected.exerciseMinutes == null}/>
    </section>}
  </div>;
}
