"""Request inspection. Admins turn it on with PATCH /workspaces/{id}."""

import uuid
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query
from sqlalchemy import or_, select

from backend.api.deps import CurrentUser, Db
from backend.models import InspectedRequest, Role
from backend.schemas.debugging import RequestDetail, RequestOut
from backend.services.access import require

router = APIRouter(prefix="/requests", tags=["requests"])


@router.get("")
def list_all(
    workspace_id: uuid.UUID,
    user: CurrentUser,
    db: Db,
    recording_id: uuid.UUID | None = None,
    failed: bool = False,
    path: Annotated[str, Query(max_length=200)] = "",
    before: int | None = None,
    limit: Annotated[int, Query(ge=1, le=2000)] = 100,
) -> list[RequestOut]:
    """Newest first. For the next page, pass the last entry's id as before."""
    require(db, user.id, workspace_id, Role.DEVELOPER)
    t = InspectedRequest
    q = select(t).where(t.workspace_id == workspace_id).order_by(t.id.desc()).limit(limit)
    if recording_id:
        q = q.where(t.recording_id == recording_id)
    if failed:
        q = q.where(or_(t.status >= 400, t.status == 0))
    if path:
        q = q.where(t.path.icontains(path, autoescape=True))
    if before is not None:
        q = q.where(t.id < before)
    return [RequestOut.model_validate(r) for r in db.scalars(q)]


@router.get("/{request_id}")
def detail(request_id: int, user: CurrentUser, db: Db) -> RequestDetail:
    r = db.get(InspectedRequest, request_id)
    if r is None:
        raise HTTPException(404, "request not found")
    try:
        require(db, user.id, r.workspace_id, Role.DEVELOPER)
    except HTTPException as e:
        raise (HTTPException(404, "request not found") if e.status_code == 404 else e) from None
    return RequestDetail.model_validate(r)
