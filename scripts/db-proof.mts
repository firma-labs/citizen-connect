// Proof for the PostgreSQL schema in prisma/migrations/ (see docs/database-schema.md).
//
//   node scripts/db-proof.mts            against the local Supabase (supabase/config.toml)
//   DATABASE_URL=postgresql://... node scripts/db-proof.mts
//   node scripts/db-proof.mts --keep     leave the scratch database in place afterwards
//
// It creates a scratch database on that server, applies the migrations with
// Prisma Migrate, loads mock grievances (fictional letters, no real citizen
// data) and checks two things:
//
//   1. The mapping round-trips. An `Application` document written through the
//      SQL behind the Store comes back equal, both step by step (as the app
//      would save it) and in one go (as the import of existing JSON would).
//   2. The report and usage queries in db/reports/ return the figures expected
//      for that known data. The expected figures are worked out here, from the
//      description of the mock data, not from the database.
//
// Needs psql on the PATH (or PSQL=/path/to/psql). Nothing here is used by the app.

import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import type {
  Application,
  AuditEntry,
  CitizenMessage,
  Confidence,
  Extraction,
  ReaderOutput,
  ReasonerOutput,
  VerifiedFields,
} from "../src/lib/types";

const ROOT = path.resolve(import.meta.dirname, "..");
const PSQL = process.env.PSQL ?? "psql";
const SERVER_URL = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";
const KEEP = process.argv.includes("--keep");
const SCRATCH = `cc_proof_${Date.now()}`;

// ---------------------------------------------------------------- psql

const urlFor = (database: string) => {
  const u = new URL(SERVER_URL);
  u.pathname = `/${database}`;
  return u.toString();
};
const DB_URL = urlFor(SCRATCH);

type Vars = Record<string, string | number | boolean>;
const varArgs = (vars: Vars) => Object.entries(vars).flatMap(([k, v]) => ["-v", `${k}=${v}`]);

