from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.forecast import assess_series, median_day_half_up, predict
from app.main import Settings, create_app
from app.narrative import CategoryTotal, money, narrative

SUITE = json.loads((Path(__file__).resolve().parents[3] / "examples" / "monthly-v1.json").read_text(encoding="utf-8"))
CASES = {c["id"]: c for c in SUITE["cases"]}
TOKEN = "test-model-token-0123456789"
D = date.fromisoformat


def make_client(fault: str = "", unavailable: bool = False) -> TestClient:
    settings = Settings()
    settings.token = TOKEN
    settings.fault = fault
    settings.start_unavailable = unavailable
    return TestClient(create_app(settings))


@pytest.fixture
def client():
    with make_client() as c:
        yield c


AUTH = {"Authorization": f"Bearer {TOKEN}"}


# --- Acceptance suite -------------------------------------------------------


def test_suite_has_the_six_documented_cases():
    assert list(CASES) == ["missing", "recorded", "grace", "not_due", "cold_start", "irregular"]


@pytest.mark.parametrize("case_id", list(CASES))
def test_suite_case_full_output(client, case_id):
    case = CASES[case_id]
    res = client.post("/internal/v1/inferences", json=case["input"], headers=AUTH)
    assert res.status_code == 200, res.text
    assert res.json() == case["expected"]


def test_output_is_deterministic(client):
    body = CASES["missing"]["input"]
    outputs = {json.dumps(client.post("/internal/v1/inferences", json=body, headers=AUTH).json()) for _ in range(5)}
    assert len(outputs) == 1


# --- Forecast rules ---------------------------------------------------------


def test_first_eligible_alert_date_is_the_ninth():
    history = [D("2026-09-05"), D("2026-10-05"), D("2026-11-05")]
    assert assess_series("s1", D("2026-12-08"), history).finding is None
    finding = assess_series("s1", D("2026-12-09"), history).finding
    assert finding is not None and finding.expected_on == D("2026-12-05")


def test_a_november_record_alone_does_not_satisfy_december():
    history = [D("2026-09-05"), D("2026-10-05"), D("2026-11-05"), D("2026-11-28")]
    assert assess_series("s1", D("2026-12-10"), history).finding is not None


def test_same_day_duplicates_collapse_and_earliest_per_month_wins():
    history = [D("2026-09-05"), D("2026-09-05"), D("2026-10-05"), D("2026-10-20"), D("2026-11-05")]
    result = assess_series("s1", D("2026-12-10"), history)
    assert result.finding is not None and result.finding.expected_on == D("2026-12-05")


def test_a_skipped_month_breaks_the_run():
    history = [D("2026-07-05"), D("2026-08-05"), D("2026-10-05"), D("2026-11-05")]
    assert assess_series("s1", D("2026-12-10"), history).insufficient


def test_history_is_capped_at_six_months():
    history = [D(f"2026-{m:02d}-05") for m in range(1, 12)]
    result = assess_series("s1", D("2026-12-10"), history)
    assert result.finding is not None and result.finding.history_months == 6


def test_median_rounds_half_up():
    assert median_day_half_up([4, 5, 6, 7]) == 6  # 5.5 -> 6
    assert median_day_half_up([3, 5, 7]) == 5
    assert median_day_half_up([1, 2]) == 2


def test_expected_day_is_clamped_to_month_end():
    history = [D("2027-01-31"), D("2027-03-31"), D("2026-12-31")]  # not consecutive: insufficient
    assert assess_series("s1", D("2027-04-10"), history).insufficient
    history = [D("2026-11-30"), D("2026-12-31"), D("2027-01-31")]
    # Median day 31 must clamp to 28 February instead of raising; within grace, so no finding.
    result = assess_series("s1", D("2027-02-28"), history)
    assert result.finding is None and not result.insufficient


def test_january_looks_back_into_the_previous_year():
    history = [D("2026-10-03"), D("2026-11-03"), D("2026-12-03")]
    result = assess_series("s1", D("2027-01-10"), history)
    assert result.finding is not None and result.finding.expected_on == D("2027-01-03")


