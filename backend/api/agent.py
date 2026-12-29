"""What the CLI calls. The gateway forwards these requests, so developers only
ever need the gateway's address. The paths and replies match the gateway's own
standalone mode (gateway/server/server.go)."""

import hmac
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select

from backend.api.deps import Bearer, ClientIp, Db
from backend.models import ApiKey, Role, Tunnel, User
from backend.schemas import AgentLinkIn, TunnelTokenIn
from backend.services import audit, names, tokens
from backend.services.access import active_keys, require
from backend.services.tunnels import register

router = APIRouter(prefix="/agent/v1", tags=["agent"])


def agent_key(token: Bearer, db: Db) -> ApiKey:
    parsed = tokens.parse_api_key(token)
    key = active_keys(db, {parsed[0]}).get(parsed[0]) if parsed else None
    if not parsed or not key or not hmac.compare_digest(key.secret_hash, parsed[1]):
        raise HTTPException(401, "invalid or revoked API key")
    now = datetime.now(UTC)
    if not key.last_used_at or now - key.last_used_at > timedelta(minutes=1):
        key.last_used_at = now
        db.commit()
    return key


Key = Annotated[ApiKey, Depends(agent_key)]


@router.get("/whoami")
def whoami(key: Key, db: Db) -> dict[str, str]:
    workspace, _ = require(db, key.user_id, key.workspace_id)
    user = db.get_one(User, key.user_id)
    return {"user": user.email, "key_id": key.id, "workspace": workspace.slug}


@router.post("/tunnel-tokens")
def tunnel_token(body: TunnelTokenIn, key: Key, db: Db, ip: ClientIp) -> dict[str, Any]:
    workspace, _ = require(db, key.user_id, key.workspace_id, Role.DEVELOPER, lock=True)
    if body.public and not workspace.allow_public_tunnels:
        raise HTTPException(403, "this workspace does not allow public tunnels")
    name = body.name or names.generate()
    if not names.is_generated(name):
        try:
            names.check(name)
        except ValueError as e:
            raise HTTPException(400, str(e)) from e
    tunnel = db.scalar(select(Tunnel).where(Tunnel.name == name))
    if tunnel is None:
        tunnel = register(db, workspace.id, key.user_id, name)
        if not tunnel.ephemeral:
            audit.record(db, workspace.id, db.get_one(User, key.user_id), ip, "tunnel.create", name, key_id=key.id)
    elif tunnel.workspace_id != workspace.id:
        raise HTTPException(403, "this name is reserved by another workspace")
    db.commit()
    token, expires = tokens.connect(workspace.id, key.id, tunnel.id, name, body.public)
    return {"token": token, "name": name, "expires_at": expires}


@router.post("/access-links")
def access_link(body: AgentLinkIn, key: Key, db: Db, ip: ClientIp) -> dict[str, Any]:
    tunnel = db.scalar(select(Tunnel).where(Tunnel.name == body.name, Tunnel.workspace_id == key.workspace_id))
    if tunnel is None:
        raise HTTPException(404, "your workspace has no tunnel with this name")
    url, token, expires = tokens.tunnel_link(tunnel.workspace_id, tunnel.name, body.ttl_seconds)
    user = db.get_one(User, key.user_id)
    audit.record(
        db, key.workspace_id, user, ip, "access_link.create", tunnel.name, ttl_seconds=body.ttl_seconds, key_id=key.id
    )
    db.commit()
    return {"url": url, "token": token, "expires_at": expires}
