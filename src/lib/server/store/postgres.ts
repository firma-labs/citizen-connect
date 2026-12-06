import { Pool, type PoolClient } from "pg";
import type { Application } from "@/lib/types";
import { getObjectFiles } from "./objects";
import {
  ReviewIncompleteError,
  StoreBusyError,
  type AiReadResult,
  type BlindReading,
  type BriefingRecord,
  type EvaluationStore,
  type LetterType,
  type PageBlob,
  type ReviewInput,
  type Store,
} from "./types";

// PostgreSQL store (docs/database-schema.md). The records live in the
// `citizen_connect` schema; page images stay in object storage (./objects.ts).
//
// The app still reads and writes a grievance as one JSON document: the SQL
// functions of prisma/migrations/ hold the only copy of the mapping between
// that document and the tables, and this file only calls them.
//
//   DATABASE_URL     the connection the app uses (the restricted login role,
//                    or the owner on a developer machine)
//   WORKSPACE_SLUG   which office this deployment serves (default "pilot")
//   DATABASE_ROLE    optional: a role to act as inside every transaction
//                    (citizen_connect_app). For a connection that logs in as
//                    the owner, e.g. the local database, so the app still works
//                    under the restricted role and row-level security.
//
// Every statement runs in a transaction that first sets `app.workspace_id`,
// which the row-level security policies read. It lasts for that transaction
// only, so a transaction-mode connection pooler is safe.

const S = "citizen_connect";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RETRIES = 12;
const backoff = (attempt: number) => new Promise((r) => setTimeout(r, Math.random() * 30 * (attempt + 1)));

// One pool and one workspace lookup per process (kept on globalThis so a dev
// server's hot reload does not open a new pool on every edit).
type Globals = typeof globalThis & { __citizenConnectPool?: Pool; __citizenConnectWorkspace?: { slug: string; id: Promise<string> } };
const globals = globalThis as Globals;

function pool(): Pool {
  if (!globals.__citizenConnectPool) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("STORE=postgres needs DATABASE_URL (see .env.example)");
    const ca = process.env.DATABASE_CA_CERT;
    const p = new Pool({
      connectionString: url,
      max: Number(process.env.DATABASE_POOL_MAX) || 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      // Only when a CA certificate is given and the address has no sslmode of its own.
      ...(ca ? { ssl: { ca: ca.replace(/\\n/g, "\n"), rejectUnauthorized: true } } : {}),
    });
    p.on("error", (e) => console.warn("[db] idle connection error:", e.message));
    globals.__citizenConnectPool = p;
  }
  return globals.__citizenConnectPool;
}

/** The office this deployment serves, found once by its short name. */
function workspace(): Promise<string> {
  const slug = process.env.WORKSPACE_SLUG || "pilot";
  const known = globals.__citizenConnectWorkspace;
  if (known && known.slug === slug) return known.id;
  const id = (async () => {
    const r = await pool().query<{ id: string }>(`SELECT id FROM ${S}.workspaces WHERE slug = $1 AND status = 'active'`, [slug]);
    const found = r.rows[0]?.id;
    if (!found || !UUID.test(found)) {
      throw new Error(`No active office "${slug}" in the database: apply the migrations and run db/seed/pilot.sql (docs/database-schema.md)`);
    }
    return found;
  })();
  globals.__citizenConnectWorkspace = { slug, id };
  id.catch(() => {
    if (globals.__citizenConnectWorkspace?.id === id) delete globals.__citizenConnectWorkspace; // try again next time
  });
  return id;
}

/** `SET LOCAL ROLE ...` for DATABASE_ROLE, or nothing. The name is checked: it goes into the statement as it is. */
function actAs(): string {
  const role = process.env.DATABASE_ROLE?.trim();
  if (!role) return "";
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error("DATABASE_ROLE must be a plain role name (lower-case letters, digits, underscores)");
  return `; SET LOCAL ROLE ${role}`;
}

