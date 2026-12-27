# Krikbuzz Live

Krikbuzz Live is a cricket match centre built with React, Express, PostgreSQL and Prisma. It provides persisted ball history, a simulator, live WebSocket updates, predictions, a fan leaderboard, fan chat and Ask the Match.

## Features

- Signup/login with bcrypt password hashes and signed JWTs.
- Fan/admin authorization. Public signup creates Fans only; administrator provisioning is an explicit database-owner action documented below.
- Live score, persistent ball history and ordered WebSocket replay after reconnect.
- Simulator scoring for batter runs, wides, no-balls, byes and leg-byes. Illegal deliveries do not advance legal-ball count; byes and leg-byes are legal extras and do not count as batter runs.
- Predictions with one entry per user/over, exact/adjacent scoring, partial-final-over settlement and a leaderboard.
- Persisted fan chat, OpenAI moderation when configured, local rule fallback, completed-match read-only behavior and an in-process five-message/ten-second limiter.
- AI-assisted one-line commentary: OpenAI selects a complete sentence from verified fact-based options. The sentence is persisted/broadcast after the ball, and marked factual fallback commentary is immediate when OpenAI is unavailable.
- New wicket ball events display an in-app toast automatically. Toasts are keyed by match and ball sequence, dismiss after five seconds, and do not use browser notifications or permissions.
- Ask the Match uses stored match data to compose answers. When configured, OpenAI Responses classifies question intent; without credentials or when the provider is unavailable, the local classifier remains available.
- Responsive layouts, keyboard focus styles, reduced-motion support and live-region announcements.

## Problem and objectives

Cricket fans need a shared match centre that presents scoring and discussion as a match changes. Krikbuzz Live combines persisted score data, a live delivery feed and fan participation in one web application. Its objectives are to keep scoreboard totals tied to stored deliveries, replay missed live events after reconnect, prevent duplicate predictions, and provide safe role-based access to match administration.

## Technology and structure

| Area | Technology |
|---|---|
| Frontend | React 19, TypeScript, Vite |
| API | Express 5, TypeScript |
| Data | PostgreSQL, Prisma 6.19.3 |
| Realtime | `ws` WebSocket server |
| AI | OpenAI Responses API for Ask the Match classification/commentary; OpenAI Moderation API for chat |
| Package manager | npm workspaces |

```text
apps/api/src/            Express API, routes, simulator, services and tests
apps/api/prisma/         Prisma schema and existing migrations
apps/web/src/            React application and styles
docs/                    Architecture, API, demo and submission notes
Dockerfile               Multi-target build, migration and runtime images
```

See [system architecture](docs/architecture.md), [API reference](docs/api.md), [demo script](docs/demo-script.md) and [submission checklist](docs/submission-checklist.md).

## Database overview

The Prisma schema defines users, matches, balls, predictions and chat messages. A user can submit predictions and chat messages; each match owns its delivery history, predictions and chat. The relationship diagram and migration notes are in [system architecture](docs/architecture.md). The checked-in schema and migrations were not changed during finalization.

## Local setup

Requirements: Node.js 24, npm 11, and a PostgreSQL database that you are authorized to use for local development.

1. From the repository root, copy `apps/api/.env.example` to `apps/api/.env` only if that destination does not already exist. Never replace an existing `.env`.
2. Put your **local development** PostgreSQL URL and a strong random `JWT_SECRET` in `apps/api/.env`. Optional OpenAI values can remain empty.
3. Copy `apps/web/.env.example` to `apps/web/.env.local` if you want to set frontend endpoints. Defaults point to local ports 4000 and 5173.
4. Install the root workspace lockfile and generate the Prisma Client:

```powershell
npm.cmd ci --include=dev
$env:DATABASE_URL = "postgresql://build:build@127.0.0.1:5432/build"
npm.cmd run prisma:generate --workspace=apps/api
Remove-Item Env:DATABASE_URL
```

`prisma generate` loads `prisma.config.ts`, so `DATABASE_URL` must be set for this command. The placeholder above is only for generation and does not need a running database; generation does not connect. Use the real local development URL when running the API.

If you intentionally use a new local database, apply the checked-in migrations with `npm.cmd run prisma:migrate:deploy --workspace=apps/api` after setting `DATABASE_URL` to that local database. Do not point this command at a production database without an approved release procedure.

Start the API and frontend together:

```powershell
npm.cmd run dev
```

The API listens on port 4000 by default; Vite listens on port 5173. In development the demo simulator starts by default.

