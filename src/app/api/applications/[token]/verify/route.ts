import { z } from "zod";
import { ReviewBody, VerifiedFields } from "@/lib/types";
import { auditName, sessionFromRequest } from "@/lib/server/auth";
import { forBrowser } from "@/lib/server/evaluation";
import { VerifyError, verifyApplication } from "@/lib/server/pipeline";
import { errorJson, json, parseToken, publicOrigin, serverError } from "@/lib/server/http";
import { ReviewIncompleteError, getStore } from "@/lib/server/store";

/** A real calendar date as YYYY-MM-DD (the database column is a date). */
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

const Body = z.object({
  fields: VerifiedFields.refine((f) => f.letter_date === null || isDate(f.letter_date), { message: "letter_date must be a date (YYYY-MM-DD)" }),
  staff: z.string().min(1),
  confirmed: z.literal(true),
  /** Settled at the Darbar by the Minister or officer present (PRD "Hear" step). */
  resolved_on_spot: z.object({ remark: z.string().trim().min(1).max(1000) }).optional().nullable(),
  /** Test run: the marks on each reading, and Reading 2's verdicts. */
  review: ReviewBody.optional().nullable(),
  /** Test run: typed or handwritten, if the reviewer set or corrected it. */
  letter_type: z.enum(["typed", "handwritten"]).optional().nullable(),
});

export async function POST(req: Request, ctx: RouteContext<"/api/applications/[token]/verify">) {
  const token = parseToken((await ctx.params).token);
  if (!token) return errorJson(400, "invalid token");
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return errorJson(400, parsed.error.message);
  try {
    const session = sessionFromRequest(req);
    const app = await verifyApplication(
      token,
      parsed.data.fields,
      session ? auditName(session) : parsed.data.staff,
      publicOrigin(req),
      parsed.data.resolved_on_spot,
      parsed.data.review,
    );
    if (parsed.data.letter_type) await getStore().evaluation?.setLetterType(token, parsed.data.letter_type);
    return json({ application: app ? forBrowser(app) : app });
  } catch (e) {
    if (e instanceof VerifyError) return errorJson(409, e.message);
    // Nothing was saved: the reviewer still has fields of Reading 2 to judge, or marks to give.
    if (e instanceof ReviewIncompleteError) return json({ error: "review_incomplete", fields: e.fields, marks: e.marks }, 422);
    return serverError(e);
  }
}
