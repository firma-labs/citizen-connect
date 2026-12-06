import assert from "node:assert/strict";
import { test } from "node:test";
import { READER_SYSTEM, REASONER_SYSTEM } from "@/lib/server/ai/prompts";
import { SarvamBriefer, SarvamReader, SarvamReasoner, type SarvamConfig } from "@/lib/server/ai/sarvam";
import { AIError, type AIErrorCode, type PageImage } from "@/lib/server/ai/types";
import { createUsageMeter } from "@/lib/server/ai/usage";
import { ReaderOutput, ReasonerOutput } from "@/lib/types";

// Everything goes through a fake `fetch` that plays Sarvam's documented
// responses (docs.sarvam.ai, 6 Dec 2026). No network, and no real waiting:
// `sleep` only moves a fake clock.

const KEY = "sk_test_not_a_real_key";
const MODEL = "sarvam-105b";

const CHAT_PATH = /^\/v[12]\/chat\/completions$/;

type Reply = () => Response;
const json = (body: unknown, status = 200): Reply => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Call {
  method: string;
  path: string;
  headers: Headers;
  /** The multipart form of a Parse submission, or the parsed JSON of a chat call. */
  form?: FormData;
  json?: Record<string, unknown>;
}

/** File names in a ZIP, read from its central directory. */
function zipNames(zip: Buffer): string[] {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50, "not a ZIP: no end-of-central-directory record");
  const names: string[] = [];
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const nameLength = zip.readUInt16LE(at + 28);
    names.push(zip.subarray(at + 46, at + 46 + nameLength).toString("ascii"));
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return names;
}

/** The page file names of one Parse submission: the image itself, or the images inside the ZIP. */
async function submittedPages(form: FormData): Promise<string[]> {
  const file = form.get("file");
  assert.ok(file instanceof File, "Parse was sent no file");
  return file.type === "application/zip" ? zipNames(Buffer.from(await file.arrayBuffer())) : [file.name];
}

interface Script {
  /** Answer to POST /doc-ai/v1/job/parse. Default: 201 with a new job_id. */
  submit?: Reply;
  /** Answer to the n-th status check (1-based) of a job with `pages` pages. Default: completed. */
  status?: (n: number, pages: number) => Reply;
  /** Answer to GET …/results for a job that was sent these page files. Default: one document, each page's text is "text of <file name>". */
  results?: (names: string[]) => Reply;
  /** Answers to the chat calls, in order. */
  chat?: Reply[];
}

function fakeSarvam(script: Script = {}) {
  const calls: Call[] = [];
  const jobs = new Map<string, { names: string[]; polls: number }>();
  const chat = [...(script.chat ?? [])];
  const sleeps: number[] = [];
  let clock = 0;
  let submitted = 0;

  const fetchFake: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const call: Call = { method, path: url.pathname, headers: new Headers(init?.headers) };
    if (init?.body instanceof FormData) call.form = init.body;
    else if (typeof init?.body === "string") call.json = JSON.parse(init.body);
    calls.push(call);

    if (method === "POST" && url.pathname === "/doc-ai/v1/job/parse") {
      assert.ok(call.form, "Parse must be sent as multipart/form-data");
      if (script.submit) return script.submit();
      const id = `job-${++submitted}`; // numbered before the await: two jobs can be submitted at once
      jobs.set(id, { names: await submittedPages(call.form), polls: 0 });
      return json({ job_id: id, status: "pending", run_id: `run-${id}` }, 201)();
    }
    const jobPath = /^\/doc-ai\/v1\/job\/([^/]+)\/(status|results)$/.exec(url.pathname);
    if (method === "GET" && jobPath) {
      const job = jobs.get(jobPath[1]);
      assert.ok(job, `unknown job ${jobPath[1]}`);
      const n = job.names.length;
      if (jobPath[2] === "status") {
        job.polls += 1;
        if (script.status) return script.status(job.polls, n)();
        return json({ job_id: jobPath[1], status: "completed", pipeline: "digitise", usage: { pages_total: n, pages_processed: n, pages_succeeded: n, pages_failed: 0 } })();
      }
      if (script.results) return script.results(job.names)();
      return json({
        job_id: jobPath[1],
        type: "digitise",
        status: "completed",
        documents: [
          {
            filename: n === 1 ? job.names[0] : "pages.zip",
            page_count: n,
            status: "completed",
            pages: job.names.map((name, i) => ({ page_num: i + 1, status: "completed", blocks: [{ block_id: `p${i + 1}-b1`, text: `text of ${name}`, layout_tag: "paragraph", reading_order: 1 }] })),
          },
        ],
      })();
    }
    if (method === "POST" && CHAT_PATH.test(url.pathname)) {
      const next = chat.shift();
      assert.ok(next, "a chat call nobody scripted");
      return next();
    }
    return json({ error: { message: "no such route", code: "not_found_error" } }, 404)();
  };

  return {
    calls,
    sleeps,
    elapsed: () => clock,
    chatCalls: () => calls.filter((c) => CHAT_PATH.test(c.path)),
    deps: {
      fetch: fetchFake,
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
      now: () => clock,
    },
  };
}

