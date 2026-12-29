"""Redis: live tunnel metadata, the routing version and rate limits.

Nothing here is the only copy of anything. If Redis is emptied, the gateway's
next sync restores the live data within seconds.
"""

import json
import secrets
import time
from functools import lru_cache
from typing import Any

import redis

from backend.config import get_settings

LIVE_TTL = 15  # seconds; the gateway syncs every 2
ROUTES_TTL = 60


@lru_cache
def client() -> "redis.Redis":
    return redis.Redis.from_url(
        get_settings().redis_url, decode_responses=True, socket_timeout=3, socket_connect_timeout=3
    )


def allow(scope: str, who: str, per_minute: int) -> bool:
    """Counts one event in a fixed one-minute window."""
    key = f"rate:{scope}:{who}:{int(time.time() // 60)}"
    pipe = client().pipeline()
    pipe.incr(key)
    pipe.expire(key, 120)
    count, _ = pipe.execute()
    return int(count) <= per_minute


def set_live(gateway_id: str, tunnels: dict[str, dict[str, Any]]) -> None:
    """Replaces the set of tunnels (by tunnel ID) connected to one gateway."""
    r = client()
    index = f"gateway:{gateway_id}:tunnels"
    gone = {str(t) for t in r.smembers(index)} - tunnels.keys()
    pipe = r.pipeline()
    for t in gone:
        pipe.delete(f"live:{t}")
    pipe.delete(index)
    for t, meta in tunnels.items():
        pipe.set(f"live:{t}", json.dumps({**meta, "gateway_id": gateway_id}), ex=LIVE_TTL)
    if tunnels:
        pipe.sadd(index, *tunnels)
        pipe.expire(index, 3600)
    pipe.execute()


def get_live(tunnel_ids: list[str]) -> dict[str, dict[str, Any]]:
    if not tunnel_ids:
        return {}
    values = client().mget([f"live:{t}" for t in tunnel_ids])
    return {t: json.loads(v) for t, v in zip(tunnel_ids, values, strict=True) if v}


def routes_version() -> str:
    """Changes whenever routing may have changed, and at least once a minute."""
    r = client()
    r.set("routes:version", secrets.token_hex(8), ex=ROUTES_TTL, nx=True)
    return str(r.get("routes:version") or "")


def routes_changed() -> None:
    """Call after committing a change to workspaces, routes or tunnel names."""
    client().set("routes:version", secrets.token_hex(8), ex=ROUTES_TTL)


def once_per(name: str, seconds: int) -> bool:
    return bool(client().set(f"once:{name}", "1", ex=seconds, nx=True))
