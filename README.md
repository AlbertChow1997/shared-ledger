# Shared Ledger

**A local expense-sharing demo for the CeADAR MANOLO Innovation Lab**  
Design version 0.1.0 · 10 December 2026 · CPU only · 16 GB laptop

Three flatmates share a grocery bill. Two take the bus. Everyone can see both entries, but only the passengers split the fare. When the usual broadband bill is missing, the app explains why it may be overdue and asks the flatmates to check. Only a person can add an expense or confirm a settlement.

[REST API guide](docs/API.md) · [OpenAPI 3.1 contract](openapi.yaml) · [Model and MANOLO integration](docs/MANOLO.md) · [Ledger example](examples/ledger.json) · [Model examples](examples/monthly-v1.json)

> **What is ready**  
> The design, API contracts and synthetic suite ([`examples/monthly-v1.json`](examples/monthly-v1.json)) are here, along with working code: the API ([`apps/api`](apps/api)), a first web UI ([`apps/web`](apps/web)), the Python model service ([`services/model`](services/model)) and local model monitoring. Each folder's README explains how to run it. Still to do: `compose.yaml` and the app container, a real MANOLO adapter (no organiser spec yet), `examples/ledger.json` and `examples/check.py`. Resource limits and acceptance thresholds are proposed targets. No live performance results are claimed.

![Shared Ledger project structure: the repository tree on the left; on the right the browser, the API with its public :8080 and private :8081 listeners, MongoDB, the Python model service and the audit volume](project-structure.svg)

## Start here

Copy the contents of this folder into the repository root. Run the following command with Python 3.10 or later. It uses only the standard library and requires no credentials.

```bash
python3 examples/check.py
```

The check recalculates shares, debts, settlement and six forecast examples. Use the same examples to test the services once they exist. A passing offline check provides evidence about the examples only.

## Demo walkthrough

| Step | Action | Expected result |
| --- | --- | --- |
| 1 | Alice creates Dublin Flat. Ben and Chloe join with separate invitations. | Each sees the flat as their first default group. A selector sits at the top of the home page. |
| 2 | Alice records €10.00 for groceries and accepts the default split. | Alice takes €3.34, Ben €3.33 and Chloe €3.33. |
| 3 | Ben records a €4.00 bus fare. He expands the list and selects Alice and himself. | Chloe can read the entry and owes nothing for the fare. Ben now owes Alice €1.33. Chloe owes Alice €3.33. |
| 4 | Ben pays Alice offline and confirms “Settle €1.33 with Alice”. | Ben owes Alice zero. Chloe still owes €3.33. The ledger contains two expenses and a new settlement. Spending remains €14.00. |
| 5 | Switch to a second seeded group with broadband entries on 5 September, 5 October and 5 November. View the report on 10 December. | The report flags the potential omission and shows the expected date, grace period and history count. |
| 6 | Add the December broadband bill. Then disconnect the model. | The reminder disappears after the new entry. During an outage, spending totals, new entries and settlements still work. The UI says reminders are unavailable. |

For a trustworthiness demonstration, make a test double return an incorrect reminder while its health endpoint stays green. Show how a failed prediction check disables reminders without interrupting the ledger.

## Product rules

| Area | Behaviour for the first release |
| --- | --- |
| Identity | Register with email, display name and password. Sign in separately and revoke the current session on logout. |
| Membership | The creator owns the group and issues one-time invitations. A user can join several groups. The first group created or joined becomes the default. |
| Home | Show “Create or join a group” when empty. Otherwise show my payable and receivable amounts and the ten latest entries. Switching groups is temporary until the user selects “Make default”. |
| Expenses | The signed-in user pays. Default to everyone. Expand a member list for a subset and preview each share before saving. The payer may be excluded. |
| Visibility | Tell invitees that all current members can read the full history, including entries before they joined and expenses they did not share. Keep email addresses and audit records private. |
| Settlement | Only the debtor can confirm that they have paid a specific creditor in full offline. The app records the declaration without moving funds or verifying receipt. |
| Insights | Sum group spending over 30 local calendar days. Check recurring bills against the current calendar month. Show reminders for human review and never create entries automatically. |
| Oversight | Record user actions for security review. Track model readiness, prediction quality and resource use separately. |

The demo uses EUR, Europe/Dublin, equal splits and an append-only ledger. Defer partial payments, currency conversion, debt simplification across people, member removal, editing and deletion. Reversal entries, creditor acknowledgement and reminder feedback are useful follow-ups.

## Deployment

```mermaid
flowchart TD
    UI["Browser"] -->|"REST / JSON"| App["app · Node.js and TypeScript"]
    App -->|"MongoDB driver messages"| DB["mongo · single-node replica set"]
    App -->|"Minimal JSON messages"| AI["model · Python"]
    App -->|"Audit events"| Log["Persistent audit volume"]
    Monitor["Local monitor or MANOLO adapter"] -->|"Private checks"| App
```

Run three long-lived containers with Docker Compose. Build the React and Vite frontend once and serve its static assets from Fastify. The app process hosts the monitoring adapter and the background audit exporter.

