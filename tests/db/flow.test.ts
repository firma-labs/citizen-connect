// The PostgreSQL store and the evaluation flow, end to end, against a scratch
// database (run by scripts/test-db.mjs: `npm run test:db`). Mock engines and a
// fictional letter only.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import pg from "pg";
import { evaluationMode, evaluationView, forBrowser } from "@/lib/server/evaluation";
import { claimRead, runRead, verifyApplication } from "@/lib/server/pipeline";
import { getStore } from "@/lib/server/store";
import { closePostgres } from "@/lib/server/store/postgres";
import { ReviewIncompleteError } from "@/lib/server/store/types";
import type { Application, VerifiedFields } from "@/lib/types";

const store = getStore();
const ev = store.evaluation!;

// The owner's connection, to look at what the app's restricted role wrote.
const owner = new pg.Pool({ connectionString: process.env.TEST_OWNER_URL, max: 2 });
const rows = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows;

after(async () => {
  await owner.end();
  await closePostgres();
});

/** Engines and run for the tests that follow. */
function configure(env: { reader?: string; compare?: string | null; run?: string | null; seed?: string | null }) {
  const set = (name: string, value: string | null | undefined) => {
    if (value == null) delete process.env[name];
    else process.env[name] = value;
  };
  set("AI_READER", env.reader ?? "mock");
  set("AI_COMPARE_READER", env.compare ?? null);
  set("AI_RUN_LABEL", env.run ?? null);
  set("AI_SHUFFLE_SEED", env.seed ?? null);
}

const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
let serial = 0;
function nextToken(): string {
  let n = serial++;
  let tail = "";
  for (let i = 0; i < 5; i++) {
    tail = ALPHABET[n % ALPHABET.length] + tail;
    n = Math.floor(n / ALPHABET.length);
  }
  return `TH-0612-${tail}`;
}

/** A captured letter with its pages uploaded, ready to be read. */
async function capture(letterType: "typed" | "handwritten" | null = "typed", pages = 2): Promise<string> {
  const token = nextToken();
  const now = new Date().toISOString();
  const app: Application = {
    token,
    venue: "TH",
    captured_at: now,
    captured_by: "tester",
    page_count: pages,
    pages_received: [],
    status: "captured",
    read_started_at: null,
    read_error: null,
    extraction: null,
    verified: null,
    verified_at: null,
    verified_by: null,
    sla_due_at: null,
    closing_remark: null,
    sms: [],
    audit: [{ at: now, by: "tester", action: "token_issued" }],
    updated_at: now,
  };
  await store.createIfAbsent(app);
  if (letterType) await ev.setLetterType(token, letterType);
  for (let i = 0; i < pages; i++) {
    await store.putPage(token, i, { bytes: new Uint8Array([0xff, 0xd8, 0xff, i]), contentType: "image/jpeg" });
    await store.update(token, (a) => ({ ...a, pages_received: [...new Set([...a.pages_received, i])] }));
  }
  return token;
}

async function read(token: string): Promise<Application> {
  assert.equal(await claimRead(token), true, "the letter can be claimed for reading");
  await runRead(token, "9000000001");
  return (await store.get(token))!;
}

/** The form as staff would confirm it from Reading 1, unchanged. */
function confirmedFrom(app: Application): VerifiedFields {
  const { reader, reasoner } = app.extraction!;
  return {
    applicant_name_original: reader.fields.applicant_name_original,
    applicant_name_roman: reader.fields.applicant_name_roman,
    mobile: reader.fields.mobile,
    address: reader.fields.address,
    locality: reader.fields.locality,
    taluka: reader.fields.taluka,
    district: reader.fields.district,
    letter_date: reader.fields.letter_date,
    subject: reader.fields.subject,
    language: reader.language,
    summary_en: reasoner.summary_en,
    summary_local: reasoner.summary_local,
    category: reasoner.category,
    department: reasoner.department,
    secondary_departments: reasoner.secondary_departments,
    priority: reasoner.priority,
    prior_follow_ups: reader.fields.prior_follow_ups,
    attachments: reader.fields.attachments,
    signatories: reader.fields.signatories,
  } as VerifiedFields;
}

const bothMarks = (positions: number[], acceptable = true) =>
  positions.flatMap((position) => (["summary", "recommendation"] as const).map((item) => ({ position, item, acceptable })));