/** Run SQL (psql variables allowed) and return its output, unaligned. */
function psql(sql: string, vars: Vars = {}, url = DB_URL): string {
  return execFileSync(PSQL, [url, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", ...varArgs(vars), "-f", "-"], {
    input: sql,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

/** Run one query that returns one JSON value. */
function json<T>(sql: string, vars: Vars = {}): T {
  const out = psql(sql, vars);
  return JSON.parse(out.split("\n").pop() || "null") as T;
}

/** Run a .sql file as it is (psql meta-commands included). */
function psqlFile(file: string, vars: Vars): string {
  return execFileSync(PSQL, [DB_URL, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", ...varArgs(vars), "-f", path.join(ROOT, file)], {
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  }).trim();
}

/** One of the report queries in db/reports/, as rows. */
function report<T>(file: string, vars: Vars): T[] {
  const sql = readFileSync(path.join(ROOT, "db/reports", file), "utf8").trim().replace(/;$/, "");
  return json<T[]>(`SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM (\n${sql}\n) q;`, vars);
}

/** The SQL error a statement raises, or null if it succeeds. */
function errorOf(sql: string, vars: Vars = {}): string | null {
  try {
    psql(sql, vars);
    return null;
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e);
  }
}

/** Prefix that makes a statement run as the app does: its own role, one workspace. */
const asApp = (workspaceId: string) => `SET ROLE citizen_connect_app; SET app.workspace_id = '${workspaceId}';\n`;

// ---------------------------------------------------------------- checks

let passed = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failures.push(detail ? `${name}\n      ${detail}` : name);
  console.log(`  ${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`);
}

/** JSON with object keys in order, so two documents compare by content. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

/** First difference between two documents, for a readable failure. */
function firstDiff(a: unknown, b: unknown, at = ""): string {
  if (same(a, b)) return "";
  if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    for (const k of keys) {
      const d = firstDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`);
      if (d) return d;
    }
  }
  return `${at || "."}: expected ${stable(a)?.slice(0, 120)} got ${stable(b)?.slice(0, 120)}`;
}

/**
 * The document as the database hands it back: optional keys the app treats as
 * "absent means empty" (`a.pages_version ?? 0`, `!a.archived`) are always
 * present in their empty form.
 */
function canonical(a: Application): Application {
  return {
    ...a,
    pages_version: a.pages_version ?? 0,
    read_error_code: a.read_error_code ?? null,
    reading_live: a.reading_live ?? null,
    resolved_at: a.resolved_at ?? null,
    resolved_by: a.resolved_by ?? null,
    resolved_on_spot: a.resolved_on_spot ?? false,
    reminders_sent: a.reminders_sent ?? 0,
    last_reminder_at: a.last_reminder_at ?? null,
    archived: a.archived ?? null,
  };
}

// ---------------------------------------------------------------- mock data

const CLAUDE = "anthropic:claude-opus-5";
const SARVAM = "sarvam:option-a";
const SARVAM_PARSE = "sarvam:document-parse";
const SARVAM_LLM = "sarvam:sarvam-105b";
type Engine = typeof CLAUDE | typeof SARVAM;
const RUN = "uat-1";
const STAFF = "R. Jadhav (9876543210)";
const REVIEWER = "S. Valavi (9822000001)";

type Field = keyof VerifiedFields;
type ConfKey = keyof ReaderOutput["confidence"] | keyof ReasonerOutput["confidence"];
type ConfMap = Partial<Record<ConfKey, Confidence>>;
const CONF_OF: Partial<Record<Field, ConfKey>> = {
  applicant_name_original: "applicant_name",
  applicant_name_roman: "applicant_name",
  mobile: "mobile",
  address: "address",
  locality: "locality",
  taluka: "taluka",
  district: "district",
  letter_date: "letter_date",
  subject: "subject",
  category: "category",
  department: "department",
};
const FIELDS: Field[] = [
  "applicant_name_original", "applicant_name_roman", "mobile", "address", "locality", "taluka", "district", "letter_date",
  "subject", "language", "summary_en", "summary_local", "category", "department", "secondary_departments", "priority",
  "prior_follow_ups", "attachments", "signatories",
];
const kindOf = (f: Field) =>
  ["mobile", "letter_date", "language", "category", "department", "priority"].includes(f)
    ? "exact"
    : f === "summary_en" || f === "summary_local"
      ? "generated"
      : ["secondary_departments", "prior_follow_ups", "attachments", "signatories"].includes(f)
        ? "list"
        : "text";

interface Letter {
  token: string;
  venue: string;
  letterType: "typed" | "handwritten";
  pages: number;
  capturedAt: string;
  /** What is on the letter: the values staff end up confirming. */
  truth: VerifiedFields;
}

type Verdict = "wrong" | "also_acceptable";
interface Case {
  letter: Letter;
  /** The shuffle plan: engines at positions 1 and 2. */
  plan: [Engine, Engine];
  /** Engine that failed after one automatic retry, if any. */
  failed?: Engine;
  /** When each position's reading started. */
  startedAt: [string, string];
  /** The reading staff verify: values it got wrong (they become edits), and its confidence where not "high". */
  primary: { wrong: Partial<VerifiedFields>; conf?: ConfMap; marks: [summary: boolean, recommendation: boolean] };
  /** The other reading: where it differs from the confirmed values, with the reviewer's verdict. */
  secondary?: {
    diff: Partial<{ [K in Field]: [VerifiedFields[K], Verdict] }>;
    conf?: ConfMap;
    marks: [summary: boolean, recommendation: boolean];
  };
  /** What happens after routing. */
  after: "acknowledge" | "resolve" | "transfer" | "on_spot" | "none";
}

const base = { secondary_departments: [], prior_follow_ups: [], attachments: [], signatories: [] };

const CASES: Case[] = [
  {
    letter: {
      token: "PG-0112-WATR2", venue: "PG", letterType: "typed", pages: 1, capturedAt: "2026-12-01T04:30:00.000Z",
      truth: {
        ...base,
        applicant_name_original: "रमेश गणपत ठाकूर", applicant_name_roman: "Ramesh Ganpat Thakur", mobile: "9822011223",
        address: "मु. पो. सफाळे, ता. पालघर, जि. पालघर", locality: "सफाळे", taluka: "पालघर", district: "पालघर",
        letter_date: "2026-11-28", subject: "गावातील पाणीपुरवठा सुरळीत करणेबाबत", language: "mr",
        summary_en: "Ramesh Thakur of Saphale reports that the village has had no regular water supply for a month and asks for it to be restored.",
        summary_local: "सफाळे येथील रमेश ठाकूर यांनी गावात महिनाभर नियमित पाणीपुरवठा नसल्याचे कळवले असून तो सुरळीत करण्याची मागणी केली आहे.",
        category: "water_supply", department: "ZP", priority: "normal",
        prior_follow_ups: ["ग्रामपंचायतीकडे अर्ज, दि. ०५/११/२०२६"], signatories: ["रमेश ग. ठाकूर"],
      },
    },
    plan: [CLAUDE, SARVAM],
    startedAt: ["2026-12-01T05:00:00.000Z", "2026-12-01T05:00:05.000Z"],
    primary: { wrong: { mobile: "9822011228", locality: "सफाले" }, conf: { mobile: "low" }, marks: [true, true] },
    secondary: {
      diff: { applicant_name_roman: ["Ramesh G. Thakur", "also_acceptable"], taluka: ["वसई", "wrong"] },
      marks: [true, false],
    },
    after: "acknowledge",
  },
  {
    letter: {
      token: "PG-0112-CRPD3", venue: "PG", letterType: "typed", pages: 1, capturedAt: "2026-12-01T04:40:00.000Z",
      truth: {
        ...base,
        applicant_name_original: "सुनीता विलास भोईर", applicant_name_roman: "Sunita Vilas Bhoir", mobile: "9765043210",
        address: "मु. केळवे, पो. केळवे रोड, ता. पालघर", locality: "केळवे", taluka: "पालघर", district: "पालघर",
        letter_date: "2026-11-25", subject: "अवकाळी पावसाने झालेल्या भातपिकाच्या नुकसानीची भरपाई मिळणेबाबत", language: "mr",
        summary_en: "Sunita Bhoir of Kelve lost her paddy crop to unseasonal rain and asks for compensation; the panchnama is done.",
        summary_local: "केळवे येथील सुनीता भोईर यांच्या भातपिकाचे अवकाळी पावसाने नुकसान झाले असून पंचनामा झाला आहे; भरपाईची मागणी.",
        category: "other", department: "REV", priority: "high", attachments: ["पंचनाम्याची प्रत"], signatories: ["सुनीता वि. भोईर"],
      },
    },
    plan: [SARVAM, CLAUDE],
    startedAt: ["2026-12-01T05:10:00.000Z", "2026-12-01T05:10:05.000Z"],
    primary: { wrong: { letter_date: "2026-11-15" }, conf: { letter_date: "medium" }, marks: [false, true] },
    secondary: { diff: { subject: ["भातपिकाच्या नुकसानीची भरपाई", "also_acceptable"] }, marks: [true, true] },
    after: "resolve",
  },
  {
    letter: {
      token: "NM-0112-PNSN4", venue: "NM", letterType: "typed", pages: 1, capturedAt: "2026-12-01T04:50:00.000Z",
      truth: {
        ...base,
        applicant_name_original: "Shantabai Dattatray More", applicant_name_roman: "Shantabai Dattatray More", mobile: "9004512345",
        address: "Room 7, Sector 12, Vashi, Navi Mumbai", locality: "Vashi", taluka: "Thane", district: "Thane",
        letter_date: "2026-11-20", subject: "Old-age pension not credited since August 2026", language: "en",
        summary_en: "Shantabai More, 71, of Vashi has not received her old-age pension since August 2026 and asks for the arrears.",
        summary_local: "Shantabai More, 71, of Vashi has not received her old-age pension since August 2026 and asks for the arrears.",
        category: "pension_welfare", department: "REV", secondary_departments: ["NMMC"], priority: "normal",
        signatories: ["Shantabai D. More"],
      },
    },
    plan: [CLAUDE, SARVAM],
    startedAt: ["2026-12-01T05:20:00.000Z", "2026-12-01T05:20:05.000Z"],
    primary: { wrong: { department: "OTH" }, marks: [true, false] },
    secondary: {
      diff: { mobile: ["9004512346", "wrong"], priority: ["high", "wrong"] },
      conf: { mobile: "medium" },
      marks: [true, true],
    },
    after: "transfer",
  },
  {
    letter: {
      token: "TH-0112-RATN5", venue: "TH", letterType: "typed", pages: 1, capturedAt: "2026-12-01T18:00:00.000Z",
      truth: {
        ...base,
        applicant_name_original: "अनिल शंकर जाधव", applicant_name_roman: "Anil Shankar Jadhav", mobile: "9930077889",
        address: "रूम नं. ४, शिवाजी नगर, वागळे इस्टेट, ठाणे", locality: "वागळे इस्टेट", taluka: "ठाणे", district: "ठाणे",
        letter_date: "2026-11-30", subject: "नवीन शिधापत्रिका मिळणेबाबत", language: "mr",
        summary_en: "Anil Jadhav of Wagle Estate applied for a new ration card four months ago and has not received it.",
        summary_local: "वागळे इस्टेट येथील अनिल जाधव यांनी चार महिन्यांपूर्वी नवीन शिधापत्रिकेसाठी अर्ज केला असून ती अद्याप मिळालेली नाही.",
        category: "ration_card", department: "FCS", priority: "normal", signatories: ["अनिल शं. जाधव"],
      },
    },
    plan: [SARVAM, CLAUDE],
    // Either side of midnight in India: the first reading belongs to 1 December, the second to 2 December.
    startedAt: ["2026-12-01T18:20:00.000Z", "2026-12-01T18:40:00.000Z"],
    primary: {
      wrong: { applicant_name_original: "अनिल शंकर जाधब", address: "रूम नं. ४, शिवाजी नगर, ठाणे" },
      conf: { address: "medium" },
      marks: [true, true],
    },
    secondary: { diff: {}, marks: [true, true] },
    after: "none",
  },
  {
    letter: {
      token: "PG-0212-BBTY6", venue: "PG", letterType: "handwritten", pages: 3, capturedAt: "2026-12-02T05:30:00.000Z",
      truth: {
        ...base,
        applicant_name_original: "सुरेश बाबुराव पाटील", applicant_name_roman: "Suresh Baburao Patil", mobile: "9822034567",
        address: "मु. पो. मनोर, ता. पालघर, जि. पालघर", locality: "मनोर", taluka: "पालघर", district: "पालघर",
        letter_date: "2026-11-18", subject: "बिबट्याच्या हल्ल्यात मृत झालेल्या गाईची नुकसान भरपाई मिळणेबाबत", language: "mr",
        summary_en: "Suresh Patil of Manor reports that a leopard killed his cow on 12 Oct 2026; no panchnama has been done. He asks for compensation.",
        summary_local: "मनोर येथील सुरेश पाटील यांच्या गाईचा बिबट्याच्या हल्ल्यात मृत्यू झाला असून पंचनामा झालेला नाही. नुकसान भरपाईची मागणी.",
        category: "wildlife_damage", department: "FOR", priority: "high",
        prior_follow_ups: ["वन विभागाकडे अर्ज, दि. १५/१०/२०२६"], attachments: ["वन विभागाकडे केलेल्या अर्जाची प्रत"],
        signatories: ["सुरेश बा. पाटील"],
      },
    },
    plan: [CLAUDE, SARVAM],
    startedAt: ["2026-12-02T06:00:00.000Z", "2026-12-02T06:00:05.000Z"],
    primary: { wrong: { mobile: null, letter_date: "2026-11-13" }, conf: { mobile: "low", letter_date: "medium" }, marks: [true, true] },
    secondary: {
      diff: {
        mobile: ["9822084567", "wrong"],
        locality: ["मानोर", "wrong"],
        signatories: [["सुरेश पाटील"], "also_acceptable"],
        category: ["other", "wrong"],
      },
      conf: { mobile: "low", locality: "medium" },
      marks: [false, false],
    },
    after: "on_spot",
  },
  {
    // The engine planned as Reading 1 fails. The other reading is shown alone,
    // verified as today, and the grievance is left out of the comparison.
    letter: {
      token: "NM-0212-RDWK7", venue: "NM", letterType: "handwritten", pages: 2, capturedAt: "2026-12-02T05:40:00.000Z",
      truth: {
        ...base,
        applicant_name_original: "कमलाबाई रघुनाथ म्हात्रे", applicant_name_roman: "Kamalabai Raghunath Mhatre", mobile: "9819055667",
        address: "घर क्र. २१, गावदेवी रोड, घणसोली, नवी मुंबई", locality: "घणसोली", taluka: "ठाणे", district: "ठाणे",
        letter_date: "2026-11-29", subject: "गावदेवी रोडवरील खड्डे बुजवणेबाबत", language: "mr",
        summary_en: "Kamalabai Mhatre of Ghansoli asks for the potholes on Gavdevi Road to be repaired before more accidents happen.",
        summary_local: "घणसोली येथील कमलाबाई म्हात्रे यांनी गावदेवी रोडवरील खड्डे तातडीने बुजवण्याची मागणी केली आहे.",
        category: "roads_drainage", department: "NMMC", priority: "normal", signatories: ["कमलाबाई म्हात्रे"],
      },
    },
    plan: [SARVAM, CLAUDE],
    failed: SARVAM,
    startedAt: ["2026-12-02T06:10:00.000Z", "2026-12-02T06:10:05.000Z"],
    primary: { wrong: { taluka: "नवी मुंबई" }, conf: { taluka: "low" }, marks: [true, true] },
    after: "none",
  },
];

/** One engine's reading of a letter: the truth, with the given values wrong. */
function reading(letter: Letter, wrong: Partial<VerifiedFields>, conf: ConfMap = {}): { reader: ReaderOutput; reasoner: ReasonerOutput } {
  const v = { ...letter.truth, ...wrong };
  return {
    reader: {
      language: v.language,
      pages: Array.from({ length: letter.pages }, (_, i) => ({
        page_number: i + 1,
        page_type: i === 0 ? ("letter" as const) : ("enclosure" as const),
        transcription: i === 0 ? `${v.subject ?? ""}\n${v.applicant_name_original ?? ""}\n${v.address ?? ""}` : "(enclosure)",
      })),
      fields: {
        applicant_name_original: v.applicant_name_original, applicant_name_roman: v.applicant_name_roman, mobile: v.mobile,
        address: v.address, locality: v.locality, taluka: v.taluka, district: v.district, letter_date: v.letter_date,
        subject: v.subject, prior_follow_ups: v.prior_follow_ups, attachments: v.attachments, signatories: v.signatories,
      },
      confidence: {
        applicant_name: conf.applicant_name ?? "high", mobile: conf.mobile ?? "high", address: conf.address ?? "high",
        locality: conf.locality ?? "high", taluka: conf.taluka ?? "high", district: conf.district ?? "high",
        letter_date: conf.letter_date ?? "high", subject: conf.subject ?? "high",
      },
      unclear: v.mobile === null ? [{ page_number: 1, field: "mobile", text: "98220?4567" }] : [],
    },
    reasoner: {
      summary_en: v.summary_en, summary_local: v.summary_local, category: v.category, department: v.department,
      secondary_departments: v.secondary_departments, priority: v.priority, priority_reason: "Mock reading.",
      confidence: { category: conf.category ?? "high", department: conf.department ?? "high" },
    },
  };
}

const plusMs = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();
/** The calendar day in India. */
const dayIST = (iso: string) => plusMs(iso, 5.5 * 3_600_000).slice(0, 10);

interface UsageRow {
  stage: string;
  model: string;
  calls?: number;
  pages?: number;
  input_tokens?: number;
  output_tokens?: number;
}
/** Everything recorded as used, for the expected cost figures. */
const usageLog: (UsageRow & { engine: string; at: string; run: string | null; token: string | null })[] = [];

function usageFor(engine: Engine, pages: number, failed = false): UsageRow[] {
  if (engine === CLAUDE) {
    return [
      { stage: "reader", model: CLAUDE, pages, input_tokens: 1500 + 4800 * pages, output_tokens: 1800 + 200 * pages },
      { stage: "reasoner", model: CLAUDE, input_tokens: 2600, output_tokens: 650 },
    ];
  }
  // Sarvam option A: a parse step billed per page, then a language model billed per token.
  if (failed) return [{ stage: "reader", model: SARVAM_PARSE, calls: 2, pages: 2 * pages }];
  return [
    { stage: "reader", model: SARVAM_PARSE, pages },
    { stage: "reader", model: SARVAM_LLM, input_tokens: 3000 + 900 * pages, output_tokens: 1400 },
    { stage: "reasoner", model: SARVAM_LLM, input_tokens: 2500, output_tokens: 600 },
  ];
}

// Prices passed to the cost queries, all in one currency (rupees here). Not stored anywhere.
const PRICES = [
  { model: CLAUDE, per_mtok_in: 450, per_mtok_out: 2250 },
  { model: SARVAM_PARSE, per_page: 0.5 },
  { model: SARVAM_LLM, per_mtok_in: 10, per_mtok_out: 25 },
];
function priceOf(u: UsageRow): number {
  const p = PRICES.find((x) => x.model === u.model) as { per_page?: number; per_mtok_in?: number; per_mtok_out?: number };
  return (u.pages ?? 0) * (p.per_page ?? 0) + ((u.input_tokens ?? 0) * (p.per_mtok_in ?? 0)) / 1e6 + ((u.output_tokens ?? 0) * (p.per_mtok_out ?? 0)) / 1e6;
}

// ---------------------------------------------------------------- the app's steps, as the app writes them

/** POST /api/applications */
function newApplication(letter: Letter): Application {
  return {
    token: letter.token, venue: letter.venue, captured_at: letter.capturedAt, captured_by: STAFF, page_count: letter.pages,
    pages_received: [], status: "captured", read_started_at: null, read_error: null, extraction: null, verified: null,
    verified_at: null, verified_by: null, sla_due_at: null, closing_remark: null, sms: [],
    audit: [{ at: letter.capturedAt, by: STAFF, action: "token_issued" }], updated_at: letter.capturedAt,
  };
}

const SLA: Record<string, number> = { NMMC: 15, REV: 21, ZP: 21, FCS: 15, FOR: 30, OTH: 15 };

/** verifyApplication in src/lib/server/pipeline.ts: edits logged against the AI value, then routed. */
function verify(a: Application, fields: VerifiedFields, at: string, onSpot: string | null) {
  const x = a.extraction!;
  const ai: Record<Field, unknown> = {
    ...x.reader.fields, language: x.reader.language, summary_en: x.reasoner.summary_en, summary_local: x.reasoner.summary_local,
    category: x.reasoner.category, department: x.reasoner.department, secondary_departments: x.reasoner.secondary_departments,
    priority: x.reasoner.priority,
  };
  for (const key of FIELDS) {
    if (JSON.stringify(ai[key] ?? null) !== JSON.stringify(fields[key] ?? null)) {
      a.audit.push({ at, by: STAFF, action: "field_edited", field: key, from: ai[key], to: fields[key] });
    }
  }
  const sla = SLA[fields.department];
  a.verified = fields;
  a.verified_at = at;
  a.verified_by = STAFF;
  a.status = "routed";
  a.sla_due_at = plusMs(at, sla * 86_400_000);
  a.audit.push({ at, by: STAFF, action: "verified_and_routed", to: { department: fields.department, secondary: fields.secondary_departments, sla_days: sla } });
  if (onSpot) {
    a.status = "closed";
    a.closing_remark = onSpot;
    a.resolved_at = at;
    a.resolved_by = STAFF;
    a.resolved_on_spot = true;
    a.audit.push({ at, by: STAFF, action: "resolved_on_the_spot", to: onSpot });
  }
}

function sendMessage(a: Application, at: string) {
  const msg: CitizenMessage = {
    channel: "whatsapp", to: a.verified!.mobile ?? "", language: a.verified!.language,
    body: `Token ${a.token}`, provider: "console", status: "logged",
    detail: "Pilot: WhatsApp message not sent — template approval pending", at,
  };
  a.sms.push(msg);
  a.audit.push({ at, by: "system", action: "whatsapp_logged", to: msg.to });
}

// ---------------------------------------------------------------- the SQL behind the Store

interface Workspace {
  id: string;
  slug: string;
}

const store = {
  get: (t: Workspace, token: string) =>
    json<Application | null>(`${asApp(t.id)}SELECT coalesce(citizen_connect.grievance_doc(:'t', :'token'), 'null'::jsonb);`, { t: t.id, token }),
  createIfAbsent: (t: Workspace, doc: Application) =>
    json<Application>(`${asApp(t.id)}SELECT citizen_connect.create_grievance_if_absent(:'t', :'doc');`, { t: t.id, doc: JSON.stringify(doc) }),
  version: (t: Workspace, token: string) =>
    Number(psql(`${asApp(t.id)}SELECT row_version FROM citizen_connect.grievances WHERE workspace_id = :'t' AND token = :'token';`, { t: t.id, token })),
  /** Save against the version read. Returns the new version, or null when someone else saved first. */
  save(t: Workspace, doc: Application, expected: number): number | null {
    const out = psql(`${asApp(t.id)}SELECT citizen_connect.save_grievance(:'t', :'doc', :expected);`, { t: t.id, doc: JSON.stringify(doc), expected });
    return out === "" ? null : Number(out);
  },
  /** Store.update as the app would run it: read, change, save against the version read. */
  update(t: Workspace, doc: Application, at: string) {
    doc.updated_at = at;
    const saved = this.save(t, doc, this.version(t, doc.token));
    if (saved === null) throw new Error(`save of ${doc.token} was refused`);
  },
  putPage: (t: Workspace, token: string, idx: number, bytes: number) =>
    psql(
      `${asApp(t.id)}
       INSERT INTO citizen_connect.grievance_pages (workspace_id, token, page_index, storage_key, content_type, byte_size, pages_version)
       SELECT a.workspace_id, a.token, :idx, :'key', 'image/jpeg', :bytes, a.pages_version
       FROM citizen_connect.grievances a WHERE a.workspace_id = :'t' AND a.token = :'token'
       ON CONFLICT (workspace_id, token, page_index) DO UPDATE
         SET storage_key = EXCLUDED.storage_key, content_type = EXCLUDED.content_type, byte_size = EXCLUDED.byte_size,
             pages_version = EXCLUDED.pages_version, uploaded_at = now();`,
      { t: t.id, token, idx, bytes, key: `${t.id}/pages/${token}/${idx}` },
    ),
  recordReading: (t: Workspace, token: string, r: Record<string, unknown>) =>
    Number(psql(`${asApp(t.id)}SELECT citizen_connect.record_ai_reading(:'t', :'token', :'r');`, { t: t.id, token, r: JSON.stringify(r) })),
  takeAiRead: (t: Workspace, day: string, user: string, userLimit: number, totalLimit: number) =>
    json<{ ok: boolean; reason: string | null; used: number | null }>(
      `${asApp(t.id)}SELECT to_jsonb(r) FROM citizen_connect.take_ai_read(:'t', :'day', :'user', :ul, :tl) r;`,
      { t: t.id, day, user, ul: userLimit, tl: totalLimit },
    ),
  aiReadsOn: (t: Workspace, day: string, user: string) =>
    json<{ user: number; total: number }>(
      `${asApp(t.id)}
       SELECT jsonb_build_object('user', coalesce(sum(used) FILTER (WHERE user_key = :'user'), 0), 'total', coalesce(sum(used), 0))
       FROM citizen_connect.ai_read_allowance WHERE workspace_id = :'t' AND day = :'day';`,
      { t: t.id, day, user },
    ),
  remove: (t: Workspace, token: string, by: string) =>
    psql(`${asApp(t.id)}SELECT citizen_connect.remove_grievance(:'t', :'token', :'by');`, { t: t.id, token, by }).split("\n").filter(Boolean),
  wasRemoved: (t: Workspace, token: string) =>
    psql(`${asApp(t.id)}SELECT EXISTS (SELECT FROM citizen_connect.removed_grievances WHERE workspace_id = :'t' AND token = :'token');`, { t: t.id, token }) === "t",
  list: (t: Workspace, limit: number) =>
    json<Application[]>(
      `${asApp(t.id)}
       SELECT coalesce(jsonb_agg(doc ORDER BY captured_at DESC), '[]'::jsonb)
       FROM (SELECT a.captured_at, citizen_connect.grievance_doc(a.workspace_id, a.token) AS doc
             FROM citizen_connect.grievances a WHERE a.workspace_id = :'t'
             ORDER BY a.captured_at DESC LIMIT :limit) q;`,
      { t: t.id, limit },
    ),
};

const count = (sql: string, vars: Vars = {}) => Number(psql(`SELECT count(*) FROM ${sql};`, vars));

// ---------------------------------------------------------------- set up

function setUp(): { uat: Workspace; imported: Workspace; other: Workspace } {
  console.log(`\nServer: ${new URL(SERVER_URL).host}   scratch database: ${SCRATCH}`);
  console.log(`PostgreSQL ${psql("SHOW server_version;", {}, SERVER_URL)}\n`);
  psql(`CREATE DATABASE ${SCRATCH};`, {}, SERVER_URL);

  const migrate = () =>
    execFileSync(process.execPath, [path.join(ROOT, "scripts/db-migrate.mjs")], { env: { ...process.env, DATABASE_URL: DB_URL, DIRECT_URL: DB_URL }, encoding: "utf8" });
  console.log("Migrations");
  const first = migrate();
  check("Prisma Migrate applies the four migrations in order",
    (first.match(/Applying migration `/g) ?? []).length === 4 && /All migrations have been successfully applied/.test(first), first);
  const second = migrate();
  check("running it again applies nothing", /No pending migrations to apply/.test(second), second);
  psqlFile("db/seed/pilot.sql", {});
  check("the first office's seed loads (3 venues, 13 departments, 14 categories)",
    same([count("citizen_connect.venues"), count("citizen_connect.departments"), count("citizen_connect.categories")], [3, 13, 14]));
  // The proof runs as the app's own role, so it must be allowed to become it.
  // The role is named in full: on the Supabase image, GRANT ... TO CURRENT_USER
  // crashes the server (its role-management hook does not expect that form).
  psql("SELECT format('GRANT citizen_connect_app TO %I', current_user) \\gexec");

  // Three more offices for the test: where the acceptance test runs, where
  // existing JSON is imported, and an unrelated office with lists of its own.
  const office = (slug: string, name: string, type: string, level: string) =>
    psql(
      `INSERT INTO citizen_connect.workspaces (slug, name, office_type, level, state_code) VALUES (:'slug', :'name', :'type', :'level', 'MH') RETURNING id;`,
      { slug, name, type, level },
    );
  const copyLists = (id: string) =>
    psql(
      `INSERT INTO citizen_connect.venues SELECT :'id', code, labels, active, sort_order FROM citizen_connect.venues v JOIN citizen_connect.workspaces t ON t.id = v.workspace_id AND t.slug = 'pilot';
       INSERT INTO citizen_connect.departments SELECT :'id', code, labels, sla_days, active, sort_order FROM citizen_connect.departments d JOIN citizen_connect.workspaces t ON t.id = d.workspace_id AND t.slug = 'pilot';
       INSERT INTO citizen_connect.categories SELECT :'id', code, labels, active, sort_order FROM citizen_connect.categories c JOIN citizen_connect.workspaces t ON t.id = c.workspace_id AND t.slug = 'pilot';`,
      { id },
    );
  const uat = { id: office("proof-uat", "Acceptance test office", "minister", "state"), slug: "proof-uat" };
  const imported = { id: office("proof-import", "Import check office", "mla", "state"), slug: "proof-import" };
  const other = { id: office("proof-mp", "An MP's office", "mp", "national"), slug: "proof-mp" };
  copyLists(uat.id);
  copyLists(imported.id);
  psql(
    `INSERT INTO citizen_connect.venues (workspace_id, code, labels) VALUES (:'id', 'PG', '{"en": "Constituency office"}');
     INSERT INTO citizen_connect.departments (workspace_id, code, labels, sla_days) VALUES (:'id', 'RLY', '{"en": "Railways"}', 30);
     INSERT INTO citizen_connect.categories (workspace_id, code, labels) VALUES (:'id', 'rail_services', '{"en": "Rail services"}');`,
    { id: other.id },
  );
  return { uat, imported, other };
}

