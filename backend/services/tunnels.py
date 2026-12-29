import uuid
from datetime import UTC, datetime, timedelta

from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from backend.config import get_settings
from backend.models import Hostname, Tunnel
from backend.services import names


def reserve_hostname(db: Session, name: str, workspace_id: uuid.UUID) -> None:
    # ON CONFLICT waits for a concurrent transaction on the same name.
    got = db.scalar(
        insert(Hostname).values(name=name, workspace_id=workspace_id).on_conflict_do_nothing().returning(Hostname.name)
    )
    if got is None:
        raise HTTPException(409, "this name is already taken")


def register(db: Session, workspace_id: uuid.UUID, user_id: uuid.UUID, name: str) -> Tunnel:
    """Creates a tunnel. The caller holds the workspace lock and commits."""
    ephemeral = names.is_generated(name)
    count = db.scalar(select(func.count()).where(Tunnel.workspace_id == workspace_id, Tunnel.ephemeral == ephemeral))
    if (count or 0) >= get_settings().max_tunnels_per_workspace * (4 if ephemeral else 1):
        raise HTTPException(403, "this workspace has reached its tunnel limit; delete some first")
    reserve_hostname(db, name, workspace_id)
    tunnel = Tunnel(workspace_id=workspace_id, name=name, ephemeral=ephemeral, created_by=user_id)
    db.add(tunnel)
    db.flush()
    return tunnel


def forget_unused(db: Session) -> None:
    """Drops generated names a day after they were last connected."""
    old = datetime.now(UTC) - timedelta(days=1)
    stale = select(Tunnel.name).where(Tunnel.ephemeral, func.coalesce(Tunnel.last_seen_at, Tunnel.created_at) < old)
    db.execute(delete(Hostname).where(Hostname.name.in_(stale)))