const cfg: SarvamConfig = { model: MODEL, apiKey: KEY };

const jpeg = (n: number): PageImage[] =>
  Array.from({ length: n }, (_, index) => ({ index, mediaType: "image/jpeg", base64: Buffer.from([0xff, 0xd8, 0xff, index]).toString("base64") }));

function chatReply(content: unknown, o: { finish?: string; usage?: { prompt_tokens: number; completion_tokens: number } | null } = {}): Reply {
  return json({
    id: "20261206_0a1b2c3d",
    object: "chat.completion",
    created: 1796515200,
    model: MODEL,
    choices: [
      {
        index: 0,
        finish_reason: o.finish ?? "stop",
        message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content), refusal: null, reasoning_content: null, tool_calls: null },
      },
    ],
    usage: o.usage === null ? null : { total_tokens: 0, ...(o.usage ?? { prompt_tokens: 1200, completion_tokens: 300 }) },
  });
}

/** What the chat model returns for a reading of `n` pages: everything but the transcriptions. */
function readerRest(n: number) {
  return {
    language: "mr",
    pages: Array.from({ length: n }, (_, i) => ({ page_number: i + 1, page_type: i === 0 ? "letter" : "enclosure" })),
    fields: {
      applicant_name_original: "सुरेश बाबुराव पाटील",
      applicant_name_roman: "Suresh Baburao Patil",
      mobile: null,
      address: "मु. पो. मनोर, ता. पालघर",
      locality: "मनोर",
      taluka: "पालघर",
      district: "पालघर",
      letter_date: null,
      subject: "नुकसान भरपाई मिळणेबाबत",
      prior_follow_ups: [],
      attachments: [],
      signatories: ["सुरेश बा. पाटील"],
    },
    confidence: { applicant_name: "high", mobile: "low", address: "medium", locality: "high", taluka: "high", district: "high", letter_date: "low", subject: "high" },
    unclear: [{ page_number: 1, field: "mobile", text: "९८२२०?४५६७" }],
  };
}

const reasonerOut = {
  summary_en: "Suresh Patil of Manor asks for compensation for a cow killed by a leopard.",
  summary_local: "मनोर येथील सुरेश पाटील यांनी बिबट्याच्या हल्ल्यात मृत गाईची नुकसान भरपाई मागितली आहे.",
  category: "wildlife_damage",
  department: "FOR",
  secondary_departments: [],
  priority: "high",
  priority_reason: "Loss of livelihood.",
  confidence: { category: "high", department: "high" },
};

async function failsWith(promise: Promise<unknown>, code: AIErrorCode, message?: RegExp) {
  await assert.rejects(promise, (e: unknown) => {
    assert.ok(e instanceof AIError, `expected an AIError, got ${String(e)}`);
    assert.equal(e.code, code, e.message);
    if (message) assert.match(e.message, message);
    assert.ok(!e.message.includes(KEY), "the message must not hold the API key");
    return true;
  });
}