/** Run `fn` in one transaction with the workspace set for row-level security. */
async function tx<T>(fn: (db: PoolClient, ws: string) => Promise<T>): Promise<T> {
  const ws = await workspace();
  const db = await pool().connect();
  try {
    // One round trip. The id is a uuid read from the database and checked above, so it is safe inline.
    await db.query(`BEGIN; SELECT set_config('app.workspace_id', '${ws}', true)${actAs()}`);
    const out = await fn(db, ws);
    await db.query("COMMIT");
    return out;
  } catch (e) {
    await db.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

const pgCode = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "");
const NO_DATA_FOUND = "P0002";
const CHECK_VIOLATION = "23514";

const pageKey = (ws: string, token: string, idx: number) => `${ws}/pages/${token.replace(/[^A-Z0-9-]/gi, "")}/${idx}`;

async function docOf(db: PoolClient, ws: string, token: string): Promise<Application | null> {
  const r = await db.query<{ doc: Application | null }>(`SELECT ${S}.grievance_doc($1, $2) AS doc`, [ws, token]);
  return r.rows[0]?.doc ?? null;
}

/** Lock the grievance for this transaction. False when there is none. */
async function lock(db: PoolClient, ws: string, token: string): Promise<boolean> {
  const r = await db.query(`SELECT 1 FROM ${S}.grievances WHERE workspace_id = $1 AND token = $2 FOR UPDATE`, [ws, token]);
  return r.rowCount === 1;
}

async function save(db: PoolClient, ws: string, doc: Application, expectedVersion: string | null): Promise<string | null> {
  doc.updated_at = new Date().toISOString();
  const r = await db.query<{ v: string | null }>(`SELECT ${S}.save_grievance($1, $2::jsonb, $3::bigint) AS v`, [ws, JSON.stringify(doc), expectedVersion]);
  return r.rows[0]?.v ?? null;
}

const evaluation: EvaluationStore = {
  finishRead: (token, readings, fn) =>
    tx(async (db, ws) => {
      if (!(await lock(db, ws, token))) return null;
      for (const reading of readings) {
        await db.query(`SELECT ${S}.record_ai_reading($1, $2, $3::jsonb)`, [ws, token, JSON.stringify(reading)]);
      }
      const doc = await docOf(db, ws, token);
      if (!doc) return null;
      const next = fn(structuredClone(doc));
      if (!next) return doc;
      await save(db, ws, next, null); // the row is locked: save regardless of version
      return docOf(db, ws, token);
    }),

  blindReadings: (token) =>
    tx(async (db, ws) => {
      const r = await db.query<{ doc: BlindReading[] }>(`SELECT ${S}.grievance_readings_doc($1, $2) AS doc`, [ws, token]);
      return r.rows[0]?.doc ?? [];
    }),

  assignEngines: (token, runLabel, engines, pickFirst) =>
    tx(async (db, ws) => {
      // One caller at a time per office and run, so two readings starting together cannot both take the same turn.
      await db.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`${S}.reading_assignments:${ws}:${runLabel}`]);
      const existing = (
        await db.query<{ engine: string }>(
          `SELECT engine FROM ${S}.reading_assignments WHERE workspace_id = $1 AND run_label = $2 AND token = $3 ORDER BY reading_position`,
          [ws, runLabel, token],
        )
      ).rows.map((r) => r.engine);
      // Decided once: a plan for these two engines is only read from then on.
      if (existing.length === 2 && existing.includes(engines[0]) && existing.includes(engines[1])) {
        return [existing[0], existing[1]] as [string, string];
      }
      // No plan yet, or one for engines no longer configured: plan afresh.
      await db.query(`DELETE FROM ${S}.reading_assignments WHERE workspace_id = $1 AND run_label = $2 AND token = $3`, [ws, runLabel, token]);

      const g = await db.query<{ letter_group: string }>(
        `SELECT coalesce(letter_type, 'unlabelled') AS letter_group FROM ${S}.grievances WHERE workspace_id = $1 AND token = $2`,
        [ws, token],
      );
      if (!g.rows[0]) throw new Error(`grievance ${token} not found`);
      const group = g.rows[0].letter_group;
      const counts = await db.query<{ engine: string; n: string }>(
        `SELECT ra.engine, count(*) AS n
         FROM ${S}.reading_assignments ra
         JOIN ${S}.grievances a ON a.workspace_id = ra.workspace_id AND a.token = ra.token
         WHERE ra.workspace_id = $1 AND ra.run_label = $2 AND ra.reading_position = 1
           AND coalesce(a.letter_type, 'unlabelled') = $3
         GROUP BY ra.engine`,
        [ws, runLabel, group],
      );
      const firsts = (engine: string) => Number(counts.rows.find((r) => r.engine === engine)?.n ?? 0);
      const first = pickFirst(group, [firsts(engines[0]), firsts(engines[1])]);
      const order: [string, string] = first === 0 ? [engines[0], engines[1]] : [engines[1], engines[0]];
      await db.query(
        `INSERT INTO ${S}.reading_assignments (workspace_id, run_label, token, reading_position, engine) VALUES ($1, $2, $3, 1, $4), ($1, $2, $3, 2, $5)`,
        [ws, runLabel, token, order[0], order[1]],
      );
      return order;
    }),

  letterType: (token) =>
    tx(async (db, ws) => {
      const r = await db.query<{ letter_type: LetterType | null }>(`SELECT letter_type FROM ${S}.grievances WHERE workspace_id = $1 AND token = $2`, [ws, token]);
      return r.rows[0]?.letter_type ?? null;
    }),

  setLetterType: (token, type) =>
    tx(async (db, ws) => {
      await db.query(`UPDATE ${S}.grievances SET letter_type = $3 WHERE workspace_id = $1 AND token = $2`, [ws, token, type]);
    }),

  verifyWithReview: (token, fn, review: ReviewInput) =>
    tx(async (db, ws) => {
      if (!(await lock(db, ws, token))) return null;
      const doc = await docOf(db, ws, token);
      if (!doc) return null;
      const next = fn(structuredClone(doc));
      if (!next) return doc;
      await save(db, ws, next, null);
      const at = next.verified_at ?? new Date().toISOString();

      // The readings on screen: the current one at each position. The lowest is the one staff verified.
      const readings = (
        await db.query<{ id: string; position: number }>(
          `SELECT id::text AS id, reading_position AS position FROM ${S}.ai_readings
           WHERE workspace_id = $1 AND token = $2 AND is_current ORDER BY reading_position`,
          [ws, token],
        )
      ).rows;

      if (review.requireMarks) {
        const missing = readings.flatMap((r) =>
          (["summary", "recommendation"] as const)
            .filter((item) => !review.marks.some((m) => m.position === r.position && m.item === item))
            .map((item) => `${r.position}:${item}`),
        );
        if (missing.length) throw new ReviewIncompleteError([], missing);
      }

      for (const [i, r] of readings.entries()) {
        if (i === 0) {
          await db.query(`SELECT ${S}.record_primary_review($1, $2::bigint, $3, $4::timestamptz)`, [ws, r.id, review.reviewer, at]);
          continue;
        }
        try {
          await db.query(`SELECT ${S}.record_secondary_review($1, $2::bigint, $3, $4::jsonb, $5::timestamptz)`, [
            ws,
            r.id,
            review.reviewer,
            JSON.stringify(review.judgements),
            at,
          ]);
        } catch (e) {
          // "these fields differ from the confirmed values and have no verdict: a, b"
          const m = pgCode(e) === CHECK_VIOLATION ? /have no verdict: (.+)$/.exec((e as Error).message) : null;
          if (m) throw new ReviewIncompleteError(m[1].split(",").map((f) => f.trim()), []);
          throw e;
        }
      }

      for (const mark of review.marks) {
        const reading = readings.find((r) => r.position === mark.position);
        if (!reading) continue; // a mark for a reading that is not on screen
        await db.query(
          `INSERT INTO ${S}.reading_marks AS m (workspace_id, reading_id, item, acceptable, reviewed_by, reviewed_at)
           VALUES ($1, $2::bigint, $3, $4, $5, $6::timestamptz)
           ON CONFLICT (workspace_id, reading_id, item) DO UPDATE
             SET acceptable = EXCLUDED.acceptable, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = EXCLUDED.reviewed_at`,
          [ws, reading.id, mark.item, mark.acceptable, review.reviewer, at],
        );
      }
      return docOf(db, ws, token);
    }),

  recordBriefings: (records: BriefingRecord[]) =>
    tx(async (db, ws) => {
      const ids: string[] = [];
      for (const record of records) {
        const r = await db.query<{ id: string }>(`SELECT ${S}.record_briefing($1, $2::jsonb)::text AS id`, [ws, JSON.stringify(record)]);
        ids.push(r.rows[0].id);
      }
      return ids;
    }),

  markBriefing: (id, acceptable, reviewer) =>
    tx(async (db, ws) => {
      if (!/^\d{1,18}$/.test(id)) return false;
      const r = await db.query(
        `INSERT INTO ${S}.briefing_marks AS m (workspace_id, briefing_id, acceptable, reviewed_by)
         SELECT b.workspace_id, b.id, $3, $4 FROM ${S}.briefings b WHERE b.workspace_id = $1 AND b.id = $2::bigint AND b.status = 'succeeded'
         ON CONFLICT (workspace_id, briefing_id) DO UPDATE
           SET acceptable = EXCLUDED.acceptable, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = now()`,
        [ws, id, acceptable, reviewer],
      );
      return r.rowCount === 1;
    }),
};

