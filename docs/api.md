# API reference

Base URL defaults to `http://localhost:4000`. JSON bodies use `Content-Type: application/json`. Protected routes require `Authorization: Bearer <JWT>`.

| Method/path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | No | Process health response. It does not check database connectivity. |
| `POST /api/auth/signup` | No | Create a Fan account. Signup validates name/email/password and hashes the password. |
| `POST /api/auth/login` | No | Verify credentials and return a seven-day JWT. Signup/login are limited to ten requests per IP per 15 minutes (process-local). |
| `GET /api/matches` | No | List matches. |
| `GET /api/matches/:id/balls?since=0` | No | Stored deliveries ordered by sequence, after the supplied sequence. |
| `GET /api/matches/:id/scoreboard?innings=1` | No | Runs, wickets, legal balls, overs, run rate and, for innings two, target/result fields. |
| `GET /api/matches/:id/leaderboard` | No | Sum points from scored predictions. |
| `POST /api/matches/:id/predictions` | Fan | Body: `{ "innings": 1, "over": 0, "bucket": "0-5" }`. Duplicate and locked submissions return conflict responses. |
| `GET /api/matches/:id/chat` | No | Read the latest 50 chat messages. |
| `POST /api/matches/:id/chat` | Fan | Body: `{ "text": "..." }`. Completed matches return 409; moderated content returns 422; provider outage with OpenAI configured returns 503 without storing/broadcasting; rate excess returns 429. |
| `POST /api/matches/:id/ask` | No | Body: `{ "question": "What is the run rate?" }`. Answers are composed from stored match data; unsupported data is refused. |
| `POST /api/matches/new` | Admin | Create a match and start its simulator. This route is registered by the API server. |

## WebSocket

Connect to `/ws?matchId=demo&since=0`. Ball events contain `type: "ball"` plus the persisted Ball fields and sequence. Chat events contain `type: "chat"` and a `message` object. On reconnect, the client should supply its last handled sequence; the server replays persisted deliveries in ascending sequence, buffers concurrent live events during replay, then forwards them without duplicate sequences. Malformed IDs/cursors and unknown matches close with WebSocket policy code 1008.

## Error conventions

Validation failures generally return 400; missing/invalid auth returns 401; role denial returns 403; missing resources return 404; duplicate/locked/completed match operations return 409; chat moderation returns 422; moderation provider outage returns 503; request limit returns 429. Health is process-only, not a readiness probe for PostgreSQL. Chat rate limiting is in-memory per API process, not shared across replicas.
