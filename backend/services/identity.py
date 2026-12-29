"""Who is calling: Supabase Auth, or local accounts for development."""

import hashlib
import hmac
import secrets
import time
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import httpx
import jwt
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from backend.config import Settings, get_settings
from backend.models import User
from backend.schemas import SessionOut


@dataclass(frozen=True)
class Identity:
    id: uuid.UUID
    email: str


def unauthorized(message: str = "please sign in again") -> HTTPException:
    return HTTPException(401, message)


class Provider(ABC):
    @abstractmethod
    def verify(self, token: str) -> Identity: ...

    @abstractmethod
    def signup(self, db: Session, email: str, password: str) -> SessionOut | None: ...

    @abstractmethod
    def login(self, db: Session, email: str, password: str) -> SessionOut: ...

    @abstractmethod
    def refresh(self, db: Session, refresh_token: str) -> SessionOut: ...

    @abstractmethod
    def logout(self, token: str) -> None: ...


class SupabaseProvider(Provider):
    """Uses the project's asymmetric signing keys. Projects still on the legacy
    shared secret must migrate to signing keys in the Supabase dashboard."""

    def __init__(self, s: Settings, transport: httpx.BaseTransport | None = None) -> None:
        self.base = s.supabase_url + "/auth/v1"
        self.http = httpx.Client(
            base_url=self.base, headers={"apikey": s.supabase_publishable_key}, timeout=10, transport=transport
        )
        # Supabase asks for at most 10 to 20 minutes of caching.
        self.jwks = jwt.PyJWKClient(self.base + "/.well-known/jwks.json", lifespan=600, timeout=10)

    def verify(self, token: str) -> Identity:
        try:
            key = self.jwks.get_signing_key_from_jwt(token)
            claims = jwt.decode(
                token, key, algorithms=["ES256", "RS256"], audience="authenticated", issuer=self.base,
                options={"require": ["exp", "sub"]}, leeway=10,
            )  # fmt: skip
            identity = Identity(uuid.UUID(claims["sub"]), str(claims.get("email") or "").lower())
        except jwt.PyJWKClientConnectionError as e:
            raise HTTPException(503, "the sign-in service is unreachable") from e
        except (jwt.PyJWTError, ValueError) as e:
            raise unauthorized() from e
        if claims.get("is_anonymous") or not identity.email:
            raise HTTPException(403, "an account with an e-mail address is required")
        return identity

    def _post(self, path: str, body: dict[str, str], **kw: Any) -> dict[str, Any]:
        try:
            r = self.http.post(path, json=body, **kw)
        except httpx.HTTPError as e:
            raise HTTPException(503, "the sign-in service is unreachable") from e
        try:
            data = r.json() if r.content else {}
        except ValueError:
            data = {}
        if r.status_code >= 500:
            raise HTTPException(503, "the sign-in service failed")
        if r.status_code >= 400:
            message = data.get("msg") or data.get("error_description") or "sign-in failed"
            raise HTTPException(429 if r.status_code == 429 else 400, str(message))
        return dict(data)

    @staticmethod
    def _session(d: dict[str, Any]) -> SessionOut:
        return SessionOut(
            access_token=d["access_token"], refresh_token=d["refresh_token"], expires_in=int(d["expires_in"])
        )

    def signup(self, db: Session, email: str, password: str) -> SessionOut | None:
        d = self._post("/signup", {"email": email, "password": password})
        return self._session(d) if d.get("access_token") else None

    def login(self, db: Session, email: str, password: str) -> SessionOut:
        return self._session(
            self._post("/token", {"email": email, "password": password}, params={"grant_type": "password"})
        )

    def refresh(self, db: Session, refresh_token: str) -> SessionOut:
        try:
            return self._session(
                self._post("/token", {"refresh_token": refresh_token}, params={"grant_type": "refresh_token"})
            )
        except HTTPException as e:
            raise (unauthorized() if e.status_code == 400 else e) from None

    def logout(self, token: str) -> None:
        self._post("/logout", {}, params={"scope": "local"}, headers={"Authorization": f"Bearer {token}"})


class LocalProvider(Provider):
    """Passwords in our own database. There is no e-mail confirmation or
    password reset, which is why settings refuse it outside development."""

    ACCESS_TTL, REFRESH_TTL = 3600, 30 * 24 * 3600

    def __init__(self, s: Settings) -> None:
        self.secret = s.signing_secret.get_secret_value()

    def _token(self, user: User, kind: str, ttl: int) -> str:
        now = int(time.time())
        claims = {"iss": "devtunnel", "aud": f"devtunnel-user-{kind}", "sub": str(user.id), "email": user.email}
        return jwt.encode({**claims, "iat": now, "exp": now + ttl}, self.secret, algorithm="HS256")

    def _decode(self, token: str, kind: str) -> Identity:
        try:
            c = jwt.decode(
                token, self.secret, algorithms=["HS256"], audience=f"devtunnel-user-{kind}", issuer="devtunnel",
                options={"require": ["exp", "sub"]},
            )  # fmt: skip
        except jwt.PyJWTError as e:
            raise unauthorized() from e
        return Identity(uuid.UUID(c["sub"]), c["email"])

    def _session(self, user: User) -> SessionOut:
        return SessionOut(
            access_token=self._token(user, "access", self.ACCESS_TTL),
            refresh_token=self._token(user, "refresh", self.REFRESH_TTL),
            expires_in=self.ACCESS_TTL,
        )

    def verify(self, token: str) -> Identity:
        return self._decode(token, "access")

    def signup(self, db: Session, email: str, password: str) -> SessionOut:
        user = User(email=email, password_hash=_hash_password(password))
        db.add(user)
        try:
            db.commit()
        except IntegrityError as e:
            raise HTTPException(409, "an account with this e-mail address already exists") from e
        return self._session(user)

    def login(self, db: Session, email: str, password: str) -> SessionOut:
        user = db.scalar(select(User).where(func.lower(User.email) == email, User.password_hash.is_not(None)))
        # Hash either way, so that timing does not reveal who has an account.
        ok = _check_password(password, (user and user.password_hash) or NO_PASSWORD)
        if not user or not ok:
            raise HTTPException(400, "wrong e-mail address or password")
        return self._session(user)

    def refresh(self, db: Session, refresh_token: str) -> SessionOut:
        user = db.get(User, self._decode(refresh_token, "refresh").id)
        if not user:
            raise unauthorized()
        return self._session(user)

    def logout(self, token: str) -> None:
        pass  # the dashboard deletes its cookies; tokens simply expire


def _scrypt(password: str, salt: bytes) -> bytes:
    return hashlib.scrypt(password.encode(), salt=salt, n=2**15, r=8, p=1, maxmem=64 * 1024 * 1024)


def _hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}${_scrypt(password, salt).hex()}"


NO_PASSWORD = "00" * 16 + "$" + "00" * 64


NO_PASSWORD = "00" * 16 + "$" + "00" * 64


def _check_password(password: str, stored: str) -> bool:
    salt, _, digest = stored.partition("$")
    return hmac.compare_digest(_scrypt(password, bytes.fromhex(salt)).hex(), digest)


@lru_cache
def provider() -> Provider:
    s = get_settings()
    return LocalProvider(s) if s.auth_mode == "local" else SupabaseProvider(s)