// ---------------------------------------------------------------- 1. the grievance, step by step

interface Loaded {
  c: Case;
  doc: Application;
  primaryEngine: Engine;
  primaryId: number;
  secondaryId: number | null;
}

function loadCase(t: Workspace, c: Case): Loaded {
  const { letter } = c;
  const doc = newApplication(letter);
  const created = store.createIfAbsent(t, doc);
  if (!same(created, canonical(doc))) throw new Error(`create ${letter.token}: ${firstDiff(canonical(doc), created)}`);
  // Typed or handwritten is a label on test grievances; it is not part of the document.
  psql(`${asApp(t.id)}UPDATE citizen_connect.grievances SET letter_type = :'lt' WHERE workspace_id = :'t' AND token = :'token';`, { t: t.id, token: letter.token, lt: letter.letterType });

  // Pages arrive one by one (PUT /api/applications/[token]/pages/[idx]).
  for (let i = 0; i < letter.pages; i++) {
    store.putPage(t, letter.token, i, 350_000 + i);
    doc.pages_received = [...doc.pages_received, i];
    store.update(t, doc, plusMs(letter.capturedAt, 1000 * (i + 1)));
  }

  // claimRead
  doc.status = "reading";
  doc.read_started_at = c.startedAt[0];
  doc.read_error = null;
  doc.read_error_code = null;
  doc.reading_live = null;
  store.update(t, doc, c.startedAt[0]);

  // Both engines read it; each reading is recorded with what it used.
  const primaryPos = c.failed === c.plan[0] ? 1 : 0;
  const ids: (number | null)[] = [null, null];
  let extraction: Extraction | null = null;
  for (const pos of [0, 1] as const) {
    const engine = c.plan[pos];
    const startedAt = c.startedAt[pos];
    const failed = c.failed === engine;
    const usage = usageFor(engine, letter.pages, failed);
    for (const u of usage) usageLog.push({ ...u, engine, at: startedAt, run: RUN, token: letter.token });
    const readerMs = engine === CLAUDE ? 9000 + 2000 * letter.pages : 4000 + 1500 * letter.pages;
    const reasonerMs = engine === CLAUDE ? 5000 : 3000;
    const stepId = engine === CLAUDE ? CLAUDE : SARVAM;
    if (failed) {
      store.recordReading(t, letter.token, {
        position: pos + 1, engine, run_label: RUN, status: "failed", started_at: startedAt, finished_at: plusMs(startedAt, 20_000),
        retries: 1, reader_id: stepId, reasoner_id: stepId, requested_by: "batch",
        error: { stage: "reader", code: "timeout", message: "Reader: the document parse job did not finish in time" }, usage,
      });
      continue;
    }
    const spec = pos === primaryPos ? { wrong: c.primary.wrong, conf: c.primary.conf } : { wrong: Object.fromEntries(Object.entries(c.secondary!.diff).map(([k, v]) => [k, v[0]])), conf: c.secondary!.conf };
    const out = reading(letter, spec.wrong as Partial<VerifiedFields>, spec.conf);
    const finishedAt = plusMs(startedAt, readerMs + reasonerMs);
    ids[pos] = store.recordReading(t, letter.token, {
      position: pos + 1, engine, run_label: RUN, status: "succeeded", started_at: startedAt, finished_at: finishedAt, retries: 0,
      reader_id: stepId, reasoner_id: stepId, reader_ms: readerMs, reasoner_ms: reasonerMs, requested_by: "batch",
      reader: out.reader, reasoner: out.reasoner, usage,
    });
    if (pos === primaryPos) {
      extraction = { ...out, engine: { reader: stepId, reasoner: stepId }, timings_ms: { reader: readerMs, reasoner: reasonerMs }, read_at: finishedAt };
    }
  }

  // runRead's final save: the grievance now shows the reading staff will verify.
  const readAt = extraction!.read_at;
  doc.status = "read";
  doc.extraction = extraction;
  doc.audit.push({ at: readAt, by: "system", action: "ai_read" });
  const before = count("citizen_connect.ai_readings WHERE workspace_id = :'t' AND token = :'token'", { t: t.id, token: letter.token });
  store.update(t, doc, readAt);
  const after = count("citizen_connect.ai_readings WHERE workspace_id = :'t' AND token = :'token'", { t: t.id, token: letter.token });
  if (before !== after) throw new Error(`${letter.token}: saving the document added a reading that was already recorded`);

  // Staff verify the shown reading; the review of both readings is recorded in the same step.
  const verifiedAt = plusMs(readAt, 600_000);
  verify(doc, { ...letter.truth }, verifiedAt, c.after === "on_spot" ? "Compensation file to be cleared this week (Minister's instruction)." : null);
  store.update(t, doc, verifiedAt);
  const primaryId = ids[primaryPos]!;
  const secondaryId = c.secondary ? ids[1 - primaryPos]! : null;
  psql(`${asApp(t.id)}SELECT citizen_connect.record_primary_review(:'t', :id, :'by', :'at');`, { t: t.id, id: primaryId, by: REVIEWER, at: verifiedAt });
  const mark = (id: number, item: string, ok: boolean) =>
    psql(
      `${asApp(t.id)}INSERT INTO citizen_connect.reading_marks (workspace_id, reading_id, item, acceptable, reviewed_by, reviewed_at)
       VALUES (:'t', :id, :'item', :ok, :'by', :'at')
       ON CONFLICT (workspace_id, reading_id, item) DO UPDATE SET acceptable = EXCLUDED.acceptable, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at;`,
      { t: t.id, id, item, ok, by: REVIEWER, at: verifiedAt },
    );
  mark(primaryId, "summary", c.primary.marks[0]);
  mark(primaryId, "recommendation", c.primary.marks[1]);
  if (c.secondary && secondaryId) {
    const verdicts = Object.fromEntries(Object.entries(c.secondary.diff).map(([k, v]) => [k, v[1]]));
    psql(`${asApp(t.id)}SELECT citizen_connect.record_secondary_review(:'t', :id, :'by', :'j', :'at');`, { t: t.id, id: secondaryId, by: REVIEWER, j: JSON.stringify(verdicts), at: verifiedAt });
    mark(secondaryId, "summary", c.secondary.marks[0]);
    mark(secondaryId, "recommendation", c.secondary.marks[1]);
  }
  sendMessage(doc, plusMs(verifiedAt, 1500));
  store.update(t, doc, plusMs(verifiedAt, 1500));

  // Department follow-up (recordProgress).
  const later = (hours: number) => plusMs(verifiedAt, hours * 3_600_000);
  const push = (e: AuditEntry) => doc.audit.push(e);
  if (c.after === "acknowledge" || c.after === "resolve") {
    doc.status = "acknowledged";
    push({ at: later(24), by: STAFF, action: "acknowledged", to: null });
    store.update(t, doc, later(24));
  }
  if (c.after === "resolve") {
    doc.reminders_sent = 1;
    doc.last_reminder_at = later(48);
    push({ at: later(48), by: STAFF, action: "reminder", to: "Reminded by phone" });
    store.update(t, doc, later(48));
    doc.status = "closed";
    doc.closing_remark = "Compensation sanctioned and paid.";
    doc.resolved_at = later(72);
    doc.resolved_by = STAFF;
    push({ at: later(72), by: STAFF, action: "resolved", to: doc.closing_remark });
    store.update(t, doc, later(72));
  }
  if (c.after === "transfer") {
    // The department on the record changes after verification; the score recorded at verification must not.
    const from = doc.verified!.department;
    doc.verified = { ...doc.verified!, department: "NMMC", secondary_departments: doc.verified!.secondary_departments.filter((d) => d !== "NMMC") };
    doc.status = "routed";
    doc.sla_due_at = plusMs(later(24), SLA.NMMC * 86_400_000);
    push({ at: later(24), by: STAFF, action: "transferred", from, to: { department: "NMMC", reason: "Pension is paid by the corporation", sla_days: SLA.NMMC } });
    store.update(t, doc, later(24));
  }
  return { c, doc, primaryEngine: c.plan[primaryPos], primaryId, secondaryId };
}

