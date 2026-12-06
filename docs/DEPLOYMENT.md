# Deployment

## Local full stack

Copy `.env.example` to `.env` and set `STUDIO_ACCESS_PASSWORD` to a unique value of at least 16 characters. Run `docker compose up --build` and open `http://localhost:3000/studio`. The browser prompts for the username `owner` and your configured password. The app creates its schema with `prisma migrate deploy` and starts the Next.js server and the FFmpeg worker together.

Compose uses named volumes for uploads, exports, PostgreSQL, and Redis. The server and worker share the media paths inside the app container. Use the separate Dockerfiles only for hosts where both services can mount the same media filesystem. The production smoke runs against a local or CI Redis instance using `npm run test:studio-smoke` after a build.

## Railway

Use the existing `web` service with one replica and the repository's root `Dockerfile`. Let the Docker command launch the service and set `/api/health` as the HTTP healthcheck. The Docker command owns the lifecycle of the web server and worker.

- Attach a persistent volume to `web` at `/var/lib/faceless-studio`. With a root-owned mount, set `RAILWAY_RUN_UID=0`. The startup script prepares the media directories and drops privileges before starting Next.js, Prisma, or FFmpeg.
- Set `DATABASE_URL` and `REDIS_URL` using references to the project's existing Postgres and Redis services. Redis must accept connections through the private network.
- Set `NEXT_PUBLIC_APP_URL` to the HTTPS service URL and store `STUDIO_ACCESS_PASSWORD` and `JWT_SECRET` as secrets.
- Drain any previously active standalone media worker before cutting over. Only a worker with access to the same volume should consume the render queue.
- Verify a private local render and download from `/studio` after the deploy. Back up the media volume and database. Restoring just the database does not restore video assets.

Keep `AUTONOMY_ENABLED=false` while verifying the render workflow. The optional automation requires an OpenAI key, a Google OAuth client and callback, a connected target channel, and an OAuth token encryption key. Check these on the deployment before enabling a private test cycle. Upload media to YouTube only after authorizing the target channel and the desired publishing mode.

## Vercel

Vercel can host the planning interface. Local render endpoints depend on a shared filesystem for media and a long-running worker. Use the Docker deployment for those endpoints.
