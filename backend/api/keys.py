import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import func, select

from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import ApiKey, Role, User
from backend.schemas import ApiKeyCreated, ApiKeyIn, ApiKeyOut
from backend.services import audit, tokens
from backend.services.access import require

router = APIRouter(prefix="/api-keys", tags=["api keys"])


def _out(k: ApiKey, email: str) -> ApiKeyOut:
    return ApiKeyOut(
        id=k.id, name=k.name, user_id=k.user_id, user_email=email, created_at=k.created_at, last_used_at=k.last_used_at
    )


@router.post("", status_code=201)
def create(body: ApiKeyIn, user: CurrentUser, db: Db, ip: ClientIp) -> ApiKeyCreated:
    """Creates a key for `devtunnel login`. The secret is returned only here."""
    require(db, user.id, body.workspace_id, Role.DEVELOPER, lock=True)
    count = db.scalar(
        select(func.count()).where(
            ApiKey.workspace_id == body.workspace_id, ApiKey.user_id == user.id, ApiKey.revoked_at.is_(None)
        )
    )
    if (count or 0) >= get_settings().max_keys_per_member:
        raise HTTPException(403, "you have reached the API key limit; revoke one first")
    key_id, digest, secret = tokens.new_api_key()
    k = ApiKey(id=key_id, secret_hash=digest, name=body.name, workspace_id=body.workspace_id, user_id=user.id)
    db.add(k)
    audit.record(db, body.workspace_id, user, ip, "api_key.create", body.name, key_id=key_id)
    db.commit()
    db.refresh(k)
    return ApiKeyCreated(**_out(k, user.email).model_dump(), secret=secret)


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[ApiKeyOut]:
    """Your own keys; admins see everyone's."""
    _, role = require(db, user.id, workspace_id)
    q = (
        select(ApiKey, User.email)
        .join(User, User.id == ApiKey.user_id)
        .where(ApiKey.workspace_id == workspace_id, ApiKey.revoked_at.is_(None))
        .order_by(ApiKey.created_at)
    )
    if role.rank < Role.ADMIN.rank:
        q = q.where(ApiKey.user_id == user.id)
    return [_out(k, email) for k, email in db.execute(q)]


@router.delete("/{key_id}", status_code=204)
def revoke(key_id: str, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    """Revokes a key and, at the gateway's next sync, ends its tunnels."""
    k = db.scalar(select(ApiKey).where(ApiKey.id == key_id, ApiKey.revoked_at.is_(None)))
    if k is None:
        raise HTTPException(404, "API key not found")
    try:
        require(db, user.id, k.workspace_id, Role.VIEWER if k.user_id == user.id else Role.ADMIN)
    except HTTPException as e:
        raise HTTPException(404, "API key not found") from e
    k.revoked_at = func.now()
    audit.record(db, k.workspace_id, user, ip, "api_key.revoke", k.name, key_id=k.id)
    db.commit()
