"""Per-minute traffic counters reported by the gateway."""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import text
from sqlalchemy.orm import Session

from backend.schemas import MetricPoint, TrafficDelta

# Upper bounds of the latency buckets; gateway/connections/stats.go has the same.
BOUNDS_MS = (5, 10, 25, 50, 75, 100, 150, 200, 300, 500, 750, 1000, 2000, 5000, 10000)
RETENTION = timedelta(days=30)
# Hours shown -> seconds per point.
STEPS = {1: 60, 24: 1800, 168: 10800}


def add(db: Session, deltas: list[TrafficDelta]) -> None:
    rows = [
        {"t": d.tunnel_id, "w": d.workspace_id, "r": d.requests, "e": d.errors, "l": d.latency}
        for d in deltas
        if len(d.latency) == len(BOUNDS_MS) + 1
    ]
    if rows:
        # The join skips traffic of a workspace that was deleted meanwhile.
        db.execute(
            text("""
            insert into tunnel_metrics as m (tunnel_id, minute, workspace_id, requests, errors, latency)
            select cast(:t as uuid), date_trunc('minute', now()), w.id, :r, :e, cast(:l as integer[])
            from workspaces w where w.id = :w
            on conflict (tunnel_id, minute) do update set
              requests = m.requests + excluded.requests,
              errors = m.errors + excluded.errors,
              latency = (select array_agg(a + b order by i)
                         from unnest(m.latency, excluded.latency) with ordinality as x(a, b, i))
            """),
            rows,
        )


def forget_old(db: Session) -> None:
    db.execute(text("delete from tunnel_metrics where minute < :t"), {"t": datetime.now(UTC) - RETENTION})


def series(db: Session, workspace_id: uuid.UUID, hours: int) -> list[MetricPoint]:
    """Requests over time, oldest first, with zeros where nothing happened."""
    step = STEPS[hours]
    end = int(datetime.now(UTC).timestamp()) // step * step
    start = end - hours * 3600 + step
    rows = db.execute(
        text("""
        select cast(floor(extract(epoch from minute) / :step) * :step as bigint), sum(requests), sum(errors)
        from tunnel_metrics where workspace_id = :w and minute >= to_timestamp(:start) group by 1
        """),
        {"w": workspace_id, "step": step, "start": start},
    )
    found = {int(at): (int(r), int(e)) for at, r, e in rows}
    return [
        MetricPoint(at=datetime.fromtimestamp(t, UTC), requests=found.get(t, (0, 0))[0], errors=found.get(t, (0, 0))[1])
        for t in range(start, end + 1, step)
    ]


def p95(db: Session, workspace_id: uuid.UUID, since: datetime) -> float | None:
    rows = db.execute(
        text("""
        select i, sum(n) from tunnel_metrics, unnest(latency) with ordinality as x(n, i)
        where workspace_id = :w and minute >= :since group by i order by i
        """),
        {"w": workspace_id, "since": since},
    )
    return quantile([int(n) for _, n in rows], 0.95)


def quantile(counts: list[int], q: float) -> float | None:
    """Estimates a quantile, assuming values spread evenly within a bucket."""
    total = sum(counts)
    if not total:
        return None
    rank, seen, low = q * total, 0, 0
    for n, high in zip(counts, BOUNDS_MS, strict=False):
        if n and seen + n >= rank:
            return round(low + (high - low) * (rank - seen) / n, 1)
        seen, low = seen + n, high
    return float(BOUNDS_MS[-1])  # beyond the last bound: at least this much
