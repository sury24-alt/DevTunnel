"""Workspace permissions. Every handler that touches workspace data goes
through require()."""

import uuid

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.models import ApiKey, Membership, Role, Workspace


def require(
    db: Session, user_id: uuid.UUID, workspace_id: uuid.UUID, minimum: Role = Role.VIEWER, *, lock: bool = False
) -> tuple[Workspace, Role]:
    """Returns the workspace and the user's role in it.

    Outsiders get 404, the same as for a workspace that does not exist. With
    lock, changes to the workspace's members, routes and names wait their turn.
    """
    q = select(Workspace).where(Workspace.id == workspace_id)
    workspace = db.scalar(q.with_for_update() if lock else q)
    # Read after taking the lock, so that a concurrent demotion counts.
    role = db.scalar(
        select(Membership.role).where(Membership.workspace_id == workspace_id, Membership.user_id == user_id)
    )
    if workspace is None or role is None:
        raise HTTPException(404, "workspace not found")
    if Role(role).rank < minimum.rank:
        raise HTTPException(403, f"this needs the {minimum} role")
    return workspace, Role(role)


def check_link_ttl(role: Role, ttl_seconds: int) -> None:
    """A link works for whoever holds it. Viewers need one to open an address
    themselves, but only developers may make links worth handing out."""
    if role is Role.VIEWER and ttl_seconds > 3600:
        raise HTTPException(403, "viewers can only create links of up to 1 hour")


def active_keys(db: Session, key_ids: set[str]) -> dict[str, ApiKey]:
    """The keys that still work: not revoked, and their user may still
    connect tunnels in the workspace."""
    rows = db.scalars(
        select(ApiKey)
        .join(Membership, (Membership.workspace_id == ApiKey.workspace_id) & (Membership.user_id == ApiKey.user_id))
        .where(ApiKey.id.in_(key_ids), ApiKey.revoked_at.is_(None), Membership.role != Role.VIEWER)
    )
    return {k.id: k for k in rows}