| Service | Proposed implementation | Initial memory limit | Network boundary |
| --- | --- | --- | --- |
| app | Node.js LTS, TypeScript, Fastify, official MongoDB driver | 768 MiB | Publish 127.0.0.1:8080 only. Keep 8081 private for operations. |
| mongo | MongoDB replica set rs0, persistent data volume | 1,536 MiB | Only app can reach 27017 on the data network. Start with a 0.5 GiB WiredTiger cache. |
| model | Python, FastAPI, one Uvicorn worker, standard-library statistical model | 512 MiB | Only app can reach 8000 on the inference network. Start with one CPU core. |

The proposed limits total **2.75 GiB**, excluding the host, Docker VM, builds and browser. Measure the demo with `docker stats --no-stream` before tuning. Limit concurrent inference and password hashing to keep interactive requests responsive.

### Messages and configuration

App and model exchange synchronous HTTP/JSON messages. The MongoDB driver carries BSON messages. A durable queue of pending audit events in MongoDB lets the app export logs asynchronously. This keeps the local stack to three services. If the event requires a message broker, replace the inference transport with request and reply topics, correlate by request ID and expire late replies.

Set `MONGODB_URI` with `replicaSet=rs0`, `MODEL_BASE_URL=http://model:8000`, `MODEL_TIMEOUT_MS=2000`, `MONITOR_PROVIDER=local` and `AUDIT_DIR=/var/log/ledger`. Inject database credentials and separate service tokens through local secrets. Give Python only its own service credential. Keep secrets, live logs and volumes out of Git.

Enable database authentication and internal replica-set authentication. Initialise rs0, wait for a writable primary, create indexes and then enable ledger routes. Model readiness is independent. A single-node replica set supports the transaction design for the demo and offers no redundancy.

## Ledger invariants

Store integer cents. Sort participant IDs in ascending ASCII order. For amount M and n participants, allocate floor(M / n) cents to each and one extra cent to the first M mod n IDs. A zero-cent share is valid. Reject empty, repeated or out-of-group participants and non-positive totals. Store a snapshot of the shares so new members never change past allocations.

Each non-payer owes their share to the payer. Offset opposing debts within the same pair only. A settlement subtracts the full confirmed debt. Replay entries in ascending group version to reconstruct balances.

- Ben owes Alice 333 − 200 = 133 cents. His €1.33 settlement brings that pair to zero.
- Chloe still owes Alice 333 cents. Total group payables always equal total receivables.
- Shares add up to the expense. Settlements never enter spending totals, category rankings or recurring-bill histories.

### MongoDB collections

| Collection | Fields and constraints |
| --- | --- |
| users, sessions | Unique emailNormalized, passwordHash and defaultGroupId. Sessions store tokenDigest, userId, expiresAt and revokedAt. TTL cleanup supplements application expiry checks. |
| groups | _id, ownerId, indexed memberIds, currency and version. Start at 0. Increment on a new member, expense or settlement. |
| invitations | Unique tokenDigest, groupId, expiresAt and usedAt. Consume once with a conditional update. |
| entries | Both entry types share a unique (groupId, version) index. Also index (groupId, type, occurredOn). Expose _id as entryId. |
| idempotency | Unique (actorId, method, path, key). Retain canonical request digest, result and expiry for 24 hours. |
| auditEvents | Unique eventId. Index (at, eventId) and requestId. Track file delivery through exportedAt. |
| modelChecks | checkId, checkedAt, source, modelVersion, case counts, latency and failure reason. Exclude real expenses. |

### Consistency under retries

In one MongoDB transaction, verify membership, check for a committed replay, compare expectedVersion and calculate amounts from the same snapshot. Update the group conditionally on its version. Commit the entry, idempotency record and audit event together. After a write conflict, check for a replay and otherwise reject a stale version with 409. Never silently settle a new amount. Joining consumes the invitation and updates the roster, version and first default group atomically.

For small groups, replay entries instead of storing a second mutable balance. Pin a group version for home and report reads. End the database transaction before calling the model.

## Suggested repository work plan

| Priority | Directory to add | Acceptance test |
| --- | --- | --- |
| P0 | `apps/api/` | Reproduce the ledger example with three accounts. Block outsiders and duplicate settlements. Export an audit trail. |
| P0 | `apps/web/` | Sign in, switch groups, select participants, preview a split and settle. Reload and verify the history. |
| P1 | `services/model/` | Pass the six synthetic examples, clear a reminder after backfill and preserve totals during outages. |
| P1 | `apps/api/src/monitoring/` | Distinguish readiness from incorrect output and missing evidence. Trace a request without exposing credentials. |
| P1 | `compose.yaml` | Start all three services, verify private ports and persistent volumes, measure memory and repeat with the model stopped. |

## Design references

- [CeADAR workshop brief](https://ceadar.ie/manolo-innovation-lab/) and [MANOLO project overview](https://ceadar.ie/projects/eu-projects/manolo-project/). The workshop specifies CC BY for the public slide deck. The team can choose a code licence separately.
- [MongoDB multi-document transactions](https://www.mongodb.com/docs/manual/data-modeling/enforce-consistency/transactions/).
- [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) and [security logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).
