# Faceless YouTube Studio

Tagline: Turn rising trends into monetizable faceless video systems.

Faceless YouTube Studio is an AI-assisted market intelligence and faceless video production command center. It pairs trend discovery, demographic analysis, niche scoring, idea generation, scriptwriting, storyboarding, video assembly planning, captions, metadata, compliance disclaimers, YouTube upload preparation, analytics feedback, and monetization planning into one workflow.

The product never uses fake engagement, bot traffic, fake subscribers, fake likes, comment spam, view manipulation, stolen copyrighted content, misleading metadata, harmful misinformation, or deceptive monetization tactics.

## Make a video

1. Start the full stack with Docker Compose or the Railway web container. Set `STUDIO_ACCESS_PASSWORD` in the environment and sign in as `owner`.
2. Open `/studio`. Enter a title and paste an English narration script, or add your own footage or stills. A script generates local synthetic narration, approximate captions, and title cards when you provide no visuals.
3. Check the scene plan and use the arrows to reorder assets. Studio checks file sizes and soundtrack conflicts before upload. Short scripts produce fewer scenes. If visuals outnumber the available scenes, remove extras or extend the script.
4. Choose how many vertical clips to cut and a clip length of 15, 30, 45, or 60 seconds. A short source can produce fewer clips.
5. Wait for the queue and worker to connect, then render the 1080p master. Use the preview selector to review each cut. Download the master, vertical clips, square preview, thumbnail, and caption track when present. The Videos page keeps the recent render list for the current browser.

Studio keeps your script and settings in this browser tab when session storage is available. Reattach media after a reload. New video clears the current draft. Completed renders appear in Videos when browser history storage is available.

OpenAI and YouTube credentials are optional for video rendering. See [deployment](docs/DEPLOYMENT.md) for media persistence and account setup.

Quick Cut is available from Studio for short local projects. It turns a script and optional stills or an audio file into a vertical, square or widescreen video up to four minutes, plus an SRT caption file. Check the video and captions before uploading. The main Studio workflow supports automatic narration and FFmpeg exports.

