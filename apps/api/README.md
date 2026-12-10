# apps/api

Fastify + TypeScript service for Shared Ledger. It implements the identity, group, ledger and audit parts of [`openapi.yaml`](../../openapi.yaml) as described in [`docs/API.md`](../../docs/API.md).

| Listener | Default | Who calls it |
| --- | --- | --- |
| Public API | `127.0.0.1:8080/api/v1` | Browser, with a user session token |
| Private ops | `127.0.0.1:8081/internal/v1` | Monitor and audit reviewer, each with its own service token |

## Run it

Requires Node.js 24+ and a MongoDB **replica set** (transactions need one).

```bash
npm install
cp .env.example .env          # then edit the tokens

# If Docker isn't available, start a throwaway replica set (data is discarded on exit):
npm run db:dev                # in a second terminal

npm run dev                   # watches src/, reads .env
```

For model insights, also run [`services/model`](../../services/model) and set `MODEL_BASE_URL=http://127.0.0.1:8000` in `.env`. Seed demo data with `node scripts/seed-demo.mjs`.

Other scripts: `npm test` (60 tests, runs its own in-memory replica set and a fake model), `npm run typecheck`, `npm run build && npm start`.

On startup the app waits for a writable primary, creates indexes and only then opens the listeners.

## What's implemented

| Area | Routes | Notes |
| --- | --- | --- |
| Identity | `POST /auth/register`, `POST /auth/login`, `DELETE /auth/session`, `GET /me`, `PUT /me/default-group` | Argon2id (19 MiB, t=2, p=1), rehash on login if the parameters change. 256-bit opaque session tokens; only the SHA-256 digest is stored; 60 min expiry. Login is rate-limited by source and by account, and unknown accounts and wrong passwords get the same 401. |
| Groups | `GET/POST /groups`, `GET /groups/{id}`, `POST /groups/{id}/invitations`, `POST /memberships`, `GET /home` | Only the owner invites. Invitations are single-use, stored as a digest and expire after 24 h. Joining consumes the invitation and updates the roster, version and first default group in one transaction. |
| Ledger | `POST /groups/{id}/expenses`, `GET /groups/{id}/entries[/{entryId}]`, `GET /groups/{id}/balances`, `POST /groups/{id}/settlements` | Integer cents, ASCII-ordered equal split, a share snapshot stored with each expense, balances replayed from entries, pairwise offsets only. A settlement clears the full server-computed debt and is guarded by `expectedVersion` and `expectedAmountMinor`. |
| Insights | `GET /groups/{id}/insights[?asOf]` | Exact 30-day totals from the pinned ledger version (settlements excluded). Only pseudonymous dates (`s1`, `s2`, …) and aggregates go to the model. The live output is validated for shape, known IDs, dates in the current month, and a narrative consistent with the totals. Any failure degrades to `TOTALS_ONLY` with `UNAVAILABLE`, `TIMEOUT`, `INVALID_OUTPUT` or `PROBE_FAILED`. Ledger routes never wait on the model. |
| Model monitoring | `POST /internal/v1/model-checks`, `GET /internal/v1/model-checks/latest` (8081, monitor token) | [`src/monitoring/`](src/monitoring): `ModelMonitor` port, `LocalMonitor` (health check plus the six `examples/monthly-v1.json` cases through the real inference endpoint, compared as full outputs) and a `ManoloMonitor` stub (`UNKNOWN` / `NONE` / `PROVIDER_NOT_CONFIGURED`). Checks run on startup, every `MONITOR_INTERVAL_MS`, when a new model version is seen, after an invalid live response, and on demand. A `WRONG_OUTPUT` failure quarantines reminders for that version until a fresh pass. An outage does not quarantine. Evidence that is missing, older than 10 min or for another version counts as `UNKNOWN`. |
| Audit | `GET /internal/v1/audit-events` (8081) | One event per request, including 401/404/malformed/unrouted. Successful writes commit their event in the same transaction. A background exporter writes `audit-YYYY-MM-DD.jsonl`, fsyncs and then marks the events exported, deduplicating by `eventId` after a crash. Events are allowlisted: no bodies, emails, tokens, titles or amounts. |

All writes go through [`runMutation`](src/services/mutation.ts). Inside one transaction it checks membership, then looks for a committed replay (`Idempotency-Key`, kept 24 h), then runs the version check and writes, then stores the idempotency record and the audit event.

## Not done yet

- `compose.yaml` and the app Dockerfile (the model has one in `services/model`).
- A real MANOLO adapter: blocked until the organisers publish an SDK or wire spec. Replace [`ManoloMonitor`](src/monitoring/manolo.ts) then.
- `peakRssKiB` is always `null`, and the workshop latency and memory measurements have not been taken.

## Design choices worth knowing

- **IDs** are `prefix_` plus an ObjectId hex string (for example `u_6758…`). They sort in creation order, so in the README walkthrough Alice, who registers first, gets the extra cent.
- **422 versus 400.** Schema violations (wrong type, unknown field, missing header) return 400. The rules `docs/API.md` lists as 422 (amount range, empty, duplicate or non-member participants, impossible or future dates, self-settlement) are checked in the handlers.
- **Cursors** are HMAC-signed. Each one is bound to the caller, group, filters and the version or time the first page was read, so entries added later never appear on later pages. Set `CURSOR_SECRET` if cursors should survive a restart.
- **Audit outages.** If an audit insert fails for a read, the event goes to `AUDIT_DIR/emergency-spool.jsonl` and an `ALERT` is logged. A write whose audit insert fails rolls back.
