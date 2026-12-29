"""Browser tests: drafted from recordings, edited and approved by people, and
run by workers."""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from backend import storage
from backend.api.deps import ClientIp, CurrentUser, Db
from backend.api.recordings import find as find_recording
from backend.config import get_settings
from backend.models import RecordingChunk, Role, TestCase, TestRun, User
from backend.schemas.debugging import (
    GenerateIn,
    RecordedStep,
    RunIn,
    RunOut,
    TestDetail,
    TestOut,
    TestPatch,
    TestStep,
    as_json,
)
from backend.services import audit, hosts
from backend.services.access import require
from workers import test_generator
from workers.app import app as queue

router = APIRouter(prefix="/tests", tags=["tests"])

ARTIFACTS = {"screenshot.png": "image/png", "trace.zip": "application/zip"}
# Longer than a job may take, including the first download of the browser image.
STALE = timedelta(minutes=30)


def _find(db: Session, test_id: uuid.UUID, user: User, *, lock: bool = False) -> TestCase:
    t = db.get(TestCase, test_id)
    if t is None:
        raise HTTPException(404, "test not found")
    try:
        require(db, user.id, t.workspace_id, Role.DEVELOPER, lock=lock)
    except HTTPException as e:
        raise (HTTPException(404, "test not found") if e.status_code == 404 else e) from None
    if lock:
        db.refresh(t)
    return t


def _emails(db: Session, ids: set[uuid.UUID | None]) -> dict[uuid.UUID | None, str]:
    return {i: e for i, e in db.execute(select(User.id, User.email).where(User.id.in_(ids - {None})))}


def _forget_stale(db: Session, workspace_id: uuid.UUID) -> None:
    db.execute(
        update(TestRun)
        .where(
            TestRun.workspace_id == workspace_id,
            TestRun.status.in_(("queued", "running")),
            TestRun.created_at < datetime.now(UTC) - STALE,
        )
        .values(status="error", message="No worker finished this run. Is one running?", finished_at=func.now())
    )
    db.commit()


def _run_out(r: TestRun, emails: dict[uuid.UUID | None, str]) -> RunOut:
    fields = {k: getattr(r, k) for k in RunOut.model_fields if k != "started_by"}
    return RunOut(**fields, started_by=emails.get(r.started_by))


def _summary(t: TestCase, last: TestRun | None, emails: dict[uuid.UUID | None, str]) -> dict[str, Any]:
    return {
        "id": t.id, "name": t.name, "host": t.host, "recording_id": t.recording_id, "created_at": t.created_at,
        "created_by": emails.get(t.created_by), "approved_at": t.approved_at, "approved_by": emails.get(t.approved_by),
        "last_run": _run_out(last, emails) if last else None,
    }  # fmt: skip


def _detail(db: Session, t: TestCase) -> TestDetail:
    runs = list(
        db.scalars(select(TestRun).where(TestRun.test_id == t.id).order_by(TestRun.created_at.desc()).limit(20))
    )
    emails = _emails(db, {t.created_by, t.approved_by, *(r.started_by for r in runs)})
    steps = [TestStep.model_validate(s) for s in t.steps]
    return TestDetail(
        **_summary(t, runs[0] if runs else None, emails), steps=steps, notes=t.notes,
        problems=test_generator.problems(steps), code=test_generator.render(t.name, steps)[0],
        runs=[_run_out(r, emails) for r in runs],
    )  # fmt: skip


@router.post("/generate", status_code=201)
def generate(body: GenerateIn, user: CurrentUser, db: Db, ip: ClientIp) -> TestDetail:
    r, _ = find_recording(db, body.recording_id, user, Role.DEVELOPER)
    require(db, user.id, r.workspace_id, Role.DEVELOPER, lock=True)
    count = db.scalar(select(func.count()).where(TestCase.workspace_id == r.workspace_id)) or 0
    if count >= get_settings().max_tests_per_workspace:
        raise HTTPException(403, "this workspace has reached its test limit; delete some first")
    chunks = db.scalars(
        select(RecordingChunk.steps).where(RecordingChunk.recording_id == r.id).order_by(RecordingChunk.seq)
    )
    recorded = [RecordedStep.model_validate(s) for c in chunks for s in c]
    if not recorded:
        raise HTTPException(409, "this recording has no steps yet")
    steps, notes = test_generator.draft(recorded)
    if len(steps) > 300:
        raise HTTPException(409, "this recording is too long for one test; record a shorter one")
    t = TestCase(
        workspace_id=r.workspace_id, recording_id=r.id, created_by=user.id, name=r.title, host=r.host,
        width=min(max(r.width or 1280, 320), 3840), height=min(max(r.height or 720, 240), 2160),
        steps=as_json(steps), notes=notes,
    )  # fmt: skip
    db.add(t)
    audit.record(db, r.workspace_id, user, ip, "test.create", t.name)
    db.commit()
    db.refresh(t)
    return _detail(db, t)


