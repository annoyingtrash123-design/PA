// Task briefs: once a day, ONE request covers every task still waiting for a brief (what it involves, a first step,
// a realistic time, the best time of day, the goal it helps with). It runs after the evening wind-down is shown, or
// the next morning after the summary if the evening was missed, or from the Tasks tab button. It uses the fast model
// and is not counted against the summaries' daily allowance.
import { api, today } from "../core";
import { hasKey } from "./cache";
import { generate, parseJsonObject } from "./gemini";
import { addDays } from "../util/dates";

const KEY = "pa-briefs";
/** At most this many brief requests a day (the automatic one plus a tap or two on the button). */
export const MAX_BRIEF_RUNS = 3;

interface Runs {
  date: string;
  runs: number;
  /** the last day the automatic pass ran */
  last?: string;
}
function readRuns(): Runs {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || "null");
    if (j && typeof j.date === "string") return j;
  } catch {
    // start fresh
  }
  return { date: "", runs: 0 };
}
function noteRun(auto: boolean) {
  const d = today();
  const r = readRuns();
  const next: Runs = { date: d, runs: r.date === d ? r.runs + 1 : 1, last: auto ? d : r.last };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // fine
  }
}

/** Whether the automatic pass should run now: the evening after the wind-down (once a day), or the next morning if
 *  the evening didn't run. */
export function dueAutomatic(kind: "morning" | "evening", day: string, last: string | undefined): boolean {
  if (kind === "evening") return last !== day;
  return !last || last < addDays(day, -1);
}

let running: Promise<number> | null = null;

/** One batched request for every task waiting. Resolves to the number of briefs stored (0 when nothing waited). */
export function runBriefs(o: { auto: boolean }): Promise<number> {
  if (running) return running;
  running = (async () => {
    if (!hasKey()) return 0;
    const r = readRuns();
    if (r.date === today() && r.runs >= MAX_BRIEF_RUNS) return 0;
    const prep = api<{ tasks: { id: number; title: string }[]; system_prompt: string | null; user_prompt: string | null }>("GET", "/api/briefs/pending");
    // nothing waiting: not a run (tasks added later the same evening still get their brief)
    if (!prep.tasks.length || !prep.system_prompt || !prep.user_prompt) return 0;
    noteRun(o.auto);
    const raw = await generate({ system: prep.system_prompt, user: prep.user_prompt, json: true, fast: true, uncounted: true, bypassBudget: true, maxTokens: 4096, tag: "task briefs" });
    const obj = parseJsonObject(raw);
    const briefs = obj && Array.isArray(obj.briefs) ? obj.briefs : [];
    if (!briefs.length) return 0;
    const res = api<{ stored: number }>("POST", "/api/briefs", { briefs, source: "ai" });
    return res.stored;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** The automatic pass, if it's due (never throws; a failure just waits for the next chance). */
export function maybeRunBriefs(kind: "morning" | "evening"): void {
  if (!hasKey() || !dueAutomatic(kind, today(), readRuns().last)) return;
  void runBriefs({ auto: true }).catch(() => undefined);
}
