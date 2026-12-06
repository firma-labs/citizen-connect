import { gunzipSync } from "node:zlib";
import { z } from "zod";
import { ReaderOutput, ReasonerOutput } from "@/lib/types";
import { BRIEFER_SYSTEM, READER_SYSTEM, REASONER_SYSTEM } from "./prompts";
import { AIError, type Briefer, type Briefing, type BriefingInput, type OnProgress, type PageImage, type Reader, type Reasoner, type UsageMeter, type UsageStage } from "./types";
import { zipStored } from "./zip";

// Sarvam, "Option A": Document AI Parse (model Sarvam Vision) reads the page
// photos into text, and a Sarvam chat model (text only) does everything else.
// Plain HTTP, checked against docs.sarvam.ai on 6 Dec 2026:
//
//   POST /doc-ai/v1/job/parse          multipart: file, output_format, language -> { job_id }
//   GET  /doc-ai/v1/job/{id}/status    -> { status, usage: { pages_* } }
//   GET  /doc-ai/v1/job/{id}/results   -> { documents: [{ pages: [{ page_num, blocks: [{ text, reading_order }] }] }] }
//   POST /v1/chat/completions          OpenAI-shaped; response_format json_schema (/v2 for models that are not Sarvam's own)
//
// Every call carries the key in the `api-subscription-key` header.

export interface SarvamConfig {
  /** Chat model, e.g. "sarvam-105b". */
  model: string;
  /** Defaults to SARVAM_API_KEY. */
  apiKey?: string;
  /** Defaults to SARVAM_BASE_URL, then https://api.sarvam.ai. */
  baseUrl?: string;
  /** Time allowed for Document AI Parse in one reading, all jobs together. Default 75 s. */
  parseTimeoutMs?: number;
  /** Wait between two status checks of a Parse job. Default 3 s (the docs say "every few seconds"). */
  pollIntervalMs?: number;
  /** Pages sent in one Parse job, 1 to 20 (the documented limit). Default 20. With 1, each page is its own job and no ZIP is made. */
  pagesPerJob?: number;
  /** Language given to Parse as BCP-47, e.g. "mr-IN". Left out by default, which Sarvam reads as "indic". */
  parseLanguage?: string;
  /**
   * Chat Completion endpoint. Default: "v1" for Sarvam's own models (sarvam-105b…), the endpoint their
   * reference documents `reasoning_effort: null` and structured output on; "v2" for every other model,
   * which only /v2 serves. /v2 serves sarvam-105b too.
   */
  chatApi?: "v1" | "v2";
  /**
   * Sent as `reasoning_effort`. Default null, which turns thinking off on sarvam-105b; reasoning tokens
   * count toward max_tokens. Other models differ ("none" on some, never off on others): set it with the model.
   */
  reasoningEffort?: "none" | "low" | "medium" | "high" | "max" | null;
  /** `max_tokens` of every chat call. Default 4096, the cap of Sarvam's smallest plan. */
  maxTokens?: number;
  /** Time allowed for one chat call. Default 45 s. */
  chatTimeoutMs?: number;
}

export interface SarvamDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const PARSE_MODEL = "sarvam:document-parse";
const MAX_PAGES_PER_JOB = 20; // Parse: "20 pages per request (PDF or ZIP)"
const PARSE_JOBS_AT_ONCE = 4;
const TERMINAL = new Set(["completed", "partially_completed", "failed", "rejected"]);
/** What Parse accepts of the three types the app can send. WebP is in none of Sarvam's lists. */
const PARSE_FILE: Partial<Record<PageImage["mediaType"], { ext: string; type: string }>> = {
  "image/jpeg": { ext: "jpg", type: "image/jpeg" },
  "image/png": { ext: "png", type: "image/png" },
};

// ---------------------------------------------------------------- what Sarvam sends back

