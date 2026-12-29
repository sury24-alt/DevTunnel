"""Bug recordings, for the dashboard."""

import uuid
from datetime import UTC, datetime
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from backend.api.deps import ClientIp, CurrentUser, Db
from backend.api.recorder import read_events, remove_events
from backend.config import get_settings
from backend.models import Recording, RecordingChunk, Role, Tunnel, User
from backend.schemas.debugging import RecordingCreated, RecordingDetail, RecordingIn, RecordingOut
from backend.services import audit, hosts, tokens
from backend.services.access import require

router = APIRouter(prefix="/recordings", tags=["recordings"])

LINK_TTL = 3600


def _describe(r: Recording, creator: str | None) -> dict[str, Any]:
    return {k: getattr(r, k) for k in RecordingOut.model_fields if k != "created_by"} | {"created_by": creator}


def find(db: Session, recording_id: uuid.UUID, user: User, minimum: Role = Role.VIEWER) -> tuple[Recording, Role]:
    r = db.get(Recording, recording_id)
    if r is None:
        raise HTTPException(404, "recording not found")
    try:
        _, role = require(db, user.id, r.workspace_id, minimum)
    except HTTPException as e:
        raise (HTTPException(404, "recording not found") if e.status_code == 404 else e) from None
    return r, role


@router.post("", status_code=201)
def create(body: RecordingIn, user: CurrentUser, db: Db, ip: ClientIp) -> RecordingCreated:
    """Returns a link. Whoever opens it is asked before anything is recorded."""
    w, _ = require(db, user.id, body.workspace_id, lock=True)
    host = w.slug
    if body.tunnel_id:
        name = db.scalar(select(Tunnel.name).where(Tunnel.id == body.tunnel_id, Tunnel.workspace_id == w.id))
        if name is None:
            raise HTTPException(404, "tunnel not found in this workspace")
        host = name
    count = db.scalar(select(func.count()).where(Recording.workspace_id == w.id)) or 0
    if count >= get_settings().max_recordings_per_workspace:
        raise HTTPException(403, "this workspace has reached its recording limit; delete some first")
    r = Recording(
        id=uuid.uuid4(), workspace_id=w.id, created_by=user.id, host=host, title=body.title,
        app_version=body.app_version, keep_inputs=body.keep_inputs,
    )  # fmt: skip
    db.add(r)
    url, _, expires = hosts.visit(db, w.id, host, LINK_TTL)
    audit.record(db, w.id, user, ip, "recording.create", r.title, address=host, typed_text=r.keep_inputs)
    db.commit()
    db.refresh(r)
    return RecordingCreated(
        **_describe(r, user.email), url=tokens.record_link(w.id, url, host, r.id, LINK_TTL), expires_at=expires
    )


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[RecordingOut]:
    require(db, user.id, workspace_id)
    rows = db.execute(
        select(Recording, User.email)
        .outerjoin(User, User.id == Recording.created_by)
        .where(Recording.workspace_id == workspace_id)
        .order_by(Recording.created_at.desc())
    )
    return [RecordingOut(**_describe(r, email)) for r, email in rows]


@router.get("/{recording_id}")
def detail(recording_id: uuid.UUID, user: CurrentUser, db: Db) -> RecordingDetail:
    r, _ = find(db, recording_id, user)
    creator = db.scalar(select(User.email).where(User.id == r.created_by))
    chunks = list(
        db.scalars(select(RecordingChunk).where(RecordingChunk.recording_id == r.id).order_by(RecordingChunk.seq))
    )
    return RecordingDetail(
        **_describe(r, creator), start_url=r.start_url, user_agent=r.user_agent, width=r.width, height=r.height,
        clock_offset_ms=r.clock_offset_ms, chunks=[c.seq for c in chunks if c.events],
        recorded_steps=[s for c in chunks for s in c.steps],
        recorded_errors=[e for c in chunks for e in c.errors],
    )  # fmt: skip


@router.get("/{recording_id}/chunks/{seq}")
def events(recording_id: uuid.UUID, seq: int, user: CurrentUser, db: Db) -> Response:
    """Browser events in rrweb's format."""
    r, _ = find(db, recording_id, user)
    data = read_events(r, seq)
    if data is None:
        raise HTTPException(404, "this part of the recording does not exist")
    return Response(data, media_type="application/json")


@router.post("/{recording_id}/finish", status_code=204)
def finish(recording_id: uuid.UUID, user: CurrentUser, db: Db) -> None:
    """Ends a recording whose tab was closed without pressing Stop."""
    r, role = find(db, recording_id, user)
    if role is Role.VIEWER and r.created_by != user.id:
        raise HTTPException(403, "only its creator or a developer can finish a recording")
    if r.status != "complete":
        r.status, r.ended_at = "complete", datetime.now(UTC)
        db.commit()


@router.delete("/{recording_id}", status_code=204)
def remove(recording_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    r, role = find(db, recording_id, user)
    if r.created_by != user.id and role.rank < Role.ADMIN.rank:
        raise HTTPException(403, "only its creator or an admin can delete a recording")
    db.execute(delete(Recording).where(Recording.id == r.id))
    audit.record(db, r.workspace_id, user, ip, "recording.delete", r.title)
    db.commit()
    remove_events(r.workspace_id, r.id)
