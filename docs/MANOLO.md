# Monthly insights and MANOLO integration

[Project scope](../README.md) · [API guide](API.md) · [Schemas](../openapi.yaml) · [Synthetic suite](../examples/monthly-v1.json)

**Integration status** — No organiser SDK or wire specification was supplied. Every route, type and threshold below is a project proposal. The local adapter can test our service independently. Only label a result MANOLO after a verified integration has produced it.

## 1. What the model does

The ledger computes exact totals. A lightweight seasonal median model estimates when a recurring bill usually appears. Python formats the spending summary from verified totals and returns structured reminders. This approach runs on CPU, needs no downloaded weights and keeps arithmetic reproducible. It detects a missing ledger entry. It cannot determine whether a provider has issued a bill or a flatmate has paid it.

**Time windows** — For a report on 10 December 2026, spending covers 11 November through 10 December inclusive. The current bill check covers 1–10 December. The model can also see up to six complete preceding months for recurring dates. Exclude settlements from all three windows. Use Dublin dates and calendar arithmetic across daylight-saving changes.

**Data flow**

1. The app pins the ledger version and sums expenses once per entry. Group by category, omit zero categories and sort by decreasing total, breaking ties alphabetically. Verify category totals sum to totalMinor.
2. Within each group, use an optional recurringKey such as `internet` for repeated bills. Map each key to a request-local series ID. Send only dates, categories and aggregate amounts. Keep the mapping in app memory. Expense titles, group and user IDs, individual amounts, raw logs and tokens stay outside the inference payload.
3. Python produces the narrative and findings. The app verifies the response against the expected format, totals, known IDs, dates and model version. Map findings back to group-local keys and discard the temporary mapping. Do not retain inference payloads.
4. The UI displays “Broadband usually appears around 5 December. No entry was found by 10 December. Check before adding it.” A person decides whether to add a bill. A backfilled expense with the same key clears the reminder on the next read.

### Forecast definition for seasonal-median-v1

For each series, collapse same-day duplicates and take the earliest occurrence per calendar month. Starting with the month immediately before asOf, walk backwards through consecutive months, stopping at the first gap or after six months.

- Fewer than three consecutive months or a day-of-month range greater than six days gives insufficient evidence. Count this series in insufficientSeries. Do not issue a finding.
- Otherwise fit the median day of the month, rounding a half day up. Clamp to the last day of the current month. Set graceDays to 3.
- Suppress the reminder if any occurrence exists in the current month through asOf. Otherwise flag only when asOf is strictly later than expectedOn plus three days. Sort findings by seriesId.
- An empty group returns zero totals, no findings and “No expenses in the last 30 days.” For non-empty groups, use the fixed English format shown in the fixtures. Use “1 expense” in the singular. Display category codes in title case and cents with exactly two decimal places.

**Limits** — The first version needs consistently tagged bills. It can miss renamed, untagged, quarterly and irregular charges. A grace period that crosses a month boundary can hide late-month omissions. A skipped month breaks the consecutive run. Show these limitations and prioritise carry-over checks and user feedback after the demo. Six synthetic cases cannot establish real-world precision or recall.

## 2. Worked inference

Send this request with the model credential to `POST http://model:8000/internal/v1/inferences`.

```json
{
  "asOf":"2026-12-10",
  "totals":{
    "fromDate":"2026-11-11","throughDate":"2026-12-10","currency":"EUR",
    "expenseCount":2,"totalMinor":1400,
    "categories":[{"category":"GROCERIES","totalMinor":1000},{"category":"TRANSPORT","totalMinor":400}]
  },
  "series":[{"seriesId":"s1","dates":["2026-09-05","2026-10-05","2026-11-05"]}]
}
```

The Python response should be reproducible.

```json
{
  "modelVersion":"seasonal-median-v1",
  "narrative":"2 expenses in the last 30 days totalled €14.00. Groceries led at €10.00.",
  "findings":[{"seriesId":"s1","expectedOn":"2026-12-05","graceDays":3,"historyMonths":3}],
  "insufficientSeries":0
}
```

The first eligible alert date is 9 December. A record on 6 December suppresses it. A November record alone cannot satisfy the December check.

## 3. Replaceable monitoring port

Implement this TypeScript boundary in app. Generate Check and CheckRequest from the OpenAPI schemas. Keep the external SDK behind a single adapter.

```ts
interface ModelMonitor {
  run(input: CheckRequest, signal: AbortSignal): Promise<Check>
}
```