const count = z.number().nullish();
const JobCreated = z.object({ job_id: z.string().min(1) });
const JobStatus = z.object({
  status: z.string(),
  usage: z.object({ pages_total: count, pages_processed: count, pages_failed: count }).nullish(),
  documents: z.array(z.object({ error: z.unknown().optional() })).nullish(),
});
const ParseResults = z.object({
  documents: z.array(
    z.object({
      filename: z.string().nullish(),
      partial: z.boolean().nullish(),
      error: z.unknown().optional(),
      pages: z
        .array(
          z.object({
            page_num: count,
            status: z.string().nullish(),
            blocks: z.array(z.object({ text: z.string().nullish(), reading_order: count })).nullish(),
          }),
        )
        .nullish(),
    }),
  ),
});
type ParseResults = z.infer<typeof ParseResults>;

const ChatUsage = z.object({ prompt_tokens: z.number(), completion_tokens: z.number() });
const ChatReply = z.object({
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }),
      }),
    )
    .min(1),
});

// ---------------------------------------------------------------- HTTP

function timedOut(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

/** Sarvam's own short code for an error ("insufficient_quota_error", "DOCUMENT_UNREADABLE"), if the body has one. Never its message, which can quote the request. */
function errorCode(body: unknown): string | null {
  const b = body as { code?: unknown; error?: { code?: unknown } | null } | null;
  const code = b?.error?.code ?? b?.code;
  return typeof code === "string" && /^[\w.-]{1,60}$/.test(code) ? code : null;
}

function httpError(step: string, status: number, body: unknown): AIError {
  const code = errorCode(body);
  if (status === 401 || status === 403) return new AIError(`${step}: Sarvam rejected the API key or its access`, "auth");
  if (status === 402) return new AIError(`${step}: the Sarvam account is out of credit`, "credit");
  if (status === 429) {
    // The one 429 that waiting does not clear: a spending budget, not a rate.
    if (code === "seat_budget_exhausted_error") return new AIError(`${step}: the Sarvam spending budget is used up`, "credit");
    return new AIError(`${step}: Sarvam rate limited — retry shortly`, "rate_limit");
  }
  if (status === 413) return new AIError(`${step}: the request is too large for Sarvam`, "too_large");
  return new AIError(`${step}: Sarvam error ${status}${code ? ` (${code})` : ""}`, "upstream");
}

class SarvamClient {
  constructor(
    readonly cfg: SarvamConfig,
    private deps: SarvamDeps,
  ) {}

  now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  sleep(ms: number): Promise<void> {
    return this.deps.sleep ? this.deps.sleep(ms) : new Promise((r) => setTimeout(r, ms));
  }

  /** Read at call time, so a key set after start-up is seen. */
  private key(step: string): string {
    const key = this.cfg.apiKey ?? process.env.SARVAM_API_KEY;
    if (!key) throw new AIError(`${step}: the Sarvam API key is not set (SARVAM_API_KEY)`, "auth");
    return key;
  }

  requireKey(step: string): void {
    this.key(step);
  }

  /** One request. Returns the parsed JSON body (null if it is not JSON); an HTTP error becomes an AIError. */
  async send(step: string, path: string, init: { method: "GET" | "POST"; headers?: Record<string, string>; body?: BodyInit }, timeoutMs: number): Promise<unknown> {
    const key = this.key(step);
    const base = (this.cfg.baseUrl ?? (process.env.SARVAM_BASE_URL || "https://api.sarvam.ai")).replace(/\/+$/, "");
    const doFetch = this.deps.fetch ?? fetch;
    let status: number;
    let bytes: Buffer;
    try {
      const res = await doFetch(base + path, {
        ...init,
        headers: { ...init.headers, "api-subscription-key": key },
        signal: AbortSignal.timeout(Math.max(1000, Math.round(timeoutMs))),
      });
      status = res.status;
      bytes = Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (timedOut(e)) throw new AIError(`${step}: Sarvam did not answer in time`, "timeout");
      throw new AIError(`${step}: could not reach Sarvam`, "upstream");
    }
    let body: unknown = null;
    try {
      // /results is gzip-compressed even when not asked for; undo it if fetch has not.
      const text = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
      body = JSON.parse(text.toString("utf8"));
    } catch {
      // not JSON: the callers treat null as an unexpected reply
    }
    if (status < 200 || status >= 300) throw httpError(step, status, body);
    return body;
  }
}

function unexpected(step: string): AIError {
  return new AIError(`${step}: unexpected reply from Sarvam`, "upstream");
}

function rethrow(e: unknown, step: string): never {
  if (e instanceof AIError) throw e;
  throw new AIError(`${step}: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
}

/** Run `run` over the items, at most `limit` at a time. After a failure no new item is started; those under way finish (and report their usage) first. */
async function inParallel<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  const failures: unknown[] = [];
  let next = 0;
  const worker = async () => {
    while (failures.length === 0 && next < items.length) {
      const i = next++;
      try {
        results[i] = await run(items[i]);
      } catch (e) {
        failures.push(e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failures.length > 0) throw failures[0];
  return results;
}

// ---------------------------------------------------------------- Document AI Parse

interface PageFile {
  name: string;
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/** The text of one parsed page: its blocks in reading order, one per line. Tables arrive as an HTML <table>. */
function pageText(page: NonNullable<ParseResults["documents"][number]["pages"]>[number]): string {
  return [...(page.blocks ?? [])]
    .sort((a, b) => (a.reading_order ?? 0) - (b.reading_order ?? 0))
    .map((b) => (b.text ?? "").trim())
    .filter(Boolean)
    .join("\n");
}

/**
 * The text of every page of one job, in the order the pages were sent, or null
 * if the result does not hold exactly those pages. A ZIP comes back as one
 * document whose pages follow the file names; should it come back as one
 * document per image instead, the file names say which is which.
 */
function textsInOrder(results: ParseResults, files: PageFile[]): string[] | null {
  let docs = results.documents;
  if (docs.some((d) => d.partial || d.error != null)) return null;
  if (files.length > 1 && docs.length === files.length) {
    const byName = new Map(docs.map((d) => [(d.filename ?? "").split("/").pop() ?? "", d]));
    if (files.every((f) => byName.has(f.name))) docs = files.map((f) => byName.get(f.name)!);
  }
  const pages = docs.flatMap((d) => [...(d.pages ?? [])].sort((a, b) => (a.page_num ?? 0) - (b.page_num ?? 0)));
  if (pages.length !== files.length || pages.some((p) => p.status === "failed")) return null;
  return pages.map(pageText);
}

/** One Parse job: submit the pages, wait for it to finish, fetch the text of each page. */
async function parseJob(client: SarvamClient, files: PageFile[], deadline: number, meter?: UsageMeter): Promise<string[]> {
  const step = "Reader";
  const left = () => deadline - client.now();
  const poll = client.cfg.pollIntervalMs ?? 3000;

  const form = new FormData();
  if (files.length === 1) form.append("file", new Blob([files[0].bytes], { type: files[0].type }), files[0].name);
  else form.append("file", new Blob([zipStored(files.map((f) => ({ name: f.name, data: f.bytes })))], { type: "application/zip" }), "pages.zip");
  // "md" is the one value every doc page accepts; the text is fetched as JSON from /results whatever is asked for here.
  form.append("output_format", "md");
  if (client.cfg.parseLanguage) form.append("language", client.cfg.parseLanguage);

  const created = JobCreated.safeParse(await client.send(step, "/doc-ai/v1/job/parse", { method: "POST", body: form }, left()));
  if (!created.success) throw unexpected(step);
  const job = `/doc-ai/v1/job/${encodeURIComponent(created.data.job_id)}`;

  // From here the job is accepted and will be billed, whatever happens to this reading.
  let billed: number | null = null;
  try {
    let status: z.infer<typeof JobStatus>;
    for (;;) {
      if (left() < poll) throw new AIError(`${step}: Sarvam did not finish reading the pages in time`, "timeout");
      await client.sleep(poll);
      const parsed = JobStatus.safeParse(await client.send(step, `${job}/status`, { method: "GET" }, left()));
      if (!parsed.success) throw unexpected(step);
      status = parsed.data;
      if (TERMINAL.has(status.status)) break;
    }
    billed = status.usage?.pages_processed ?? status.usage?.pages_total ?? null;

    const failed = status.usage?.pages_failed ?? 0;
    if (status.status === "failed" || status.status === "rejected") {
      const code = (status.documents ?? []).map((d) => errorCode({ error: d.error })).find(Boolean);
      throw new AIError(`${step}: Sarvam could not read the pages${code ? ` (${code})` : ""}`, "upstream");
    }
    if (status.status !== "completed" || failed > 0) {
      throw new AIError(`${step}: Sarvam could not read ${failed > 0 ? failed : "some"} of ${files.length} pages`, "upstream");
    }

    const results = ParseResults.safeParse(await client.send(step, `${job}/results`, { method: "GET" }, left()));
    if (!results.success) throw unexpected(step);
    const texts = textsInOrder(results.data, files);
    if (!texts) throw new AIError(`${step}: Sarvam did not return the text of every page`, "upstream");
    return texts;
  } finally {
    meter?.add({ stage: "reader", model: PARSE_MODEL, pages: billed ?? files.length, calls: 1 });
  }
}

/** Page photos → the text of each page, in page order. */
async function parsePages(client: SarvamClient, pages: PageImage[], meter?: UsageMeter): Promise<string[]> {
  const files = pages.map((p, i): PageFile => {
    const kind = PARSE_FILE[p.mediaType];
    if (!kind) throw new AIError(`Reader: page ${i + 1} is in a format Sarvam does not read (${p.mediaType}) — it takes JPEG and PNG`, "format");
    // Zero-padded, because Sarvam orders the pages of a ZIP by file name.
    return { name: `page-${String(i + 1).padStart(3, "0")}.${kind.ext}`, type: kind.type, bytes: new Uint8Array(Buffer.from(p.base64, "base64")) };
  });
  const perJob = Math.min(MAX_PAGES_PER_JOB, Math.max(1, Math.floor(client.cfg.pagesPerJob ?? MAX_PAGES_PER_JOB)));
  const jobs: PageFile[][] = [];
  for (let i = 0; i < files.length; i += perJob) jobs.push(files.slice(i, i + perJob));

  const deadline = client.now() + (client.cfg.parseTimeoutMs ?? 75_000);
  const texts = await inParallel(jobs, PARSE_JOBS_AT_ONCE, (job) => parseJob(client, job, deadline, meter));
  return texts.flat();
}

// ---------------------------------------------------------------- chat with structured output

/**
 * zod's JSON Schema, cut down to what Sarvam's structured-output example
 * shows: type, properties, required, items, enum, description and
 * additionalProperties:false. zod adds a "$schema" line and the safe-integer
 * range on every integer; both go.
 */
function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const clean = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(clean);
    if (!node || typeof node !== "object") return node;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === "$schema") continue;
      if ((k === "minimum" || k === "maximum") && typeof v === "number" && Math.abs(v) === Number.MAX_SAFE_INTEGER) continue;
      out[k] = clean(v);
    }
    return out;
  };
  return clean(z.toJSONSchema(schema)) as Record<string, unknown>;
}

/** The reply as JSON. A model that wraps its JSON in a ``` fence is forgiven. */
function parseJson(content: string): { ok: true; value: unknown } | { ok: false } {
  const text = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

interface ChatRequest<S extends z.ZodType> {
  /** Prefix of the messages staff see: "Reader", "Reasoner", "Briefing". */
  step: string;
  stage: UsageStage;
  system: string;
  user: string;
  /** Name of the response format: letters, digits, _ and - only. */
  name: string;
  schema: S;
  /** A rule the schema cannot state. Returns what is wrong, or null. */
  check?: (value: z.output<S>) => string | null;
}

/**
 * One chat call whose reply must be JSON matching `schema`. A reply that does
 * not is sent back once with what was wrong; a second miss is a "format"
 * failure. Every call that reports usage is metered, failed ones too.
 */
async function chatJson<S extends z.ZodType>(client: SarvamClient, req: ChatRequest<S>, meter?: UsageMeter): Promise<z.output<S>> {
  const { cfg } = client;
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: req.system },
    { role: "user", content: req.user },
  ];
  const fixed = {
    model: cfg.model,
    max_tokens: cfg.maxTokens ?? 4096,
    reasoning_effort: cfg.reasoningEffort ?? null,
    response_format: { type: "json_schema", json_schema: { name: req.name, strict: true, schema: jsonSchema(req.schema) } },
  };

  for (let attempt = 0; ; attempt++) {
    const raw = await client.send(
      req.step,
      `/${cfg.chatApi ?? (cfg.model.startsWith("sarvam-") ? "v1" : "v2")}/chat/completions`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...fixed, messages }) },
      cfg.chatTimeoutMs ?? 45_000,
    );
    const usage = ChatUsage.safeParse((raw as { usage?: unknown } | null)?.usage);
    if (usage.success) {
      meter?.add({ stage: req.stage, model: `sarvam:${cfg.model}`, input_tokens: usage.data.prompt_tokens, output_tokens: usage.data.completion_tokens });
    }
    const reply = ChatReply.safeParse(raw);
    if (!reply.success) throw unexpected(req.step);
    const { finish_reason, message } = reply.data.choices[0];
    if (finish_reason === "length") throw new AIError(`${req.step}: output was cut off (max_tokens)`, "cut_off");
    if (finish_reason === "content_filter" || message.refusal) throw new AIError(`${req.step}: model declined to answer (refusal)`, "refusal");

    const content = message.content ?? "";
    let problem: string;
    const json = parseJson(content);
    if (!json.ok) problem = "it is not valid JSON";
    else {
      const parsed = req.schema.safeParse(json.value);
      if (parsed.success) {
        const broken = req.check?.(parsed.data) ?? null;
        if (!broken) return parsed.data;
        problem = broken;
      } else problem = z.prettifyError(parsed.error).slice(0, 1500);
    }
    if (attempt >= 1) throw new AIError(`${req.step}: response did not match the expected format`, "format");
    messages.push(
      { role: "assistant", content: content || "(empty reply)" },
      { role: "user", content: `That reply does not match the required format:\n${problem}\nReply again with only the corrected JSON object.` },
    );
  }
}

