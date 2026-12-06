import "server-only";
import { ClaudeBriefer, ClaudeReader, ClaudeReasoner, type ClaudeProvider } from "./claude";
import { MockBriefer, MockReader, MockReasoner } from "./mock";
import { SarvamBriefer, SarvamReader, SarvamReasoner, type SarvamConfig } from "./sarvam";
import type { Briefer, Reader, Reasoner } from "./types";

export type { Briefer, Briefing, BriefingInput, PageImage, Reader, Reasoner, UsageMeter } from "./types";
export { AIError } from "./types";
export { createUsageMeter } from "./usage";

// Engines are chosen by configuration, not code (PRD §7.1):
//   AI_READER   = mock | anthropic:<model> | bedrock:<model-or-inference-profile> | sarvam:<chat-model>
//   AI_REASONER = same format (defaults to AI_READER)
//   AI_EFFORT   = low | medium | high | xhigh | max (default medium)
// Examples for the pilot comparison (PRD §7.3):
//   anthropic:claude-opus-5        bedrock:in.anthropic.claude-opus-5   (production candidate)
//   anthropic:claude-sonnet-5      bedrock:in.anthropic.claude-sonnet-5
//   anthropic:claude-opus-5-5      (upper bound, global routing — mock letters only)
//
// Sarvam ("Option A"): sarvam:sarvam-105b. As a Reader it is two steps: Document
// AI Parse turns the page photos into text, then the chat model named in the
// spec fills in the fields. Needs SARVAM_API_KEY. Optional, for what Sarvam's
// documentation leaves open until it is tried with a key:
//   SARVAM_MAX_TOKENS       max_tokens of each chat call (default 4096, the smallest plan's cap)
//   SARVAM_PARSE_LANGUAGE   language given to Parse, e.g. mr-IN (default: not sent)
//   SARVAM_CHAT_API         v1 | v2 (default: v1 for Sarvam's own models)
//
// A second engine, read beside the first for the blind comparison (off unless set):
//   AI_COMPARE_READER   = same format        AI_COMPARE_REASONER = same format (defaults to AI_COMPARE_READER)
// "mock:b" is a second mock engine whose reading differs a little from "mock",
// so the comparison screens can be tried without any AI key.

// Pilot default (PRD §9.1 — mock letters only): the Claude API directly, using
// ANTHROPIC_API_KEY, with Claude Opus 5 (override with ANTHROPIC_MODEL). Without
// a key, the mock engine. Bedrock (India cross-Region profile, PRD §7.2) is the
// production path and is used only when set explicitly, e.g.
//   AI_READER=bedrock:in.anthropic.claude-opus-5  AWS_REGION=ap-south-1
const DEFAULT_SPEC = process.env.ANTHROPIC_API_KEY
  ? `anthropic:${process.env.ANTHROPIC_MODEL || "claude-opus-5"}`
  : "mock";

type Effort = "low" | "medium" | "high" | "xhigh" | "max";
const effort = (process.env.AI_EFFORT as Effort) || "medium";

type Spec = { provider: "mock"; variant: string } | { provider: ClaudeProvider; model: string } | { provider: "sarvam"; model: string };

function parseSpec(spec: string): Spec {
  if (spec === "mock") return { provider: "mock", variant: "" };
  const [provider, ...rest] = spec.split(":");
  const model = rest.join(":");
  if (provider === "mock" && model) return { provider, variant: model };
  if ((provider === "anthropic" || provider === "bedrock" || provider === "sarvam") && model) return { provider, model };
  throw new Error(`Invalid AI engine spec "${spec}" — expected mock | anthropic:<model> | bedrock:<model> | sarvam:<model>`);
}

function sarvam(model: string): SarvamConfig {
  const maxTokens = Number(process.env.SARVAM_MAX_TOKENS);
  const chatApi = process.env.SARVAM_CHAT_API;
  return {
    model,
    ...(Number.isInteger(maxTokens) && maxTokens > 0 ? { maxTokens } : {}),
    ...(process.env.SARVAM_PARSE_LANGUAGE ? { parseLanguage: process.env.SARVAM_PARSE_LANGUAGE } : {}),
    ...(chatApi === "v1" || chatApi === "v2" ? { chatApi } : {}),
  };
}

function reader(spec: string): Reader {
  const s = parseSpec(spec);
  if (s.provider === "mock") return new MockReader(s.variant);
  if (s.provider === "sarvam") return new SarvamReader(sarvam(s.model));
  return new ClaudeReader({ ...s, effort });
}

function reasoner(spec: string): Reasoner {
  const s = parseSpec(spec);
  if (s.provider === "mock") return new MockReasoner(s.variant);
  if (s.provider === "sarvam") return new SarvamReasoner(sarvam(s.model));
  return new ClaudeReasoner({ ...s, effort });
}

function briefer(spec: string): Briefer {
  const s = parseSpec(spec);
  if (s.provider === "mock") return new MockBriefer(s.variant);
  if (s.provider === "sarvam") return new SarvamBriefer(sarvam(s.model));
  return new ClaudeBriefer({ ...s, effort });
}

export const getReader = (): Reader => reader(process.env.AI_READER || DEFAULT_SPEC);
export const getReasoner = (): Reasoner => reasoner(process.env.AI_REASONER || process.env.AI_READER || DEFAULT_SPEC);
/** Minister's briefing: same engine as the Reasoner. */
export const getBriefer = (): Briefer => briefer(process.env.AI_REASONER || process.env.AI_READER || DEFAULT_SPEC);

// The second engine of the blind comparison; null when none is configured.
const compareReaderSpec = () => process.env.AI_COMPARE_READER || "";
const compareReasonerSpec = () => process.env.AI_COMPARE_REASONER || process.env.AI_COMPARE_READER || "";
export const getCompareReader = (): Reader | null => (compareReaderSpec() ? reader(compareReaderSpec()) : null);
export const getCompareReasoner = (): Reasoner | null => (compareReasonerSpec() ? reasoner(compareReasonerSpec()) : null);
export const getCompareBriefer = (): Briefer | null => (compareReasonerSpec() ? briefer(compareReasonerSpec()) : null);

/**
 * The name an engine is reported under (ai_readings.engine): what the two
 * steps share. Sarvam's two-step reader with its own chat model is one engine,
 * "sarvam:option-a"; any other mix is named by both steps.
 */
export function engineLabel(readerId: string, reasonerId: string): string {
  if (readerId === reasonerId) return readerId;
  if (readerId.startsWith("sarvam:document-parse+") && reasonerId.startsWith("sarvam:")) return "sarvam:option-a";
  return `${readerId} + ${reasonerId}`;
}