@router.get("")
def list_all(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[TestOut]:
    require(db, user.id, workspace_id, Role.DEVELOPER)
    _forget_stale(db, workspace_id)
    tests = list(
        db.scalars(select(TestCase).where(TestCase.workspace_id == workspace_id).order_by(TestCase.created_at.desc()))
    )
    newest = select(TestRun).where(TestRun.workspace_id == workspace_id).ext(distinct_on(TestRun.test_id))
    last = {r.test_id: r for r in db.scalars(newest.order_by(TestRun.test_id, TestRun.created_at.desc()))}
    emails = _emails(db, {i for t in tests for i in (t.created_by, t.approved_by)})
    return [TestOut(**_summary(t, last.get(t.id), emails)) for t in tests]


@router.get("/{test_id}")
def detail(test_id: uuid.UUID, user: CurrentUser, db: Db) -> TestDetail:
    t = _find(db, test_id, user)
    _forget_stale(db, t.workspace_id)
    return _detail(db, t)


@router.patch("/{test_id}")
def change(test_id: uuid.UUID, body: TestPatch, user: CurrentUser, db: Db) -> TestDetail:
    t = _find(db, test_id, user, lock=True)
    if body.name:
        t.name = body.name
    if body.steps is not None and (steps := as_json(body.steps)) != t.steps:
        t.steps, t.approved_at, t.approved_by = steps, None, None
    db.commit()
    return _detail(db, t)


@router.post("/{test_id}/approve")
def approve(test_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> TestDetail:
    t = _find(db, test_id, user, lock=True)
    if found := test_generator.problems([TestStep.model_validate(s) for s in t.steps]):
        raise HTTPException(409, f"this test is not ready: {found[0].message}")
    t.approved_at, t.approved_by = datetime.now(UTC), user.id
    audit.record(db, t.workspace_id, user, ip, "test.approve", t.name)
    db.commit()
    return _detail(db, t)


@router.delete("/{test_id}", status_code=204)
def remove(test_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    t = _find(db, test_id, user, lock=True)
    runs = list(db.scalars(select(TestRun.id).where(TestRun.test_id == t.id)))
    db.execute(delete(TestCase).where(TestCase.id == t.id))
    audit.record(db, t.workspace_id, user, ip, "test.delete", t.name)
    db.commit()
    for run_id in runs:
        storage.delete_prefix(storage.run_prefix(t.workspace_id, run_id))


@router.post("/run", status_code=202)
def run(body: RunIn, user: CurrentUser, db: Db, ip: ClientIp) -> RunOut:
    t = _find(db, body.test_id, user, lock=True)
    if t.approved_at is None:
        raise HTTPException(409, "this test must be approved before it can run")
    _forget_stale(db, t.workspace_id)
    require(db, user.id, t.workspace_id, Role.DEVELOPER, lock=True)  # the commit above released it
    active = db.scalar(
        select(func.count()).where(TestRun.workspace_id == t.workspace_id, TestRun.status.in_(("queued", "running")))
    )
    if (active or 0) >= get_settings().max_active_runs_per_workspace:
        raise HTTPException(429, "this workspace is already running several tests; wait for one to finish")
    hosts.check_connected(db, t.workspace_id, t.host)
    r = TestRun(id=uuid.uuid4(), workspace_id=t.workspace_id, test_id=t.id, started_by=user.id, steps=t.steps)
    db.add(r)
    audit.record(db, t.workspace_id, user, ip, "test.run", t.name)
    db.commit()
    queue.send_task("run_test", args=[str(r.id)], expires=STALE.total_seconds())
    db.refresh(r)
    return _run_out(r, {user.id: user.email})


@router.get("/runs/{run_id}/{name}")
def artifact(run_id: uuid.UUID, name: str, user: CurrentUser, db: Db) -> Response:
    r = db.get(TestRun, run_id)
    if r is None or name not in ARTIFACTS or name not in r.artifacts:
        raise HTTPException(404, "file not found")
    try:
        require(db, user.id, r.workspace_id, Role.DEVELOPER)
    except HTTPException as e:
        raise (HTTPException(404, "file not found") if e.status_code == 404 else e) from None
    data = storage.get(storage.run_prefix(r.workspace_id, r.id) + name)
    if data is None:
        raise HTTPException(404, "file not found")
    return Response(data, media_type=ARTIFACTS[name])