/** Grievances outside the comparison: a failed read that was archived, one being read, and an old record. */
function loadOthers(t: Workspace): Application[] {
  const failed: Application = {
    ...newApplication({ token: "TH-0212-FAXD8", venue: "TH", letterType: "typed", pages: 1, capturedAt: "2026-12-02T06:50:00.000Z", truth: CASES[0].letter.truth }),
    pages_received: [0], pages_version: 0, status: "read_failed", read_started_at: "2026-12-02T07:00:00.000Z",
    read_error: "Reader: output was cut off (max_tokens) — letter may be too long for one pass", read_error_code: null,
  };
  failed.audit.push({ at: "2026-12-02T07:00:40.000Z", by: "system", action: "ai_read_failed", to: failed.read_error });
  failed.archived = { at: "2026-12-02T07:05:00.000Z", by: STAFF, reason: "test", note: "Test scan of a blank form" };
  failed.audit.push({ at: failed.archived.at, by: STAFF, action: "archived", to: "test: Test scan of a blank form" });
  failed.updated_at = failed.archived.at;

  const beingRead: Application = {
    ...newApplication({ token: "TH-0212-RDNG9", venue: "TH", letterType: "typed", pages: 2, capturedAt: "2026-12-02T08:00:00.000Z", truth: CASES[0].letter.truth }),
    pages_received: [0, 1], pages_version: 1, status: "reading", read_started_at: "2026-12-02T08:01:00.000Z",
    reading_live: {
      stage: "reader", at: "2026-12-02T08:01:04.000Z",
      reader: { language: "mr", pages: [{ page_number: 1, transcription: "प्रति,\nमा. पालकमंत्री महोदय" }], fields: { applicant_name_original: "रा" } },
      reasoner: null,
    },
    updated_at: "2026-12-02T08:01:04.000Z",
  };
  beingRead.audit.push({ at: "2026-12-02T08:00:30.000Z", by: STAFF, action: "rescan", from: 3, to: 2 });

  // As records saved by an early build look: optional keys absent, pages still arriving, an SMS-era message.
  const old: Application = {
    token: "NM-0212-CAPT2", venue: "NM", captured_at: "2026-12-02T09:00:00.000Z", captured_by: null, page_count: 3,
    pages_received: [0, 2], status: "captured", read_started_at: null, read_error: null, extraction: null, verified: null,
    verified_at: null, verified_by: null, sla_due_at: null, closing_remark: null,
    sms: [{ to: "9000000001", language: "mr", body: "Token NM-0212-CAPT2", provider: "console", status: "logged", at: "2026-12-02T09:00:05.000Z" }],
    audit: [{ at: "2026-12-02T09:00:00.000Z", by: "device", action: "token_issued" }], updated_at: "2026-12-02T09:00:05.000Z",
  };

  const docs = [failed, beingRead, old];
  for (const d of docs) store.createIfAbsent(t, d);
  store.putPage(t, failed.token, 0, 410_000);

  // The failed reading was a billed call: recorded with its usage, outside any run.
  const usage: UsageRow[] = [{ stage: "reader", model: CLAUDE, pages: 1, input_tokens: 6300, output_tokens: 16000 }];
  usageLog.push({ ...usage[0], engine: CLAUDE, at: "2026-12-02T07:00:00.000Z", run: null, token: failed.token });
  store.recordReading(t, failed.token, {
    position: 1, engine: CLAUDE, status: "failed", started_at: "2026-12-02T07:00:00.000Z", finished_at: "2026-12-02T07:00:40.000Z",
    reader_id: CLAUDE, reasoner_id: CLAUDE, requested_by: "9876543210",
    error: { stage: "reader", code: "max_tokens", message: failed.read_error }, usage,
  });
  return docs;
}

