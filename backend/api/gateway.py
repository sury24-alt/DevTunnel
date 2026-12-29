"""The gateway reports here every 2 seconds, and is told what to change."""

import json
import logging
import re
from collections import defaultdict
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from backend import cache
from backend.api.deps import Db, from_gateway
from backend.models import ServiceRoute, Tunnel, Workspace
from backend.schemas import GatewayRoute, GatewayWorkspace, SyncIn, SyncOut
from backend.schemas.debugging import CapturedRequest, CapturedRequests
from backend.services import faults, metrics, requests
from backend.services.access import active_keys
from backend.services.tunnels import forget_unused
from workers.app import app as queue

router = APIRouter(prefix="/internal/v1", dependencies=[Depends(from_gateway)], include_in_schema=False)


log = logging.getLogger(__name__)

# In JSON, unless the backslash is itself escaped.
NUL = re.compile(r"(?<!\\)(?:\\\\)*\\u0000")


@router.post("/sync")
def sync(body: SyncIn, db: Db) -> SyncOut:
    now = datetime.now(UTC)
    keys = active_keys(db, {t.key_id for t in body.tunnels})
    known = {
        t.id: (t, allow_public)
        for t, allow_public in db.execute(
            select(Tunnel, Workspace.allow_public_tunnels)
            .join(Workspace, Workspace.id == Tunnel.workspace_id)
            .where(Tunnel.id.in_({t.tunnel_id for t in body.tunnels}))
        )
    }
    close, live = [], {}
    for t in body.tunnels:
        key = keys.get(t.key_id)
        row, allow_public = known.get(t.tunnel_id, (None, False))
        if (
            key is None  # revoked, or its user lost access
            or row is None  # the tunnel was deleted
            or not key.workspace_id == row.workspace_id == t.workspace_id
            or (t.public and not allow_public)
        ):
            close.append(t.connection_id)
            continue
        live[str(t.tunnel_id)] = t.model_dump(
            mode="json", include={"key_id", "public", "agent_version", "connected_at"}
        )
        port = t.local_port or None
        fresh = row.last_seen_at and now - row.last_seen_at < timedelta(minutes=1)
        if not fresh or (row.public, row.local_port) != (t.public, port):
            # A statement of its own: the row may have been deleted meanwhile.
            db.execute(
                update(Tunnel)
                .where(Tunnel.id == row.id)
                .values(public=t.public, local_port=port, last_seen_at=now)
                .execution_options(synchronize_session=False)
            )
    metrics.add(db, body.traffic)
    if cache.once_per("housekeeping", 3600):
        forget_unused(db)
        metrics.forget_old(db)
        # Late cleanups are pointless: another follows within the hour.
        queue.send_task("cleanup", expires=3600)
    inspect = list(
        db.scalars(
            select(Workspace.id).where(
                Workspace.inspect_requests, Workspace.id.in_({t.workspace_id for t in body.tunnels})
            )
        )
    )
    faults.count(db, body.fault_hits)
    simulate = faults.in_force(db, {t.workspace_id for t in body.tunnels})
    db.commit()
    cache.set_live(body.gateway_id, live)

    # Read the version before the routes: a change in between makes the
    # gateway fetch once too often, never once too few.
    version = cache.routes_version()
    workspaces = None if version == body.routes_version else _routing(db)
    return SyncOut(close=close, routes_version=version, workspaces=workspaces, inspect=inspect, faults=simulate)


@router.post("/requests", status_code=204)
def captured(body: CapturedRequests, db: Db) -> None:
    good, bad = [], 0
    for r in body.requests:
        try:
            # What PostgreSQL cannot store is refused here, not halfway.
            if NUL.search(json.dumps(r)):
                raise ValueError
            good.append(CapturedRequest.model_validate(r))
        except ValueError:
            bad += 1
    if bad:
        log.warning("%d captured requests were not valid and are lost", bad)
    requests.store(db, good)
    db.commit()


def _routing(db: Session) -> list[GatewayWorkspace]:
    routes = defaultdict(list)
    for r, name in db.execute(select(ServiceRoute, Tunnel.name).join(Tunnel, Tunnel.id == ServiceRoute.tunnel_id)):
        routes[r.workspace_id].append(GatewayRoute(path_prefix=r.path_prefix, tunnel=name, strip_prefix=r.strip_prefix))
    return [
        GatewayWorkspace(id=w.id, slug=w.slug, public=w.public, routes=routes[w.id])
        for w in db.scalars(select(Workspace).where(Workspace.id.in_(routes.keys())))
    ]
