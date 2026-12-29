"""Multi-service routing: which tunnel answers which path of the shared address."""

import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from backend import cache
from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import Role, ServiceRoute, Tunnel, User
from backend.schemas import RouteIn, RouteOut, RoutePatch
from backend.services import audit
from backend.services.access import require

router = APIRouter(prefix="/routes", tags=["routes"])


def _out(rows: list[tuple[ServiceRoute, str]]) -> list[RouteOut]:
    live = cache.get_live([str(r.tunnel_id) for r, _ in rows])
    return [
        RouteOut(
            id=r.id, path_prefix=r.path_prefix, strip_prefix=r.strip_prefix, tunnel_id=r.tunnel_id,
            tunnel_name=name, connected=str(r.tunnel_id) in live,
        )
        for r, name in rows
    ]  # fmt: skip


def _target(db: Session, workspace_id: uuid.UUID, tunnel_id: uuid.UUID) -> Tunnel:
    t = db.scalar(select(Tunnel).where(Tunnel.id == tunnel_id, Tunnel.workspace_id == workspace_id))
    if t is None:
        raise HTTPException(404, "tunnel not found in this workspace")
    if t.ephemeral:
        raise HTTPException(400, "routes need a tunnel with a fixed name; reserve one, or use expose --name")
    return t


def _find(db: Session, route_id: uuid.UUID, user: User) -> ServiceRoute:
    r = db.get(ServiceRoute, route_id)
    if r is None:
        raise HTTPException(404, "route not found")
    try:
        require(db, user.id, r.workspace_id, Role.DEVELOPER, lock=True)
    except HTTPException as e:
        raise (HTTPException(404, "route not found") if e.status_code == 404 else e) from None
    return r


@router.post("", status_code=201)
def create(body: RouteIn, user: CurrentUser, db: Db, ip: ClientIp) -> RouteOut:
    require(db, user.id, body.workspace_id, Role.DEVELOPER, lock=True)
    t = _target(db, body.workspace_id, body.tunnel_id)
    mine = select(func.count()).where(ServiceRoute.workspace_id == body.workspace_id)
    if (db.scalar(mine) or 0) >= get_settings().max_routes_per_workspace:
        raise HTTPException(403, "this workspace has reached its route limit")
    if db.scalar(mine.where(ServiceRoute.path_prefix == body.path_prefix)):
        raise HTTPException(409, f"{body.path_prefix} already has a route")
    r = ServiceRoute(**body.model_dump())
    db.add(r)
    audit.record(db, body.workspace_id, user, ip, "route.create", r.path_prefix, tunnel=t.name, strip=r.strip_prefix)
    db.commit()
    cache.routes_changed()
    return _out([(r, t.name)])[0]


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[RouteOut]:
    require(db, user.id, workspace_id)
    rows = db.execute(
        select(ServiceRoute, Tunnel.name)
        .join(Tunnel, Tunnel.id == ServiceRoute.tunnel_id)
        .where(ServiceRoute.workspace_id == workspace_id)
        .order_by(ServiceRoute.path_prefix)
    )
    return _out([(r, name) for r, name in rows])


@router.patch("/{route_id}")
def change(route_id: uuid.UUID, body: RoutePatch, user: CurrentUser, db: Db, ip: ClientIp) -> RouteOut:
    r = _find(db, route_id, user)
    t = _target(db, r.workspace_id, body.tunnel_id or r.tunnel_id)
    r.tunnel_id = t.id
    if body.strip_prefix is not None:
        r.strip_prefix = body.strip_prefix
    audit.record(db, r.workspace_id, user, ip, "route.update", r.path_prefix, tunnel=t.name, strip=r.strip_prefix)
    db.commit()
    cache.routes_changed()
    return _out([(r, t.name)])[0]


@router.delete("/{route_id}", status_code=204)
def remove(route_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    r = _find(db, route_id, user)
    db.delete(r)
    audit.record(db, r.workspace_id, user, ip, "route.delete", r.path_prefix)
    db.commit()
    cache.routes_changed()