// ---------------------------------------------------------------- reader

test("reader: two pages end to end — text per page from Parse, in order, the rest from the chat model", async () => {
  const sarvam = fakeSarvam({
    status: (n, pages) =>
      n === 1
        ? json({ job_id: "job-1", status: "running", pipeline: "digitise", usage: { pages_total: pages, pages_processed: 0 } })
        : json({ job_id: "job-1", status: "completed", pipeline: "digitise", usage: { pages_total: pages, pages_processed: pages, pages_succeeded: pages, pages_failed: 0 } }),
    // Pages and blocks out of order, as a client must not rely on array order.
    results: () =>
      json({
        job_id: "job-1",
        type: "digitise",
        status: "completed",
        documents: [
          {
            filename: "pages.zip",
            page_count: 2,
            status: "completed",
            pages: [
              { page_num: 2, blocks: [{ text: "सोबत: अर्जाची प्रत", layout_tag: "paragraph", reading_order: 1 }] },
              {
                page_num: 1,
                blocks: [
                  { text: "महोदय, माझ्या गाईवर बिबट्याने हल्ला केला.", layout_tag: "paragraph", reading_order: 2 },
                  { text: "विषय : नुकसान भरपाई मिळणेबाबत", layout_tag: "section-title", reading_order: 1 },
                ],
              },
            ],
          },
        ],
      }),
    // The model slips a transcription in; it must not reach the output.
    chat: [chatReply({ ...readerRest(2), pages: readerRest(2).pages.map((p) => ({ ...p, transcription: "REWRITTEN BY THE MODEL" })) })],
  });
  const reader = new SarvamReader(cfg, sarvam.deps);
  const meter = createUsageMeter();
  const progress: unknown[] = [];

  const out = await reader.read(jpeg(2), (partial) => progress.push(partial), meter);

  const page1 = "विषय : नुकसान भरपाई मिळणेबाबत\nमहोदय, माझ्या गाईवर बिबट्याने हल्ला केला.";
  const page2 = "सोबत: अर्जाची प्रत";
  assert.equal(reader.id, "sarvam:document-parse+sarvam-105b");
  assert.deepEqual(out, {
    ...readerRest(2),
    pages: [
      { page_number: 1, page_type: "letter", transcription: page1 },
      { page_number: 2, page_type: "enclosure", transcription: page2 },
    ],
  });
  assert.deepEqual(ReaderOutput.parse(out), out);
  assert.deepEqual(progress, [{ pages: [{ page_number: 1, transcription: page1 }, { page_number: 2, transcription: page2 }] }]);
  assert.deepEqual(meter.rows(), [
    { stage: "reader", model: "sarvam:document-parse", tier: "standard", calls: 1, pages: 2 },
    { stage: "reader", model: "sarvam:sarvam-105b", tier: "standard", calls: 1, input_tokens: 1200, output_tokens: 300 },
  ]);

  // What was sent to Sarvam.
  assert.deepEqual(
    sarvam.calls.map((c) => `${c.method} ${c.path}`),
    ["POST /doc-ai/v1/job/parse", "GET /doc-ai/v1/job/job-1/status", "GET /doc-ai/v1/job/job-1/status", "GET /doc-ai/v1/job/job-1/results", "POST /v1/chat/completions"],
  );
  for (const c of sarvam.calls) assert.equal(c.headers.get("api-subscription-key"), KEY);
  assert.deepEqual(sarvam.sleeps, [3000, 3000]);

  const form = sarvam.calls[0].form!;
  assert.equal(form.get("output_format"), "md");
  assert.equal(form.get("language"), null);
  const file = form.get("file") as File;
  assert.equal(file.name, "pages.zip");
  assert.deepEqual(await submittedPages(form), ["page-001.jpg", "page-002.jpg"]);

  const body = sarvam.calls[4].json!;
  assert.equal(body.model, MODEL);
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.reasoning_effort, null);
  assert.equal("stream" in body, false);
  const format = body.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } };
  assert.equal(format.type, "json_schema");
  assert.equal(format.json_schema.strict, true);
  assert.match(format.json_schema.name, /^[\w-]+$/);
  const schema = format.json_schema.schema as { additionalProperties: boolean; required: string[]; properties: { pages: { items: { required: string[]; additionalProperties: boolean } } } };
  assert.equal("$schema" in schema, false);
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["language", "pages", "fields", "confidence", "unclear"]);
  assert.deepEqual(schema.properties.pages.items.required, ["page_number", "page_type"]); // no transcription asked of the model
  assert.equal(JSON.stringify(schema).includes(String(Number.MAX_SAFE_INTEGER)), false);
  const messages = body.messages as { role: string; content: string }[];
  assert.deepEqual(messages.map((m) => m.role), ["system", "user"]);
  assert.ok(messages[0].content.startsWith(READER_SYSTEM));
  assert.match(messages[0].content, /document parser/);
  assert.ok(messages[1].content.includes(JSON.stringify({ pages: [{ page_number: 1, text: page1 }, { page_number: 2, text: page2 }] })));
});

