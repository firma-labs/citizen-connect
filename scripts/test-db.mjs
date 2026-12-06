#!/usr/bin/env node
// `npm run test:db`: the tests in tests/db/ against a scratch database.
//
//   node scripts/test-db.mjs            on the local database (npm run db:start)
//   DATABASE_URL=postgresql://... node scripts/test-db.mjs
//   node scripts/test-db.mjs --keep     leave the scratch database in place afterwards
//
// It creates a scratch database on that server, applies the migrations with
// Prisma Migrate, loads the pilot office's seed, runs the tests as the app's
// restricted role, and drops the database again. The address given is used
// only to reach the server: the database it names is never written to. Page
// images of the test letters go to a temporary folder. Mock engines only: no
// AI key is read and no AI call is made.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_URL = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";
const KEEP = process.argv.includes("--keep");
const SCRATCH = `cc_test_${Date.now()}`;
const APP_ROLE = "citizen_connect_app";

const urlFor = (database) => {
  const u = new URL(SERVER_URL);
  u.pathname = `/${database}`;
  return u.toString();
};
const DB_URL = urlFor(SCRATCH);

async function sql(url, text) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await client.query(text);
  } finally {
    await client.end();
  }
}

/** The seed is written for psql; run it with psql when there is one, else by filling in its three variables. */
async function seed() {
  const file = path.join(ROOT, "db/seed/pilot.sql");
  const psql = process.env.PSQL ?? "psql";
  if (spawnSync(psql, ["--version"]).status === 0) {
    execFileSync(psql, [DB_URL, "-X", "-q", "-v", "ON_ERROR_STOP=1", "-1", "-f", file], { stdio: ["ignore", "ignore", "inherit"] });
    return;
  }
  const { readFileSync } = await import("node:fs");
  const text = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => !/^\s*\\/.test(line)) // psql's own commands
    .join("\n")
    .replaceAll(":'slug'", "'pilot'")
    .replaceAll(":'name'", "'Pilot office'")
    .replaceAll(":'office_holder'", "''");
  await sql(DB_URL, text);
}

let status = 1;
const data = mkdtempSync(path.join(os.tmpdir(), "cc-test-"));
try {
  await sql(SERVER_URL, `CREATE DATABASE ${SCRATCH}`);
  execFileSync(process.execPath, [path.join(ROOT, "scripts/db-migrate.mjs")], {
    env: { ...process.env, DATABASE_URL: DB_URL, DIRECT_URL: DB_URL },
    stdio: ["ignore", "ignore", "inherit"],
  });
  await seed();
  // The tests act as the app's own role, so the login must be allowed to become it.
  // (Named in full: on the Supabase image GRANT ... TO CURRENT_USER crashes the server.)
  const me = (await sql(DB_URL, "SELECT current_user AS u")).rows[0].u;
  if (!/^[a-z_][a-z0-9_]*$/.test(me)) throw new Error(`unexpected login role name: ${me}`);
  await sql(DB_URL, `GRANT ${APP_ROLE} TO ${me}`);

  // Only what the tests need: nothing of the developer's own environment (no AI keys) is passed on.
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: process.env.HOME ?? "",
    TZ: process.env.TZ ?? "",
    NODE_ENV: "test",
    STORE: "postgres",
    DATABASE_URL: DB_URL,
    DATABASE_ROLE: APP_ROLE,
    TEST_OWNER_URL: DB_URL,
    WORKSPACE_SLUG: "pilot",
    OBJECT_STORE: "local",
    LOCAL_DATA_DIR: data,
    MOCK_AI_FAST: "1",
    AI_READER: "mock",
    WHATSAPP_PROVIDER: "console",
  };
  const run = spawnSync(
    process.execPath,
    [
      "--experimental-transform-types",
      "--disable-warning=ExperimentalWarning",
      "--import",
      "./scripts/test-register.mjs",
      "--test",
      "--test-concurrency=1",
      "tests/db/*.test.ts",
    ],
    { cwd: ROOT, env, stdio: "inherit" },
  );
  status = run.status ?? 1;
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
} finally {
  rmSync(data, { recursive: true, force: true });
  if (KEEP) console.log(`Scratch database kept: ${SCRATCH}`);
  else await sql(SERVER_URL, `DROP DATABASE IF EXISTS ${SCRATCH} WITH (FORCE)`).catch((e) => console.error(`Could not drop ${SCRATCH}: ${e.message}`));
}
process.exit(status);
