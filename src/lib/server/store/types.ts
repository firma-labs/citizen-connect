import type { Application, ReaderOutput, ReasonerOutput } from "@/lib/types";
import type { UsageRow } from "../ai/usage";

export interface PageBlob {
  bytes: Uint8Array;
  contentType: string;
}

/**
 * Persistence boundary. Local JSON files on a developer machine; Vercel Blob on Vercel.
 * Production (PRD §9.2) swaps in RDS PostgreSQL + S3/KMS behind the same interface.
 */
export type AiReadResult = { ok: true; used: number } | { ok: false; reason: "user" | "total" };

export interface Store {
  readonly name: string;
  get(token: string): Promise<Application | null>;
  /** Insert if absent; returns the stored record either way (idempotent for sync retries). */
  createIfAbsent(app: Application): Promise<Application>;
  /** Read-modify-write. `fn` may return null to abort without writing. */
  update(token: string, fn: (app: Application) => Application | null): Promise<Application | null>;
  list(limit?: number): Promise<Application[]>;
  putPage(token: string, idx: number, page: PageBlob): Promise<void>;
  getPage(token: string, idx: number): Promise<PageBlob | null>;
  /**
   * Permanently delete an application and its pages, leaving a small "deleted"
   * marker so a phone that still holds the scan cannot upload it again.
   */
  remove(token: string, by: string): Promise<void>;
  /** True if the token was permanently deleted. */
  wasRemoved(token: string): Promise<boolean>;
  /**
   * Atomically take one AI reading for `user` on `day`, checking both the
   * per-user and the overall daily limit (0 = no overall limit).
   */
  takeAiRead(day: string, user: string, userLimit: number, totalLimit: number): Promise<AiReadResult>;
  /** AI readings used on a day: by one user, and by everyone. */
  aiReadsOn(day: string, user: string): Promise<{ user: number; total: number }>;
  /**
   * What only the database can record: every reading with its usage and
   * failures, a second engine's reading, reviews and marks. Absent on the JSON
   * stores, where the app works as before and records none of it.
   */
  readonly evaluation?: EvaluationStore;
}

// ---------------------------------------------------------------- readings, reviews, usage (PostgreSQL only)

/** One engine's attempt at reading a grievance, succeeded or failed, with what it used. */
export interface ReadingRecord {
  /** 1 = the reading staff verify; 2 = the reading shown beside it. */
  position: number;
  /** The engine being reported on ("anthropic:claude-opus-5", "sarvam:option-a", "mock"). */
  engine: string;
  run_label: string | null;
  status: "succeeded" | "failed";
  /** The scan that was read. A reading of pages rescanned meanwhile is kept but never shown. */
  pages_version: number;
  requested_by: string | null;
  started_at: string;
  finished_at: string;
  /** Automatic retries inside this reading. */
  retries: number;
  reader_id: string;
  reasoner_id: string;
  reader_ms: number | null;
  reasoner_ms: number | null;
  reader: ReaderOutput | null;
  reasoner: ReasonerOutput | null;
  error: { stage: string; code: string; message: string } | null;
  usage: UsageRow[];
}

/** A reading as the screen may see it: nothing that tells the engines apart. */
export interface BlindReading {
  position: number;
  status: "running" | "succeeded" | "failed";
  reader: ReaderOutput | null;
  reasoner: ReasonerOutput | null;
  read_at: string | null;
}

export type LetterType = "typed" | "handwritten";
export type Verdict = "wrong" | "also_acceptable";
export type MarkItem = "summary" | "recommendation";

export interface ReviewInput {
  reviewer: string;
  /** Reading 2's fields that differ from the confirmed values, each judged. */
  judgements: Record<string, Verdict>;
  /** "Acceptable / not acceptable" on each reading's summary and department recommendation. */
  marks: { position: number; item: MarkItem; acceptable: boolean }[];
  /** Refuse to verify unless every reading shown has both marks. */
  requireMarks: boolean;
}

/** Verification was refused because the review of the readings is not finished. Nothing was saved. */
export class ReviewIncompleteError extends Error {
  constructor(
    /** Fields of Reading 2 that differ from the confirmed values and have no verdict. */
    readonly fields: string[],
    /** Marks still missing, as "<position>:<item>". */
    readonly marks: string[],
  ) {
    super("The review of the AI readings is not complete");
    this.name = "ReviewIncompleteError";
  }
}

/** One engine's Minister's briefing, succeeded or failed, with what it used. */
export interface BriefingRecord {
  /** One press of "Generate briefing"; two engines share it. */
  request_id: string;
  position: number;
  engine: string;
  briefer_id: string;
  status: "succeeded" | "failed";
  run_label: string | null;
  requested_by: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  retries: number;
  en: string | null;
  mr: string | null;
  error: { code: string; message: string } | null;
  usage: UsageRow[];
}

export interface EvaluationStore {
  /**
   * Record the readings of one run of the engines and apply `fn` to the
   * grievance, in one transaction, so no other save can land between the two.
   * `fn` sees the document with the new readings in place (`extraction` is the
   * current reading at the lowest position) and may return null to leave the
   * grievance as it is; the readings are kept either way.
   */
  finishRead(token: string, readings: ReadingRecord[], fn: (app: Application) => Application | null): Promise<Application | null>;
  /** The readings of the current pages, one per position, for the screen. */
  blindReadings(token: string): Promise<BlindReading[]>;
  /**
   * Which engine reads this grievance at position 1 and at position 2 in a
   * run. Decided once and then only read. `pickFirst` gets the letter's group
   * and how often each engine has been position 1 in that group so far, and
   * returns the index (0 or 1) of the engine that goes first.
   */
  assignEngines(
    token: string,
    runLabel: string,
    engines: readonly [string, string],
    pickFirst: (group: string, firstCounts: readonly [number, number]) => 0 | 1,
  ): Promise<[string, string]>;
  letterType(token: string): Promise<LetterType | null>;
  setLetterType(token: string, type: LetterType | null): Promise<void>;
  /**
   * The verifying save together with its scores: `fn` verifies the document,
   * then the reading staff verified is scored field by field, the other
   * reading is scored from `review.judgements`, and the marks are stored. All
   * or nothing: throws ReviewIncompleteError (and saves nothing) when a
   * differing field has no verdict or a required mark is missing.
   */
  verifyWithReview(token: string, fn: (app: Application) => Application | null, review: ReviewInput): Promise<Application | null>;
  /** Store the briefings of one request; returns their ids in the order given. */
  recordBriefings(records: BriefingRecord[]): Promise<string[]>;
  /** False when there is no such briefing in this office. */
  markBriefing(id: string, acceptable: boolean, reviewer: string): Promise<boolean>;
}

/** A save kept losing the race with other saves (or with a lagging read). Safe to retry. */
export class StoreBusyError extends Error {}