test("reader: a single page is uploaded as the image itself; options reach the requests", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply(readerRest(1))] });
  const reader = new SarvamReader({ ...cfg, baseUrl: "https://sarvam.example/", parseLanguage: "mr-IN", pollIntervalMs: 5000, maxTokens: 2000, reasoningEffort: "low" }, sarvam.deps);
  const png: PageImage[] = [{ index: 0, mediaType: "image/png", base64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64") }];

  const out = await reader.read(png);

  assert.equal(out.pages[0].transcription, "text of page-001.png");
  const form = sarvam.calls[0].form!;
  const file = form.get("file") as File;
  assert.equal(file.name, "page-001.png");
  assert.equal(file.type, "image/png");
  assert.deepEqual([...Buffer.from(await file.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(form.get("language"), "mr-IN");
  assert.deepEqual(sarvam.sleeps, [5000]);
  const body = sarvam.chatCalls()[0].json!;
  assert.equal(body.max_tokens, 2000);
  assert.equal(body.reasoning_effort, "low");
});

test("reader: more than 20 pages are split into jobs of at most 20, and the text stays in page order", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply(readerRest(23))] });
  const meter = createUsageMeter();

  const out = await new SarvamReader(cfg, sarvam.deps).read(jpeg(23), undefined, meter);

  const submissions = sarvam.calls.filter((c) => c.path === "/doc-ai/v1/job/parse");
  assert.deepEqual(await Promise.all(submissions.map(async (c) => (await submittedPages(c.form!)).length)), [20, 3]);
  assert.deepEqual(
    out.pages.map((p) => [p.page_number, p.transcription]),
    Array.from({ length: 23 }, (_, i) => [i + 1, `text of page-${String(i + 1).padStart(3, "0")}.jpg`]),
  );
  assert.deepEqual(meter.rows()[0], { stage: "reader", model: "sarvam:document-parse", tier: "standard", calls: 2, pages: 23 });
});

test("reader: a reply that is not JSON is sent back once with the error; both chat calls are metered", async () => {
  const sarvam = fakeSarvam({
    chat: [chatReply("Here is the reading you asked for.", { usage: { prompt_tokens: 1000, completion_tokens: 20 } }), chatReply(readerRest(1), { usage: { prompt_tokens: 1100, completion_tokens: 280 } })],
  });
  const meter = createUsageMeter();

  const out = await new SarvamReader(cfg, sarvam.deps).read(jpeg(1), undefined, meter);

  assert.equal(out.language, "mr");
  assert.deepEqual(meter.rows(), [
    { stage: "reader", model: "sarvam:document-parse", tier: "standard", calls: 1, pages: 1 },
    { stage: "reader", model: "sarvam:sarvam-105b", tier: "standard", calls: 2, input_tokens: 2100, output_tokens: 300 },
  ]);
  const [first, second] = sarvam.chatCalls().map((c) => c.json!.messages as { role: string; content: string }[]);
  assert.equal(first.length, 2);
  assert.deepEqual(second.map((m) => m.role), ["system", "user", "assistant", "user"]);
  assert.equal(second[2].content, "Here is the reading you asked for.");
  assert.match(second[3].content, /not valid JSON/);
  assert.equal(sarvam.calls.filter((c) => c.path === "/doc-ai/v1/job/parse").length, 1); // Parse is not run again
});

