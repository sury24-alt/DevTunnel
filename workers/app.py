"""The job queue. Start a worker with: celery -A workers.app worker --pool threads

Jobs carry only IDs. Everything else is read from the database, so nothing
secret passes through Redis."""

from celery import Celery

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
