import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from backend import metrics, storage
from backend.db import engine
from backend.models import Fault, Recording, Replay, TestCase, TestRun
from backend.schemas.debugging import TestStep
from backend.services import hosts, requests
from workers import replay, test_generator
from workers.app import app
from workers.test_runner import Job, RunnerError, run

log = logging.getLogger(__name__)

RECORDING_RETENTION = timedelta(days=30)
RUN_RETENTION = timedelta(days=30)
REPLAY_RETENTION = timedelta(days=30)
FAULT_RETENTION = timedelta(days=7)


@app.task(name="run_test")  # type: ignore[untyped-decorator]
def run_test(run_id: str) -> None:
    with Session(engine(), expire_on_commit=False) as db:
        # Only once, even if the queue delivers the job again.
        claimed = db.scalar(
            update(TestRun)
            .where(TestRun.id == uuid.UUID(run_id), TestRun.status == "queued")
            .values(status="running", started_at=datetime.now(UTC))
            .returning(TestRun.id)
        )
        db.commit()
        if claimed is None:
            return
        r = db.get_one(TestRun, claimed)
        test = db.get_one(TestCase, r.test_id)
        started = datetime.now(UTC)
        try:
            code, lines = test_generator.render(test.name, [TestStep.model_validate(s) for s in r.steps])
            url, token, _ = hosts.visit(db, r.workspace_id, test.host, ttl=900)
            db.commit()  # do not hold a transaction open while the test runs
            done = run(Job(id=r.id, code=code, url=url, token=token, width=test.width, height=test.height))
            prefix = storage.run_prefix(r.workspace_id, r.id)
            for name, data in done.files.items():
                storage.put(prefix + name, data)
            values = {
                "status": done.result.outcome,
                "message": done.result.message,
                "failed_step": lines.get(done.result.line or 0),
                "artifacts": sorted(done.files),
            }
        except (RunnerError, storage.Unavailable, HTTPException) as e:
            reason = "the file storage is unavailable" if isinstance(e, storage.Unavailable) else str(e)
            values = {"status": "error", "message": reason}
        except Exception:
            log.exception("run %s", run_id)
            values = {"status": "error", "message": "The worker failed. See its log."}
        took = datetime.now(UTC) - started
        metrics.RUNS.labels(values["status"]).inc()
        db.execute(
            update(TestRun)
            .where(TestRun.id == claimed)
            .values(**values, duration_ms=round(took.total_seconds() * 1000), finished_at=datetime.now(UTC))
        )
        db.commit()


@app.task(name="replay")  # type: ignore[untyped-decorator]
def replay_request(replay_id: str) -> None:
    replay.run(uuid.UUID(replay_id))


@app.task(name="cleanup")  # type: ignore[untyped-decorator]
def cleanup() -> None:
    now = datetime.now(UTC)
    with Session(engine()) as db:
        requests.forget_old(db)
        db.execute(delete(Replay).where(Replay.created_at < now - REPLAY_RETENTION))
        db.execute(update(Replay).where(Replay.created_at < now - replay.STALE).values(pending=None))
        db.execute(delete(Fault).where(Fault.expires_at < now - FAULT_RETENTION))
        # Their tab was closed, or the link was never used.
        db.execute(
            update(Recording)
            .where(Recording.status == "recording", Recording.started_at < now - timedelta(hours=1))
            .values(status="complete", ended_at=now)
        )
        db.execute(
            delete(Recording).where(Recording.status == "waiting", Recording.created_at < now - timedelta(days=1))
        )
        old = [
            storage.recording_prefix(w, i)
            for w, i in db.execute(
                delete(Recording)
                .where(Recording.created_at < now - RECORDING_RETENTION)
                .returning(Recording.workspace_id, Recording.id)
            )
        ]
        old += [
            storage.run_prefix(w, i)
            for w, i in db.execute(
                select(TestRun.workspace_id, TestRun.id).where(TestRun.created_at < now - RUN_RETENTION)
            )
        ]
        db.execute(delete(TestRun).where(TestRun.created_at < now - RUN_RETENTION))
        # Files first: if this fails, the rows remain and the next cleanup tries again.
        for prefix in old:
            storage.delete_prefix(prefix)
        db.commit()