## API and WebSocket overview

The API reference is in [docs/api.md](docs/api.md). Main routes include:

- `POST /api/auth/signup`, `POST /api/auth/login`
- `GET /api/matches`, `GET /api/matches/:id/scoreboard`, `GET /api/matches/:id/balls`
- `POST /api/matches/:id/predictions`, `GET /api/matches/:id/leaderboard`
- `GET/POST /api/matches/:id/chat`, `POST /api/matches/:id/ask`
- `POST /api/matches/new` (Admin only)

The WebSocket endpoint is `/ws?matchId=<id>&since=<lastSeq>`. It replays later ball sequences in ascending order, then streams `ball`, `commentary` and `chat` events for that match. Commentary updates reference the original ball sequence and do not create another delivery. Scoreboard and Ask the Match responses include a match-wide `lastSeq` snapshot cursor; the frontend rejects snapshots older than already received balls.

## Demo

In development, the exact `demo` match starts by default. To make the choice explicit in PowerShell:

```powershell
$env:ENABLE_DEMO_SIMULATOR = "true"
npm.cmd run dev
```

The simulator uses a 1000ms interval, resumes the existing live `demo` match, and starts another innings cycle after that demo reaches `COMPLETED`. It preserves old balls and continues the match-wide increasing sequence. In production, set `ENABLE_DEMO_SIMULATOR=true` explicitly to maintain `demo`; production defaults it off. Simulator duplicate protection is per API process, so use a single API replica when simulators are enabled.

## Environment variables

| Variable | Build or runtime | Required | Notes |
|---|---|---:|---|
| `DATABASE_URL` | API runtime; migration job; Prisma generation config | Yes for API/migrations | Production PostgreSQL URL is a secret. Generation only needs a configured value and does not connect. |
| `JWT_SECRET` | API runtime | Yes for auth | Use a long random value. Never place it in frontend `VITE_*` variables. |
| `PORT` | API runtime | No | Defaults to 4000. |
| `WEB_ORIGIN` | API runtime | No | Defaults to `http://localhost:5173`; configure the exact deployed frontend origin. |
| `OPENAI_API_KEY` | API runtime | No (required for production chat) | Server-side only. Enables Ask the Match classification and constrained per-ball commentary. Without it, Ask the Match classifies locally and balls keep clearly marked factual fallback commentary; production chat returns 503 until moderation is available. |
| `OPENAI_MODEL` | API runtime | No | Required with the key for Ask the Match classification and per-ball commentary enrichment. Chat moderation uses OpenAI's moderation model separately. |
| `OPENAI_TIMEOUT_MS` | API runtime | No | Defaults to 4000; classifier and moderation cap at 15000ms, commentary caps at 5000ms. |
| `CHAT_MODERATION_ALLOW_LOCAL_FALLBACK` | API runtime | No | Development only. Defaults to allowed outside production; set `false` to return HTTP 503 without AI moderation. Production always requires the provider, regardless of this flag. |
| `ENABLE_DEMO_SIMULATOR` | API runtime | No | Local defaults on; production defaults off. Set `true` to create/resume the `demo` match and loop it through new innings cycles. In production this does not start unrelated matches. |
| `ENABLE_LIVE_MATCH_RECOVERY` | API runtime | No | Local defaults on; production defaults off. Set `true` to resume every persisted LIVE match at startup. Use one API replica when running simulators. |
| `VITE_API_URL` | Frontend build time | No | Public URL compiled into the static bundle; local default is `http://localhost:4000`. |
| `VITE_WS_URL` | Frontend build time | No | Public WebSocket URL compiled into the bundle; local default is `ws://localhost:4000`. |

The API and frontend env example files contain placeholders only. Do not commit real `.env` files or secret values.

## Development and verification commands

```powershell
npm.cmd test --workspace=apps/api
npm.cmd test --workspace=apps/web
npm.cmd run typecheck
npm.cmd run build
npm.cmd audit
```

API integration tests use the real HTTP routes and WebSocket server with mocked Prisma persistence. They do not prove persistence against PostgreSQL. The test suite needs local loopback access for its HTTP/WebSocket checks.

## Secure administrator provisioning

Signup always creates a Fan; there is no public admin signup or in-app promotion flow. For an academic demo, create a normal account through signup, then have the database owner promote that account using the Neon SQL editor or another trusted admin console. Example (replace the email with the intended account and inspect the affected-row count):

