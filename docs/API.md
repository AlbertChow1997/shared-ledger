# REST API guide

[Project scope](../README.md) · [OpenAPI 3.1](../openapi.yaml) · [Monitoring contract](MANOLO.md)

Version 0.1.0 is a proposed implementation contract. Import the YAML into an OpenAPI 3.1-compatible client to inspect all request and response schemas. The paths in the tables are relative to the indicated server. All examples use synthetic data.

## 1. Calling conventions

| Audience | Base URL | Authentication |
| --- | --- | --- |
| Browser | `http://127.0.0.1:8080/api/v1` | User bearer token except registration and login |
| App calling Python | `http://model:8000` | Dedicated model bearer token |
| Internal monitor or reviewer | `http://app:8081` | Separate monitor and audit bearer tokens |

Use HTTP only on the isolated local demo with synthetic data. Require HTTPS for real credentials or network access. Keep the two internal servers off the public listener and reject user tokens on them. Use `Content-Type: application/json` for JSON bodies. Responses use JSON except 204. Return `Cache-Control: no-store` on sensitive responses. Generate a unique server-side `X-Request-Id` for each attempt, including failures, and forward it to internal services.

- IDs are opaque, case-sensitive strings of 1–64 ASCII letters, digits, underscores or hyphens. Derive the actor from the session. Reject unknown request fields.
- Dates use YYYY-MM-DD in Europe/Dublin. Timestamps use RFC 3339 UTC. Reject future expense dates and future report cut-offs.
- Money uses integer EUR cents. An expense ranges from 1 to 100,000,000 cents. Never round with binary floating-point arithmetic.
- For group-bound calls, check membership on every request and scope database lookups by group. Return 404 for inaccessible groups and cross-group entry IDs. A member lacking an owner privilege receives 403.
- Send a new UUID in `Idempotency-Key` for each intended group creation, expense or settlement. Reuse it for retries of the identical payload. Store a digest of canonical JSON with the caller, method and path. Within 24 hours replay the original success status and body with `Idempotency-Replayed: true` before checking stale versions. Changed payloads with the same key return 409. Log each attempt.
- Use `limit` from 1 to 100, default 20. Treat cursors as opaque. Bind each to the caller, resource, filters and initial upper bound. Return `nextCursor: null` on the last page. Never use a cursor to bypass authorisation.

## 2. Identity, groups and home

| Method and path | Request | Success |
| --- | --- | --- |
| POST /auth/register | Register with email, displayName and password | 201 Me |
| POST /auth/login | Login with email and password | 200 Session |
| DELETE /auth/session | Current bearer token | 204 |
| GET /me | — | 200 Me |
| PUT /me/default-group | DefaultGroup with groupId | 200 Me |
| GET /home | Optional groupId query | 200 Home |
| GET /groups | — | 200 Groups |
| POST /groups | NewGroup with name and idempotency header | 201 Group |
| GET /groups/{groupId} | — | 200 Group |
| POST /groups/{groupId}/invitations | Owner only, no body | 201 Invitation |
| POST /memberships | Join with inviteToken | 201 Group |

### Credentials

