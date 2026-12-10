# services/model

Python inference service for **seasonal-median-v1**. It flags a recurring bill missing from the ledger, for example "Broadband usually appears around 5 December. No entry was found by 10 December." It also formats the 30-day spending summary from totals the app has already verified. The model uses only the standard library: CPU only, no weights, deterministic.

The spec is in [`docs/MANOLO.md`](../../docs/MANOLO.md) §1–2. The wire contract is the `Model` tag in [`openapi.yaml`](../../openapi.yaml). The acceptance suite is [`examples/monthly-v1.json`](../../examples/monthly-v1.json).

## Run

```bash
uv venv .venv && uv pip install --python .venv -r requirements-dev.txt   # or: python -m venv .venv && pip install -r requirements-dev.txt
MODEL_TOKEN=change-me-model .venv/Scripts/uvicorn app.main:app --port 8000 --workers 1     # Windows path; use .venv/bin on Linux/macOS
.venv/Scripts/python -m pytest -q
```

```bash
curl -s -H "Authorization: Bearer change-me-model" http://127.0.0.1:8000/internal/v1/health
# {"status":"READY","modelVersion":"seasonal-median-v1"}
```

| Variable | Purpose |
| --- | --- |
| `MODEL_TOKEN` or `MODEL_TOKEN_FILE` | Dedicated bearer credential. If it is unset, every request is refused. |
| `MODEL_START_UNAVAILABLE=1` | Health reports `UNAVAILABLE` and inference returns 503. Simulates an unloaded model. |
| `MODEL_FAULT=ignore_current_month` | **Demo only.** The service stays `READY` but ignores current-month records, so a backfilled bill still triggers a reminder. The `recorded` suite case catches this, which shows that a healthy endpoint can still fail a quality check. |
| `LOG_LEVEL` | Default `INFO`. Logs carry the request ID, path, status and duration, never payloads or tokens. |

Docker: `docker build -t shared-ledger-model .` gives an image listening on port 8000. Pass the token as the secret `MODEL_TOKEN_FILE=/run/secrets/model_token`. The image has a built-in healthcheck. I haven't built it locally yet because Docker wasn't running.

## Behaviour

- **400 `INVALID_REQUEST`**: schema problems. This covers unknown fields, non-integer amounts (`"5"`, `5.0`, `true`), impossible dates, bad IDs and unknown categories.
- **422 `INVALID_INPUT`**: input that fits the schema but is inconsistent. This covers a window that isn't the 30 days ending on `asOf`, category totals that don't sum to `totalMinor`, duplicate or zero categories, duplicate series or dates, and dates after `asOf`.
- Findings are sorted by `seriesId` in ASCII order.
- Narrative money uses a comma thousands separator, for example `€1,234.56`.
- **Issue #1 said 422 for unknown fields.** This service follows `docs/API.md` instead and returns 400.
