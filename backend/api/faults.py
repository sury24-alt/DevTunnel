"""The network lab: failures that the gateway simulates for a limited time."""

import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import Fault, Role, Tunnel, User
from backend.schemas.network import FaultIn, FaultOut
from backend.services import audit
from backend.services.access import require

router = APIRouter(prefix="/faults", tags=["faults"])


def _out(f: Fault, creator: str | None) -> FaultOut:
    return FaultOut(
        **{k: getattr(f, k) for k in FaultOut.model_fields if k not in ("created_by", "active")},
        created_by=creator, active=f.expires_at > datetime.now(UTC),
    )  # fmt: skip


@router.post("", status_code=201)
def create(body: FaultIn, user: CurrentUser, db: Db, ip: ClientIp) -> FaultOut:
    """Takes effect at the gateway's next report, within about 2 seconds."""
    w, _ = require(db, user.id, body.workspace_id, Role.DEVELOPER, lock=True)
    host = w.slug
    if body.tunnel_id:
        name = db.scalar(select(Tunnel.name).where(Tunnel.id == body.tunnel_id, Tunnel.workspace_id == w.id))
        if name is None:
            raise HTTPException(404, "tunnel not found in this workspace")
        host = name
    now = datetime.now(UTC)
    active = db.scalar(select(func.count()).where(Fault.workspace_id == w.id, Fault.expires_at > now)) or 0
    if active >= get_settings().max_active_faults_per_workspace:
        raise HTTPException(403, "this workspace is already simulating many failures; stop some first")
    f = Fault(
        workspace_id=w.id, created_by=user.id, host=host, path_prefix=body.path_prefix, percent=body.percent,
        kind=body.fault.kind, settings=body.fault.model_dump(exclude={"kind"}),
        expires_at=now + timedelta(minutes=body.minutes),
    )  # fmt: skip
    db.add(f)
    audit.record(
        db, w.id, user, ip, "fault.start", host + body.path_prefix, percent=body.percent, minutes=body.minutes,
        **body.fault.model_dump(),
    )  # fmt: skip
    db.commit()
    db.refresh(f)
    return _out(f, user.email)


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[FaultOut]:
    """The newest 100, with those that have ended. Viewers may look, because a
    simulated failure is confusing if nobody can see it."""
    require(db, user.id, workspace_id)
    rows = db.execute(
        select(Fault, User.email)
        .outerjoin(User, User.id == Fault.created_by)
        .where(Fault.workspace_id == workspace_id)
        .order_by(Fault.created_at.desc())
        .limit(100)
    )
    return [_out(f, email) for f, email in rows]


@router.delete("/{fault_id}", status_code=204)
def stop(fault_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    f = db.get(Fault, fault_id)
    if f is None:
        raise HTTPException(404, "fault not found")
    try:
        require(db, user.id, f.workspace_id, Role.DEVELOPER)
    except HTTPException as e:
        raise (HTTPException(404, "fault not found") if e.status_code == 404 else e) from None
    now = datetime.now(UTC)
    if f.expires_at > now:
        f.expires_at = now
        audit.record(db, f.workspace_id, user, ip, "fault.stop", f.host + f.path_prefix, kind=f.kind)
        db.commit()