const readingsOf = (token: string) =>
  rows<{ id: string; position: number; engine: string; status: string; is_current: boolean; retries: number; run_label: string | null; error_code: string | null }>(
    `SELECT id::text, reading_position AS position, engine, status, is_current, retries, run_label, error_code
     FROM citizen_connect.ai_readings WHERE token = $1 ORDER BY reading_position, id`,
    [token],
  );

// ---------------------------------------------------------------- the store itself

test("store: a grievance, its pages and the daily allowance round-trip through the database", async () => {
  configure({});
  assert.equal(store.name, "postgres");
  const token = await capture(null, 2);
  const app = (await store.get(token))!;
  assert.equal(app.status, "captured");
  assert.deepEqual(app.pages_received, [0, 1]);

  // Creating it again changes nothing (the phone retries until it succeeds).
  const again = await store.createIfAbsent({ ...app, venue: "NM" });
  assert.equal(again.venue, "TH");

  const page = await store.getPage(token, 1);
  assert.deepEqual([...page!.bytes], [0xff, 0xd8, 0xff, 1]);
  assert.equal(page!.contentType, "image/jpeg");
  assert.equal(await store.getPage(token, 5), null);

  assert.ok((await store.list(50)).some((a) => a.token === token));

  const day = "2026-12-06";
  assert.deepEqual(await store.takeAiRead(day, "u1", 2, 3), { ok: true, used: 1 });
  assert.deepEqual(await store.takeAiRead(day, "u1", 2, 3), { ok: true, used: 2 });
  assert.deepEqual(await store.takeAiRead(day, "u1", 2, 3), { ok: false, reason: "user" });
  assert.deepEqual(await store.takeAiRead(day, "u2", 2, 3), { ok: true, used: 1 });
  assert.deepEqual(await store.takeAiRead(day, "u3", 2, 3), { ok: false, reason: "total" });
  assert.deepEqual(await store.aiReadsOn(day, "u1"), { user: 2, total: 3 });

  await store.update(token, (a) => ({ ...a, archived: { at: new Date().toISOString(), by: "tester", reason: "test", note: null } }) as Application);
  await store.remove(token, "tester");
  assert.equal(await store.get(token), null);
  assert.equal(await store.wasRemoved(token), true);
  assert.equal(await store.getPage(token, 0), null);
});

// ---------------------------------------------------------------- one engine

test("one engine: the reading, its usage and the scores of the verification are recorded", async () => {
  configure({ reader: "mock" });
  assert.deepEqual(evaluationMode(), { runLabel: null, marks: false, compare: false, seed: "" });

  const token = await capture("typed");
  const app = await read(token);
  assert.equal(app.status, "read");
  assert.equal(app.extraction!.engine.reader, "mock");
  assert.equal(app.extraction!.reader.fields.mobile, null, "an unclear mobile number is left empty");
  assert.match(app.audit.at(-1)!.action, /^ai_read \(mock \/ mock, \d+ ms\)$/);

  const readings = await readingsOf(token);
  assert.equal(readings.length, 1);
  assert.deepEqual(
    { position: readings[0].position, engine: readings[0].engine, status: readings[0].status, is_current: readings[0].is_current, run_label: readings[0].run_label },
    { position: 1, engine: "mock", status: "succeeded", is_current: true, run_label: null },
  );
  const usage = await rows<{ stage: string; model: string; calls: number; pages: number | null; input_tokens: string | null; output_tokens: string | null }>(
    `SELECT stage, model, calls, pages, input_tokens::text, output_tokens::text FROM citizen_connect.ai_usage WHERE reading_id = $1 ORDER BY stage`,
    [readings[0].id],
  );
  assert.deepEqual(usage, [
    { stage: "reader", model: "mock", calls: 1, pages: 2, input_tokens: "3000", output_tokens: "900" },
    { stage: "reasoner", model: "mock", calls: 1, pages: null, input_tokens: "1200", output_tokens: "350" },
  ]);

  // Outside a test run no marks are asked for: staff correct one field and confirm.
  const fields = { ...confirmedFrom(app), mobile: "9822034567" };
  const saved = await verifyApplication(token, fields, "tester", "http://localhost");
  assert.equal(saved!.status, "routed");
  assert.equal(saved!.verified!.mobile, "9822034567");
  const scores = await rows<{ outcome: string; n: string }>(
    `SELECT outcome, count(*)::text AS n FROM citizen_connect.reading_field_scores WHERE reading_id = $1 GROUP BY outcome ORDER BY outcome`,
    [readings[0].id],
  );
  assert.deepEqual(scores, [
    { outcome: "accepted", n: "18" },
    { outcome: "edited", n: "1" },
  ]);
});

