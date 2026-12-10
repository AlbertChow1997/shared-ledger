"""Wire schemas mirroring openapi.yaml (InferenceInput, ModelOutput, Health).

Unknown fields are rejected, integers must be real integers (no "5", 5.0 or
true) and dates must be YYYY-MM-DD strings.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictInt, StringConstraints


def _calendar_date(value: str) -> str:
    date.fromisoformat(value)  # raises ValueError for impossible dates such as 2026-02-30
    return value


Id = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9_-]{1,64}$")]
IsoDate = Annotated[str, StringConstraints(pattern=r"^\d{4}-\d{2}-\d{2}$"), AfterValidator(_calendar_date)]
Cents = Annotated[StrictInt, Field(ge=0)]
Category = Literal["RENT", "UTILITIES", "GROCERIES", "DINING", "TRANSPORT", "OTHER"]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CategoryTotalIn(Strict):
    category: Category
    totalMinor: Cents


class Totals(Strict):
    fromDate: IsoDate
    throughDate: IsoDate
    currency: Literal["EUR"]
    expenseCount: Cents
    totalMinor: Cents
    categories: list[CategoryTotalIn]


class Series(Strict):
    seriesId: Id
    dates: list[IsoDate]


class InferenceInput(Strict):
    asOf: IsoDate
    totals: Totals
    series: list[Series]


class FindingOut(BaseModel):
    seriesId: str
    expectedOn: str
    graceDays: int
    historyMonths: int


class ModelOutput(BaseModel):
    modelVersion: str
    narrative: str
    findings: list[FindingOut]
    insufficientSeries: int


class Health(BaseModel):
    status: Literal["READY", "UNAVAILABLE"]
    modelVersion: str | None
