"""DevTunnel control plane. Run with: uvicorn backend.main:app"""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import redis
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from kombu.exceptions import OperationalError as QueueError
from sqlalchemy import text
from sqlalchemy.exc import DataError, IntegrityError, OperationalError
from starlette.exceptions import HTTPException

from backend import cache, metrics, storage
from backend.api import (
    agent,
    auth,
    faults,
    gateway,
    insights,
    keys,
    members,
    recorder,
    recordings,
    replay,
    requests,
    routes,
    tests,
    tunnels,
    workspaces,
)
from backend.api.deps import Db
from backend.config import get_settings
from backend.middleware import HardeningMiddleware


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    metrics.watch_queue()
    metrics.serve()
    yield


docs = get_settings().env == "development"
app = FastAPI(
    title="DevTunnel control plane",
    version="1",
    lifespan=lifespan,
    docs_url="/docs" if docs else None,
    redoc_url=None,
    openapi_url="/openapi.json" if docs else None,
)
app.add_middleware(HardeningMiddleware)
app.add_middleware(metrics.MetricsMiddleware)
for module in (auth, workspaces, members, tunnels, routes, keys, insights, recordings, requests, tests, faults, replay):
    app.include_router(module.router, prefix="/api/v1")
app.include_router(agent.router)
app.include_router(gateway.router)
app.include_router(recorder.router)


# Every error has the form {"error": "..."}, which is what the CLI expects.
def _error(status: int, message: str, headers: dict[str, str] | None = None) -> JSONResponse:
    return JSONResponse({"error": message}, status, headers)


@app.exception_handler(HTTPException)
async def http_error(_: Request, e: HTTPException) -> JSONResponse:
    return _error(e.status_code, str(e.detail), dict(e.headers) if e.headers else None)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, e: RequestValidationError) -> JSONResponse:
    # Never echo the input: it may hold a password.
    problems = (
        f"{'.'.join(str(p) for p in x['loc'][1:])}: {x['msg'].removeprefix('Value error, ')}".removeprefix(": ")
        for x in e.errors()
    )
    return _error(400, "; ".join(problems))


@app.exception_handler(DataError)
async def unstorable(_: Request, e: DataError) -> JSONResponse:
    # A NUL character or a number out of range, wherever it may appear.
    return _error(400, "a value contains characters or numbers that cannot be stored")


@app.exception_handler(IntegrityError)
async def conflict(_: Request, e: IntegrityError) -> JSONResponse:
    return _error(409, "this conflicts with a change made at the same moment; reload and try again")


@app.exception_handler(OperationalError)
@app.exception_handler(redis.RedisError)
@app.exception_handler(QueueError)
@app.exception_handler(storage.Unavailable)
async def unavailable(_: Request, e: Exception) -> JSONResponse:
    return _error(503, "the service is temporarily unavailable")


@app.get("/healthz")
def health(db: Db) -> dict[str, str]:
    db.execute(text("select 1"))
    cache.client().ping()
    return {"status": "ok"}