test("reader: a reply that leaves a page out is a format error too, and is retried once", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply({ ...readerRest(2), pages: [{ page_number: 1, page_type: "letter" }] }), chatReply(readerRest(2))] });

  const out = await new SarvamReader(cfg, sarvam.deps).read(jpeg(2));

  assert.deepEqual(out.pages.map((p) => p.page_type), ["letter", "enclosure"]);
  const retry = sarvam.chatCalls()[1].json!.messages as { content: string }[];
  assert.match(retry[3].content, /page_number 1 to 2/);
});

test("reader: two replies that miss the schema fail with code format", async () => {
  const noFields = { ...readerRest(1), fields: undefined };
  const sarvam = fakeSarvam({ chat: [chatReply(noFields), chatReply(noFields)] });
  const meter = createUsageMeter();

  await failsWith(new SarvamReader(cfg, sarvam.deps).read(jpeg(1), undefined, meter), "format", /^Reader: response did not match the expected format$/);

  assert.equal(sarvam.chatCalls().length, 2);
  assert.match((sarvam.chatCalls()[1].json!.messages as { content: string }[])[3].content, /fields/);
  assert.deepEqual(meter.rows()[1], { stage: "reader", model: "sarvam:sarvam-105b", tier: "standard", calls: 2, input_tokens: 2400, output_tokens: 600 });
});

test("reader: finish_reason length is cut_off, metered and not retried", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply('{"language":"mr","pages":[', { finish: "length", usage: { prompt_tokens: 900, completion_tokens: 4096 } })] });
  const meter = createUsageMeter();

  await failsWith(new SarvamReader(cfg, sarvam.deps).read(jpeg(1), undefined, meter), "cut_off", /^Reader: /);

  assert.equal(sarvam.chatCalls().length, 1);
  assert.deepEqual(meter.rows()[1], { stage: "reader", model: "sarvam:sarvam-105b", tier: "standard", calls: 1, input_tokens: 900, output_tokens: 4096 });
});

test("reader: a Parse job that never finishes is a timeout, without waiting", async () => {
  const sarvam = fakeSarvam({ status: (_n, pages) => json({ job_id: "job-1", status: "running", pipeline: "digitise", usage: { pages_total: pages, pages_processed: 0 } }) });
  const meter = createUsageMeter();
  const started = Date.now();

  await failsWith(new SarvamReader(cfg, sarvam.deps).read(jpeg(2), undefined, meter), "timeout", /^Reader: .*in time/);

  assert.ok(Date.now() - started < 2000, "the test must not really wait");
  assert.equal(sarvam.elapsed(), 75_000); // the default budget for Parse, used up on the fake clock
  assert.equal(sarvam.sleeps.length, 25);
  assert.equal(sarvam.chatCalls().length, 0);
  // The job was accepted, so its pages are counted as billed.
  assert.deepEqual(meter.rows(), [{ stage: "reader", model: "sarvam:document-parse", tier: "standard", calls: 1, pages: 2 }]);
});

test("reader: parseTimeoutMs sets the time allowed for Parse", async () => {
  const sarvam = fakeSarvam({ status: () => json({ job_id: "job-1", status: "pending", usage: {} }) });

  await failsWith(new SarvamReader({ ...cfg, parseTimeoutMs: 10_000 }, sarvam.deps).read(jpeg(1)), "timeout");

  assert.deepEqual(sarvam.sleeps, [3000, 3000, 3000]);
});

