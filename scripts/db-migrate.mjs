#!/usr/bin/env node
// Apply the database migrations in prisma/migrations/ with Prisma Migrate
// (`prisma migrate deploy`): in order, each one once.
//
//   node scripts/db-migrate.mjs --local          the local Supabase from supabase/config.toml
//   DIRECT_URL=postgresql://... node scripts/db-migrate.mjs
//   node scripts/db-migrate.mjs --status         what Prisma says is applied; changes nothing
//   node scripts/db-migrate.mjs --pending        names of the migrations not applied yet; changes nothing
//   node scripts/db-migrate.mjs --if-available   what `npm run build` runs: apply to the configured
//                                                database; with none configured, to the local
//                                                database if it is up; otherwise skip
//
// Which database: DIRECT_URL if set, else DATABASE_URL (the same pair of names
// Prisma itself uses). Migrations create tables and roles, so they need the
// owner's direct connection, not a pooled one. The app is meant to connect as
// the restricted role (docs/database-schema.md §3): where DATABASE_URL is that
// role's connection, give the owner's in DIRECT_URL.
//
// `?schema=citizen_connect` is added to the address given to Prisma unless it
// already names a schema, so Prisma keeps its bookkeeping table
// (_prisma_migrations) in that schema and not in `public`.
//
// This script reads only the environment it is started with, never .env files.
import { spawnSync } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOCAL_URL = "postgresql://postgres:postgres@127.0.0.1:54422/postgres";
const SCHEMA = "citizen_connect";

const known = new Set(["--local", "--status", "--pending", "--if-available"]);
const args = process.argv.slice(2);
for (const arg of args) {
  if (!known.has(arg)) {
    console.error(`unknown option: ${arg}`);
    process.exit(2);
  }
}
const has = (name) => args.includes(name);

/** True if something accepts connections where the local database listens. */
function localDatabaseIsUp() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: 54422 });
    const done = (up) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(1500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** The address with ?schema=citizen_connect, unless it names a schema already. */
function withSchema(address) {
  try {
    const url = new URL(address);
    if (!url.searchParams.has("schema")) url.searchParams.set("schema", SCHEMA);
    return url.toString();
  } catch {
    console.error("The database address is not a valid postgresql:// URL.");
    process.exit(2);
  }
}

let direct = has("--local") ? LOCAL_URL : process.env.DIRECT_URL || process.env.DATABASE_URL || "";
let app = has("--local") ? LOCAL_URL : process.env.DATABASE_URL || direct;
if (has("--if-available")) {
  if (direct) {
    console.log("Database migrations: applying to the configured database");
  } else if (await localDatabaseIsUp()) {
    console.log("Database migrations: applying to the local database");
    direct = app = LOCAL_URL;
  } else {
    console.log("Database migrations: skipped (no database is configured and the local one is not running)");
    process.exit(0);
  }
}
if (!direct) {
  console.error("Set DIRECT_URL (or DATABASE_URL), or pass --local for the local Supabase database");
  process.exit(2);
}

const prisma = path.join(ROOT, "node_modules", ".bin", "prisma");
function runPrisma(prismaArgs, capture) {
  const result = spawnSync(prisma, prismaArgs, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: {
      ...process.env,
      DATABASE_URL: withSchema(app),
      DIRECT_URL: withSchema(direct),
      // No version-check call to Prisma's servers, and no "update available" notice.
      CHECKPOINT_DISABLE: "1",
      PRISMA_HIDE_UPDATE_MESSAGE: "1",
    },
  });
  if (result.error) {
    console.error(
      result.error.code === "ENOENT" ? "Prisma is not installed in this project. Run: npm install" : String(result.error),
    );
    process.exit(1);
  }
  return result;
}

if (has("--status")) {
  process.exit(runPrisma(["migrate", "status"], false).status ?? 1);
}

if (has("--pending")) {
  // `prisma migrate status` exits 1 both when migrations are waiting and when it
  // cannot reach the database; its text tells the two apart.
  const result = runPrisma(["migrate", "status"], true);
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (/Database schema is up to date/i.test(text)) process.exit(0);
  if (/not yet been applied/i.test(text)) {
    const names = text
      .slice(text.search(/not yet been applied/i))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^\d{14}_[A-Za-z0-9_]+$/.test(line));
    for (const name of names) console.log(name);
    process.exit(0);
  }
  process.stderr.write(text.trim() + "\n");
  process.exit(1);
}

process.exit(runPrisma(["migrate", "deploy"], false).status ?? 1);
