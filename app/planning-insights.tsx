"use client";

import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import type { PlanningInsights } from "@/lib/planning-insights.mjs";
import { canonicalLocalDate } from "@/lib/calendar-date.mjs";
import { uiLocale, uiText } from "@/lib/ui-language.mjs";
import "./planning-insights.css";

type Comparison = PlanningInsights["strength"]["comparisons"][number];
const changes = { up: "Improved", down: "Lower", steady: "Unchanged", mixed: "Mixed changes" };
const basis: Record<string, string> = { bodyweight: "Bodyweight", machine: "Machine label", single_hand: "Per hand", total: "Total load" };
function signed(value: number) {
  return value.toLocaleString(uiLocale(), { signDisplay: "exceptZero", maximumFractionDigits: 2 });
}

function WorkSet({ set }: { set: Comparison["latest"] }) {
  return <span><time dateTime={set.date}>{set.date}</time> · {set.kg != null && <>{set.kg}{uiText(" kg")} × </>}{set.reps}{uiText(" reps")}
    {set.rir != null && <> · {uiText("RIR ")}{set.rir}</>}{set.rpe != null && <> · {uiText("RPE ")}{set.rpe}</>}
  </span>;
}

function Recovery({ recovery: r }: { recovery: PlanningInsights["recovery"] }) {
  const cues = [];
  if (r.sleepMinutes != null && r.baselineSleepMinutes != null && r.signals.includes("shorter_sleep")) {
    cues.push(uiText("Sleep below usual by ") + Math.round(r.baselineSleepMinutes - r.sleepMinutes) + uiText(" min"));
  }
  if (r.signals.includes("training_streak")) cues.push(uiText("Consecutive training days · ") + r.consecutiveDays);
  if (r.signals.includes("lower_performance")) cues.push(uiText("Several lifts declined"));
  const status = r.status === "review" ? uiText("Check how you feel before training")
    : r.status === "insufficient" ? uiText("Limited sleep or training history") : uiText("No pattern across multiple indicators");
  return <>{[status, ...cues].join(" · ")}</>;
}

function Intake({ energy }: { energy: PlanningInsights["energy"] }) {
  if (!energy.available || energy.intakeDays == null) return <>{uiText("Food records unavailable")}</>;
  return <>
    {energy.intakeDays}/14{uiText(" days")} · {energy.averageKcal != null && energy.intakeDays > 0 &&
      <>{Math.round(energy.averageKcal).toLocaleString(uiLocale())}{uiText(" kcal/day")} · </>}
    {energy.status === "insufficient" ? uiText("Too few records for a trend")
      : energy.intakeChangeKcal == null ? uiText("No comparable intake period")
        : <>{uiText("vs. prior 14 days ")}{signed(Math.round(energy.intakeChangeKcal))}{uiText(" kcal/day")}</>}
  </>;
}

function Summary({ data }: { data: PlanningInsights }) {
  const { guidance, recovery, energy, strength } = data;
  const first = strength.comparisons[0];
  const meal = guidance.meal === "training" ? guidance.trainingStatus === "completed"
    ? uiText("Training logged. Account for it when planning remaining meals.")
    : uiText("Training planned. Consider the session time when scheduling meals.")
    : guidance.meal === "recovery" ? uiText("Check how you feel before changing meals or training.")
    : guidance.meal === "routine" ? uiText("Use your usual meal preferences unless your plans change.")
    : uiText("Too little recent information to suggest a change.");
  return <>
    <p className="pi-hint"><time dateTime={data.targetDate}>{data.targetDate}</time> · {meal}</p>
    <dl>
      <div><dt>{uiText("Working sets")}</dt><dd>{first
        ? <><bdi>{first.name}</bdi> · {uiText(changes[first.trend])} · <time dateTime={first.latest.date}>{first.latest.date}</time></>
        : uiText("No comparable working sets yet")}</dd></div>
      <div><dt>{uiText("Recovery")}</dt><dd><Recovery recovery={recovery}/></dd></div>
      <div><dt>{uiText("Food only")}</dt><dd><Intake energy={energy}/></dd></div>
    </dl>
    <details>
      <summary>{uiText("Records through ")}{data.asOf}<ChevronDown aria-hidden size={16}/></summary>
      {strength.comparisons.map((row, index) => <p key={index}>
        <strong><bdi>{row.name}</bdi>{row.equipment && <> · <bdi>{row.equipment}</bdi></>} · {uiText(basis[row.loadBasis])} · {uiText(changes[row.trend])}</strong>
        <br/><WorkSet set={row.previous}/> → <WorkSet set={row.latest}/>
      </p>)}
      {recovery.sleepMinutes != null && <p>{uiText("Sleep")} · {recovery.sleepDate} · {Math.round(recovery.sleepMinutes)}{uiText(" min")}
        {recovery.baselineSleepMinutes != null && <> · {uiText("Recent median ")}{Math.round(recovery.baselineSleepMinutes)}{uiText(" min")}</>}</p>}
      {energy.available && <p>{uiText("Food averages use fully logged days in the last 14 days through yesterday. Supplements are excluded.")}</p>}
      {energy.weightChangeKg != null && energy.weightPeriodDays && <p>
        {energy.weightPeriodDays === 7 ? uiText("Change in 7-day average weight ") : uiText("Change in 14-day average weight ")}
        {signed(energy.weightChangeKg)}{uiText(" kg")}
      </p>}
    </details>
  </>;
}