// ---------------------------------------------------------------- expected figures, from the mock data alone

interface Score {
  engine: Engine;
  token: string;
  position: number;
  field: Field;
  kind: string;
  outcome: string;
  correct: boolean;
  confidence: Confidence | null;
  group: string;
  comparable: boolean;
}

function expectedScores(): Score[] {
  const out: Score[] = [];
  for (const c of CASES) {
    const primaryPos = c.failed === c.plan[0] ? 1 : 0;
    const group = c.letter.letterType === "handwritten" ? "handwritten" : `typed_${c.letter.truth.language}`;
    const comparable = !!c.secondary;
    const confOf = (f: Field, conf: ConfMap = {}) => (CONF_OF[f] ? (conf[CONF_OF[f]!] ?? "high") : null);
    for (const field of FIELDS) {
      const edited = field in c.primary.wrong;
      out.push({ engine: c.plan[primaryPos], token: c.letter.token, position: primaryPos + 1, field, kind: kindOf(field), outcome: edited ? "edited" : "accepted", correct: !edited, confidence: confOf(field, c.primary.conf), group, comparable });
      if (c.secondary && kindOf(field) !== "generated") {
        const verdict = c.secondary.diff[field]?.[1];
        out.push({ engine: c.plan[1 - primaryPos], token: c.letter.token, position: 2 - primaryPos, field, kind: kindOf(field), outcome: verdict ?? "matched", correct: verdict !== "wrong", confidence: confOf(field, c.secondary.conf), group, comparable });
      }
    }
  }
  return out;
}

