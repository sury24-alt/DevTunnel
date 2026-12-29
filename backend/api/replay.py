"""Sends captured requests again and compares the answers."""

import json
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import InspectedRequest, Replay, Role, User
from backend.schemas.network import (
    REDACTED,
    Comparison,
    Exchange,
    ReplayDetail,
    ReplayIn,
    ReplayOut,
    ReplayPatch,
)
from backend.services import audit, hosts, seal
from backend.services.access import require
from backend.services.compare import compare
from workers.app import app as queue
from workers.replay import STALE, Request

router = APIRouter(prefix="/replay", tags=["replay"])

HARMLESS = {"GET", "HEAD", "OPTIONS"}
# Set by the connection or by the gateway, or no longer true of the kept body.
NOT_REPEATED = {
    "accept-encoding", "connection", "content-encoding", "content-length", "expect", "host", "if-modified-since",
    "if-none-match", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "x-real-ip",
}  # fmt: skip


def _repeated(name: str) -> bool:
    name = name.lower()
    return name not in NOT_REPEATED and not name.startswith(("x-forwarded-", "x-devtunnel-"))


def _find(db: Session, replay_id: uuid.UUID, user: User) -> Replay:
    r = db.get(Replay, replay_id)
    if r is None:
        raise HTTPException(404, "replay not found")
    try:
        require(db, user.id, r.workspace_id, Role.DEVELOPER)
    except HTTPException as e:
        raise (HTTPException(404, "replay not found") if e.status_code == 404 else e) from None
    return r


def _forget_stale(db: Session, workspace_id: uuid.UUID) -> None:
    db.execute(
        update(Replay)
        .where(
            Replay.workspace_id == workspace_id,
            Replay.status.in_(("queued", "running")),
            Replay.created_at < datetime.now(UTC) - STALE,
        )
        .values(status="error", message="No worker finished this replay. Is one running?", pending=None)
    )
    db.commit()


def _comparison(r: Replay) -> Comparison | None:
    if r.result is None:
        return None
    return compare(Exchange.model_validate(r.original), Exchange.model_validate(r.result), r.ignore)


def _out(r: Replay, creator: str | None) -> ReplayOut:
    c = _comparison(r)
    fields = {k: getattr(r, k) for k in ReplayOut.model_fields if k not in ("created_by", "verdict")}
    return ReplayOut(**fields, created_by=creator, verdict=c and c.verdict)


def _detail(db: Session, r: Replay) -> ReplayDetail:
    creator = db.scalar(select(User.email).where(User.id == r.created_by))
    return ReplayDetail(
        **_out(r, creator).model_dump(), original=r.original, result=r.result, ignore=r.ignore,
        comparison=_comparison(r),
    )  # fmt: skip


def _prepare(body: ReplayIn, original: Exchange, host: str) -> Request:
    """What to send, or an error if something is missing."""
    path = original.path if body.path is None else body.path
    if any(k.lower() == "upgrade" for k, _ in original.request.headers) or original.status == 101:
        raise HTTPException(409, "WebSocket connections cannot be replayed")
    text = body.body
    if text is None and (kept := original.request.body):
        if kept.omitted:
            raise HTTPException(409, f"this request's body was not kept ({kept.omitted}); enter one")
        text = kept.text
    if REDACTED in path or REDACTED in (text or ""):
        raise HTTPException(409, f"replace every {REDACTED} in the address and body first; the real value was not kept")
    old, new = get_settings().tunnel_url(original.host), get_settings().tunnel_url(host)
    headers = []
    for k, v in original.request.headers if body.headers is None else body.headers:
        if not _repeated(k) or REDACTED in v:
            continue
        # Many applications refuse a request that seems to come from another site.
        if k.lower() in ("origin", "referer") and (v + "/").startswith(old + "/"):
            v = new + v[len(old) :]
        headers.append((k, v))
    return Request(method=original.method, path=path, headers=headers, body=text)


