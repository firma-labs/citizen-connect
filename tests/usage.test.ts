import assert from "node:assert/strict";
import { test } from "node:test";
import { createUsageMeter } from "@/lib/server/ai/usage";

test("usage meter: calls for the same step and model add into one row", () => {
  const meter = createUsageMeter();
  meter.add({ stage: "reader", model: "sarvam:document-parse", pages: 3 });
  meter.add({ stage: "reader", model: "sarvam:sarvam-105b", input_tokens: 1200, output_tokens: 300 });
  meter.add({ stage: "reader", model: "sarvam:sarvam-105b", input_tokens: 1300, output_tokens: 280 }); // a retried call
  meter.add({ stage: "reasoner", model: "sarvam:sarvam-105b", input_tokens: 900, output_tokens: 200 });
  assert.deepEqual(meter.rows(), [
    { stage: "reader", model: "sarvam:document-parse", tier: "standard", calls: 1, pages: 3 },
    { stage: "reader", model: "sarvam:sarvam-105b", tier: "standard", calls: 2, input_tokens: 2500, output_tokens: 580 },
    { stage: "reasoner", model: "sarvam:sarvam-105b", tier: "standard", calls: 1, input_tokens: 900, output_tokens: 200 },
  ]);
});

test("usage meter: a count nobody reported stays absent; a reported zero is kept", () => {
  const meter = createUsageMeter();
  meter.add({ stage: "briefer", model: "anthropic:claude-opus-5", input_tokens: 0, output_tokens: 40, cache_read_input_tokens: Number.NaN });
  const [row] = meter.rows();
  assert.equal(row.input_tokens, 0);
  assert.equal(row.output_tokens, 40);
  assert.equal("pages" in row, false);
  assert.equal("cache_read_input_tokens" in row, false);
});
