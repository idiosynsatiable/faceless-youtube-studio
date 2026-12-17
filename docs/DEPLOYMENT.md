# Deployment

## Local full stack

Copy `.env.example` to `.env` and set `STUDIO_ACCESS_PASSWORD` to a unique value of at least 16 characters. Run `docker compose up --build` and open `http://localhost:3000/studio`. The browser prompts for the username `owner` and your configured password. The app creates its schema with `prisma migrate deploy` and starts the Next.js server and the FFmpeg worker together.

Compose uses named volumes for uploads, exports, PostgreSQL, and Redis. The server and worker share the media paths inside the app container. Use the separate Dockerfiles only for hosts where both services can mount the same media filesystem. The production smoke runs against a local or CI Redis instance using `npm run test:studio-smoke` after a build.

## Check render readiness

The public `/api/health` route checks the web process. The owner-only `/api/render/ready` route checks the producer connection and a worker heartbeat renewed every 15 seconds. A 200 response means Redis is reachable and a worker has checked in within 45 seconds. A 503 response distinguishes a disabled queue, unreachable Redis and a missing worker. Studio polls readiness and checks again before uploading files. If Redis restarts, the producer reconnects on demand without replaying a previous publish request.

Deploy both worker and web changes together. An older worker will not send the new heartbeat. A heartbeat alone cannot verify volume permissions or codecs. Render and download a short test video before authorizing live use.

## Railway

Use the existing `web` service with one replica and the repository's root `Dockerfile`. Let the Docker command launch the service and set `/api/health` as the HTTP healthcheck. The Docker command owns the lifecycle of the web server and worker.

- Attach a persistent volume to `web` at `/var/lib/faceless-studio`. With a root-owned mount, set `RAILWAY_RUN_UID=0`. The startup script prepares the media directories and drops privileges before starting Next.js, Prisma, or FFmpeg.
- Set `DATABASE_URL` and `REDIS_URL` using references to the project's existing Postgres and Redis services. Redis must accept connections through the private network.
- Set `NEXT_PUBLIC_APP_URL` to the HTTPS service URL and store `STUDIO_ACCESS_PASSWORD` and `JWT_SECRET` as secrets.
- Drain any previously active standalone media worker before cutting over. Only a worker with access to the same volume should consume the render queue.
- Verify a private local render and download from `/studio` after the deploy. Back up the media volume and database. Restoring just the database does not restore video assets.

Keep `AUTONOMY_ENABLED=false` while verifying the render workflow. Configure the render controller below when ready.

## Autonomous production

The controller can create videos on a schedule using four lanes. The lanes cover configured interests, mainstream news and culture, creator and social trends, and family entertainment. Firecrawl retrieves public news and web search results. For selected topics, the controller requests article text and checks claim excerpts against that text before writing scenes. Direct social posts can suggest a topic but cannot corroborate material claims. Audience-fit scores use the available signals and are editorial estimates.

| Setting | Purpose |
| --- | --- |
| `AUTONOMY_ENABLED=true` | Start the scheduled controller in the app container. Disabled by default. |
| `AUTONOMY_OUTPUT_MODE=render` | Produce files for the Autopilot page and the shared media volume. This is the default mode. |
| `FIRECRAWL_API_KEY` and `OPENAI_API_KEY` | Required for discovery, evidence retrieval, script, and editorial review. |
| `YOUTUBE_DATA_API_KEY` | Optional public YouTube popularity chart data. YouTube OAuth is unnecessary for render mode. |
| `AUTONOMY_INTERESTS` and `AUTONOMY_REGION` | Override the default interests and U.S. region. Use a short comma-separated interests list. |
| `AUTONOMY_DESIGN=graphics` | Render original motion cards and a dedicated thumbnail locally. Set `images` to generate scene illustrations with the configured image provider. |
| `AUTONOMY_VOICE=offline` | Use the included English voice. `openai` enables provider narration with offline fallback. |
| `RUNWAY_API_KEY` and `AUTONOMY_MAX_VIDEO_CLIPS` | Optional image-to-video. Use image design and set the cap to 1 or 2. Provider failure leaves the original illustration in place. |
| `AUTONOMY_INTERVAL_MINUTES`, `AUTONOMY_MAX_UPLOADS_PER_DAY`, `AUTONOMY_MIN_HOURS_BETWEEN_UPLOADS` | Control cadence and the rolling daily production-attempt budget. |

A discovery cycle searches each lane once and researches up to two candidates, sharing those slots between fresh topics and saved topics due for a retry. The Autopilot research queue shows found sources, publisher and claim counts, and the next eligible retry. A subsequent pass uses a different query and draws on previously found material. Mirrored or substantially copied articles count as one source. Rendering requires at least three supported claims and the configured number of cited publishers.

Automatic research stops after three completed passes, and queued research expires after 21 days. Research provider outages delay a retry without consuming an evidence pass. `AUTONOMY_MAX_VISUALS` caps the scene count and image requests per accepted episode. Store provider credentials as secrets and set provider-side caps for billable calls. The controller uses a Redis lease to serialize production and defers new work while the last episode is queued or rendering.