To use Quick Cut on its own, open `public/local-studio/index.html` in a browser with Canvas Capture and MediaRecorder support, or run `npm run package:quick-cut -- /path/to/Quick-Cut.html` to create a single file. Quick Cut uses MP4 when the browser supports it and WebM otherwise. Keep the tab visible while the video renders in real time. Split, reorder and duplicate scenes, undo edits, scrub through the cut or export captions separately. Text drafts stay in the browser when local storage is available. Save a private `.qcut` project to keep audio and stills with your edits. Open project restores the bundled media. Save narration plan exports text for the [offline FFmpeg command](docs/DEPLOYMENT.md#render-a-reviewed-script-offline). It does not transfer media or browser timing.

## Autonomous production

Enable the render controller to discover and research topics on a schedule, select an angle, write and review the narration, design scenes, and render to the owner workspace. The Autopilot page shows sources, job status, previews and download links. The render controller runs with Firecrawl, OpenAI and Redis and can produce files without a connected YouTube account.

[Configure and verify autonomous production](./docs/DEPLOYMENT.md#autonomous-production)

## Deploy the web interface with Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fidiosynsatiable%2Ffaceless-youtube-studio&env=DATABASE_URL,JWT_SECRET,NEXT_PUBLIC_APP_URL&envDescription=DATABASE_URL%20%3D%20pooled%20Postgres%20URL%20%28Neon%20%2F%20Vercel%20Postgres%20%2F%20Supabase%29.%20JWT_SECRET%20%3D%20generate%20with%20%60openssl%20rand%20-base64%2048%60.%20NEXT_PUBLIC_APP_URL%20%3D%20the%20final%20Vercel%20URL%20or%20your%20custom%20domain.&envLink=https%3A%2F%2Fgithub.com%2Fidiosynsatiable%2Ffaceless-youtube-studio%2Fblob%2Fmain%2FLAUNCH_CHECKLIST.md&project-name=faceless-youtube-studio&repository-name=faceless-youtube-studio)

The button opens Vercel's import flow pre-filled for this repo. The three required env vars are prompted in the form. After the first deploy, add the optional integration env vars (`STRIPE_*`, `YOUTUBE_*`, `REDIS_URL`, `OPENAI_API_KEY`) per `LAUNCH_CHECKLIST.md`. Set `STUDIO_ACCESS_PASSWORD` for access to the owner workspace. Use the Docker service for actual rendering because the web process and FFmpeg need the same media filesystem.

## Quick links

- **Up & running in 60–90 minutes**: [`LAUNCH_CHECKLIST.md`](./LAUNCH_CHECKLIST.md)
- **Vercel deployment runbook**: [`docs/VERCEL_DEPLOY.md`](./docs/VERCEL_DEPLOY.md)
- **FFmpeg + upload worker**: [`docs/FFMPEG_WORKER.md`](./docs/FFMPEG_WORKER.md)
- **Acceptance checklist**: [`FINAL_VERIFICATION_REPORT.md`](./FINAL_VERIFICATION_REPORT.md)
- **Changelog**: [`CHANGELOG.md`](./CHANGELOG.md)
- **Vulnerability disclosure**: [`SECURITY.md`](./SECURITY.md)

## Product overview

- 23 production-grade modules covering the full pipeline from trend to monetization, including a first-class YouTube Shorts engine
- 29 documented API routes
- 19 UI pages in the App Router (including `/shorts`, `/shorts/from-longform`, `/shorts/calendar`, `/shorts/analytics`)
- Stripe billing architecture with disabled-safe mode
- YouTube OAuth + upload preparation with explicit-authorization gating (long-form and Shorts)
- Long-form-to-Shorts cutter, 9:16 storyboards, 15s/30s/60s variants, sustainable cadence engine, Shorts -> long-form funnel
- Vitest test suite for engines, disclaimers, integration disabled modes, and the Shorts no-spam guarantees
- PWA manifest, Docker, and Vercel-ready deployment

## Stack

Next.js App Router, TypeScript, Tailwind CSS, PostgreSQL via Prisma, Redis-ready architecture, Zod validation, FFmpeg-architected video assembly, Stripe billing, YouTube Data API integration, Vitest tests, GitHub Actions CI.

## Install

```bash
git clone <your-fork-of-this-repo>
cd faceless-youtube-studio
cp .env.example .env
npm ci
```

## Environment setup

The manual render workflow runs with Redis and FFmpeg and needs no third-party keys. YouTube OAuth, Stripe billing, and AI provider features all support a disabled-safe mode that returns clear 503 responses until env vars are filled in.

Configure `.env` from `.env.example`. To enable optional integrations, fill in the matching keys.

## Database setup

```bash
npx prisma generate
npx prisma migrate dev --name init
npm run prisma:seed
```

PostgreSQL and Redis containers are pre-configured in `docker-compose.yml`.

## Run commands

```bash
npm run dev          # local development
npm run build        # production build
npm run start        # serve production build
npm run typecheck    # strict TypeScript
npm run test         # Vitest engine tests
npm run scan:secrets
npm run scan:placeholders
npm run verify       # full local verification pipeline
```

## YouTube OAuth setup

1. Create a Google Cloud project, enable YouTube Data API and YouTube Analytics API.
2. Configure an OAuth client with redirect URI `${NEXT_PUBLIC_APP_URL}/api/youtube/callback`.
3. Set `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI` in `.env`.
4. Restart the app. The `/api/youtube/oauth` route returns the authorize URL once configured. Until then it responds with `503 integration_disabled`.

## Stripe setup

1. Create products and prices for the Creator, Studio, and Agency tiers.
2. Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and the three price IDs in `.env`.
3. Configure a webhook endpoint pointing at `/api/billing/webhook`. The webhook route validates the signature with HMAC SHA-256 and a constant-time compare.

## Trend workflow

1. Add trend records via `/api/trends` (manual, CSV import, or imported from official APIs).
2. The Trend Radar engine returns trend score, monetization score, competition score, evergreen score, advertiser-safety score, suggested angles, suggested formats, and recommended publish timing.
3. Combine with niche and demographic engines to produce an opportunity score.

## Video package workflow

1. Generate ideas via `/api/ideas/generate`.
2. Generate a script via `/api/scripts/generate`.
3. Convert script into a storyboard via `/api/storyboards/generate`.
4. Plan the video via `/api/video-plan/generate`.
5. Generate metadata via `/api/metadata/generate`.
6. Run compliance via `/api/compliance/check`.
7. Export Markdown and JSON via `/api/exports/generate`.

## Upload workflow

1. Connect a YouTube channel through `/api/youtube/oauth`.
2. Prepare an upload package via `/api/uploads/prepare`.
3. Publish via `/api/uploads/publish` — the route requires `authorization=user_confirmed`. Without it the request is rejected with 401.

## Monetization workflow

`/api/monetization/plan` returns a primary path, secondary path, revenue streams ranked by fit, CTA strategy, affiliate plan, sponsor plan, email funnel, product ladder, first 10 sponsor targets, first 10 affiliate categories, revenue readiness score, and policy notes.

## Compliance workflow

`/api/compliance/check` reads script and metadata, identifies financial, medical, legal, AI, and affiliate triggers, and returns the required disclaimers plus any high-severity issues. The disclaimer texts are the standard ones from the spec.

## Shorts workflow

1. Generate standalone Shorts via `/api/shorts/generate`.
2. Convert any long-form script into 3-10 clips via `/api/shorts/from-longform`. Each clip ships with 15s, 30s, and 60s variants.
3. Plan the publish cadence via `/api/shorts/calendar`. The engine refuses spam-level recommendations.
4. Build a Short -> long-form funnel via `/api/shorts/funnel`.
5. Generate Shorts metadata (title, description, hashtags, pinned comment, disclosures) via `/api/shorts/metadata`.
6. Score performance and request next moves via `/api/shorts/analytics`.
7. Export a Shorts-only or long-form-plus-Shorts bundle via `/api/exports/generate` with `bundleType: "shorts"` or `"combined"`.

## Asset license note

The icons under `public/icon-192.png` and `public/icon-512.png` were produced by this project as small solid PNGs and are released under the MIT license alongside the repository. No third-party copyrighted media is bundled.