/** Group rows and count: { key → [reviewed, correct] }. */
function tally<T>(rows: T[], key: (r: T) => string, isCorrect: (r: T) => boolean): Record<string, [number, number]> {
  const m: Record<string, [number, number]> = {};
  for (const r of rows) {
    const k = key(r);
    m[k] ??= [0, 0];
    m[k][0]++;
    if (isCorrect(r)) m[k][1]++;
  }
  return m;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- run

function main() {
  const { uat, imported, other } = setUp();

  // ---- 1. round trip, step by step
  console.log("\nApplications, saved step by step as the app saves them");
  const loaded = CASES.map((c) => loadCase(uat, c));
  const others = loadOthers(uat);
  const allDocs = [...loaded.map((l) => l.doc), ...others];
  for (const doc of allDocs) {
    const back = store.get(uat, doc.token);
    check(`${doc.token}  ${doc.status.padEnd(12)} reads back equal`, same(canonical(doc), back), firstDiff(canonical(doc), back));
  }
  const listed = store.list(uat, 200);
  check("Store.list returns all nine, newest first",
    same(listed.map((a) => a.token), [...allDocs].sort((a, b) => b.captured_at.localeCompare(a.captured_at)).map((a) => a.token)));
  check("Store.list with a limit returns the newest three", store.list(uat, 3).length === 3 && store.list(uat, 3)[0].token === "NM-0212-CAPT2");
  check("Store.get of an unknown token is null", store.get(uat, "PG-0112-ZZZZ9") === null);

  // ---- 2. round trip, in one go (the import of existing JSON)
  console.log("\nThe same nine documents imported in one go into another office");
  for (const doc of allDocs) {
    const back = store.createIfAbsent(imported, doc);
    check(`${doc.token}  imports and reads back equal`, same(canonical(doc), back), firstDiff(canonical(doc), back));
  }
  psqlFile("db/maintenance/backfill_scores_from_audit.sql", { workspace: imported.slug });
  const backfilled = json<{ engine: string; outcome: string; n: number }[]>(
    `SELECT coalesce(jsonb_agg(to_jsonb(q)), '[]'::jsonb) FROM (
       SELECT engine, outcome, count(*) AS n FROM citizen_connect.field_score_details
       WHERE workspace_id = :'t' GROUP BY 1, 2 ORDER BY 1, 2) q;`,
    { t: imported.id },
  );
  const scores = expectedScores();
  const primaryScores = scores.filter((s) => s.outcome === "accepted" || s.outcome === "edited");
  const expectBackfill = Object.entries(tally(primaryScores, (s) => `${s.engine}|${s.outcome}`, () => true)).map(([k, [n]]) => ({ engine: k.split("|")[0], outcome: k.split("|")[1], n })).sort((a, b) => stable(a).localeCompare(stable(b)));
  check("scores rebuilt from the imported audit trail equal the scores recorded at verification",
    same([...backfilled].sort((a, b) => stable(a).localeCompare(stable(b))), expectBackfill), `${stable(backfilled)} vs ${stable(expectBackfill)}`);

  // ---- 3. Store behaviour
  console.log("\nStore behaviour");
  const first = loaded[0].doc;
  const again = store.createIfAbsent(uat, { ...newApplication(CASES[0].letter), captured_by: "someone else", page_count: 9 });
  check("createIfAbsent on an existing token changes nothing and returns what is stored", same(again, canonical(first)));

  const v = store.version(uat, first.token);
  const stale = store.save(uat, { ...first, closing_remark: "stale write" }, v - 1);
  check("a save that names a stale version is refused and writes nothing", stale === null && store.version(uat, first.token) === v && same(store.get(uat, first.token), canonical(first)));
  const shorter = errorOf(`${asApp(uat.id)}SELECT citizen_connect.save_grievance(:'t', :'doc');`, { t: uat.id, doc: JSON.stringify({ ...first, audit: first.audit.slice(0, 2) }) });
  check("a save that would shorten the audit trail is rejected", !!shorter && shorter.includes("append-only"), shorter ?? "no error");
  const tamper = errorOf(`${asApp(uat.id)}DELETE FROM citizen_connect.grievance_audit WHERE workspace_id = :'t';`, { t: uat.id });
  check("the app role cannot delete or change audit rows", !!tamper && tamper.includes("permission denied"), tamper ?? "no error");

  // A reading saved through the document alone (the app as it is today), then a rescan.
  const plain = newApplication({ token: "TH-0212-STR29", venue: "TH", letterType: "typed", pages: 1, capturedAt: "2026-12-02T10:00:00.000Z", truth: CASES[0].letter.truth });
  store.createIfAbsent(uat, plain);
  plain.pages_received = [0];
  plain.status = "read";
  plain.extraction = { ...reading(CASES[0].letter, {}), engine: { reader: "mock", reasoner: "mock" }, timings_ms: { reader: 2500, reasoner: 800 }, read_at: "2026-12-02T10:01:00.000Z" };
  store.update(uat, plain, "2026-12-02T10:01:00.000Z");
  const viaDoc = json<{ engine: string; status: string; is_current: boolean; reading_position: number }[]>(
    `SELECT jsonb_agg(jsonb_build_object('engine', engine, 'status', status, 'is_current', is_current, 'reading_position', reading_position))
     FROM citizen_connect.ai_readings WHERE workspace_id = :'t' AND token = 'TH-0212-STR29';`, { t: uat.id });
  check("an extraction saved through the document becomes a reading row (position 1, current)",
    same(viaDoc, [{ engine: "mock", status: "succeeded", is_current: true, reading_position: 1 }]) && same(store.get(uat, plain.token), canonical(plain)));
  plain.audit.push({ at: "2026-12-02T10:05:00.000Z", by: STAFF, action: "rescan", from: 1, to: 2 });
  Object.assign(plain, { page_count: 2, pages_received: [], pages_version: 1, status: "captured", extraction: null, read_error: null, read_started_at: null });
  store.update(uat, plain, "2026-12-02T10:05:00.000Z");
  check("a rescan clears the extraction and keeps the old reading as history",
    same(store.get(uat, plain.token), canonical(plain)) && count("citizen_connect.ai_readings WHERE workspace_id = :'t' AND token = 'TH-0212-STR29' AND NOT is_current", { t: uat.id }) === 1);

  // Staff AI allowance.
  const day = "2026-12-02";
  const takes = [
    store.takeAiRead(uat, day, "9876543210", 2, 3),
    store.takeAiRead(uat, day, "9876543210", 2, 3),
    store.takeAiRead(uat, day, "9876543210", 2, 3),
    store.takeAiRead(uat, day, "9822012345", 2, 3),
    store.takeAiRead(uat, day, "9822012345", 2, 3),
  ];
  check("takeAiRead: two for one person, then that person's limit, then the overall limit",
    same(takes, [{ ok: true, reason: null, used: 1 }, { ok: true, reason: null, used: 2 }, { ok: false, reason: "user", used: null }, { ok: true, reason: null, used: 1 }, { ok: false, reason: "total", used: null }]), stable(takes));
  check("aiReadsOn reports the person's and the day's total", same(store.aiReadsOn(uat, day, "9876543210"), { user: 2, total: 3 }));
  check("second-engine and batch readings never touched the staff allowance",
    count("citizen_connect.ai_read_allowance WHERE workspace_id = :'t'", { t: uat.id }) === 2 && count("citizen_connect.ai_readings WHERE workspace_id = :'t'", { t: uat.id }) === 14);

  // ---- 4. workspaces
  console.log("\nOffices are kept apart");
  const twin: Application = { ...newApplication({ ...CASES[0].letter, capturedAt: "2026-12-03T04:00:00.000Z" }), captured_by: "MP office staff" };
  const twinBack = store.createIfAbsent(other, twin);
  check("the same token can exist in two offices, each with its own record", same(twinBack, canonical(twin)) && same(store.get(uat, twin.token), canonical(first)));
  check("the app sees only its own office's grievances", store.list(other, 200).length === 1 && store.list(uat, 200).length === 10);
  check("with no office set, the app sees nothing",
    psql("SET ROLE citizen_connect_app; SELECT count(*) FROM citizen_connect.grievances;") === "0" && psql("SET ROLE citizen_connect_app; SELECT count(*) FROM citizen_connect.ai_usage;") === "0");
  const crossRead = psql(`${asApp(other.id)}SELECT count(*) FROM citizen_connect.grievance_audit WHERE workspace_id = :'t';`, { t: uat.id });
  check("naming another office's id in a query returns nothing", crossRead === "0");
  const crossWrite = errorOf(`${asApp(other.id)}SELECT citizen_connect.create_grievance_if_absent(:'t', :'doc');`, { t: uat.id, doc: JSON.stringify({ ...twin, token: "PG-0312-CRSS2" }) });
  check("the app cannot write into another office", !!crossWrite && crossWrite.includes("row-level security"), crossWrite ?? "no error");
  const foreignDept = errorOf(`${asApp(other.id)}UPDATE citizen_connect.grievances SET verified_at = now(), verified_by = 'x', language = 'en', summary_en = 's', summary_local = 's', category = 'rail_services', department = 'NMMC', priority = 'normal' WHERE workspace_id = :'t';`, { t: other.id });
  check("a grievance cannot be routed to a department its office does not have", !!foreignDept && foreignDept.includes("foreign key"), foreignDept ?? "no error");

  // ---- 5. reports
  console.log("\nReport queries (db/reports/) against the expected figures");
  const vars = { workspace: uat.slug, run: RUN };
  interface AccRow { engine: string; field: string; reviewed: number; correct: number; accuracy_pct: number }
  for (const comparableOnly of [true, false]) {
    const got = report<AccRow>("01_field_accuracy.sql", { ...vars, comparable_only: comparableOnly });
    const want = tally(scores.filter((s) => s.comparable || !comparableOnly), (s) => `${s.engine}|${s.field}`, (s) => s.correct);
    check(`01 accuracy per field and engine (${comparableOnly ? "comparable grievances" : "every scored reading"}): ${got.length} rows`,
      got.length === Object.keys(want).length && got.every((r) => same(want[`${r.engine}|${r.field}`], [r.reviewed, r.correct]) && Math.abs(r.accuracy_pct - (100 * r.correct) / r.reviewed) < 0.051));
  }
  interface PosRow { engine: string; reading_position: number; field_kind: string; grievances: number; reviewed: number; correct: number }
  const byPos = report<PosRow>("02_accuracy_by_position.sql", { ...vars, comparable_only: true });
  const wantPos = tally(scores.filter((s) => s.comparable), (s) => `${s.engine}|${s.position}|${s.kind}`, (s) => s.correct);
  check(`02 accuracy by reading position: ${byPos.length} rows`,
    byPos.length === Object.keys(wantPos).length && byPos.every((r) => same(wantPos[`${r.engine}|${r.reading_position}|${r.field_kind}`], [r.reviewed, r.correct])));
  interface GroupRow { engine: string; letter_group: string; grievances: number; reviewed: number; correct: number; accuracy_pct: number }
  const byGroup = report<GroupRow>("03_accuracy_by_letter_group.sql", { ...vars, comparable_only: false });
  const wantGroup = tally(scores.filter((s) => s.kind !== "generated"), (s) => `${s.engine}|${s.group}`, (s) => s.correct);
  check(`03 accuracy by kind of letter (typed_mr, typed_en, handwritten): ${byGroup.length} rows`,
    byGroup.length === Object.keys(wantGroup).length && byGroup.every((r) => same(wantGroup[`${r.engine}|${r.letter_group}`], [r.reviewed, r.correct])), stable(byGroup));
  const confident = report<{ engine: string; token: string; field: string }>("04_confident_errors.sql", { ...vars, comparable_only: false });
  const wantConfident = scores.filter((s) => !s.correct && s.confidence === "high").map((s) => `${s.engine}|${s.token}|${s.field}`).sort();
  check(`04 wrong but marked high confidence: ${wantConfident.length} values`, same(confident.map((r) => `${r.engine}|${r.token}|${r.field}`).sort(), wantConfident), stable(confident));

  // Briefings: one press, both engines, each marked.
  const requestId = "0b0a54c4-7f1e-4c4e-9d53-6a1f6e1d2a10";
  const briefAt = "2026-12-02T09:00:00.000Z";
  for (const [i, engine] of ([CLAUDE, SARVAM] as const).entries()) {
    const usage: UsageRow[] = [{ stage: "briefer", model: engine === CLAUDE ? CLAUDE : SARVAM_LLM, input_tokens: engine === CLAUDE ? 5200 : 5000, output_tokens: engine === CLAUDE ? 900 : 800 }];
    usageLog.push({ ...usage[0], engine, at: briefAt, run: RUN, token: null });
    const id = psql(`${asApp(uat.id)}SELECT citizen_connect.record_briefing(:'t', :'b');`, {
      t: uat.id,
      b: JSON.stringify({ request_id: requestId, position: i + 1, engine, briefer_id: engine, status: "succeeded", run_label: RUN, requested_by: "9876543210", started_at: briefAt, finished_at: plusMs(briefAt, 9000), duration_ms: 9000, en: "• 9 grievances received.", mr: "• ९ अर्ज आले.", usage }),
    });
    psql(`${asApp(uat.id)}INSERT INTO citizen_connect.briefing_marks (workspace_id, briefing_id, acceptable, reviewed_by) VALUES (:'t', :id, :ok, :'by');`, { t: uat.id, id, ok: engine === CLAUDE, by: REVIEWER });
  }
  interface MarkRow { engine: string; item: string; language: string | null; reviewed: number; acceptable: number }
  const marks = report<MarkRow>("05_acceptance_marks.sql", vars);
  const wantMarks: Record<string, [number, number]> = {};
  const addMark = (engine: string, item: string, language: string | null, ok: boolean) => {
    const k = `${engine}|${item}|${language}`;
    wantMarks[k] ??= [0, 0];
    wantMarks[k][0]++;
    if (ok) wantMarks[k][1]++;
  };
  for (const l of loaded) {
    const lang = l.c.letter.truth.language;
    addMark(l.primaryEngine, "summary", lang, l.c.primary.marks[0]);
    addMark(l.primaryEngine, "recommendation", lang, l.c.primary.marks[1]);
    if (l.c.secondary) {
      const e = l.c.plan.find((x) => x !== l.primaryEngine)!;
      addMark(e, "summary", lang, l.c.secondary.marks[0]);
      addMark(e, "recommendation", lang, l.c.secondary.marks[1]);
    }
  }
  addMark(CLAUDE, "briefing", null, true);
  addMark(SARVAM, "briefing", null, false);
  check(`05 summary, recommendation and briefing acceptance: ${marks.length} rows`,
    marks.length === Object.keys(wantMarks).length && marks.every((r) => same(wantMarks[`${r.engine}|${r.item}|${r.language}`], [r.reviewed, r.acceptable])), stable(marks));

  interface FailRow { engine: string; readings: number; succeeded: number; failed: number; failed_pct: number; retries: number }
  const fail = report<FailRow>("06_failure_rate.sql", vars);
  check("06 failure rate in the run: Claude 0 of 6, Sarvam 1 of 6 (16.7%), although that grievance is out of the comparison",
    same(fail.map((r) => [r.engine, r.readings, r.succeeded, r.failed, r.failed_pct, r.retries]), [[CLAUDE, 6, 6, 0, 0, 0], [SARVAM, 6, 5, 1, 16.7, 1]]), stable(fail));
  const failNoRun = report<FailRow>("06_failure_rate.sql", { workspace: uat.slug, run: "" });
  check("06 outside any run: the one failed Claude reading is counted (the mock reading has its own line)",
    same(failNoRun.map((r) => [r.engine, r.readings, r.failed]), [[CLAUDE, 1, 1], ["mock", 1, 0]]), stable(failNoRun));

  interface CostRow { day: string; engine: string; calls: number; pages: number; input_tokens: number; output_tokens: number; cost: number | null; unpriced_models: string | null }
  const costVars = { workspace: uat.slug, prices: JSON.stringify(PRICES) };
  const wantByDay = () => {
    const m: Record<string, { pages: number; input: number; output: number; cost: number }> = {};
    for (const u of usageLog) {
      const k = `${dayIST(u.at)}|${u.engine}`;
      m[k] ??= { pages: 0, input: 0, output: 0, cost: 0 };
      m[k].pages += u.pages ?? 0;
      m[k].input += u.input_tokens ?? 0;
      m[k].output += u.output_tokens ?? 0;
      m[k].cost += priceOf(u);
    }
    return Object.entries(m).map(([k, x]) => [k.split("|")[0], k.split("|")[1], x.pages, x.input, x.output, round2(x.cost)]).sort((a, b) => stable(a).localeCompare(stable(b)));
  };
  const dayRows = (rows: CostRow[]) => rows.map((r) => [r.day, r.engine, r.pages, r.input_tokens, r.output_tokens, r.cost]).sort((a, b) => stable(a).localeCompare(stable(b)));
  const byDay = report<CostRow>("07_usage_cost_by_day.sql", costVars);
  check("07 usage and cost per day and engine (India days; failed readings and briefings included)", same(dayRows(byDay), wantByDay()), `${stable(dayRows(byDay))}\n        vs ${stable(wantByDay())}`);
  console.log("\n      day         engine                     pages   input tok  output tok   cost (Rs)");
  for (const r of byDay) console.log(`      ${r.day}  ${r.engine.padEnd(24)} ${String(r.pages).padStart(6)} ${String(r.input_tokens).padStart(11)} ${String(r.output_tokens).padStart(11)} ${String(r.cost).padStart(11)}`);
  console.log("");
  const unpriced = report<CostRow>("07_usage_cost_by_day.sql", { workspace: uat.slug, prices: JSON.stringify(PRICES.slice(0, 2)) });
  check("07 with a price missing: the model is named as unpriced instead of being costed at zero",
    unpriced.filter((r) => r.engine === SARVAM).every((r) => r.unpriced_models === `${SARVAM_LLM} (standard)`) && unpriced.filter((r) => r.engine === CLAUDE).every((r) => r.unpriced_models === null));

  interface AppCostRow { token: string; engine: string; readings: number; pages: number; input_tokens: number; output_tokens: number; cost: number }
  const byApp = report<AppCostRow>("08_usage_cost_by_grievance.sql", { ...costVars, run: RUN });
  const wantByApp: Record<string, number> = {};
  for (const u of usageLog) if (u.token && u.run === RUN) wantByApp[`${u.token}|${u.engine}`] = (wantByApp[`${u.token}|${u.engine}`] ?? 0) + priceOf(u);
  check(`08 cost per grievance and engine: ${byApp.length} rows`,
    byApp.length === Object.keys(wantByApp).length && byApp.every((r) => round2(wantByApp[`${r.token}|${r.engine}`]) === r.cost), stable(byApp));

  interface PrdRow { letter_group: string; grievances: number; fields_reviewed: number; fields_accepted: number; extraction_pct: number; briefs_reviewed: number; brief_pct: number; recommendations_reviewed: number; recommendation_pct: number }
  const prd = report<PrdRow>("09_prd_acceptance.sql", vars);
  const wantPrd = tally(primaryScores.filter((s) => s.kind !== "generated"), (s) => s.group, (s) => s.correct);
  const prdMarks = (group: string, i: 0 | 1) => {
    const cs = CASES.filter((c) => (c.letter.letterType === "handwritten" ? "handwritten" : `typed_${c.letter.truth.language}`) === group);
    return [cs.length, cs.filter((c) => c.primary.marks[i]).length];
  };
  check("09 the three PRD §9 figures per kind of letter (handwritten apart)",
    prd.length === Object.keys(wantPrd).length &&
      prd.every((r) => same(wantPrd[r.letter_group], [r.fields_reviewed, r.fields_accepted]) && same(prdMarks(r.letter_group, 0), [r.briefs_reviewed, Math.round((r.brief_pct * r.briefs_reviewed) / 100)]) && same(prdMarks(r.letter_group, 1), [r.recommendations_reviewed, Math.round((r.recommendation_pct * r.recommendations_reviewed) / 100)])),
    stable(prd));
  console.log("\n      kind of letter     grievances   fields accepted   extraction   briefs ok   recommendation ok");
  for (const r of prd) console.log(`      ${r.letter_group.padEnd(16)} ${String(r.grievances).padStart(12)} ${`${r.fields_accepted} of ${r.fields_reviewed}`.padStart(17)} ${`${r.extraction_pct}%`.padStart(12)} ${`${r.brief_pct}%`.padStart(11)} ${`${r.recommendation_pct}%`.padStart(19)}`);
  console.log("");

  // The shuffle plan.
  for (const c of CASES) {
    for (const [i, engine] of c.plan.entries()) {
      psql(`${asApp(uat.id)}INSERT INTO citizen_connect.reading_assignments (workspace_id, run_label, token, reading_position, engine) VALUES (:'t', :'run', :'token', :pos, :'engine');`, { t: uat.id, run: RUN, token: c.letter.token, pos: i + 1, engine });
    }
  }
  const balance = report<{ letter_type: string; reading_position: number; engine: string; grievances: number }>("10_shuffle_balance.sql", vars);
  check("10 the shuffle is balanced: each engine is Reading 1 for 2 typed and 1 handwritten letter",
    same(balance.filter((r) => r.reading_position === 1).map((r) => [r.letter_type, r.engine, r.grievances]), [["handwritten", CLAUDE, 1], ["handwritten", SARVAM, 1], ["typed", CLAUDE, 2], ["typed", SARVAM, 2]]), stable(balance));

  // ---- 6. what the browser receives
  console.log("\nKeeping the engine out of what the browser receives");
  const blind = psql(`${asApp(uat.id)}SELECT citizen_connect.grievance_readings_doc(:'t', 'PG-0112-WATR2');`, { t: uat.id });
  const blindDocs = JSON.parse(blind) as { position: number; status: string }[];
  check("both readings come back by position, with no engine, model, timing or run in the text",
    same(blindDocs.map((r) => [r.position, r.status]), [[1, "succeeded"], [2, "succeeded"]]) && !/anthropic|claude|sarvam|timings|engine|uat-1/i.test(blind));
  const revealed = json<{ position: number; engine: string }[]>(`SELECT citizen_connect.grievance_readings_doc(:'t', 'PG-0112-WATR2', true);`, { t: uat.id });
  check("the report can ask for the engines by name", same(revealed.map((r) => [r.position, r.engine]), [[1, CLAUDE], [2, SARVAM]]));
  const alone = JSON.parse(psql(`${asApp(uat.id)}SELECT citizen_connect.grievance_readings_doc(:'t', 'NM-0212-RDWK7');`, { t: uat.id })) as { position: number; status: string; reader: unknown }[];
  check("where one engine failed: its position says failed and nothing else, and the other reading stands alone",
    same(alone.map((r) => [r.position, r.status, r.reader === null]), [[1, "failed", true], [2, "succeeded", false]]) && same(store.get(uat, "NM-0212-RDWK7")?.extraction?.engine, { reader: CLAUDE, reasoner: CLAUDE }));
  const unjudged = errorOf(`${asApp(uat.id)}SELECT citizen_connect.record_secondary_review(:'t', :id, 'x', '{}'::jsonb);`, { t: uat.id, id: loaded[0].secondaryId! });
  check("Reading 2 cannot be completed while a differing field has no verdict", !!unjudged && unjudged.includes("no verdict"), unjudged ?? "no error");

  // ---- 7. deletion
  console.log("\nDeletion");
  const keys = store.remove(uat, "TH-0212-FAXD8", STAFF);
  check("Store.remove deletes the grievance, returns its page keys and leaves the marker",
    same(keys, [`${uat.id}/pages/TH-0212-FAXD8/0`]) && store.get(uat, "TH-0212-FAXD8") === null && store.wasRemoved(uat, "TH-0212-FAXD8") && !store.wasRemoved(uat, "PG-0112-WATR2"));
  check("its usage counts are still in the day-wise totals", same(dayRows(report<CostRow>("07_usage_cost_by_day.sql", costVars)), wantByDay()));

  const tablesWithRun = () => [
    count("citizen_connect.ai_readings WHERE workspace_id = :'t' AND run_label = :'run'", { t: uat.id, run: RUN }),
    count("citizen_connect.reading_field_scores WHERE workspace_id = :'t'", { t: uat.id }),
    count("citizen_connect.reading_marks WHERE workspace_id = :'t'", { t: uat.id }),
    count("citizen_connect.briefings WHERE workspace_id = :'t'", { t: uat.id }),
    count("citizen_connect.reading_assignments WHERE workspace_id = :'t'", { t: uat.id }),
  ];
  check("before deleting the run: 12 readings, 199 scores, 22 marks, 2 briefings, 12 plan rows", same(tablesWithRun(), [12, 199, 22, 2, 12]), stable(tablesWithRun()));
  psqlFile("db/maintenance/delete_test_run.sql", { workspace: uat.slug, run: RUN, delete_usage: false });
  check("delete_test_run.sql removes the run's readings, scores, marks, briefings and plan", same(tablesWithRun(), [0, 0, 0, 0, 0]), stable(tablesWithRun()));
  check("the grievances remain, with their confirmed records", store.list(uat, 200).length === 9 && same(store.get(uat, first.token), canonical({ ...first, extraction: null })));
  check("day-wise usage and cost are unchanged (counts kept, detached from the deleted readings)",
    same(dayRows(report<CostRow>("07_usage_cost_by_day.sql", costVars)), wantByDay()) && count("citizen_connect.ai_usage WHERE workspace_id = :'t' AND reading_id IS NOT NULL", { t: uat.id }) === 0);

  const importedBefore = [count("citizen_connect.grievances WHERE workspace_id = :'t'", { t: imported.id }), count("citizen_connect.reading_field_scores WHERE workspace_id = :'t'", { t: imported.id })];
  const keyList = psqlFile("db/maintenance/delete_workspace_data.sql", { workspace: uat.slug, delete_usage: true });
  const left = ["grievances", "grievance_pages", "grievance_audit", "grievance_messages", "removed_grievances", "ai_read_allowance", "ai_readings", "ai_usage", "briefings", "reading_field_scores", "reading_marks", "briefing_marks", "reading_assignments"]
    .map((tbl) => count(`citizen_connect.${tbl} WHERE workspace_id = :'t'`, { t: uat.id }));
  check("delete_workspace_data.sql lists the page images to delete from object storage", keyList.includes(`${uat.id}/pages/PG-0212-BBTY6/2`));
  check("and leaves nothing of that office in any table (its lists of venues and departments stay)", left.every((n) => n === 0) && count("citizen_connect.departments WHERE workspace_id = :'t'", { t: uat.id }) === 13, stable(left));
  check("the other offices are untouched",
    same([count("citizen_connect.grievances WHERE workspace_id = :'t'", { t: imported.id }), count("citizen_connect.reading_field_scores WHERE workspace_id = :'t'", { t: imported.id })], importedBefore) && store.list(other, 200).length === 1);
}

/** Twelve requests at the same moment for five slots: exactly five may succeed. */
async function concurrentAllowance(workspaceId: string): Promise<number> {
  const one = () =>
    new Promise<string>((resolve, reject) => {
      const p = spawn(PSQL, [DB_URL, "-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-v", `t=${workspaceId}`, "-f", "-"]);
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`psql exited ${code}`))));
      p.stdin.end(`${asApp(workspaceId)}SELECT ok FROM citizen_connect.take_ai_read(:'t', '2026-12-05', 'shared-phone', 5, 0);`);
    });
  const results = await Promise.all(Array.from({ length: 12 }, one));
  return results.filter((r) => r === "t").length;
}

let exitCode = 0;
try {
  main();
  const mp = psql("SELECT id FROM citizen_connect.workspaces WHERE slug = 'proof-mp';");
  console.log("\nTwelve simultaneous requests for five AI readings");
  const granted = await concurrentAllowance(mp);
  check("takeAiRead grants exactly five", granted === 5, `granted ${granted}`);
} catch (e) {
  exitCode = 1;
  console.error("\nStopped:", (e as { stderr?: string }).stderr ?? e);
} finally {
  if (KEEP) console.log(`\nScratch database kept: ${SCRATCH}`);
  else {
    try {
      psql(`DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE);`, {}, SERVER_URL);
    } catch (e) {
      exitCode = 1;
      console.error(`\nCould not drop the scratch database ${SCRATCH}:`, (e as { stderr?: string }).stderr ?? e);
    }
  }
}
console.log(`\n${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  for (const f of failures) console.log(`  FAILED: ${f}`);
  exitCode = 1;
}
process.exit(exitCode);
