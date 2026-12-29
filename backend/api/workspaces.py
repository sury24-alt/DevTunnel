import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, func, select

from backend import cache, storage
from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import Membership, Role, User, Workspace
from backend.schemas import LinkIn, LinkOut, WorkspaceIn, WorkspaceOut, WorkspacePatch
from backend.services import audit, tokens
from backend.services.access import check_link_ttl, require
from backend.services.tunnels import reserve_hostname

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


def _out(w: Workspace, role: str) -> WorkspaceOut:
    return WorkspaceOut(
        id=w.id, name=w.name, slug=w.slug, public=w.public, allow_public_tunnels=w.allow_public_tunnels,
        inspect_requests=w.inspect_requests, created_at=w.created_at, role=Role(role),
        url=get_settings().tunnel_url(w.slug),
    )  # fmt: skip


@router.post("", status_code=201)
def create(body: WorkspaceIn, user: CurrentUser, db: Db, ip: ClientIp) -> WorkspaceOut:
    db.execute(select(User.id).where(User.id == user.id).with_for_update())  # makes the count below exact
    owned = db.scalar(select(func.count()).where(Membership.user_id == user.id, Membership.role == Role.OWNER))
    if (owned or 0) >= get_settings().max_workspaces_per_user:
        raise HTTPException(403, "you own the maximum number of workspaces")
    w = Workspace(id=uuid.uuid4(), name=body.name, slug=body.slug)
    # Slugs are only ever taken together with their hostname, so the unique
    # constraint on workspaces.slug cannot fail once the hostname is ours.
    if db.scalar(select(Workspace.id).where(Workspace.slug == body.slug)):
        raise HTTPException(409, "this name is already taken")
    db.add(w)
    db.flush()
    reserve_hostname(db, body.slug, w.id)
    db.add(Membership(workspace_id=w.id, user_id=user.id, role=Role.OWNER))
    audit.record(db, w.id, user, ip, "workspace.create", w.slug)
    db.commit()
    cache.routes_changed()
    return _out(w, Role.OWNER)


@router.get("")
def list_all(user: CurrentUser, db: Db) -> list[WorkspaceOut]:
    rows = db.execute(
        select(Workspace, Membership.role)
        .join(Membership)
        .where(Membership.user_id == user.id)
        .order_by(Workspace.name)
    )
    return [_out(w, role) for w, role in rows]


@router.patch("/{workspace_id}")
def change(workspace_id: uuid.UUID, body: WorkspacePatch, user: CurrentUser, db: Db, ip: ClientIp) -> WorkspaceOut:
    w, role = require(db, user.id, workspace_id, Role.ADMIN, lock=True)
    changes = {k: v for k, v in body.model_dump(exclude_none=True).items() if getattr(w, k) != v}
    if changes:
        for k, v in changes.items():
            setattr(w, k, v)
        audit.record(db, w.id, user, ip, "workspace.update", w.slug, **changes)
        db.commit()
        cache.routes_changed()
    return _out(w, role)


@router.delete("/{workspace_id}", status_code=204)
def remove(workspace_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    w, _ = require(db, user.id, workspace_id, Role.OWNER, lock=True)
    audit.record(db, w.id, user, ip, "workspace.delete", w.slug)
    db.execute(delete(Workspace).where(Workspace.id == w.id))
    db.commit()
    cache.routes_changed()
    storage.delete_prefix(storage.workspace_prefix(w.id))


@router.post("/{workspace_id}/access-links")
def access_link(workspace_id: uuid.UUID, body: LinkIn, user: CurrentUser, db: Db, ip: ClientIp) -> LinkOut:
    w, role = require(db, user.id, workspace_id)
    check_link_ttl(role, body.ttl_seconds)
    url, _, expires = tokens.workspace_link(w.id, w.slug, body.ttl_seconds)
    audit.record(db, w.id, user, ip, "access_link.create", w.slug, ttl_seconds=body.ttl_seconds)
    db.commit()
    return LinkOut(url=url, expires_at=expires)