Run `npm run autonomy:once` from a configured container to check one cycle. The editorial review uses retrieved excerpts to check the title, description, thumbnail text and every scene. It gives a draft one revision pass for factual findings. The worker stages the video package and releases it after verifying the required files, codecs, dimensions, duration, decoding, sustained silence or black frames, and caption text and timing bounds. Open `/autopilot` to preview the master and download the Shorts, thumbnail, SRT, production notes and JSON quality report. Captions are estimated from each scene's measured speech duration.

The owner reviews audience designation and disclosure before any upload, including family coverage. The pre-existing publishing controller is selected separately with `AUTONOMY_OUTPUT_MODE=publish` and requires the correct target channel, OAuth, the token encryption key, and authorized publishing settings. This controller remains separate from the Firecrawl production queue.

Run `npm run test:autonomy-smoke` with an empty Redis database at `AUTONOMY_SMOKE_REDIS_URL` to exercise the research and media-provider boundaries with fixtures and to render actual files with FFmpeg.

## Connect a YouTube channel

Use the Google account that owns the channel. Enable YouTube Data API v3 in your Google Cloud project and create a Web application OAuth client. Register the exact Studio callback URI. For the local Compose installation, use `http://localhost:3000/api/youtube/callback`. For an HTTPS deployment, use its public Studio origin followed by `/api/youtube/callback`.

For a Google OAuth app in Testing, add the channel owner's Google account under Audience as a test user. Google expires these authorizations after seven days for YouTube scopes, so expect to reconnect during the pilot.

Set `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI`, and a unique `JWT_SECRET` in server secrets. Set `YOUTUBE_TARGET_HANDLE` to the intended channel handle and set `YOUTUBE_TARGET_CHANNEL_ID` to its immutable channel ID for a stricter lock. Apply the database migrations and restart the app. Open Autopilot or Uploads, select **Connect YouTube**, and approve the matching channel in Google. The panel displays the channel name and when Google verified it. If permissions are revoked or the key changes, reconnect.

For an initial end-to-end review, keep the controller in render mode. Choose **Review upload** on a verified long-form or Short export. Preview the exact MP4 and its description and sources, select the audience and synthetic media disclosure, then choose **Upload as private**. Autopilot checks the connected channel again and sends the verified MP4. After YouTube accepts it, follow the link to YouTube Studio and confirm processing and playback. Use the downloadable thumbnail and SRT to add those assets in YouTube Studio.

Uploads are limited to 200 MB per MP4 and use a durable queue. The same export has one private delivery record. An error before file transfer allows a manual retry. An interrupted transfer needs review in YouTube Studio to avoid duplicate uploads. Keep the same Redis volume to retain the delivery history.

## Vercel

Vercel can host the planning interface. Local render endpoints depend on a shared filesystem for media and a long-running worker. Use the Docker deployment for those endpoints.

## Render a reviewed script offline

After installing project dependencies on Linux with FFmpeg, FFprobe, Flite, libass, drawtext and a system font available, run `npm run render:offline -- examples/cyclic.json ./exports`. Use absolute FFMPEG_BINARY and FFPROBE_BINARY overrides for other install paths. Use a local directory without special characters. The command never publishes or contacts a provider. It creates a unique output folder, prints the media checks and exits nonzero on failure. Inspect all deliverables before distribution. Automated media checks cannot establish script accuracy, content rights or revenue eligibility.

Copy the example to write your own 3–10 scenes. Use distinct 1-based Short starts and allow eight spoken seconds per clip. Each cut is capped at 30 seconds. Optionally put your own center-framed PNG illustrations in a sibling directory named after the script, e.g. `cyclic.shots/shot-01.png`. Missing art uses the local title cards. Keep essential content in the central 28% for vertical crops. Protect the output directory as it includes the supplied notes.

Research-mode episodes now enforce the configured publisher minimum on the scene references that survive drafting. The production notes and upload description omit unused sources. Autopilot displays each scene's claim IDs and domains. This is a consistency check. It cannot establish independent ownership or truth.

## Restoring a private rendering service

Pin the web service to the verified release commit. The container startup script owns migrations. Clear any earlier pre-deploy migration command before starting it. Keep the standalone worker stopped. Attach the media volume and start the existing Redis and Postgres services before starting the app. Do not rotate an established JWT secret without a plan for reconnecting channels.

Use `STUDIO_VERIFY_BOOT=1` to verify the deployed container through its loopback interface. This opt-in check uses a fixed English script and the local speech engine. It waits for a worker heartbeat, verifies anonymous requests are denied, queues one render, downloads it as owner and probes both media streams. It never calls a paid provider or YouTube. Look for `[studio-check] PASS` in the web deploy logs. A green HTTP health check alone does not verify a render. A failed check reports the stage without printing credentials. Investigate that stage before starting scheduled work.

The first run saves the job ID and SHA-256 in `WORKER_OUTPUT_ROOT/.studio-verification-v1.json`. Later boots fetch the same result from Redis and the same media from disk and compare hashes without enqueueing another job. After an intentional database or volume replacement, archive the previous receipt before manually rerunning the check. On an unexpected mismatch, retain the receipt and investigate the missing data first.

Render mode rejects direct legacy publish requests as well as previously queued project uploads. Use the review page for a specific master or Short. Connect YouTube with the exact callback used by this server. Google must grant access to inspect the selected channel and upload videos. A partial grant cannot enable private delivery. Publishing a private video to a wider audience remains a separate action in YouTube Studio.
