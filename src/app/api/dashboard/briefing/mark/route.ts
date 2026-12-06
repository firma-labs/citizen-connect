import { z } from "zod";
import { auditName, sessionFromRequest } from "@/lib/server/auth";
import { errorJson, json, withErrors } from "@/lib/server/http";
import { getStore } from "@/lib/server/store";

const Body = z.object({ id: z.string().regex(/^\d{1,18}$/), acceptable: z.boolean(), staff: z.string().optional() });

/** Test run (PRD §9): a reviewer marks a Minister's briefing acceptable or not. Marking again replaces the mark. */
export const POST = withErrors(async (req: Request) => {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, parsed.error.message);
  const ev = getStore().evaluation;
  if (!ev) return errorJson(409, "marks need the database store");
  const session = sessionFromRequest(req);
  const saved = await ev.markBriefing(parsed.data.id, parsed.data.acceptable, session ? auditName(session) : parsed.data.staff || "unknown");
  return saved ? json({ saved: true }) : errorJson(404, "not found");
});
