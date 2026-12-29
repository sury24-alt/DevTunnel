"""Simulated failures, as the gateway needs to know them."""

import uuid
from datetime import UTC, datetime

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from backend.models import Fault
from backend.schemas import GatewayFault


def in_force(db: Session, workspaces: set[uuid.UUID]) -> list[GatewayFault]:
    """Newest first: the gateway prefers the first of two equal ones."""
    now = datetime.now(UTC)
    rows = db.scalars(
        select(Fault)
        .where(Fault.workspace_id.in_(workspaces), Fault.expires_at > now)
        .order_by(Fault.created_at.desc(), Fault.id)
    )
    return [
        GatewayFault(
            id=f.id, workspace_id=f.workspace_id, host=f.host, path_prefix=f.path_prefix, percent=f.percent,
            kind=f.kind, settings=f.settings, ttl_seconds=(f.expires_at - now).total_seconds(),
        )
        for f in rows
    ]  # fmt: skip


def count(db: Session, hits: dict[uuid.UUID, int]) -> None:
    for fault_id, n in hits.items():
        if n:
            db.execute(update(Fault).where(Fault.id == fault_id, Fault.hits < n).values(hits=n))
