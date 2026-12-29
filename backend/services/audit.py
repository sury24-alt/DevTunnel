import uuid
from typing import Any

from sqlalchemy.orm import Session

from backend.models import AuditLog, User


def record(
    db: Session, workspace_id: uuid.UUID, actor: User, ip: str | None, action: str, target: str, **detail: Any
) -> None:
    """Adds an entry to the caller's transaction, so an action and its audit
    record are saved together or not at all. Never pass secrets in detail."""
    db.add(
        AuditLog(
            workspace_id=workspace_id,
            actor_id=actor.id,
            actor_email=actor.email,
            action=action,
            target=target,
            detail=detail,
            ip=ip,
        )
    )
