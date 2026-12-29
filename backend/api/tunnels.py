import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from backend import cache
from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import ApiKey, Hostname, Role, Tunnel, User
from backend.schemas import LinkIn, LinkOut, TunnelIn, TunnelOut
from backend.services import audit, tokens
from backend.services.access import check_link_ttl, require
from backend.services.tunnels import register

router = APIRouter(prefix="/tunnels", tags=["tunnels"])


def _describe(db: Session, rows: list[Tunnel]) -> list[TunnelOut]:
    """Adds who made each tunnel and, for connected ones, the live details."""
    live = cache.get_live([str(t.id) for t in rows])
    keys = {k: u for k, u in db.execute(
        select(ApiKey.id, User.email).join(User, User.id == ApiKey.user_id)
        .where(ApiKey.id.in_({v["key_id"] for v in live.values()}))
    )}  # fmt: skip
    makers = {i: e for i, e in db.execute(select(User.id, User.email).where(User.id.in_({t.created_by for t in rows})))}
    out = []
    for t in rows:
        now = live.get(str(t.id))
        out.append(TunnelOut(
            id=t.id, name=t.name, url=get_settings().tunnel_url(t.name), ephemeral=t.ephemeral,
            public=now["public"] if now else t.public, local_port=t.local_port,
            created_by=makers.get(t.created_by) if t.created_by else None,
            created_at=t.created_at, last_seen_at=t.last_seen_at, connected=now is not None,
            connected_at=now["connected_at"] if now else None,
            connected_by=keys.get(now["key_id"]) if now else None,
            agent_version=now["agent_version"] if now else None,
        ))  # fmt: skip
    return out


def _find(db: Session, tunnel_id: uuid.UUID, user: User, minimum: Role) -> tuple[Tunnel, Role]:
    t = db.get(Tunnel, tunnel_id)
    if t is None:
        raise HTTPException(404, "tunnel not found")
    try:
        _, role = require(db, user.id, t.workspace_id, minimum)
    except HTTPException as e:
        raise (HTTPException(404, "tunnel not found") if e.status_code == 404 else e) from None
    return t, role


@router.post("", status_code=201)
def create(body: TunnelIn, user: CurrentUser, db: Db, ip: ClientIp) -> TunnelOut:
    """Reserves a name. The tunnel comes alive when a CLI connects to it."""
    require(db, user.id, body.workspace_id, Role.DEVELOPER, lock=True)
    t = register(db, body.workspace_id, user.id, body.name)
    audit.record(db, t.workspace_id, user, ip, "tunnel.create", t.name)
    db.commit()
    db.refresh(t)
    return _describe(db, [t])[0]


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[TunnelOut]:
    require(db, user.id, workspace_id)
    rows = db.scalars(select(Tunnel).where(Tunnel.workspace_id == workspace_id).order_by(Tunnel.name))
    return _describe(db, list(rows))


@router.delete("/{tunnel_id}", status_code=204)
def remove(tunnel_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    """Ends the tunnel, deletes its routes and frees its name."""
    t, role = _find(db, tunnel_id, user, Role.DEVELOPER)
    if role is Role.DEVELOPER and t.created_by != user.id:
        raise HTTPException(403, "only its creator or an admin can delete a tunnel")
    db.execute(delete(Hostname).where(Hostname.name == t.name))
    audit.record(db, t.workspace_id, user, ip, "tunnel.delete", t.name)
    db.commit()
    cache.routes_changed()


@router.post("/{tunnel_id}/access-links")
def access_link(tunnel_id: uuid.UUID, body: LinkIn, user: CurrentUser, db: Db, ip: ClientIp) -> LinkOut:
    t, role = _find(db, tunnel_id, user, Role.VIEWER)
    check_link_ttl(role, body.ttl_seconds)
    url, _, expires = tokens.tunnel_link(t.workspace_id, t.name, body.ttl_seconds)
    audit.record(db, t.workspace_id, user, ip, "access_link.create", t.name, ttl_seconds=body.ttl_seconds)
    db.commit()
    return LinkOut(url=url, expires_at=expires)
