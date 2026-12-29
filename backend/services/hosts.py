"""The addresses that people record and test: a tunnel's own, or the
workspace's shared one."""

import uuid
from datetime import datetime

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend import cache
from backend.models import ServiceRoute, Tunnel, Workspace
from backend.services import tokens


def _tunnel(db: Session, workspace_id: uuid.UUID, host: str) -> Tunnel | None:
    return db.scalar(select(Tunnel).where(Tunnel.name == host, Tunnel.workspace_id == workspace_id))


def visit(db: Session, workspace_id: uuid.UUID, host: str, ttl: int) -> tuple[str, str, datetime]:
    """Returns (url, token, expiry) of an access link."""
    if _tunnel(db, workspace_id, host):
        return tokens.tunnel_link(workspace_id, host, ttl)
    if db.scalar(select(Workspace.id).where(Workspace.id == workspace_id, Workspace.slug == host)):
        return tokens.workspace_link(workspace_id, host, ttl)
    raise HTTPException(404, f"{host} no longer exists in this workspace")


def check_connected(db: Session, workspace_id: uuid.UUID, host: str) -> None:
    tunnel = _tunnel(db, workspace_id, host)
    behind = (
        [tunnel.id]
        if tunnel
        else db.scalars(select(ServiceRoute.tunnel_id).where(ServiceRoute.workspace_id == workspace_id))
    )
    if not cache.get_live([str(t) for t in behind]):
        raise HTTPException(409, f"nobody is running {host} right now")