def test_findings_sorted_by_series_id_and_insufficient_counted():
    h = [D("2026-09-05"), D("2026-10-05"), D("2026-11-05")]
    findings, insufficient = predict(D("2026-12-10"), {"s2": h, "s1": h, "s3": h[:1]})
    assert [f.series_id for f in findings] == ["s1", "s2"]
    assert insufficient == 1


# --- Narrative --------------------------------------------------------------


def test_narrative_formats():
    assert money(5) == "€0.05"
    assert money(123456789) == "€1,234,567.89"
    assert narrative(0, 0, []) == "No expenses in the last 30 days."
    assert narrative(1, 250, [CategoryTotal("DINING", 250)]) == "1 expense in the last 30 days totalled €2.50. Dining led at €2.50."
    tie = [CategoryTotal("TRANSPORT", 500), CategoryTotal("GROCERIES", 500)]
    assert narrative(2, 1000, tie).endswith("Groceries led at €5.00.")


# --- HTTP boundary ----------------------------------------------------------


def test_requires_the_model_token(client):
    assert client.get("/internal/v1/health").status_code == 401
    assert client.get("/internal/v1/health", headers={"Authorization": "Bearer wrong"}).status_code == 401
    res = client.post("/internal/v1/inferences", json=CASES["missing"]["input"])
    assert res.status_code == 401
    assert res.json()["code"] == "INVALID_CREDENTIALS"


def test_health_ready_and_unavailable(client):
    assert client.get("/internal/v1/health", headers=AUTH).json() == {"status": "READY", "modelVersion": "seasonal-median-v1"}
    with make_client(unavailable=True) as down:
        res = down.get("/internal/v1/health", headers=AUTH)
        assert res.status_code == 200
        assert res.json() == {"status": "UNAVAILABLE", "modelVersion": None}
        assert down.post("/internal/v1/inferences", json=CASES["missing"]["input"], headers=AUTH).status_code == 503


def test_forwards_request_id(client):
    res = client.get("/internal/v1/health", headers={**AUTH, "X-Request-Id": "req_abc123"})
    assert res.headers["x-request-id"] == "req_abc123"
    assert res.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda b: b.update(extra=1),
        lambda b: b["totals"].update(totalMinor="1400"),
        lambda b: b["totals"].update(totalMinor=14.0),
        lambda b: b.update(asOf="2026-02-30"),
        lambda b: b["series"][0].update(seriesId="bad id!"),
        lambda b: b["totals"]["categories"][0].update(category="FUN"),
    ],
)
def test_rejects_malformed_input_with_400(client, mutate):
    body = json.loads(json.dumps(CASES["missing"]["input"]))
    mutate(body)
    res = client.post("/internal/v1/inferences", json=body, headers=AUTH)
    assert res.status_code == 400, res.text
    assert res.json()["code"] == "INVALID_REQUEST"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda b: b["totals"].update(totalMinor=1500),
        lambda b: b["totals"].update(fromDate="2026-11-10"),
        lambda b: b["series"].append({"seriesId": "s1", "dates": []}),
        lambda b: b["series"][0]["dates"].append("2026-12-11"),
    ],
)
def test_rejects_inconsistent_input_with_422(client, mutate):
    body = json.loads(json.dumps(CASES["missing"]["input"]))
    mutate(body)
    res = client.post("/internal/v1/inferences", json=body, headers=AUTH)
    assert res.status_code == 422, res.text


def test_demo_fault_stays_healthy_but_fails_the_recorded_case():
    with make_client(fault="ignore_current_month") as faulty:
        assert faulty.get("/internal/v1/health", headers=AUTH).json()["status"] == "READY"
        recorded = faulty.post("/internal/v1/inferences", json=CASES["recorded"]["input"], headers=AUTH).json()
        assert recorded != CASES["recorded"]["expected"]
        assert recorded["findings"] == [{"seriesId": "s1", "expectedOn": "2026-12-05", "graceDays": 3, "historyMonths": 3}]
