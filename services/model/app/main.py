"""Shared Ledger model service.

GET  /internal/v1/health      -> Health
POST /internal/v1/inferences  -> ModelOutput

Every route requires the dedicated model bearer token. Payloads and tokens are
never logged or retained. Run with one Uvicorn worker.
"""

from __future__ import annotations

import hmac
import logging
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from .forecast import MODEL_VERSION, predict
from .narrative import CategoryTotal, narrative
from .schemas import FindingOut, Health, InferenceInput, ModelOutput

log = logging.getLogger("model")
REQUEST_ID = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

# Demo-only fault injection for the trustworthiness walkthrough: the service
# stays healthy but ignores current-month records, so a backfilled bill still
# triggers a reminder. The synthetic "recorded" case catches this.
FAULTS = {"", "ignore_current_month"}


def _read_token() -> str | None:
    path = os.environ.get("MODEL_TOKEN_FILE")
    if path:
        return Path(path).read_text(encoding="utf-8").strip() or None
    return os.environ.get("MODEL_TOKEN") or None


class Settings:
    def __init__(self) -> None:
        self.token = _read_token()
        self.fault = os.environ.get("MODEL_FAULT", "")
        if self.fault not in FAULTS:
            raise RuntimeError(f"MODEL_FAULT must be one of {sorted(FAULTS)}")
        self.start_unavailable = os.environ.get("MODEL_START_UNAVAILABLE") == "1"


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or Settings()
    state = {"ready": False}

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        if cfg.token is None:
            log.warning("MODEL_TOKEN is not set: every request will be refused")
        if cfg.fault:
            log.warning("DEMO FAULT ACTIVE: %s", cfg.fault)
        state["ready"] = not cfg.start_unavailable
        yield
        state["ready"] = False

    # Internal service: no interactive docs or schema endpoints.
    app = FastAPI(title="Shared Ledger model", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    def error(status: int, code: str, message: str, request_id: str) -> JSONResponse:
        return JSONResponse(
            status_code=status,
            content={"code": code, "message": message, "requestId": request_id},
            headers={"X-Request-Id": request_id, "Cache-Control": "no-store"},
        )

    @app.middleware("http")
    async def boundary(request: Request, call_next):
        incoming = request.headers.get("x-request-id", "")
        request_id = incoming if REQUEST_ID.match(incoming) else f"mdl_{secrets.token_hex(8)}"
        request.state.request_id = request_id
        started = time.perf_counter()

        header = request.headers.get("authorization", "")
        presented = header[7:] if header.startswith("Bearer ") else ""
        if cfg.token is None or not presented or not hmac.compare_digest(presented.encode(), cfg.token.encode()):
            response = error(401, "INVALID_CREDENTIALS", "Correct the service credential.", request_id)
        else:
            response = await call_next(request)
            response.headers["X-Request-Id"] = request_id
            response.headers["Cache-Control"] = "no-store"
        log.info(
            "request_id=%s method=%s path=%s status=%s duration_ms=%d",
            request_id, request.method, request.url.path, response.status_code, (time.perf_counter() - started) * 1000,
        )
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        first = exc.errors()[0] if exc.errors() else {}
        where = ".".join(str(p) for p in first.get("loc", ())[1:]) or "body"
        return error(400, "INVALID_REQUEST", f"Invalid field {where}: {first.get('msg', 'invalid value')}.", request.state.request_id)

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException):
        code = "NOT_FOUND" if exc.status_code == 404 else "INVALID_REQUEST"
        return error(exc.status_code, code, str(exc.detail), request.state.request_id)

    @app.get("/internal/v1/health", response_model=Health)
    async def health() -> Health:
        if state["ready"]:
            return Health(status="READY", modelVersion=MODEL_VERSION)
        return Health(status="UNAVAILABLE", modelVersion=None)

    @app.post("/internal/v1/inferences", response_model=ModelOutput)
    async def infer(body: InferenceInput, request: Request):
        request_id = request.state.request_id
        if not state["ready"]:
            return error(503, "MODEL_UNAVAILABLE", "The model is not loaded.", request_id)
        problem = _consistency_problem(body)
        if problem:
            return error(422, "INVALID_INPUT", problem, request_id)

        as_of = date.fromisoformat(body.asOf)
        series = {s.seriesId: [date.fromisoformat(d) for d in s.dates] for s in body.series}
        findings, insufficient = predict(as_of, series, ignore_current_month=cfg.fault == "ignore_current_month")
        t = body.totals
        return ModelOutput(
            modelVersion=MODEL_VERSION,
            narrative=narrative(t.expenseCount, t.totalMinor, [CategoryTotal(c.category, c.totalMinor) for c in t.categories]),
            findings=[
                FindingOut(seriesId=f.series_id, expectedOn=f.expected_on.isoformat(), graceDays=f.grace_days, historyMonths=f.history_months)
                for f in findings
            ],
            insufficientSeries=insufficient,
        )

    return app


def _consistency_problem(body: InferenceInput) -> str | None:
    """Business checks the schema cannot express. Returns a message or None."""
    t = body.totals
    as_of = date.fromisoformat(body.asOf)
    if t.throughDate != body.asOf or date.fromisoformat(t.fromDate) != as_of - timedelta(days=29):
        return "totals must cover the 30 days ending on asOf."
    codes = [c.category for c in t.categories]
    if len(set(codes)) != len(codes):
        return "Each category may appear once."
    if any(c.totalMinor == 0 for c in t.categories):
        return "Omit zero categories."
    if sum(c.totalMinor for c in t.categories) != t.totalMinor:
        return "Category totals must sum to totalMinor."
    if (t.expenseCount == 0) != (t.totalMinor == 0):
        return "expenseCount and totalMinor disagree."
    ids = [s.seriesId for s in body.series]
    if len(set(ids)) != len(ids):
        return "Each seriesId may appear once."
    for s in body.series:
        if len(set(s.dates)) != len(s.dates):
            return "Dates within a series must be unique."
        if any(d > body.asOf for d in s.dates):
            return "Series dates cannot be after asOf."
    return None


logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s %(message)s")
app = create_app()
