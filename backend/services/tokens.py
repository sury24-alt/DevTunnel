"""Tokens that the gateway verifies (gateway/security/tokens.go), and hashing
of the random secrets we hand out."""

import hashlib
import secrets
import time
import uuid
from datetime import UTC, datetime
from urllib.parse import urlencode

import jwt

from backend.config import get_settings

ISSUER = "devtunnel"
CONNECT_TTL = 120
ACCESS_PARAM = "__devtunnel_access"
RECORD_PARAM = "__devtunnel_record"
RECORD_AUDIENCE = "devtunnel-record"
REPLAY_AUDIENCE = "devtunnel-replay"
# The gateway refuses tokens "issued in the future", so allow for its clock
# being a little behind ours.
CLOCK_SKEW = 30


def hash_secret(secret: str) -> str:
    # The secrets have 256 bits of entropy, so a fast hash is enough.
    return hashlib.sha256(secret.encode()).hexdigest()


def new_api_key() -> tuple[str, str, str]:
    """Returns (id, secret hash, full key). The full key is not stored."""
    key_id, secret = secrets.token_hex(6), secrets.token_urlsafe(32)
    return key_id, hash_secret(secret), f"dtk_{key_id}_{secret}"


def parse_api_key(presented: str) -> tuple[str, str] | None:
    parts = presented.split("_", 2)
    if len(parts) != 3 or parts[0] != "dtk":
        return None
    return parts[1], hash_secret(parts[2])


def _sign(audience: str, workspace_id: uuid.UUID, ttl: int, **claims: object) -> tuple[str, datetime]:
    now = int(time.time())
    payload = {
        "iss": ISSUER,
        "aud": audience,
        "sub": str(workspace_id),
        "iat": now - CLOCK_SKEW,
        "exp": now + ttl,
        **claims,
    }
    token = jwt.encode(payload, get_settings().signing_secret.get_secret_value(), algorithm="HS256")
    return token, datetime.fromtimestamp(now + ttl, UTC)


def connect(
    workspace_id: uuid.UUID, key_id: str, tunnel_id: uuid.UUID, name: str, allow_public: bool
) -> tuple[str, datetime]:
    return _sign(
        "devtunnel-connect", workspace_id, CONNECT_TTL, tunnel=name, tid=str(tunnel_id), kid=key_id,
        allow_public=allow_public,
    )  # fmt: skip


def _link(audience: str, workspace_id: uuid.UUID, name: str, ttl: int) -> tuple[str, str, datetime]:
    token, expires = _sign(audience, workspace_id, ttl, tunnel=name)
    return f"{get_settings().tunnel_url(name)}/?{urlencode({ACCESS_PARAM: token})}", token, expires


def tunnel_link(workspace_id: uuid.UUID, name: str, ttl: int) -> tuple[str, str, datetime]:
    """Returns (url, token, expiry) of a link that opens one private tunnel."""
    return _link("devtunnel-visit", workspace_id, name, ttl)


def record_link(workspace_id: uuid.UUID, visit_url: str, name: str, recording_id: uuid.UUID, ttl: int) -> str:
    """Extends an access link so that it also offers to record a bug."""
    token, _ = _sign(RECORD_AUDIENCE, workspace_id, ttl, tunnel=name, rid=str(recording_id))
    return f"{visit_url}&{urlencode({RECORD_PARAM: token})}"


def replay_mark(workspace_id: uuid.UUID, name: str, replay_id: uuid.UUID, ttl: int) -> str:
    """Makes the gateway report a request as the answer to a replay."""
    return _sign(REPLAY_AUDIENCE, workspace_id, ttl, tunnel=name, rpl=str(replay_id))[0]


def verify_record(token: str) -> tuple[uuid.UUID, uuid.UUID] | None:
    """Returns the workspace and recording that a recorder may write to."""
    try:
        claims = jwt.decode(
            token, get_settings().signing_secret.get_secret_value(), algorithms=["HS256"],
            audience=RECORD_AUDIENCE, issuer=ISSUER, options={"require": ["exp", "sub", "rid"]},
        )  # fmt: skip
        return uuid.UUID(claims["sub"]), uuid.UUID(claims["rid"])
    except (jwt.InvalidTokenError, ValueError):
        return None


def workspace_link(workspace_id: uuid.UUID, slug: str, ttl: int) -> tuple[str, str, datetime]:
    """The same for a workspace's shared address. The audience differs, so
    neither kind of link ever opens the other kind of address."""
    return _link("devtunnel-visit-workspace", workspace_id, slug, ttl)
