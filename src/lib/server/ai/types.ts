import type { ReaderOutput, ReasonerOutput } from "@/lib/types";

export interface PageImage {
  index: number;
  mediaType: "image/jpeg" | "image/png" | "image/webp";
  base64: string;
}

/** Called with the partial output (parsed from incomplete JSON) as it streams in. */
export type OnProgress = (partial: unknown) => void;

// ---------------------------------------------------------------- usage

export type UsageStage = "reader" | "reasoner" | "briefer";

/**
 * What one billed call used. Counts only, never money: the cost report
 * multiplies these by prices given to it (docs/database-schema.md §6).
 * A unit the provider does not bill by is left out.
 */
export interface UsageEntry {
  stage: UsageStage;
  /** What a price is quoted for: "anthropic:claude-opus-5", "sarvam:document-parse", "sarvam:sarvam-105b". */
  model: string;
  /** "batch" only when the provider billed it through a batch API. */
  tier?: "standard" | "batch";
  /** Billed calls this entry stands for (default 1). */
  calls?: number;
  pages?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_write_input_tokens?: number;
}

/**
 * Engines report what each call used to the meter they are given, as soon as
 * the provider says so, so a reading that fails later still has its earlier
 * calls counted (a failed call is billed too).
 */
export interface UsageMeter {
  add(entry: UsageEntry): void;
}

// ---------------------------------------------------------------- errors

/**
 * Why an engine failed, for the record of the reading (ai_readings.error_code)
 * and the failure-rate report. The message is what staff see.
 */
export type AIErrorCode =
  | "auth" // credentials rejected
  | "credit" // the account is out of credit
  | "rate_limit"
  | "timeout" // the engine did not finish in time
  | "too_large" // the request was refused for its size
  | "cut_off" // the output hit the token limit
  | "refusal" // the model declined
  | "format" // the reply did not match the expected shape
  | "upstream" // any other error reported by the provider
  | "other";

export class AIError extends Error {
  constructor(
    message: string,
    readonly code: AIErrorCode = "other",
  ) {
    super(message);
    this.name = "AIError";
  }
}

// ---------------------------------------------------------------- engines

/** PRD §7.1 — Reader: page images → text + raw fields. */
export interface Reader {
  readonly id: string;
  read(pages: PageImage[], onProgress?: OnProgress, meter?: UsageMeter): Promise<ReaderOutput>;
}

/** Facts the Minister's briefing is written from (no citizen names or numbers). */
export interface BriefingInput {
  stats: unknown;
  attention: { token: string; department: string; subject: string | null; days_open: number; overdue: boolean; priority: string }[];
}

export interface Briefing {
  en: string;
  mr: string;
}

/** PRD §4.1 #9 — short briefing for the Minister before a Darbar, in English and Marathi. */
export interface Briefer {
  readonly id: string;
  brief(input: BriefingInput, meter?: UsageMeter): Promise<Briefing>;
}

/** PRD §7.1 — Reasoner: text + fields → summary, category, department, priority. */
export interface Reasoner {
  readonly id: string;
  reason(input: ReaderOutput, onProgress?: OnProgress, meter?: UsageMeter): Promise<ReasonerOutput>;
}
