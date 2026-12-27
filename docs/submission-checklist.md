# Krikbuzz Live submission checklist

## Mandatory requirements M1–M7

| Requirement | Status | Evidence | Remaining verification or work |
|---|---|---|---|
| **M1 Authentication and roles** | **PASS** | Automated HTTP tests cover signup/login, invalid tokens and Fan/Admin authorization. Signup creates Fans; match creation is Admin-only. | Persisted auth and administrator provisioning were not tested against Neon. |
| **M2 Scoring** | **PARTIAL** | Automated unit tests cover batter runs, wides, no-balls, byes, leg-byes, extras, wickets and legal-ball outcomes. Scoreboard totals use total runs and legal-ball counts. Source inspection confirms innings one ends at 120 legal balls or 10 wickets; innings two also ends on target. | No Neon scoring/innings-transition test was performed. Combined no-ball plus bye/leg-bye extras are not modeled. |
| **M3 WebSocket realtime and replay** | **PASS** | Local HTTP/WebSocket integration tests use mocked persistence and cover multiple clients, ordered replay, replay/live overlap, malformed cursors and commentary update delivery during replay. | No Neon-backed or browser reconnect test was performed. |
| **M4 Predictions and leaderboard** | **PASS** | Automated tests cover authorization, duplicate rejection, locking after an over starts, bucket scoring, partial final over, idempotent settlement and leaderboard aggregation. | Persistence behavior was not tested against Neon. |
| **M5 Chat and AI moderation** | **PARTIAL** | The configured OpenAI Moderation API path is covered by a local mock server. Flagged messages return 422; configured provider failure or missing production provider returns 503. Rejected messages are not stored/broadcast, and reservations are released. | OpenAI was not tested with real credentials. Development can use the small local fallback; it is not comprehensive abuse detection. The limiter is in memory and per process. |
| **M6 AI commentary and Ask the Match** | **PARTIAL** | Each newly simulated ball gets persisted factual fallback commentary before broadcast. With OpenAI configured, the model selects a complete one-line sentence from fact-bound server candidates; response validation rejects anything outside that set. Enrichment is async and uses compare-and-set persistence. Regression tests resolve later ball commentary before earlier ball commentary and assert each update stays attached to its own sequence. Ask the Match reads one repeatable-read snapshot and returns its sequence cursor. | No live OpenAI call was performed. Existing historical commentary was not checked or backfilled. Combined extra types are not modeled. |
| **M7 Frontend and accessibility** | **PARTIAL** | Responsive CSS, loading/empty/error states, reconnect status, focus styles, labels and live regions were inspected; frontend production build passes. Frontend state tests cover immediate score projection, stale scoreboard rejection, ordered ball recovery, commentary merge and in-app wicket-toast deduplication. | No browser automation tool was available. Desktop, mobile, screen-reader and manual reconnect checks remain unperformed. |

Statuses reflect the checked-in implementation and automated evidence. They are not claims of live Neon or OpenAI verification.

## Verification commands

Run from the repository root:

```powershell
npm.cmd test --workspace=apps/api
npm.cmd test --workspace=apps/web
npm.cmd run typecheck
npm.cmd run build
```

The API suite exercises real local HTTP and WebSocket routes with mocked Prisma persistence and local mock provider servers. It is not a PostgreSQL/Neon integration suite. Do not point tests or migrations at a production database.

## In-app wicket toasts

- Incoming wicket ball events show an in-app toast automatically, with no browser permission prompt. Duplicate match/sequence wicket events are suppressed, and the toast dismisses after five seconds.
- Toasts appear while the website is open. No service worker or background push system is configured.

## Runtime and demo configuration

- API runtime requires `DATABASE_URL` and `JWT_SECRET`. `PORT` and `WEB_ORIGIN` are optional.
- `OPENAI_API_KEY`, `OPENAI_MODEL` and `OPENAI_TIMEOUT_MS` configure Ask the Match and commentary. The key is API-side only.
- `CHAT_MODERATION_ALLOW_LOCAL_FALLBACK` controls the development-only local moderation fallback. It defaults on outside production; set it to `false` to fail closed without the provider. Production always rejects chat with HTTP 503 when AI moderation is unavailable.
- `ENABLE_DEMO_SIMULATOR=true` explicitly enables the exact `demo` match in production. Development defaults on; production defaults off. `ENABLE_LIVE_MATCH_RECOVERY=true` separately resumes all persisted LIVE matches.
- Simulator registry protection is per API process. Run one API replica while simulators are enabled. Sequence allocation uses a PostgreSQL transaction-scoped advisory lock.
- The demo uses a 1000ms simulator interval and increments its innings cycle when a completed demo restarts. Existing balls and match-wide sequence history are preserved.

## Remaining limitations

- No Neon database was accessed for this verification. Simulator timing, advisory lock behavior, scoring persistence and production data state have not been newly checked.
- No real OpenAI credentials were used. Moderation and commentary provider behavior were exercised only through mocks.
- No browser or assistive-technology run was performed. Use the manual checklist in the final submission report.
- In-app toast display and responsive placement still need manual browser verification; automated tests cover its event and deduplication logic.
- Chat rate limits are process-local and do not coordinate multiple API replicas.
- The simulator uses demo player names and does not model combined no-ball plus bye/leg-bye extras or a tie-break innings.
- The original assignment rubric is not checked into this repository; this matrix follows the M1–M7 project checklist and the requirements supplied in the task. Optional G1/G2/bonus details were not available and no optional features were added.
