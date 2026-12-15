# Titan Clash agent service

Multi-agent CPU tactics for Titan Clash. Three agents hand off in a bounded feedback/revision loop:

1. **Analyst** – calls a deterministic tool (`computeMetrics`) on anonymous match telemetry, then explains what it sees (each finding cites metric ids M1..M11).
2. **Tactician** – proposes a strategy (mode + clamped AI knobs) for the CPU.
3. **Reviewer** – runs code checks (`validateStrategy`, `verifyAgainstEvidence`) and an LLM verdict. Code-found problems always override an LLM "approve". Rejections send feedback + the previous proposal back to the Tactician.

Stopping/recovery: max 3 revisions, 8 s deadline, 1 retry per model call, then **fallback** (HTTP 200, `strategy: null`) and the game keeps its default AI. The model never runs in the real-time loop; the game's `FighterAI` executes the strategy at full speed.

## Run
```
npm install
npm test                 # offline, uses the mock model, no API key needed
npm start                # http://localhost:8787  (LLM_PROVIDER=mock by default)
```
Real model (only after tests pass): `LLM_PROVIDER=gemini GEMINI_API_KEY=... GEMINI_MODEL=... MAX_LLM_CALLS=40 npm start`

## Secrets
* The API key is read **only** from the server environment (`GEMINI_API_KEY`). It is sent only in a request header, is non-enumerable on the adapter object, and is never logged, returned, or placed in browser code. Copy `.env.example` to `.env` locally; `.env` is git-ignored.
* `MAX_LLM_CALLS` caps real model calls per process (testing budget). Rate limit: 12 requests/min/IP. Body limit 32 kB.
* Logs record status/revision counts only, never telemetry bodies.

## API
`POST /api/strategy` `{ "telemetry": { events:[{t,kind,actor,attack?,damage?}], fighters:{player:{health,maxHealth,ultimate},cpu:{...}}, windowSec, round, phase } }`
-> `{ status: "approved"|"fallback", strategy, reason, revisions, llm, trace }`. `GET /health`.

## Environment
`PORT` (8787), `LLM_PROVIDER` (mock|gemini), `GEMINI_API_KEY`, `GEMINI_MODEL`, `MAX_LLM_CALLS`, `ALLOWED_ORIGINS` (comma list).