export const postgresStore: Store = {
  name: "postgres",
  evaluation,

  get: (token) => tx((db, ws) => docOf(db, ws, token)),

  createIfAbsent: (app) =>
    tx(async (db, ws) => {
      const r = await db.query<{ doc: Application }>(`SELECT ${S}.create_grievance_if_absent($1, $2::jsonb) AS doc`, [ws, JSON.stringify(app)]);
      return r.rows[0].doc;
    }),

  async update(token, fn) {
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      const row = await tx(async (db, ws) => {
        const r = await db.query<{ v: string; doc: Application }>(
          `SELECT a.row_version::text AS v, ${S}.grievance_doc(a.workspace_id, a.token) AS doc
           FROM ${S}.grievances a WHERE a.workspace_id = $1 AND a.token = $2`,
          [ws, token],
        );
        return r.rows[0] ?? null;
      });
      if (!row) return null;
      const next = fn(structuredClone(row.doc)); // no lock is held while the change is worked out
      if (!next) return row.doc;
      try {
        const saved = await tx((db, ws) => save(db, ws, next, row.v));
        if (saved !== null) return next;
      } catch (e) {
        if (pgCode(e) === NO_DATA_FOUND) return null; // deleted meanwhile
        throw e;
      }
      await backoff(attempt); // another save got there first: read again and re-apply
    }
    throw new StoreBusyError(`update conflict on ${token}`);
  },

  list: (limit = 200) =>
    tx(async (db, ws) => {
      const r = await db.query<{ doc: Application }>(
        `SELECT ${S}.grievance_doc(a.workspace_id, a.token) AS doc
         FROM ${S}.grievances a WHERE a.workspace_id = $1 ORDER BY a.captured_at DESC LIMIT $2`,
        [ws, limit],
      );
      return r.rows.map((row) => row.doc);
    }),

  async putPage(token, idx, page: PageBlob) {
    const key = pageKey(await workspace(), token, idx);
    await getObjectFiles().put(key, page);
    await tx((db, ws) =>
      db.query(
        `INSERT INTO ${S}.grievance_pages (workspace_id, token, page_index, storage_key, content_type, byte_size, pages_version)
         SELECT a.workspace_id, a.token, $3, $4, $5, $6, a.pages_version
         FROM ${S}.grievances a WHERE a.workspace_id = $1 AND a.token = $2
         ON CONFLICT (workspace_id, token, page_index) DO UPDATE
           SET storage_key = EXCLUDED.storage_key, content_type = EXCLUDED.content_type,
               byte_size = EXCLUDED.byte_size, pages_version = EXCLUDED.pages_version, uploaded_at = now()`,
        [ws, token, idx, key, page.contentType, page.bytes.byteLength],
      ),
    );
  },

  async getPage(token, idx) {
    const row = await tx(async (db, ws) => {
      const r = await db.query<{ storage_key: string; content_type: string }>(
        `SELECT storage_key, content_type FROM ${S}.grievance_pages WHERE workspace_id = $1 AND token = $2 AND page_index = $3`,
        [ws, token, idx],
      );
      return r.rows[0] ?? null;
    });
    if (!row) return null;
    const page = await getObjectFiles().get(row.storage_key);
    return page ? { bytes: page.bytes, contentType: row.content_type } : null;
  },

  async remove(token, by) {
    const keys = await tx(async (db, ws) => {
      const r = await db.query<{ key: string }>(`SELECT ${S}.remove_grievance($1, $2, $3) AS key`, [ws, token, by]);
      return r.rows.map((row) => row.key);
    });
    // After the commit: if this fails the record is gone and only orphan images remain.
    await getObjectFiles().remove(keys);
  },

  wasRemoved: (token) =>
    tx(async (db, ws) => {
      const r = await db.query<{ gone: boolean }>(
        `SELECT EXISTS (SELECT FROM ${S}.removed_grievances WHERE workspace_id = $1 AND token = $2) AS gone`,
        [ws, token],
      );
      return r.rows[0].gone;
    }),

  takeAiRead: (day, user, userLimit, totalLimit) =>
    tx(async (db, ws): Promise<AiReadResult> => {
      const r = await db.query<{ ok: boolean; reason: "user" | "total" | null; used: number | null }>(
        `SELECT ok, reason, used FROM ${S}.take_ai_read($1, $2::date, $3, $4, $5)`,
        [ws, day, user, userLimit, totalLimit],
      );
      const row = r.rows[0];
      return row.ok ? { ok: true, used: row.used ?? 0 } : { ok: false, reason: row.reason ?? "user" };
    }),

  aiReadsOn: (day, user) =>
    tx(async (db, ws) => {
      const r = await db.query<{ user: string; total: string }>(
        `SELECT coalesce(sum(used) FILTER (WHERE user_key = $3), 0) AS "user", coalesce(sum(used), 0) AS total
         FROM ${S}.ai_read_allowance WHERE workspace_id = $1 AND day = $2::date`,
        [ws, day, user],
      );
      return { user: Number(r.rows[0].user), total: Number(r.rows[0].total) };
    }),
};

/** Close the pool (tests and scripts; the app keeps it for the life of the process). */
export async function closePostgres() {
  const p = globals.__citizenConnectPool;
  delete globals.__citizenConnectPool;
  delete globals.__citizenConnectWorkspace;
  await p?.end();
}
