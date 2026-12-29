import hmac
from typing import Annotated

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from backend import cache
from backend.config import get_settings
from backend.db import get_db
from backend.models import User
from backend.services import identity

Db = Annotated[Session, Depends(get_db)]


def client_ip(request: Request) -> str:
    """The caller's address. Uvicorn applies X-Forwarded-For only from
    addresses in --forwarded-allow-ips."""
    return request.client.host if request.client else "unknown"


ClientIp = Annotated[str, Depends(client_ip)]


def bearer(request: Request) -> str:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    return token if scheme.lower() == "bearer" else ""


Bearer = Annotated[str, Depends(bearer)]


def _throttle(scope: str, who: str, per_minute: int) -> None:
    if not cache.allow(scope, who, per_minute):
        raise HTTPException(429, "too many requests; try again in a minute", headers={"Retry-After": "60"})


def auth_rate_limit(ip: ClientIp) -> None:
    _throttle("auth", ip, get_settings().auth_rate_per_minute)


def current_user(token: Bearer, db: Db) -> User:
    if not token:
        raise identity.unauthorized("please sign in")
    who = identity.provider().verify(token)
    _throttle("api", str(who.id), get_settings().api_rate_per_minute)
    user = db.scalar(select(User).where(User.id == who.id))
    if user is None:
        if get_settings().auth_mode == "local":
            raise identity.unauthorized()  # the account was deleted
        db.execute(insert(User).values(id=who.id, email=who.email).on_conflict_do_nothing())
        db.commit()
        user = db.scalars(select(User).where(User.id == who.id)).one()
    elif user.email != who.email:
        db.execute(update(User).where(User.id == who.id).values(email=who.email))
        db.commit()
        user.email = who.email
    return user


CurrentUser = Annotated[User, Depends(current_user)]


def from_gateway(token: Bearer) -> None:
    if not hmac.compare_digest(token.encode(), get_settings().gateway_token.get_secret_value().encode()):
        raise HTTPException(401, "invalid gateway token")
