"""The job queue. Start a worker with: celery -A workers.app worker --pool threads

Jobs carry only IDs. Everything else is read from the database, so nothing
secret passes through Redis."""

import time
from typing import Any

from celery import Celery, signals

from backend import metrics
from backend.config import get_settings

app = Celery("devtunnel", broker=get_settings().redis_url, include=["workers.tasks"])
app.conf.update(
    task_ignore_result=True,
    task_default_queue="devtunnel",
    accept_content=["json"],
    broker_connection_retry_on_startup=True,
    broker_transport_options={"socket_timeout": 5, "socket_connect_timeout": 3},
    task_publish_retry=False,
    worker_prefetch_multiplier=1,
    worker_hijack_root_logger=False,
)

_started: dict[str, float] = {}


@signals.worker_ready.connect  # type: ignore[untyped-decorator]
def _serve_metrics(**_: Any) -> None:
    metrics.serve()


@signals.task_prerun.connect  # type: ignore[untyped-decorator]
def _begin(task_id: str, **_: Any) -> None:
    _started[task_id] = time.monotonic()


@signals.task_postrun.connect  # type: ignore[untyped-decorator]
def _end(task_id: str, task: Any, **_: Any) -> None:
    if start := _started.pop(task_id, None):
        metrics.TASKS.labels(task.name).observe(time.monotonic() - start)


@signals.task_failure.connect  # type: ignore[untyped-decorator]
def _failed(sender: Any, **_: Any) -> None:
    metrics.FAILURES.labels(sender.name).inc()
