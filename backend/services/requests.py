"""Requests that the gateway captured and redacted."""

from datetime import UTC, datetime, timedelta

from sqlalchemy import ColumnElement, delete, select, update
from sqlalchemy.orm import Session

from backend import cache
from backend.models import InspectedRequest, Recording, Replay, Workspace
from backend.schemas.debugging import CapturedRequest
from backend.schemas.network import Exchange

RETENTION = timedelta(days=1)
KEEP = 2000  # per workspace, besides those of recordings
KEEP_PER_RECORDING = 2000


def store(db: Session, captured: list[CapturedRequest]) -> None:
    workspaces = set(db.scalars(select(Workspace.id).where(Workspace.id.in_({c.workspace_id for c in captured}))))
    recordings = {
        r.id: r.workspace_id
        for r in db.scalars(select(Recording).where(Recording.id.in_({c.recording_id for c in captured})))
    }
    rows = []
    for c in captured:
        if c.workspace_id not in workspaces:
            continue
        if c.replay_id:
            db.execute(
                update(Replay)
                .where(Replay.id == c.replay_id, Replay.workspace_id == c.workspace_id, Replay.result.is_(None))
                .values(result=Exchange(**c.model_dump()).model_dump(mode="json"), status="done", message="")
            )
            continue
        if c.recording_id and recordings.get(c.recording_id) != c.workspace_id:
            continue
        rows.append(InspectedRequest(**c.model_dump(exclude={"request", "response", "replay_id"}),
                                     request=c.request.model_dump(mode="json"),
                                     response=c.response.model_dump(mode="json")))  # fmt: skip
    db.add_all(rows)
    db.flush()
    for w in {r.workspace_id for r in rows if not r.recording_id}:
        if cache.once_per(f"trim:{w}", 30):
            _trim(db, (InspectedRequest.workspace_id == w) & InspectedRequest.recording_id.is_(None), KEEP)
    for rec in {r.recording_id for r in rows if r.recording_id}:
        if cache.once_per(f"trim:{rec}", 30):
            _trim(db, InspectedRequest.recording_id == rec, KEEP_PER_RECORDING)


def _trim(db: Session, which: ColumnElement[bool], keep: int) -> None:
    oldest = select(InspectedRequest.id).where(which).order_by(InspectedRequest.id.desc()).offset(keep).limit(1)
    last = db.scalar(oldest)
    if last is not None:
        db.execute(delete(InspectedRequest).where(which, InspectedRequest.id <= last))


def forget_old(db: Session) -> None:
    old = datetime.now(UTC) - RETENTION
    db.execute(delete(InspectedRequest).where(InspectedRequest.at < old, InspectedRequest.recording_id.is_(None)))
