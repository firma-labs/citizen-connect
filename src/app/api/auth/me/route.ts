import { connection } from "next/server";
import { authMode, sessionFromRequest } from "@/lib/server/auth";
import { evaluationMode } from "@/lib/server/evaluation";

export async function GET(req: Request) {
  // Per request: the answer depends on the cookie and on environment set at runtime,
  // so it must not be prerendered at build time.
  await connection();
  const mode = authMode();
  const s = mode === "on" ? sessionFromRequest(req) : null;
  // A test run changes the staff screens (letter type on Scan, marks on Check details); never which engines are in use.
  const staff = mode === "open" || !!s;
  const ev = staff ? evaluationMode() : null;
  return Response.json({
    mode,
    signedIn: !!s,
    mobile: s?.mobile ?? null,
    name: s?.name ?? null,
    evaluation: ev?.marks ? { marks: true, compare: ev.compare } : null,
  });
}
