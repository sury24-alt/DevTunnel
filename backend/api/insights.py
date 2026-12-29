import uuid
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import select

from backend import cache
from backend.api.deps import CurrentUser, Db
from backend.models import AuditLog, Role, Tunnel
from backend.schemas import AuditOut, MetricsOut
from backend.services import metrics
from backend.services.access import require

router = APIRouter(tags=["insights"])


@router.get("/metrics")
def traffic(workspace_id: uuid.UUID, user: CurrentUser, db: Db, hours: int = 24) -> MetricsOut:
    require(db, user.id, workspace_id)
    if hours not in metrics.STEPS:
        raise HTTPException(400, f"hours must be one of {sorted(metrics.STEPS)}")
    points = metrics.series(db, workspace_id, hours)
    tunnels = [str(t) for t in db.scalars(select(Tunnel.id).where(Tunnel.workspace_id == workspace_id))]
    return MetricsOut(
        hours=hours, step_seconds=metrics.STEPS[hours], active_tunnels=len(cache.get_live(tunnels)),
        requests=sum(p.requests for p in points), errors=sum(p.errors for p in points),
        p95_ms=metrics.p95(db, workspace_id, points[0].at), series=points,
    )  # fmt: skip


@router.get("/audit-logs")
def audit_logs(
    workspace_id: uuid.UUID,
    user: CurrentUser,
    db: Db,
    before: int | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> list[AuditOut]:
    """Newest first. For the next page, pass the last entry's id as before."""
    require(db, user.id, workspace_id, Role.ADMIN)
    q = select(AuditLog).where(AuditLog.workspace_id == workspace_id).order_by(AuditLog.id.desc()).limit(limit)
    if before is not None:
        q = q.where(AuditLog.id < before)
    return [AuditOut.model_validate(a) for a in db.scalars(q)]