// ---------------------------------------------------------------- engines

/** What the chat model returns for a reading: ReaderOutput without the transcriptions, which come from Parse. */
const ReaderChatOutput = ReaderOutput.extend({
  pages: z.array(ReaderOutput.shape.pages.element.omit({ transcription: true })),
});

const READER_FROM_PARSER = `How this run differs from the description above: you do not receive photographs. A document parser (OCR) has already read every page, and you receive its text for each page, in page order.
- The transcription is kept exactly as the parser produced it, so do not return one. For each page return only its number and its type.
- Work only from the parser's text. Do not correct, complete or normalise it: copy names, numbers and addresses into the fields as they appear.
- The parser makes the mistakes the guardrails describe (look-alike letters, lost matras, wrong digits). Where a reading looks doubtful or broken, lower that field's confidence and list it in "unclear", as the guardrails say.
- A table arrives as HTML. A page may have little or no text (a photograph, for example); classify it from what there is.`;

export class SarvamReader implements Reader {
  readonly id: string;
  private client: SarvamClient;
  constructor(cfg: SarvamConfig, deps: SarvamDeps = {}) {
    this.id = `sarvam:document-parse+${cfg.model}`;
    this.client = new SarvamClient(cfg, deps);
  }

  async read(pages: PageImage[], onProgress?: OnProgress, meter?: UsageMeter): Promise<ReaderOutput> {
    try {
      this.client.requireKey("Reader");
      if (pages.length === 0) throw new AIError("Reader: there are no pages to read");

      const texts = await parsePages(this.client, pages, meter);
      const transcribed = texts.map((text, i) => ({ page_number: i + 1, transcription: text }));
      onProgress?.({ pages: transcribed });

      const n = texts.length;
      const rest = await chatJson(
        this.client,
        {
          step: "Reader",
          stage: "reader",
          system: `${READER_SYSTEM}\n\n${READER_FROM_PARSER}`,
          user: [
            `This application has ${n} page${n === 1 ? "" : "s"}. The parser's text of each page:`,
            JSON.stringify({ pages: texts.map((text, i) => ({ page_number: i + 1, text })) }),
            `Read this application. Return its language, the type of every page (page_number 1 to ${n}, each once), the fields, per-field confidence and every unclear word.`,
          ].join("\n\n"),
          name: "reader_output",
          schema: ReaderChatOutput,
          check: (out) => {
            const numbers = out.pages.map((p) => p.page_number).sort((a, b) => a - b);
            const complete = numbers.length === n && numbers.every((v, i) => v === i + 1);
            return complete ? null : `"pages" must hold exactly ${n} entr${n === 1 ? "y" : "ies"}: page_number 1 to ${n}, each once.`;
          },
        },
        meter,
      );

      const types = new Map(rest.pages.map((p) => [p.page_number, p.page_type]));
      const output = ReaderOutput.safeParse({ ...rest, pages: transcribed.map((p) => ({ ...p, page_type: types.get(p.page_number) })) });
      if (!output.success) throw new AIError("Reader: response did not match the expected format", "format");
      return output.data;
    } catch (e) {
      rethrow(e, "Reader");
    }
  }
}