function usable(data: PlanningInsights, target: string, today: string, revision: number) {
  return data?.available === true && data.targetDate === target && data.asOf === today
    && data.healthRevision === revision
    && ["training", "recovery", "routine", "insufficient"].includes(data.guidance?.meal)
    && !(target > today && data.guidance.trainingStatus === "completed")
    && ["review", "stable", "insufficient"].includes(data.energy?.status)
    && (!data.energy.available || Number.isInteger(data.energy.intakeDays))
    && ["review", "no_flag", "insufficient"].includes(data.recovery?.status)
    && (!data.recovery.sleepDate || data.recovery.sleepDate <= today)
    && Array.isArray(data.recovery?.signals) && Array.isArray(data.strength?.comparisons)
    && data.strength.comparisons.every(row => typeof row?.name === "string" && Object.hasOwn(changes, row.trend)
      && row.previous?.date < row.latest?.date && row.latest?.date <= today);
}

export default function PlanningSummary({ revision }: { revision: number }) {
  const [today, setToday] = useState(() => canonicalLocalDate());
  const [tomorrow, setTomorrow] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ key: string; summary: PlanningInsights | null } | null>(null);
  // Advance the Toronto calendar key, independent of the device time zone or DST.
  const target = tomorrow ? new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10) : today;
  const key = [today, target, revision, refresh].join("/");
  useEffect(() => {
    const checkDate = () => setToday(canonicalLocalDate());
    const revalidate = () => { checkDate(); setRefresh(value => value + 1); };
    const timer = window.setInterval(checkDate, 60_000);
    window.addEventListener("focus", revalidate);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", revalidate); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      let summary: PlanningInsights | null = null;
      try {
        const response = await fetch("/api/planning-insights?targetDate=" + target, { cache: "no-store", signal: controller.signal });
        if (response.ok) {
          const data = await response.json() as PlanningInsights;
          if (usable(data, target, today, revision)) summary = data;
        }
      } catch { /* Optional context must never block the records page. */ }
      if (!controller.signal.aborted) setResult({ key, summary });
    }
    void load();
    return () => controller.abort();
  }, [key, target, today, revision]);

  return <section className="health-panel planning-insights">
    <header><h2>{uiText("Meal planning notes")}</h2>
      <div className="health-segmented" role="group" aria-label={uiText("Planning day")}>
        {[false, true].map(next => <button key={String(next)} className={next === tomorrow ? "selected" : ""}
          type="button" aria-pressed={next === tomorrow} onClick={() => { if (next !== tomorrow) { setResult(null); setTomorrow(next); } }}>
          {next ? uiText("Tomorrow") : uiText("Today")}
        </button>)}
      </div>
    </header>
    {result?.key !== key ? <p role="status">{uiText("Loading…")}</p> : result.summary
      ? <Summary data={result.summary}/> : <p role="status">{uiText("Planning notes unavailable. Refresh health records to retry.")}</p>}
  </section>;
}