test("reader: a failed Parse job is an upstream error, and the chat model is not called", async () => {
  const failed = fakeSarvam({
    status: () =>
      json({
        job_id: "job-1",
        status: "failed",
        pipeline: "digitise",
        usage: { pages_total: 1, pages_processed: 1, pages_succeeded: 0, pages_failed: 1 },
        documents: [{ filename: "page-001.jpg", status: "failed", error: { code: "DOCUMENT_UNREADABLE", message: "The file could not be read.", retryable: false } }],
      }),
  });
  const meter = createUsageMeter();
  await failsWith(new SarvamReader(cfg, failed.deps).read(jpeg(1), undefined, meter), "upstream", /^Reader: Sarvam could not read the pages \(DOCUMENT_UNREADABLE\)$/);
  assert.equal(failed.chatCalls().length, 0);
  assert.equal(failed.calls.some((c) => c.path.endsWith("/results")), false);
  assert.deepEqual(meter.rows(), [{ stage: "reader", model: "sarvam:document-parse", tier: "standard", calls: 1, pages: 1 }]);

  const rejected = fakeSarvam({ status: () => json({ job_id: "job-1", status: "rejected", usage: { pages_total: 1, pages_processed: 0 } }) });
  await failsWith(new SarvamReader(cfg, rejected.deps).read(jpeg(1)), "upstream");
});

test("reader: failed pages in a Parse job are an upstream error", async () => {
  const partial = fakeSarvam({
    status: () => json({ job_id: "job-1", status: "partially_completed", pipeline: "digitise", usage: { pages_total: 3, pages_processed: 3, pages_succeeded: 2, pages_failed: 1 } }),
  });
  await failsWith(new SarvamReader(cfg, partial.deps).read(jpeg(3)), "upstream", /could not read 1 of 3 pages/);
  assert.equal(partial.chatCalls().length, 0);

  // Completed, but the result holds fewer pages than were sent.
  const short = fakeSarvam({ results: () => json({ type: "digitise", status: "completed", documents: [{ filename: "pages.zip", pages: [{ page_num: 1, blocks: [{ text: "only one", reading_order: 1 }] }] }] }) });
  await failsWith(new SarvamReader(cfg, short.deps).read(jpeg(2)), "upstream", /every page/);
  assert.equal(short.chatCalls().length, 0);
});

test("reader: a WebP page is refused by name before anything is sent", async () => {
  const sarvam = fakeSarvam();
  const pages: PageImage[] = [...jpeg(1), { index: 1, mediaType: "image/webp", base64: "UklGRg==" }];

  await failsWith(new SarvamReader(cfg, sarvam.deps).read(pages), "format", /^Reader: page 2 is in a format Sarvam does not read \(image\/webp\)/);

  assert.equal(sarvam.calls.length, 0);
});

// ---------------------------------------------------------------- HTTP errors

const HTTP_ERRORS: [number, unknown, AIErrorCode][] = [
  [401, { type: "about:blank", title: "Unauthorized", status: 401, detail: "Missing or invalid API key" }, "auth"],
  [403, { error: { message: "Invalid API key.", code: "invalid_api_key_error" } }, "auth"],
  [402, { error: { message: "No credits available.", code: "insufficient_quota_error" } }, "credit"],
  [429, { error: { message: "Rate limit exceeded.", code: "rate_limit_exceeded_error" } }, "rate_limit"],
  [413, { error: { message: "Request body too large.", code: "invalid_request_error" } }, "too_large"],
  [503, { error: { message: `echo of the request with ${KEY}`, code: "model_overloaded" } }, "upstream"],
];

