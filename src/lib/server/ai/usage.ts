import type { UsageEntry, UsageMeter } from "./types";

/** One row per step and priced model, with retried calls added in: the shape `ai_usage` stores. */
export interface UsageRow {
  stage: UsageEntry["stage"];
  model: string;
  tier: "standard" | "batch";
  calls: number;
  pages?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_write_input_tokens?: number;
}

const COUNTS = ["pages", "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_write_input_tokens"] as const;

/**
 * Collects what the calls of one reading (or briefing) used. Entries for the
 * same step, model and tier are summed, so a retried call adds to its row and
 * `calls` says how many were billed. A count nobody reported stays absent
 * (stored as NULL), which is different from a reported zero.
 */
export function createUsageMeter(): UsageMeter & { rows(): UsageRow[] } {
  const byKey = new Map<string, UsageRow>();
  return {
    add(entry) {
      const tier = entry.tier ?? "standard";
      const key = `${entry.stage}\n${entry.model}\n${tier}`;
      const row = byKey.get(key) ?? { stage: entry.stage, model: entry.model, tier, calls: 0 };
      row.calls += entry.calls ?? 1;
      for (const k of COUNTS) {
        const n = entry[k];
        if (typeof n === "number" && Number.isFinite(n) && n >= 0) row[k] = (row[k] ?? 0) + Math.round(n);
      }
      byKey.set(key, row);
    },
    rows: () => [...byKey.values()].map((r) => ({ ...r })),
  };
}
