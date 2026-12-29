"""What Prometheus reads from the backend and the worker.

Served on an address of its own (DEVTUNNEL_METRICS_LISTEN), never on the API's.
Labels hold only names from this code: no user, workspace or tunnel."""

import time

from prometheus_client import Counter, Gauge, Histogram, start_http_server
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from backend import cache
from backend.config import get_settings

BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10)

REQUESTS = Histogram("devtunnel_api_request_seconds", "API requests.", ["method", "route", "status"], buckets=BUCKETS)
TASKS = Histogram(
    "devtunnel_worker_task_seconds", "Finished jobs.", ["task"], buckets=(0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 240)
)
FAILURES = Counter("devtunnel_worker_task_failures_total", "Jobs that ended with an unexpected error.", ["task"])
RUNS = Counter("devtunnel_test_runs_total", "Finished runs of generated tests.", ["outcome"])
QUEUE = Gauge("devtunnel_queue_jobs", "Jobs that wait for a worker.")


def _waiting() -> float:
    try:
        return float(cache.client().llen("devtunnel"))
    except Exception:  # a scrape must not fail because Redis is away
        return float("nan")


def serve() -> None:
    """Starts answering Prometheus, if that is turned on."""
    if listen := get_settings().metrics_listen:
        host, _, port = listen.rpartition(":")
        start_http_server(int(port), host or "0.0.0.0")  # noqa: S104


def watch_queue() -> None:
    QUEUE.set_function(_waiting)


class MetricsMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        start, status = time.perf_counter(), 500

        async def watched(message: Message) -> None:
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, watched)
        finally:
            # The template, such as /tests/{test_id}, and no made-up method.
            route = getattr(scope.get("route"), "path_format", None)
            method = scope["method"] if route else "other"
            REQUESTS.labels(method, route or "none", str(status)).observe(time.perf_counter() - start)