for (const [status, body, code] of HTTP_ERRORS) {
  test(`HTTP ${status} is reported as ${code}, from Parse and from chat`, async () => {
    const parse = fakeSarvam({ submit: json(body, status) });
    const meter = createUsageMeter();
    await failsWith(new SarvamReader(cfg, parse.deps).read(jpeg(1), undefined, meter), code, /^Reader: /);
    assert.equal(parse.calls.length, 1); // no retry
    assert.deepEqual(meter.rows(), []); // no job was accepted, so nothing was billed

    const chat = fakeSarvam({ chat: [json(body, status)] });
    await failsWith(new SarvamReasoner(cfg, chat.deps).reason(ReaderOutput.parse({ ...readerRest(1), pages: [{ page_number: 1, page_type: "letter", transcription: "x" }] })), code, /^Reasoner: /);
    assert.equal(chat.calls.length, 1);
  });
}

test("a 429 for a used-up spending budget is credit, not rate_limit", async () => {
  const sarvam = fakeSarvam({ chat: [json({ error: { message: "Seat budget exhausted.", code: "seat_budget_exhausted_error", spend_limits: {} } }, 429)] });
  await failsWith(new SarvamBriefer(cfg, sarvam.deps).brief({ stats: {}, attention: [] }), "credit", /^Briefing: /);
});

test("a network failure is upstream, and its message does not carry the cause", async () => {
  const sarvam = fakeSarvam();
  const deps = {
    ...sarvam.deps,
    fetch: (async () => {
      throw new TypeError(`fetch failed for key ${KEY}`);
    }) as typeof fetch,
  };
  await failsWith(new SarvamBriefer(cfg, deps).brief({ stats: {}, attention: [] }), "upstream", /^Briefing: could not reach Sarvam$/);
});

// ---------------------------------------------------------------- API key

test("no API key: auth error on the first call, nothing sent; the key is read from the environment at call time", async () => {
  const before = process.env.SARVAM_API_KEY;
  try {
    delete process.env.SARVAM_API_KEY;
    const sarvam = fakeSarvam({ chat: [chatReply(reasonerOut)] });
    const reasoner = new SarvamReasoner({ model: MODEL }, sarvam.deps); // constructing without a key is fine
    const input = ReaderOutput.parse({ ...readerRest(1), pages: [{ page_number: 1, page_type: "letter", transcription: "x" }] });

    await failsWith(new SarvamReader({ model: MODEL }, sarvam.deps).read(jpeg(1)), "auth", /Sarvam API key is not set/);
    await failsWith(reasoner.reason(input), "auth", /^Reasoner: .*Sarvam API key is not set/);
    await failsWith(new SarvamBriefer({ model: MODEL }, sarvam.deps).brief({ stats: {}, attention: [] }), "auth", /^Briefing: .*Sarvam API key is not set/);
    assert.equal(sarvam.calls.length, 0);

    process.env.SARVAM_API_KEY = "sk_test_set_later";
    await reasoner.reason(input);
    assert.equal(sarvam.calls[0].headers.get("api-subscription-key"), "sk_test_set_later");
  } finally {
    if (before === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = before;
  }
});

// ---------------------------------------------------------------- reasoner and briefer

test("reasoner: sends the reader's output as ClaudeReasoner does, returns a valid ReasonerOutput, meters the call", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply(reasonerOut, { usage: { prompt_tokens: 900, completion_tokens: 200 } })] });
  const reasoner = new SarvamReasoner(cfg, sarvam.deps);
  const meter = createUsageMeter();
  const input = ReaderOutput.parse({
    ...readerRest(2),
    pages: [
      { page_number: 1, page_type: "letter", transcription: "पहिले पान" },
      { page_number: 2, page_type: "enclosure", transcription: "दुसरे पान" },
    ],
  });
  let progressed = false;

  const out = await reasoner.reason(input, () => (progressed = true), meter);

  assert.equal(reasoner.id, "sarvam:sarvam-105b");
  assert.deepEqual(out, reasonerOut);
  assert.deepEqual(ReasonerOutput.parse(out), out);
  assert.equal(progressed, false); // not streamed
  assert.deepEqual(meter.rows(), [{ stage: "reasoner", model: "sarvam:sarvam-105b", tier: "standard", calls: 1, input_tokens: 900, output_tokens: 200 }]);

  assert.equal(sarvam.calls.length, 1);
  const body = sarvam.calls[0].json!;
  const messages = body.messages as { role: string; content: string }[];
  assert.equal(messages[0].content, REASONER_SYSTEM);
  assert.deepEqual(JSON.parse(messages[1].content), {
    language: "mr",
    fields: input.fields,
    unclear: input.unclear,
    pages: [
      { page: 1, type: "letter", text: "पहिले पान" },
      { page: 2, type: "enclosure", text: "दुसरे पान" },
    ],
  });
  assert.equal(typeof body.max_tokens, "number");
  assert.equal((body.response_format as { json_schema: { strict: boolean } }).json_schema.strict, true);
});

