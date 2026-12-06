# Citizen Connect — Janata Darbar intake (pilot)

Next.js PWA for the pilot scope in `.claude/plans/PRD-janata-darbar-citizen-connect.md`:
scan pages in the phone browser → token + QR instantly → AI reads → staff verify → route + WhatsApp message → citizen tracks.

**Pilot rule:** mock or redacted letters only (PRD §9.1).

## Run

```bash
./scripts/dev.sh start                 # dev server (hot reload) on :4000 + tailscale serve (tailnet only)
                                       # + the local database and Studio (Docker must be running)
./scripts/dev.sh start --prod          # production build + next start: fast, no on-demand compiling
                                       # or reloads — best for phone testing; restart after code changes
./scripts/dev.sh start --funnel        # public URL via tailscale funnel (no login in this build)
./scripts/dev.sh start --migration     # also apply the database migrations (Prisma) before the server starts
                                       # (without it start only says if any are waiting; a --prod start
                                       # applies them as part of npm run build)
./scripts/dev.sh --production --funnel --migration start
                                       # flags combine, in any order; --production is the same as --prod
./scripts/dev.sh stop                  # shut everything down: the app, tailscale, the local database and Studio
                                       # (Ctrl+C on start does the same)
```

Phone URL: `https://<machine>.<tailnet>.ts.net:8443`. Port 8443 keeps it separate from any other
project exposed on 443. Use Chrome on Android; on iPhone use Safari (not the home-screen app).

## Configuration (`.env`, see `.env.example`)

The pilot calls the **Claude API directly** with `ANTHROPIC_API_KEY`, using Claude Opus 5
(`ANTHROPIC_MODEL` to change it). Without a key it uses the mock engine. Bedrock in Mumbai
(`bedrock:in.anthropic.claude-opus-5`, PRD §7.2) is the production path and is only used when set
explicitly via `AI_READER` / `AI_REASONER`.

Override per step with `AI_READER` / `AI_REASONER` (`mock`, `anthropic:<model>`, `bedrock:<model>`) for the
PRD §7.3 comparison runs. Data: JSON files in `.data/` on your machine; Vercel Blob when deployed on Vercel. The WhatsApp message is
logged only (`WHATSAPP_PROVIDER=console`) until the WhatsApp Business number and message template are approved.

## Deploy to Vercel

The repo deploys as-is: Next.js is detected, `vercel.json` runs the functions in Mumbai (`bom1`), and the
build copies OpenCV.js and the page-corner model into `public/vendor/` and checks the translations (`prebuild`). Data on Vercel lives in
a private **Vercel Blob** store — the same JSON-per-application layout as `.data/` locally. Your machine
always keeps using `.data/`.

1. **Import** `firma-labs/citizen-connect` in Vercel (Add New → Project). Leave the build settings at their
   defaults; Node 24 comes from `package.json`.
2. **Storage → Create → Blob**: name `citizen-connect`, access **Private**, region **Mumbai (bom1)**, and
   connect it to the environments you deploy to (Preview, Production, or both). Vercel adds the
   credentials itself. CLI equivalent:
   `vercel blob create-store citizen-connect --access private --region bom1 --environment preview`.
3. **Settings → Environment Variables** (same environments):

   | Variable | Needed | Notes |
   | --- | --- | --- |
   | `DEMO_USERS`, `DEMO_PASSWORD` | yes | Staff sign-in. Without them the app stays locked on Vercel. |
   | `AUTH_SECRET` | yes | `openssl rand -hex 32`, one per environment. |
   | `ANTHROPIC_API_KEY` | for AI | Without it letters are read by the mock engine. |
   | `ANTHROPIC_MODEL` | no | Default `claude-opus-5`. |
   | `AI_DAILY_LIMIT_PER_USER`, `AI_DAILY_LIMIT_TOTAL` | no | Defaults 20 and 200 readings a day. |
   | `PILOT_ALLOW_DELETE=1` | no | Lets staff permanently delete archived test scans. Leave off in production. |
   | `PUBLIC_BASE_URL` | no | Only if WhatsApp/QR links must use a custom domain instead of the request's host. |

4. **Deploy**: push to `main` (Production) or any other branch (Preview), or run `vercel deploy`.
5. **Check**: open `/api/health` after signing in — it should show `"store": "vercel blob"` and
   `"auth": "on"` — then scan a sample letter → read → verify → track once.

Notes:

- **Plan.** Use a Pro team. Hobby is for non-commercial use, and its Blob operation allowance is small:
  every open Home, Queue or Applications screen lists the applications about every 10 seconds (paused while
  the app is in the background). The Blob store only downloads applications that changed since the last
  listing, and polls that arrive together share one listing.
- **Limits that already fit Vercel:** page uploads are capped at 4 MB (Vercel's request limit is 4.5 MB);
  the AI reading and briefing routes allow 120 seconds and finish in the background (`after()`).
- Without a connected Blob store, API calls return an error saying so. Mock or redacted letters only
  (PRD §9.1).

## Layout

- `src/app/capture` — camera capture (phone camera app via file input), page detection and straightening ([scanic](https://www.npmjs.com/package/scanic) with its neural corner model [scanic-ml](https://www.npmjs.com/package/scanic-ml), edges snapped with OpenCV) and shadow removal ([OpenCV.js](https://www.npmjs.com/package/@techstark/opencv-js), served from `public/vendor`, copied on `npm install`), token + QR
- `src/app/queue`, `src/app/verify` — sync status, AI result review with low-confidence highlights, save & route
- `src/app/verify` (saved view) — the record: department follow-up (acknowledged, in progress, reminder, send to another department, resolved / reopen) and the timeline
- `src/app/applications` — all routed applications: search and filter by department, status (open / overdue / resolved) and Darbar session
- `src/app/dashboard` — Minister's dashboard: headline figures, departments, ageing, sessions, subjects, talukas, department performance, AI briefing (English + Marathi)
- `src/app/track` — public status page (token + mobile)
- `src/lib/client` — IndexedDB offline queue, sync engine, image processing
- `src/lib/server/ai` — `Reader` / `Reasoner` interfaces + Claude (API/Bedrock) and mock engines
- `src/lib/server/store` — JSON store: local files (`.data/`) or Vercel Blob (on Vercel)
- `public/sw.js` — service worker (app shell offline)
- `messages/` — all UI text, one ICU MessageFormat file per language (`en`, `mr`, `hi`); `npm run i18n:check`, `i18n:export` / `i18n:import` for review sheets — see `messages/README.md`