export class SarvamReasoner implements Reasoner {
  readonly id: string;
  private client: SarvamClient;
  constructor(cfg: SarvamConfig, deps: SarvamDeps = {}) {
    this.id = `sarvam:${cfg.model}`;
    this.client = new SarvamClient(cfg, deps);
  }

  /** `onProgress` is not called: the chat call is not streamed. */
  async reason(input: ReaderOutput, _onProgress?: OnProgress, meter?: UsageMeter): Promise<ReasonerOutput> {
    const payload = {
      language: input.language,
      fields: input.fields,
      unclear: input.unclear,
      pages: input.pages.map((p) => ({ page: p.page_number, type: p.page_type, text: p.transcription })),
    };
    try {
      this.client.requireKey("Reasoner");
      return await chatJson(
        this.client,
        { step: "Reasoner", stage: "reasoner", system: REASONER_SYSTEM, user: JSON.stringify(payload), name: "reasoner_output", schema: ReasonerOutput },
        meter,
      );
    } catch (e) {
      rethrow(e, "Reasoner");
    }
  }
}

const BriefingOutput = z.object({
  en: z.string().describe("English briefing, bullet points starting with •"),
  mr: z.string().describe("Marathi briefing in Devanagari, bullet points starting with •"),
});

export class SarvamBriefer implements Briefer {
  readonly id: string;
  private client: SarvamClient;
  constructor(cfg: SarvamConfig, deps: SarvamDeps = {}) {
    this.id = `sarvam:${cfg.model}`;
    this.client = new SarvamClient(cfg, deps);
  }

  async brief(input: BriefingInput, meter?: UsageMeter): Promise<Briefing> {
    try {
      this.client.requireKey("Briefing");
      return await chatJson(
        this.client,
        { step: "Briefing", stage: "briefer", system: BRIEFER_SYSTEM, user: JSON.stringify(input), name: "briefing_output", schema: BriefingOutput },
        meter,
      );
    } catch (e) {
      rethrow(e, "Briefing");
    }
  }
}
