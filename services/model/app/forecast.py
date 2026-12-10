"""seasonal-median-v1: flags a recurring bill that is missing from the ledger.

Standard library only, CPU only, deterministic. Spec: docs/MANOLO.md section 1.

For each series: collapse same-day duplicates and keep the earliest date per
calendar month. Walk back from the month before ``as_of`` through consecutive
months, stopping at the first gap or after six months.

* Fewer than three months, or a day-of-month range over six days, means
  insufficient evidence: count it and issue no finding.
* Otherwise the expected day is the median day (half a day rounds up),
  clamped to the last day of the current month, with a three-day grace period.
* Any occurrence in the current month through ``as_of`` suppresses the finding.
  Otherwise flag only when ``as_of`` is strictly later than expected + grace.
"""

from __future__ import annotations

import calendar
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import date, timedelta

MODEL_VERSION = "seasonal-median-v1"
GRACE_DAYS = 3
MIN_MONTHS = 3
MAX_MONTHS = 6
MAX_DAY_RANGE = 6


@dataclass(frozen=True)
class Finding:
    series_id: str
    expected_on: date
    grace_days: int
    history_months: int


@dataclass(frozen=True)
class Assessment:
    insufficient: bool
    finding: Finding | None = None


def _previous_month(year: int, month: int) -> tuple[int, int]:
    return (year - 1, 12) if month == 1 else (year, month - 1)


def median_day_half_up(days: list[int]) -> int:
    """Median of whole days; the midpoint of an even count rounds half up."""
    ordered = sorted(days)
    n = len(ordered)
    if n % 2:
        return ordered[n // 2]
    return (ordered[n // 2 - 1] + ordered[n // 2] + 1) // 2


def assess_series(series_id: str, as_of: date, dates: Iterable[date], *, ignore_current_month: bool = False) -> Assessment:
    """Assesses one series. ``ignore_current_month`` exists only for the fault demo."""
    earliest: dict[tuple[int, int], date] = {}
    for d in sorted({d for d in dates if d <= as_of}):
        earliest.setdefault((d.year, d.month), d)

    current = (as_of.year, as_of.month)
    history: list[int] = []
    month = _previous_month(*current)
    while len(history) < MAX_MONTHS and month in earliest:
        history.append(earliest[month].day)
        month = _previous_month(*month)

    if len(history) < MIN_MONTHS or max(history) - min(history) > MAX_DAY_RANGE:
        return Assessment(insufficient=True)

    last_day = calendar.monthrange(*current)[1]
    expected_on = date(as_of.year, as_of.month, min(median_day_half_up(history), last_day))

    if current in earliest and not ignore_current_month:
        return Assessment(insufficient=False)
    if as_of > expected_on + timedelta(days=GRACE_DAYS):
        return Assessment(False, Finding(series_id, expected_on, GRACE_DAYS, len(history)))
    return Assessment(insufficient=False)


def predict(as_of: date, series: Mapping[str, Iterable[date]], *, ignore_current_month: bool = False) -> tuple[list[Finding], int]:
    """Returns findings sorted by series ID and the number of insufficient series."""
    findings: list[Finding] = []
    insufficient = 0
    for series_id, dates in series.items():
        result = assess_series(series_id, as_of, dates, ignore_current_month=ignore_current_month)
        if result.insufficient:
            insufficient += 1
        elif result.finding:
            findings.append(result.finding)
    findings.sort(key=lambda f: f.series_id)
    return findings, insufficient