Normalise email by trimming and lowercasing. Enforce uniqueness. Accept passwords of 15–128 characters, preserve spaces and never truncate. Hash on the server with Argon2id and a fresh random salt per user. Start at 19 MiB, two iterations and parallelism one. Store only the encoded hash with its salt and parameters. Verify using the library and rehash on sign-in when parameters change. See [OWASP guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

Issue a random 256-bit opaque session token, retain only its SHA-256 digest and expire it after 60 minutes. Check expiry and revocation on every call. Keep the browser token in memory. A reload may require signing in again. Rate-limit authentication attempts by source and account, and return a generic 401 on login failure. Never echo passwords or record credentials in logs.

Example login response with a placeholder token follows.

```json
{
  "accessToken": "REDACTED_EXAMPLE",
  "tokenType": "Bearer",
  "expiresAt": "2026-12-10T13:00:00Z",
  "user": {"userId":"u2","displayName":"Ben","defaultGroupId":"g1"}
}
```

### Invitations and initial state

Generate a random 256-bit invitation, return it once and store a digest. Share it out of band. Expire after 24 hours and consume atomically. Reject an unknown, expired or used token with 404 and an existing membership with 409. Reissuing an invitation generates a distinct token. Never put tokens in URLs.

When membership is empty, the Home result is as follows.

```json
{"groups":[],"defaultGroupId":null,"activeGroupId":null,"balances":null,"recent":[]}
```

After login call `GET /home`. Selecting a group calls `GET /home?groupId=g1`. Saving a preference calls `PUT /me/default-group` with `{"groupId":"g1"}`. Keep defaultGroupId and activeGroupId distinct. On a group switch discard pending responses for the old group.

## 3. Expenses, history and settlement

| Method and path | Request | Success |
| --- | --- | --- |
| POST /groups/{groupId}/expenses | NewExpense and idempotency header | 201 Expense |
| GET /groups/{groupId}/entries | Optional type, cursor and limit | 200 LedgerPage |
| GET /groups/{groupId}/entries/{entryId} | — | 200 Expense or Settlement |
| GET /groups/{groupId}/balances | — | 200 Balances |
| POST /groups/{groupId}/settlements | NewSettlement and idempotency header | 201 Settlement |
| GET /groups/{groupId}/insights | Optional asOf date | 200 Insight |

The [ledger fixture](../examples/ledger.json) contains complete requests and responses for the following sequence. Use the actual IDs and current version returned by the server. These local examples assume two invitations have been redeemed and the group version is 2. Set ALICE_TOKEN and BEN_TOKEN from their respective logins in the current shell.

### Alice pays for everyone

```bash
BASE=http://127.0.0.1:8080/api/v1
curl -sS "$BASE/groups/g1/expenses" \
  -H "Authorization: Bearer $ALICE_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 4d69f77a-a1cf-45bc-8ab6-a1ea06440966' \
  -d '{"title":"Groceries","category":"GROCERIES","amountMinor":1000,"occurredOn":"2026-12-08","expectedVersion":2}'
```

Omit participantIds to include all members at the expected version. Reject null, an empty array, duplicate IDs and non-members. The response includes the payer, immutable shares and version 3. A changed roster invalidates an old preview.

### Ben selects two passengers

```bash
curl -sS "$BASE/groups/g1/expenses" \
  -H "Authorization: Bearer $BEN_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 52bd8485-997b-4ce0-84aa-1b9c9b23c28e' \
  -d '{"title":"Bus","category":"TRANSPORT","amountMinor":400,"occurredOn":"2026-12-09","participantIds":["u1","u2"],"expectedVersion":3}'
curl -sS "$BASE/groups/g1/balances" -H "Authorization: Bearer $BEN_TOKEN"
```

```json
{
  "groupId":"g1","version":4,"currency":"EUR",
  "debts":[
    {"fromUserId":"u2","toUserId":"u1","amountMinor":133},
    {"fromUserId":"u3","toUserId":"u1","amountMinor":333}
  ],
  "myPayableMinor":133,"myReceivableMinor":0
}
```

Debts contain positive net obligations only. Sum outgoing debts for myPayableMinor and incoming debts for myReceivableMinor. Keep different counterparties separate. Sort entries by descending group version, including both EXPENSE and SETTLEMENT unless a type filter is specified.

### Ben settles with Alice

```bash
curl -sS "$BASE/groups/g1/settlements" \
  -H "Authorization: Bearer $BEN_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: 5de82e73-129e-48aa-81bb-e87f494a9774' \
  -d '{"toUserId":"u1","expectedVersion":4,"expectedAmountMinor":133}'
```

```json
{
  "type":"SETTLEMENT","entryId":"e3","groupId":"g1","version":5,
  "createdAt":"2026-12-10T12:00:00Z","createdBy":"u2","currency":"EUR",
  "fromUserId":"u2","toUserId":"u1","amountMinor":133
}
```

The server derives the debtor and recomputes the full net amount. The expected amount is a confirmation guard. Reject self-payment and invalid members with 422. Return 409 on zero debt, reversed direction, a changed version or a changed amount. Refresh the balance and ask for fresh confirmation. Replaying a committed request with its original key must still return the original result. A new key cannot clear the same debt twice.

### Reports

Use `GET /groups/g2/insights?asOf=2026-12-10` for the separate synthetic report group. Default asOf to the local date. Use occurredOn through asOf for the pinned ledger version, including backfilled expenses. An expense can carry an optional stable group-local recurringKey such as `internet`. Suggest existing keys in the form. A one-off purchase needs no key.

The [monitoring guide](MANOLO.md) defines the prediction, dates and fallback. An unavailable model still returns 200 with mode TOTALS_ONLY when the ledger can be read. An unavailable ledger returns 503. Display a missing-data warning whenever mode is TOTALS_ONLY.

## 4. Private endpoints

| Server | Method and path | Request | Success |
| --- | --- | --- | --- |
| model | GET /internal/v1/health | Model token | 200 Health |
| model | POST /internal/v1/inferences | Model token, InferenceInput | 200 ModelOutput |
| app:8081 | POST /internal/v1/model-checks | Monitor token, CheckRequest | 201 Check |
| app:8081 | GET /internal/v1/model-checks/latest | Monitor token | 200 Check, 404 before first run |
| app:8081 | GET /internal/v1/audit-events | Reviewer token, filters | 200 AuditPage |

A completed check can report FAIL even when its HTTP status is 201. For the audit endpoint, filter by actorId, requestId, inclusive from and exclusive until in UTC. Reject inverted time ranges with 422. Use limit and cursor. Order by descending (at, eventId). Audit the reviewer query after taking the page snapshot. A reviewer can read events only. Never expose a filesystem path or a raw log download to a client.

### Security audit files

Record one event per server-observed action, including reads, group switches, failed login, access denials, retries and internal reviews. Instrument the request boundary so malformed and rejected requests are covered. Purely local UI toggles have no server action. Use operationId as action and a safe fallback such as rejectedRequest when routing fails.

Write one JSON object per line to `/var/log/ledger/audit-YYYY-MM-DD.jsonl` on a persistent volume, rotating at UTC midnight. A successful write produces an event in the same transaction. Reads and failures append their own independent events. Export pending events in order, flush before marking exportedAt and deduplicate by eventId after a crash. If the file is temporarily unavailable, retain queued events and raise an alert. If durable audit storage fails, reject new mutations. Use a protected emergency local spool for attempted requests during a database outage. Report any gap if both paths fail.

```json
{"eventId":"ev3","requestId":"req3","at":"2026-12-10T12:00:00Z","actorId":"u2","action":"settlePair","groupId":"g1","resourceId":"e3","outcome":"SUCCESS","httpStatus":201,"durationMs":18}
```

Use null for unknown actors or unavailable IDs. Allowlist fields, encode safely and exclude raw bodies, emails, passwords, hashes, tokens, invitation codes, bill titles and financial amounts. Restrict file permissions to the exporter and authorised reviewers. Start with 30 days of local retention for exported events and files, subject to team review. Never purge unexported events. Ordinary files are mutable by host administrators. Add protected off-host storage before relying on them as forensic evidence.

## 5. Error handling

```json
{"code":"STALE_VERSION","message":"Refresh balances and confirm the amount again.","requestId":"req4"}
```

| Status | Example code | Client response |
| --- | --- | --- |
| 400 | INVALID_REQUEST | Fix the payload, cursor or required header. |
| 401 | INVALID_CREDENTIALS | Sign in again or correct the service credential. |
| 403 | FORBIDDEN | Disable the privileged action. |
| 404 | NOT_FOUND | Return to a visible group or request another invitation. |
| 409 | STALE_VERSION, DEBT_CHANGED, NO_DEBT, KEY_REUSED, ALREADY_EXISTS | Reconcile existing state before making a new attempt. |
| 422 | INVALID_PARTICIPANTS, INVALID_AMOUNT, INVALID_DATE | Highlight the relevant form input. |
| 429 | RATE_LIMITED | Wait before retrying. |
| 503 | STORAGE_UNAVAILABLE | Retry with the same key where supported. |

## 6. Integration tests

1. Submit identical concurrent settlement calls, then repeat with different keys. Exactly one ledger record must survive. The second distinct key must conflict.
2. Start an all-member split and admit a new member before submission. Require a refreshed preview. Prior bills retain their original shares.
3. Read a different group's entry through a valid group's URL. Expect 404 and a denied audit event. Try a user token on each private route and verify rejection.
4. Insert an expense between history pages. The original cursor should skip the new entry and avoid duplicates. Refresh to see the new version.
5. Stop the model and repeat the ledger walkthrough. Stop the file exporter, recover it and reconcile event IDs against the durable queue.
