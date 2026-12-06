import "server-only";
import type { Application, EvaluationView } from "@/lib/types";
import { engineLabel, getCompareReader, getCompareReasoner, getReader, getReasoner } from "./ai";
import { getStore } from "./store";

// Acceptance testing (PRD §9) and the blind comparison of two engines.
//
//   AI_RUN_LABEL        a name for the test run ("uat-1"). While it is set, every
//                       reading and briefing carries it, and reviewers are asked
//                       to mark each summary and department recommendation
//                       acceptable or not.
//   AI_COMPARE_READER   a second engine (AI_COMPARE_REASONER for its second step).
//                       Every letter is then read by both engines and shown as
//                       "Reading 1" and "Reading 2", without saying which is which.
//   AI_SHUFFLE_SEED     fixes which engine is Reading 1 for each letter
//                       (default: the run label). Choose it before testing starts.
//
// Both need the PostgreSQL store (STORE=postgres): the JSON stores cannot hold a
// second reading, a review or a mark. Without it these settings are ignored.

export interface EvaluationMode {
  /** Label on readings and briefings of this run; null outside a test run. */
  runLabel: string | null;
  /** Ask for "acceptable / not acceptable" on summaries, recommendations and briefings. */
  marks: boolean;
  /** Two engines read every letter. */
  compare: boolean;
  seed: string;
}

let warned = false;
const warnOnce = (message: string) => {
  if (!warned) console.warn(`[evaluation] ${message}`);
  warned = true;
};

export function evaluationMode(): EvaluationMode {
  const wanted = !!process.env.AI_COMPARE_READER;
  const label = process.env.AI_RUN_LABEL?.trim() || null;
  const off: EvaluationMode = { runLabel: null, marks: false, compare: false, seed: "" };
  if (!wanted && !label) return off;
  if (!getStore().evaluation) {
    warnOnce("AI_RUN_LABEL / AI_COMPARE_READER are set but the store is not PostgreSQL (STORE=postgres): ignored");
    return off;
  }
  let compare = wanted;
  if (compare) {
    const first = engineLabel(getReader().id, getReasoner().id);
    const second = engineLabel(getCompareReader()!.id, getCompareReasoner()!.id);
    if (first === second) {
      warnOnce(`the comparison engine is the same as the main engine (${first}): comparison is off`);
      compare = false;
    }
  }
  const runLabel = label ?? (compare ? "compare" : null);
  return { runLabel, marks: runLabel !== null, compare, seed: process.env.AI_SHUFFLE_SEED?.trim() || runLabel || "" };
}

/**
 * The application as the browser may see it. While two engines are compared,
 * nothing that tells them apart leaves the server: the engine names and
 * timings of the reading, and the audit line that names the engine.
 */
export function forBrowser<T extends Pick<Application, "audit"> & { extraction?: Application["extraction"] }>(app: T, mode = evaluationMode()): T {
  if (!mode.compare) return app;
  return {
    ...app,
    ...(app.extraction ? { extraction: { ...app.extraction, engine: { reader: "", reasoner: "" }, timings_ms: { reader: 0, reasoner: 0 } } } : {}),
    audit: app.audit.map((e) => (e.action.startsWith("ai_read (") ? { ...e, action: "ai_read (…)" } : e)),
  };
}

/**
 * What the review screen needs beyond the application itself: whether marks are
 * asked for, the letter type, and the readings to review in tab order. Null
 * outside a test run.
 */
export async function evaluationView(app: Application, mode = evaluationMode()): Promise<EvaluationView | null> {
  const ev = getStore().evaluation;
  if (!ev || !mode.marks) return null;
  const view: EvaluationView = { marks: true, compare: mode.compare, letter_type: await ev.letterType(app.token), readings: [] };
  if (app.status === "read") {
    view.readings = (await ev.blindReadings(app.token))
      .filter((r) => r.status === "succeeded" && r.reader && r.reasoner)
      .map((r) => ({ position: r.position, reader: r.reader!, reasoner: r.reasoner! }));
  }
  return view;
}