test("chat endpoint: /v1 for Sarvam's own models, /v2 for the others, and chatApi overrides both", async () => {
  const input = ReaderOutput.parse({ ...readerRest(1), pages: [{ page_number: 1, page_type: "letter", transcription: "x" }] });
  const pathFor = async (config: SarvamConfig) => {
    const sarvam = fakeSarvam({ chat: [chatReply(reasonerOut)] });
    await new SarvamReasoner(config, sarvam.deps).reason(input);
    return sarvam.calls[0].path;
  };

  assert.equal(await pathFor({ ...cfg, model: "sarvam-105b" }), "/v1/chat/completions");
  assert.equal(await pathFor({ ...cfg, model: "deepseekv4.1-flash-1017", reasoningEffort: "none" }), "/v2/chat/completions");
  assert.equal(await pathFor({ ...cfg, model: "sarvam-105b", chatApi: "v2" }), "/v2/chat/completions");
});

test("reasoner: a JSON reply inside a code fence is accepted; a call without usage is not metered", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply("```json\n" + JSON.stringify(reasonerOut) + "\n```", { usage: null })] });
  const meter = createUsageMeter();
  const input = ReaderOutput.parse({ ...readerRest(1), pages: [{ page_number: 1, page_type: "letter", transcription: "x" }] });

  assert.deepEqual(await new SarvamReasoner(cfg, sarvam.deps).reason(input, undefined, meter), reasonerOut);
  assert.deepEqual(meter.rows(), []);
});

test("briefer: returns { en, mr } and meters the call", async () => {
  const briefing = { en: "• 12 applications received; 5 resolved.", mr: "• एकूण १२ अर्ज आले; ५ निकाली." };
  const sarvam = fakeSarvam({ chat: [chatReply(briefing, { usage: { prompt_tokens: 700, completion_tokens: 450 } })] });
  const briefer = new SarvamBriefer(cfg, sarvam.deps);
  const meter = createUsageMeter();
  const input = { stats: { received: 12, resolved: 5 }, attention: [{ token: "NM-0007", department: "FOR", subject: null, days_open: 9, overdue: true, priority: "urgent" }] };

  const out = await briefer.brief(input, meter);

  assert.equal(briefer.id, "sarvam:sarvam-105b");
  assert.deepEqual(out, briefing);
  assert.deepEqual(meter.rows(), [{ stage: "briefer", model: "sarvam:sarvam-105b", tier: "standard", calls: 1, input_tokens: 700, output_tokens: 450 }]);
  const body = sarvam.calls[0].json!;
  assert.deepEqual(JSON.parse((body.messages as { content: string }[])[1].content), input);
  assert.deepEqual((body.response_format as { json_schema: { schema: { required: string[] } } }).json_schema.schema.required, ["en", "mr"]);
});

test("briefer: two bad replies fail with code format", async () => {
  const sarvam = fakeSarvam({ chat: [chatReply({ en: "• only English" }), chatReply("")] });
  await failsWith(new SarvamBriefer(cfg, sarvam.deps).brief({ stats: {}, attention: [] }), "format", /^Briefing: response did not match the expected format$/);
  assert.equal(sarvam.chatCalls().length, 2);
});