@router.post("", status_code=202)
def start(body: ReplayIn, user: CurrentUser, db: Db, ip: ClientIp) -> ReplayDetail:
    source = db.get(InspectedRequest, body.request_id)
    if source is None:
        raise HTTPException(404, "request not found")
    try:
        require(db, user.id, source.workspace_id, Role.DEVELOPER)
    except HTTPException as e:
        raise (HTTPException(404, "request not found") if e.status_code == 404 else e) from None
    workspace_id = source.workspace_id
    original = Exchange.model_validate(source, from_attributes=True)
    if original.method not in HARMLESS and not body.may_change_data:
        raise HTTPException(409, f"a {original.method} request may change data; confirm with may_change_data")
    host = body.host or original.host
    request = _prepare(body, original, host)

    _forget_stale(db, workspace_id)
    require(db, user.id, workspace_id, Role.DEVELOPER, lock=True)
    active = db.scalar(
        select(func.count()).where(Replay.workspace_id == workspace_id, Replay.status.in_(("queued", "running")))
    )
    if (active or 0) >= get_settings().max_active_replays_per_workspace:
        raise HTTPException(429, "several replays are still running; wait for one to finish")
    hosts.visit(db, workspace_id, host, 1)  # 404 unless the address is this workspace's
    hosts.check_connected(db, workspace_id, host)

    newest = select(Replay.id).where(Replay.workspace_id == workspace_id).order_by(Replay.created_at.desc(), Replay.id)
    db.execute(
        delete(Replay).where(Replay.id.in_(newest.offset(get_settings().max_replays_per_workspace - 1))),
        execution_options={"synchronize_session": False},
    )
    # What somebody chose to ignore for this address applies again.
    route = original.path.split("?")[0]
    last = db.scalar(
        select(Replay.ignore)
        .where(
            Replay.workspace_id == workspace_id,
            Replay.method == original.method,
            func.split_part(Replay.path, "?", 1) == route,
        )
        .order_by(Replay.created_at.desc())
        .limit(1)
    )
    r = Replay(
        id=uuid.uuid4(), workspace_id=workspace_id, created_by=user.id, host=host, method=original.method,
        path=original.path, original=original.model_dump(mode="json"), ignore=last or [],
        pending=seal.seal(json.dumps(request.__dict__).encode()),
    )  # fmt: skip
    db.add(r)
    audit.record(db, workspace_id, user, ip, "request.replay", f"{original.method} {route}"[:400], address=host)
    db.commit()
    queue.send_task("replay", args=[str(r.id)], expires=STALE.total_seconds())
    db.refresh(r)
    return _detail(db, r)


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[ReplayOut]:
    require(db, user.id, workspace_id, Role.DEVELOPER)
    _forget_stale(db, workspace_id)
    rows = db.execute(
        select(Replay, User.email)
        .outerjoin(User, User.id == Replay.created_by)
        .where(Replay.workspace_id == workspace_id)
        .order_by(Replay.created_at.desc())
        .limit(100)
    )
    return [_out(r, email) for r, email in rows]


@router.get("/{replay_id}")
def detail(replay_id: uuid.UUID, user: CurrentUser, db: Db) -> ReplayDetail:
    r = _find(db, replay_id, user)
    _forget_stale(db, r.workspace_id)
    return _detail(db, r)


@router.patch("/{replay_id}")
def change(replay_id: uuid.UUID, body: ReplayPatch, user: CurrentUser, db: Db) -> ReplayDetail:
    """Sets the fields that the comparison leaves out."""
    r = _find(db, replay_id, user)
    r.ignore = list(dict.fromkeys(body.ignore))
    db.commit()
    return _detail(db, r)


@router.delete("/{replay_id}", status_code=204)
def remove(replay_id: uuid.UUID, user: CurrentUser, db: Db) -> None:
    r = _find(db, replay_id, user)
    db.delete(r)
    db.commit()