```sql
UPDATE "User"
SET "role" = 'ADMIN'
WHERE "email" = 'admin-account@example.edu';
```

Do not put administrator credentials in source code or expose a public role-change endpoint. This command is documentation only and has not been run.

## Deployment

The repository includes multi-target `Dockerfile` stages named `migrate`, `api` and `web`. Build on the same Node 24 Linux image/architecture used at runtime. Example build commands (URLs are public frontend settings, not secrets):

```powershell
docker build --target migrate -t krikbuzz-migrate:release .
docker build --target api -t krikbuzz-api:release `
  --build-arg VITE_API_URL=https://api.example.edu `
  --build-arg VITE_WS_URL=wss://api.example.edu .
docker build --target web -t krikbuzz-web:release `
  --build-arg VITE_API_URL=https://api.example.edu `
  --build-arg VITE_WS_URL=wss://api.example.edu .
```

The migration image contains development tooling and the pinned Prisma 6.19.3 CLI. In a protected release job, inject `DATABASE_URL` through the deployment secret manager and run the image once before routing traffic to the new API release. Do not run migration jobs for every replica. The API image runs `npm ci --omit=dev`, skips postinstall generation and copies the generated Prisma 6 client directory from the build stage. The web image serves static Vite output with Nginx.

After building `krikbuzz-migrate:release`, run it once in the release environment with its secret supplied as an environment variable (PowerShell example):

```powershell
$env:DATABASE_URL = "<deployment database URL from your secret manager>"
docker run --rm -e DATABASE_URL krikbuzz-migrate:release
Remove-Item Env:DATABASE_URL
```

Proceed only after the job exits successfully and the deployment operator has checked its logs. Backups and a rollback plan must be prepared by the database owner. Prisma migrations are forward-oriented; rollback may require a separately reviewed corrective migration or restoring a verified backup. Never run this release job against a database you have not explicitly selected.

Run the API container with runtime secrets injected by the platform (for example, a managed secret reference for `DATABASE_URL` and `JWT_SECRET`), and publish port 4000 behind TLS. Set `WEB_ORIGIN` to the deployed frontend origin. The web container is static; its API and WebSocket URLs are fixed at image build time. The API container uses runtime `DATABASE_URL`, `JWT_SECRET`, `PORT`, and `WEB_ORIGIN`; optional OpenAI settings stay in the API environment.

The Dockerfile has not been built in this environment because Docker is unavailable. Verify the generated client and engine files in the final API image before deployment. Use a no-query `PrismaClient` construction/disconnect smoke check; do not treat it as a database connectivity test.

Production API settings should include `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `PORT`, and `WEB_ORIGIN`; OpenAI values are optional. Set `ENABLE_DEMO_SIMULATOR=true` to maintain the required `demo` match. Set `ENABLE_LIVE_MATCH_RECOVERY=true` separately only if every persisted LIVE match should resume. The simulator registry is process-local, so use one API replica while simulators are enabled; sequence allocation is transaction-locked, but simulator leadership is not distributed.

## Security and known limitations

- Prisma stays at 6.19.3; the four high npm audit findings remain in the Prisma CLI/config development dependency chain. Excluding dev dependencies from the API runtime image reduces runtime exposure but does not fix the findings or remove them from build/migration stages.
- With `OPENAI_API_KEY`, chat uses OpenAI's `omni-moderation-latest` moderation endpoint. If the configured provider errors, times out or is unconfigured in production, the API rejects the message with 503 and does not store or broadcast it. Development may opt into local link/repetition/blocklist fallback; it is not comprehensive moderation.
- Chat rate limiting is in memory and per API process; it is not shared across replicas.
- Simulator, sequence-lock and persistence behavior have not been tested against the production/Neon database.
- The AI provider path has timeout/error fallback code. Live provider behavior requires an API key/model and was not tested here; local fallback works without paid calls.
- Per-ball AI commentary uses the provider to select one complete sentence from server-generated, verified delivery candidates. The model cannot return new names, scores or events. Commentary enrichment is asynchronous after persistence/broadcast; provider errors leave the marked fallback in place. Live provider behavior still needs credential-backed verification.
- No browser automation was available, so responsive layout and assistive-technology behavior still need manual browser verification.
- Wicket toasts are shown while the match page is open. The project does not implement service-worker or background push notifications.
- The simulator uses demo player names, supports wides/no-balls/byes/leg-byes, and does not model a tie-break innings or combined no-ball-plus-bye extras.
- No public deployment was performed.
