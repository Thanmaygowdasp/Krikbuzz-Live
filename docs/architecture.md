# System architecture

```mermaid
flowchart LR
  Browser[React + Vite static app] -->|REST /api| API[Express API]
  Browser -->|WebSocket /ws| API
  API -->|Prisma Client 6.19.3| DB[(PostgreSQL / Neon)]
  API -. optional intent classification .-> LLM[OpenAI Responses API]
  API -->|stored events| Browser
```

The API persists users, matches, deliveries, predictions and chat. Scoreboard and Ask the Match values are derived from stored deliveries. The WebSocket server replays balls whose sequence is greater than the client's `since` value, then broadcasts live ball and chat events. The frontend polls scoreboard/match/leaderboard data and merges ball events by sequence to tolerate overlapping REST and WebSocket updates.

```mermaid
erDiagram
  User ||--o{ Prediction : submits
  User ||--o{ ChatMessage : writes
  Match ||--o{ Ball : contains
  Match ||--o{ Prediction : receives
  Match ||--o{ ChatMessage : contains
```

The project has two Prisma migrations already checked in. This document does not change them. Prisma Client is generated into the default workspace `node_modules/.prisma/client` location with the pinned Prisma CLI. Production packaging must retain that generated directory and native engine files.

## Process model

The API simulator registry prevents duplicate intervals per match **inside one API process**. In development, both demo startup and recovery of persisted LIVE matches are on by default. Production defaults both off: `ENABLE_DEMO_SIMULATOR=true` starts/resumes only the required `demo` match, while `ENABLE_LIVE_MATCH_RECOVERY=true` separately resumes all persisted LIVE matches. A completed demo starts another cycle by setting its status to LIVE, resetting its current innings and incrementing `currentInningsCycle`; old balls, predictions, chat and sequence values remain stored. Matches created through the admin endpoint start a simulator on the process handling that request. There is no distributed simulator leader election; run one API replica while simulators are enabled.

The web build is static and can be served separately. Configure `VITE_API_URL` and `VITE_WS_URL` at frontend build time; these values are public and embedded in the bundle. API secrets stay server-side.