| Provider | Responsibility |
| --- | --- |
| LocalMonitor | Call model health, run the six synthetic requests through the actual inference endpoint, compare expected and observed outputs, time the run and return source LOCAL. |
| ManoloMonitor | Once documentation arrives, map the official SDK or API results to Check. Send only approved synthetic inputs or aggregate metrics. Record source MANOLO only for genuine provider results. |
| App | Choose a provider with MONITOR_PROVIDER, store checks and serve the latest result. Never pass user or audit tokens to the adapter. Keep both providers independent of ledger writes. |

When `MONITOR_PROVIDER=manolo` is requested but no provider is configured, report UNKNOWN with source NONE and reason PROVIDER_NOT_CONFIGURED. Never substitute a local success for external evidence. Track attempted provider separately in configuration. A last successful check from a different provider or model version is stale.

### Operator flow

1. Read `GET http://model:8000/internal/v1/health` from app. A loaded model returns `{"status":"READY","modelVersion":"seasonal-median-v1"}`. An unloaded model can return HTTP 200 with UNAVAILABLE and a null version. An unreachable service is a dependency failure.
2. Trigger `POST http://app:8081/internal/v1/model-checks` with the monitor credential and `{"suite":"monthly-v1"}`. Run on startup, on model changes and on demand. A five-minute timer is optional during the demo.
3. Fetch `GET http://app:8081/internal/v1/model-checks/latest`. Treat a missing result, a result older than ten minutes or a version mismatch as UNKNOWN in the UI. Show checkedAt with the last result. Persist results even when a test fails.

The following illustrates the response shape with invented timing for documentation. Replace the timing with a measured value.

```json
{
  "checkId":"ck1","checkedAt":"2026-12-10T12:15:00Z",
  "source":"LOCAL","status":"PASS","modelVersion":"seasonal-median-v1",
  "suite":"monthly-v1","passed":6,"total":6,"latencyMs":42,
  "peakRssKiB":null,"failedCases":[],"reason":null
}
```

Use source to identify the provider that produced the evidence. A check with source NONE indicates an attempted check only. Label it “MANOLO unavailable” on screen. Never count UNKNOWN as a completed provider evaluation.

## 4. Decision table

| Evidence | Status | User-facing behaviour |
| --- | --- | --- |
| Ready, matching version and all six expected outputs correct | PASS | Show verified totals and reminders. |
| Ready but any synthetic prediction or narrative is wrong | FAIL | Quarantine reminders for that version. Use TOTALS_ONLY with PROBE_FAILED until a fresh pass. |
| Health reports unavailable, or active inference times out | FAIL for a failed probe | Fall back with UNAVAILABLE or TIMEOUT. Ledger routes continue. |
| Missing, stale or unreachable monitor | UNKNOWN | Show monitoring unavailable. Validate live responses independently. A previous quality failure remains quarantined until a fresh pass. |
| A live response contains invalid fields, unexpected IDs or inconsistent totals | Reject this response | Return TOTALS_ONLY with INVALID_OUTPUT and trigger a new check. |

Budget two seconds per live inference and 15 seconds for the complete synthetic run. Never block a ledger mutation on the model or monitor. In TOTALS_ONLY mode, set modelVersion and insufficientSeries to null, reminders to an empty array, and narrative to a deterministic app-generated total. An empty array in this mode means no assessment was available. In MODEL mode reason is null.

## 5. Acceptance evidence

Run [monthly-v1.json](../examples/monthly-v1.json) with a fixed asOf of 10 December 2026. Compare the full ModelOutput, including the narrative. Use a test double that returns a wrong prediction on the recorded case to prove a healthy HTTP response can still fail.

| Case | Condition | Expected |
| --- | --- | --- |
| missing | Three consecutive bills on the fifth, none in December | One finding for 5 December |
| recorded | Same history plus a bill on 6 December | No finding |
| grace | Typical date is 7 December | No finding on the last grace day |
| not_due | Typical date is 25 December | No finding |
| cold_start | Only two historical months | One insufficient series |
| irregular | Historical dates range from the first to the ninth | One insufficient series |

For the workshop, compare the ledger alone, the ledger with the model and the ledger with model checks enabled. Reuse the same synthetic dataset and laptop settings. Record one cold start, five warm-up requests and 30 measured requests per configuration. Report median and p95 request latency, peak observed container memory, CPU time, failures and case counts. Record suite latency separately from live inference latency. Leave peakRssKiB null if unavailable. CPU time and memory are proxies for resource use. Report energy only when measured with a suitable meter.

**Before connecting MANOLO**, obtain the authorised component name, SDK version, authentication and payload specification, transport direction, allowed data and metric definitions. Add adapter tests mapping real success, timeout and malformed responses. Run the same suite before enabling the provider. The [CeADAR brief](https://ceadar.ie/manolo-innovation-lab/) describes the challenge and leaves the application design open.
