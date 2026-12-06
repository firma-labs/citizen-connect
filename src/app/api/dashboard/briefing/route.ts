import { randomUUID } from "node:crypto";
import { dashboardStats, daysOpen, isOverdue } from "@/lib/dashboard";
import { AIError, createUsageMeter, engineLabel, getBriefer, getCompareBriefer, getCompareReader, getCompareReasoner, getReader, getReasoner, type Briefer, type BriefingInput } from "@/lib/server/ai";
import { auditName, sessionFromRequest } from "@/lib/server/auth";
import { evaluationMode } from "@/lib/server/evaluation";
import { errorJson, json, serverError } from "@/lib/server/http";
import { ANONYMOUS, takeAiRead } from "@/lib/server/quota";
import { coin } from "@/lib/server/shuffle";
import { getStore } from "@/lib/server/store";
import type { BriefingRecord } from "@/lib/server/store/types";
import { isOpenCase } from "@/lib/types";

export const maxDuration = 120;

/**
 * AI briefing for the Minister in English and Marathi, written from the
 * dashboard figures and the open items that need attention. No citizen names
 * or mobile numbers are sent. Counts as one AI reading against the daily limits.
 */
export async function POST(req: Request) {
  const user = sessionFromRequest(req)?.mobile ?? ANONYMOUS;
  const quota = await takeAiRead(user);
  if (!quota.ok) return json({ error: "daily AI limit reached", code: quota.reason === "user" ? "daily_limit" : "daily_limit_total" }, 429);

  const apps = (await getStore().list(2000)).filter((a) => !a.archived);
  const now = Date.now();
  const stats = dashboardStats(apps, now);
  const attention = apps
    .filter((a) => isOpenCase(a.status) && a.verified && (isOverdue(a, now) || a.verified.priority === "urgent" || a.verified.priority === "high"))
    .sort((a, b) => daysOpen(b, now) - daysOpen(a, now))
    .slice(0, 12)
    .map((a) => ({
      token: a.token,
      department: a.verified!.department,
      subject: a.verified!.subject,
      days_open: daysOpen(a, now),
      overdue: isOverdue(a, now),
      priority: a.verified!.priority,
    }));
  const input: BriefingInput = { stats, attention };
  const ev = getStore().evaluation;
  const generated_at = new Date(now).toISOString();
  try {
    if (!ev) {
      // The JSON stores keep no briefings: write it and hand it over, as before.
      return json({ briefing: await getBriefer().brief(input), generated_at });
    }

    // With the database every briefing is stored with what it used, so the
    // day-wise cost covers it and, in a test run, it can be marked acceptable
    // or not. With a second engine, both write one and the screen shows them
    // as two unnamed tabs.
    const mode = evaluationMode();
    const session = sessionFromRequest(req);
    const engines: { label: string; briefer: Briefer }[] = [{ label: engineLabel(getReader().id, getReasoner().id), briefer: getBriefer() }];
    if (mode.compare) engines.push({ label: engineLabel(getCompareReader()!.id, getCompareReasoner()!.id), briefer: getCompareBriefer()! });
    const request_id = randomUUID();
    // Which engine is shown first: a coin fixed by the run's seed and this request.
    if (engines.length === 2 && coin(mode.seed, request_id) === 1) engines.reverse();

    const records = await Promise.all(
      engines.map(async ({ label, briefer }, i): Promise<BriefingRecord> => {
        const meter = createUsageMeter();
        const started = Date.now();
        const base = { request_id, position: i + 1, engine: label, briefer_id: briefer.id, run_label: mode.runLabel, requested_by: session ? auditName(session) : null, started_at: new Date(started).toISOString() };
        // In a comparison a failed engine is tried once more, as for a reading.
        for (let retries = 0; ; retries++) {
          try {
            const b = await briefer.brief(input, meter);
            return { ...base, status: "succeeded", finished_at: new Date().toISOString(), duration_ms: Date.now() - started, retries, en: b.en, mr: b.mr, error: null, usage: meter.rows() };
          } catch (e) {
            if (mode.compare && retries === 0) continue;
            const message = e instanceof AIError ? e.message : `Briefing: ${(e as Error)?.message ?? String(e)}`;
            return { ...base, status: "failed", finished_at: new Date().toISOString(), duration_ms: Date.now() - started, retries, en: null, mr: null, error: { code: e instanceof AIError ? e.code : "other", message }, usage: meter.rows() };
          }
        }
      }),
    );
    const ids = await ev.recordBriefings(records);
    const written = records.map((r, i) => ({ r, id: ids[i] })).filter(({ r }) => r.status === "succeeded");
    if (!written.length) {
      // With two engines the reason could name one of them; the stored record has it.
      return errorJson(502, mode.compare ? "Briefing: both AI engines failed. Try again." : records[0].error!.message);
    }
    return json({
      briefing: { en: written[0].r.en, mr: written[0].r.mr },
      generated_at,
      // In a test run: each briefing with the id its mark is saved under. No engine names.
      ...(mode.marks ? { review: written.map(({ r, id }) => ({ id, en: r.en, mr: r.mr })) } : {}),
    });
  } catch (e) {
    if (e instanceof AIError) return errorJson(502, e.message);
    return serverError(e);
  }
}
