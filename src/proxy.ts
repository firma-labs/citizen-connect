import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, authMode, readSession } from "@/lib/server/auth";

// Staff sign-in gate for the pilot. Public: the landing page (with its totals),
// the citizen status page (it shows nothing without a token and the matching
// mobile number), sign-in, and the legal pages.
const PUBLIC = [
  /^\/welcome$/,
  /^\/mock\/landing$/, // design mock of the landing page (same public content)
  /^\/api\/public\//,
  /^\/login$/,
  /^\/api\/auth\//,
  /^\/track$/,
  /^\/api\/track$/,
  /^\/offline$/,
  /^\/privacy$/,
  /^\/terms$/,
  /^\/accessibility$/,
];

export function proxy(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  if (PUBLIC.some((re) => re.test(pathname))) return NextResponse.next();

  const mode = authMode();
  if (mode === "open") return NextResponse.next();

  const session = mode === "on" ? readSession(req.cookies.get(SESSION_COOKIE)?.value) : null;
  if (session) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: mode === "misconfigured" ? "sign-in not configured" : "sign in required" }, { status: 401 });
  }
  const url = req.nextUrl.clone();
  // Opening the app signed out shows the public landing page (staff sign in from
  // there). A link to a particular screen goes straight to sign-in and back.
  if (pathname === "/") {
    url.pathname = "/welcome";
    url.search = "";
    return NextResponse.redirect(url);
  }
  url.pathname = "/login";
  url.search = `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  // Everything except build assets, icons, the manifest and the service worker.
  matcher: ["/((?!_next/static|_next/image|vendor/|darbar/|pwa-icon|manifest.webmanifest|sw.js|favicon.ico).*)"],
};