// ---------------------------------------------------------------- two engines, blind

test("two engines: both readings are stored, shown blind, and verification waits for the review of both", async () => {
  configure({ reader: "mock", compare: "mock:b", run: "uat-test" });
  const mode = evaluationMode();
  assert.deepEqual(mode, { runLabel: "uat-test", marks: true, compare: true, seed: "uat-test" });

  const token = await capture("typed");
  const app = await read(token);
  assert.equal(app.status, "read");
  assert.equal(app.audit.at(-1)!.action, "ai_read (2 of 2)");
  assert.equal(app.reading_live ?? null, null, "nothing is shown while two engines read");

  const readings = await readingsOf(token);
  assert.deepEqual(readings.map((r) => [r.position, r.status, r.is_current, r.run_label]), [
    [1, "succeeded", true, "uat-test"],
    [2, "succeeded", true, "uat-test"],
  ]);
  assert.deepEqual(readings.map((r) => r.engine).sort(), ["mock", "mock:b"]);
  const plan = await rows<{ position: number; engine: string }>(
    `SELECT reading_position AS position, engine FROM citizen_connect.reading_assignments WHERE token = $1 ORDER BY reading_position`,
    [token],
  );
  assert.deepEqual(plan.map((p) => p.engine), readings.map((r) => r.engine), "each engine read at the position the shuffle gave it");
  for (const r of readings) {
    const n = await rows(`SELECT 1 FROM citizen_connect.ai_usage WHERE reading_id = $1 AND engine = $2 AND run_label = 'uat-test'`, [r.id, r.engine]);
    assert.equal(n.length, 2, `usage of ${r.engine} is recorded for both steps`);
  }

  // What the browser gets: two readings, and nothing that says which engine wrote which.
  const view = (await evaluationView(app, mode))!;
  assert.equal(view.compare, true);
  assert.equal(view.letter_type, "typed");
  assert.deepEqual(view.readings.map((r) => r.position), [1, 2]);
  assert.deepEqual(view.readings[0].reader, app.extraction!.reader, "Reading 1 is the one in the form");
  const sent = JSON.stringify({ application: forBrowser(app, mode), evaluation: view });
  assert.ok(!/mock/.test(sent), "no engine name reaches the browser");
  assert.deepEqual(forBrowser(app, mode).extraction!.timings_ms, { reader: 0, reasoner: 0 });
  assert.equal(forBrowser(app, mode).audit.at(-1)!.action, "ai_read (…)");

  // The two mock engines disagree on these fields, whichever is Reading 1.
  const fields = confirmedFrom(app);
  const differing = ["locality", "mobile", "priority", "secondary_departments", "signatories"];

  // No marks: refused, and nothing is saved.
  await assert.rejects(
    () => verifyApplication(token, fields, "tester", "http://localhost", null, { judgements: {}, marks: [] }),
    (e: unknown) => e instanceof ReviewIncompleteError && e.marks.length === 4 && e.fields.length === 0,
  );
  // Marks given, Reading 2's differences not judged: refused, naming the fields.
  await assert.rejects(
    () => verifyApplication(token, fields, "tester", "http://localhost", null, { judgements: { mobile: "wrong" }, marks: bothMarks([1, 2]) }),
    (e: unknown) => e instanceof ReviewIncompleteError && JSON.stringify(e.fields) === JSON.stringify(differing.filter((f) => f !== "mobile")),
  );
  const still = (await store.get(token))!;
  assert.equal(still.status, "read", "a refused verification saves nothing");
  assert.equal(still.verified, null);
  assert.equal((await rows(`SELECT 1 FROM citizen_connect.reading_marks m JOIN citizen_connect.ai_readings r ON r.id = m.reading_id WHERE r.token = $1`, [token])).length, 0);

  // Everything judged: saved, with both readings scored.
  const judgements = Object.fromEntries(differing.map((f) => [f, f === "signatories" ? "also_acceptable" : "wrong"])) as Record<string, "wrong" | "also_acceptable">;
  const marks = [...bothMarks([1]), { position: 2, item: "summary" as const, acceptable: false }, { position: 2, item: "recommendation" as const, acceptable: true }];
  const saved = await verifyApplication(token, fields, "tester", "http://localhost", null, { judgements, marks });
  assert.equal(saved!.status, "routed");

  const scores = await rows<{ position: number; outcome: string; n: string }>(
    `SELECT r.reading_position AS position, s.outcome, count(*)::text AS n
     FROM citizen_connect.reading_field_scores s JOIN citizen_connect.ai_readings r ON r.id = s.reading_id
     WHERE r.token = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    [token],
  );
  assert.deepEqual(scores, [
    { position: 1, outcome: "accepted", n: "19" },
    { position: 2, outcome: "also_acceptable", n: "1" },
    { position: 2, outcome: "matched", n: "12" },
    { position: 2, outcome: "wrong", n: "4" },
  ]);
  const stored = await rows<{ position: number; item: string; acceptable: boolean }>(
    `SELECT r.reading_position AS position, m.item, m.acceptable
     FROM citizen_connect.reading_marks m JOIN citizen_connect.ai_readings r ON r.id = m.reading_id
     WHERE r.token = $1 ORDER BY 1, 2`,
    [token],
  );
  assert.deepEqual(stored, [
    { position: 1, item: "recommendation", acceptable: true },
    { position: 1, item: "summary", acceptable: true },
    { position: 2, item: "recommendation", acceptable: true },
    { position: 2, item: "summary", acceptable: false },
  ]);
  const comparable = await rows<{ comparable: boolean }>(`SELECT DISTINCT comparable FROM citizen_connect.field_score_details WHERE token = $1`, [token]);
  assert.deepEqual(comparable, [{ comparable: true }]);
});

test("two engines: each is Reading 1 exactly half the time, within typed and within handwritten letters", async () => {
  configure({ reader: "mock", compare: "mock:b", run: "uat-balance" });
  for (let i = 0; i < 6; i++) await read(await capture("typed", 1));
  for (let i = 0; i < 4; i++) await read(await capture("handwritten", 1));
  const firsts = await rows<{ letter_type: string; engine: string; n: string }>(
    `SELECT a.letter_type, ra.engine, count(*)::text AS n
     FROM citizen_connect.reading_assignments ra JOIN citizen_connect.grievances a ON a.token = ra.token
     WHERE ra.run_label = 'uat-balance' AND ra.reading_position = 1 GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  assert.deepEqual(firsts, [
    { letter_type: "handwritten", engine: "mock", n: "2" },
    { letter_type: "handwritten", engine: "mock:b", n: "2" },
    { letter_type: "typed", engine: "mock", n: "3" },
    { letter_type: "typed", engine: "mock:b", n: "3" },
  ]);
});

test("two engines: when one fails after its retry, the other reading stands alone and the failure is counted", async () => {
  configure({ reader: "mock", compare: "mock:fail", run: "uat-fail" });
  // Two letters, so the failing engine is planned as Reading 1 once and as Reading 2 once.
  for (let i = 0; i < 2; i++) {
    const token = await capture("typed", 1);
    const app = await read(token);
    assert.equal(app.status, "read");
    assert.equal(app.audit.at(-1)!.action, "ai_read (1 of 2)");
    assert.equal(app.extraction!.reader.fields.locality, "मनोर", "the form holds the reading that succeeded");

    const readings = await readingsOf(token);
    const failed = readings.find((r) => r.engine === "mock:fail")!;
    assert.deepEqual({ status: failed.status, is_current: failed.is_current, retries: failed.retries, error_code: failed.error_code }, { status: "failed", is_current: false, retries: 1, error_code: "upstream" });
    const billed = await rows<{ calls: number; pages: number }>(`SELECT calls, pages FROM citizen_connect.ai_usage WHERE reading_id = $1`, [failed.id]);
    assert.deepEqual(billed, [{ calls: 2, pages: 2 }], "both attempts of the failed engine are counted");

    const mode = evaluationMode();
    const view = (await evaluationView(app, mode))!;
    assert.equal(view.readings.length, 1, "one tab only");
    const position = view.readings[0].position;

    // Only the reading on screen needs marks; there is nothing of a second reading to judge.
    const saved = await verifyApplication(token, confirmedFrom(app), "tester", "http://localhost", null, { judgements: {}, marks: bothMarks([position]) });
    assert.equal(saved!.status, "routed");
    const comparable = await rows<{ comparable: boolean }>(`SELECT DISTINCT comparable FROM citizen_connect.field_score_details WHERE token = $1`, [token]);
    assert.deepEqual(comparable, [{ comparable: false }], "left out of the field comparison");
  }
  const outcomes = await rows<{ engine: string; status: string; n: string }>(
    `SELECT engine, status, count(*)::text AS n FROM citizen_connect.ai_readings WHERE run_label = 'uat-fail' GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  assert.deepEqual(outcomes, [
    { engine: "mock", status: "succeeded", n: "2" },
    { engine: "mock:fail", status: "failed", n: "2" },
  ]);
});

test("two engines: when both fail the letter is marked failed, without saying which engine said what", async () => {
  configure({ reader: "mock:fail", compare: "mock:fail2", run: "uat-fail" });
  const token = await capture("typed", 1);
  const app = await read(token);
  assert.equal(app.status, "read_failed");
  assert.equal(app.extraction, null);
  assert.ok(app.read_error && !/mock/.test(app.read_error));
  assert.equal((await readingsOf(token)).filter((r) => r.status === "failed").length, 2);

  // Read again with engines that work: the letter recovers.
  configure({ reader: "mock", compare: "mock:b", run: "uat-fail" });
  const again = await read(token);
  assert.equal(again.status, "read");
  assert.equal((await ev.blindReadings(token)).filter((r) => r.status === "succeeded").length, 2);
});

test("a rescan replaces the readings: the old ones are kept on record but no longer shown", async () => {
  configure({ reader: "mock", compare: "mock:b", run: "uat-rescan" });
  const { startRescan } = await import("@/lib/server/pipeline");
  const token = await capture("typed", 1);
  await read(token);
  await startRescan(token, 1, "tester");
  assert.equal((await store.get(token))!.extraction, null);
  assert.deepEqual((await evaluationView((await store.get(token))!, evaluationMode()))!.readings, []);
  await store.putPage(token, 0, { bytes: new Uint8Array([1, 2, 3]), contentType: "image/jpeg" });
  await store.update(token, (a) => ({ ...a, pages_received: [0] }));
  const app = await read(token);
  assert.equal(app.status, "read");
  const readings = await readingsOf(token);
  assert.equal(readings.length, 4);
  assert.equal(readings.filter((r) => r.is_current).length, 2);
});

// ---------------------------------------------------------------- briefings

test("briefings are stored with their usage and can be marked", async () => {
  const at = new Date().toISOString();
  const base = { request_id: "6f1f3c0e-58c4-4d1f-9a55-0d2c7f1f0a01", run_label: "uat-test", requested_by: "tester", started_at: at, finished_at: at, duration_ms: 10, retries: 0 };
  const ids = await ev.recordBriefings([
    { ...base, position: 1, engine: "mock", briefer_id: "mock", status: "succeeded", en: "• one", mr: "• एक", error: null, usage: [{ stage: "briefer", model: "mock", tier: "standard", calls: 1, input_tokens: 800, output_tokens: 400 }] },
    { ...base, position: 2, engine: "mock:fail", briefer_id: "mock:fail", status: "failed", en: null, mr: null, error: { code: "upstream", message: "failed" }, usage: [] },
  ]);
  assert.equal(ids.length, 2);
  assert.equal(await ev.markBriefing(ids[0], true, "tester"), true);
  assert.equal(await ev.markBriefing(ids[0], false, "tester"), true, "a mark can be changed");
  assert.equal(await ev.markBriefing(ids[1], true, "tester"), false, "a failed briefing cannot be marked");
  assert.equal(await ev.markBriefing("999999", true, "tester"), false);
  assert.equal(await ev.markBriefing("x; DROP", true, "tester"), false);
  const marks = await rows<{ acceptable: boolean }>(`SELECT acceptable FROM citizen_connect.briefing_marks WHERE briefing_id = $1`, [ids[0]]);
  assert.deepEqual(marks, [{ acceptable: false }]);
  const usage = await rows<{ purpose: string; input_tokens: string }>(`SELECT purpose, input_tokens::text FROM citizen_connect.ai_usage WHERE purpose = 'briefing' AND run_label = 'uat-test'`);
  assert.deepEqual(usage, [{ purpose: "briefing", input_tokens: "800" }]);
});

// ---------------------------------------------------------------- day-wise cost

test("the day-wise usage view adds up every engine's calls for the cost report", async () => {
  const daily = await rows<{ engine: string; model: string; stage: string; calls: string }>(
    `SELECT engine, model, stage, sum(calls)::text AS calls FROM citizen_connect.ai_usage_daily WHERE run_label = 'uat-balance' GROUP BY 1, 2, 3 ORDER BY 1, 3`,
  );
  assert.deepEqual(daily, [
    { engine: "mock", model: "mock", stage: "reader", calls: "10" },
    { engine: "mock", model: "mock", stage: "reasoner", calls: "10" },
    { engine: "mock:b", model: "mock:b", stage: "reader", calls: "10" },
    { engine: "mock:b", model: "mock:b", stage: "reasoner", calls: "10" },
  ]);
});
