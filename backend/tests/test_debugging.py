"""Recordings, request inspection and tests, up to but without a browser."""

import re
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import text

from backend import storage
from backend.config import get_settings
from backend.db import engine
from backend.tests.conftest import Person, World
from workers import tasks
from workers.test_runner import Done, Job, JobResult, RunnerError

T0 = 1_800_000_000_000
LOGIN = {"by": "role", "role": "button", "value": "Log in"}


def step(action: str, value: str | None = None, *targets: dict[str, Any], t: int = T0) -> dict[str, Any]:
    return {"t": t, "action": action, "targets": list(targets), "value": value}


STEPS = [step("navigate", "/login"), step("click", None, LOGIN, t=T0 + 5000), step("navigate", "/home", t=T0 + 5100)]


class Recorder:
    """Speaks for the browser SDK."""

    def __init__(self, world: World, link: str) -> None:
        self.http = world.http
        self.token = re.search(r"__devtunnel_record=([^&]+)", link).group(1)

    def call(self, path: str = "", json: Any = None, status: int = 200) -> Any:
        method = "GET" if json is None else "POST"
        headers = {"Authorization": f"Bearer {self.token}"}
        r = self.http.request(method, "/recorder/v1/recording" + path, json=json, headers=headers)
        assert r.status_code == status, r.text
        return r.json()

    def start(self, status: int = 200) -> None:
        body = {"clock_offset_ms": 300_000, "url": "/login", "user_agent": "test", "width": 1000, "height": 700}
        self.call("/start", {**body, "app_version": "1.2"}, status)

    def chunk(self, seq: int = 1, steps: Any = (), events: Any = (), errors: Any = (), status: int = 200) -> None:
        body = {"seq": seq, "events": list(events), "steps": list(steps), "errors": list(errors)}
        self.call("/chunks", body, status)


def record(world: World, p: Person, ws: dict[str, Any], steps: Any = STEPS, **kw: Any) -> str:
    r = p.post("/recordings", {"workspace_id": ws["id"], "title": "Login fails", **kw})
    rec = Recorder(world, r["url"])
    rec.start()
    rec.chunk(steps=steps, events=[{"type": 4, "timestamp": T0, "data": {"href": "/"}}])
    rec.call("/stop", {"note": "It does nothing"})
    return r["id"]


def captured(ws: dict[str, Any], tunnel_id: str, **over: Any) -> dict[str, Any]:
    message = {"headers": [["Accept", "*/*"]], "body": {"type": "application/json", "size": 2, "text": "{}"}}
    return {
        "workspace_id": ws["id"], "tunnel_id": tunnel_id, "host": "web", "at": datetime.now(UTC).isoformat(),
        "method": "GET", "path": "/api/items", "status": 200, "duration_ms": 1.5, "request": message,
        "response": message, **over,
    }  # fmt: skip


def report(world: World, *entries: dict[str, Any]) -> None:
    r = world.http.post(
        "/internal/v1/requests",
        json={"requests": entries},
        headers={"Authorization": "Bearer test-gateway-token-that-is-long-enough"},
    )
    assert r.status_code == 204, r.text


def run_with(monkeypatch: pytest.MonkeyPatch, result: Done | Exception, run_id: str) -> list[Job]:
    jobs: list[Job] = []

    def fake(job: Job) -> Done:
        jobs.append(job)
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(tasks, "run", fake)
    tasks.run_test(run_id)
    return jobs


def debugging_data(world: World, ann: Person, ws: dict[str, Any], tunnel: dict[str, Any]) -> dict[str, str]:
    recording = record(world, ann, ws, tunnel_id=tunnel["id"])
    report(world, captured(ws, tunnel["id"]))
    test = ann.post("/tests/generate", {"recording_id": recording})["id"]
    ann.post(f"/tests/{test}/approve", None, 200)
    run = ann.post("/tests/run", {"test_id": test}, 202)["id"]
    storage.put(storage.run_prefix(uuid.UUID(ws["id"]), uuid.UUID(run)) + "screenshot.png", b"png")
    with engine().begin() as c:
        c.execute(text("update test_runs set status = 'passed', artifacts = '{screenshot.png}'"))
    request = str(ann.get("/requests", workspace_id=ws["id"])[0]["id"])
    return {"recording": recording, "test": test, "run": run, "request": request}


def test_a_recording_from_start_to_deletion(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    made = ann.post("/recordings", {"workspace_id": ws["id"], "title": "Total is wrong"})
    assert made["host"] == "acme"
    assert made["url"].startswith("https://acme.devtunnel.test/?__devtunnel_access=")
    rec = Recorder(world, made["url"])
    session = rec.call()
    assert datetime.fromisoformat(session.pop("now")).tzinfo
    assert session == {"title": "Total is wrong", "keep_inputs": False, "status": "waiting"}
    rec.chunk(steps=STEPS, status=409)  # nothing is taken before the tester starts
    rec.start()
    rec.start(status=409)
    error = {"t": T0, "kind": "console", "message": "boom", "stack": ""}
    rec.chunk(2, steps=[step("press", "Escape")])
    rec.chunk(1, steps=STEPS, events=[{"type": 4, "timestamp": T0, "data": {"x": "é"}}], errors=[error])
    rec.chunk(1, steps=STEPS)  # sent again after a lost answer
    rec.call("/stop", {"note": "no coupon"})
    rec.chunk(3, steps=STEPS, status=409)
    rec.call(status=409)

    got = ann.get(f"/recordings/{made['id']}")
    assert (got["status"], got["note"], got["app_version"], got["errors"]) == ("complete", "no coupon", "1.2", 1)
    assert [s["action"] for s in got["recorded_steps"]] == ["navigate", "click", "navigate", "press"]
    assert got["chunks"] == [1]
    assert got["clock_offset_ms"] == 300_000
    assert ann.get(f"/recordings/{made['id']}/chunks/1") == [{"type": 4, "timestamp": T0, "data": {"x": "é"}}]
    ann.get(f"/recordings/{made['id']}/chunks/2", 404)

    key = storage.recording_prefix(uuid.UUID(ws["id"]), uuid.UUID(made["id"])) + "000001.json.gz"
    assert storage.get(key)
    ann.delete(f"/recordings/{made['id']}")
    assert storage.get(key) is None
    rec.call(status=404)


def test_record_token_is_only_for_recording(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    url = ann.post("/recordings", {"workspace_id": ws["id"], "title": "x"})["url"]
    rec = Recorder(world, url)
    assert world.http.get("/api/v1/me", headers={"Authorization": f"Bearer {rec.token}"}).status_code == 401
    rec.token = re.search(r"__devtunnel_access=([^&]+)", url).group(1)
    rec.call(status=401)
    rec.token = ann.headers["Authorization"].split()[1]
    rec.call(status=401)


def test_recording_limits(world: World, monkeypatch: pytest.MonkeyPatch):
    ann = world.person("ann")
    ws = world.workspace(ann)
    rec = Recorder(world, ann.post("/recordings", {"workspace_id": ws["id"], "title": "x"})["url"])
    rec.start()
    monkeypatch.setattr(get_settings(), "max_recording_bytes", 10)
    rec.chunk(1, events=[{"type": 3, "timestamp": T0, "data": uuid.uuid4().hex * 9}], status=409)
    with engine().begin() as c:
        c.execute(text("update recordings set started_at = now() - interval '40 minutes'"))
    rec.chunk(2, status=409)


def test_requests_are_stored_filtered_and_forgotten(world: World):
    ann, eve = world.person("ann"), world.person("eve")
    ws, evil = world.workspace(ann), world.workspace(eve, "evil-corp")
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    recording = record(world, ann, ws)
    report(
        world,
        captured(ws, t["id"]),
        captured(ws, t["id"], path="/api/100%25", status=500),
        captured(ws, t["id"], recording_id=recording, at="2026-01-01T00:00:00Z"),
        captured(ws, t["id"], at="2026-01-01T00:00:00Z", path="/old"),
        captured(evil, t["id"], recording_id=recording),  # somebody else's recording
        captured({"id": str(uuid.uuid4())}, t["id"]),  # deleted meanwhile
    )
    paths = lambda **kw: [r["path"] for r in ann.call("GET", "/requests", 200, params={"workspace_id": ws["id"], **kw})]  # noqa: E731
    assert paths() == ["/old", "/api/items", "/api/100%25", "/api/items"]
    assert paths(failed=True) == ["/api/100%25"]
    assert paths(path="100%") == ["/api/100%25"]
    assert len(paths(recording_id=recording)) == 1
    assert eve.get("/requests", workspace_id=evil["id"]) == []
    tasks.cleanup()
    assert paths() == ["/api/items", "/api/100%25", "/api/items"], "recordings keep their requests"


def test_inspection_is_off_until_an_admin_turns_it_on(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    live = world.live(t["id"], ws, world.key(ann, ws))
    assert world.sync([live])["inspect"] == []
    ann.patch(f"/workspaces/{ws['id']}", {"inspect_requests": True})
    assert world.sync([live])["inspect"] == [ws["id"]]
    assert ann.get("/audit-logs", workspace_id=ws["id"])[0]["detail"] == {"inspect_requests": True}


@pytest.fixture
def ready(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    key = world.key(ann, ws)
    test = ann.post("/tests/generate", {"recording_id": record(world, ann, ws, tunnel_id=t["id"])})
    return ann, ws, test, lambda: world.sync([world.live(t["id"], ws, key)])


def test_a_test_runs_only_after_approval(world: World, ready, monkeypatch: pytest.MonkeyPatch):
    ann, ws, test, connect = ready
    path = f"/tests/{test['id']}"
    assert [s["action"] for s in test["steps"]] == ["goto", "click", "expect_url"]
    ann.post("/tests/run", {"test_id": test["id"]}, 409)
    ann.post(path + "/approve", None, 200)
    assert "nobody is running" in ann.post("/tests/run", {"test_id": test["id"]}, 409)["error"]
    connect()
    run = ann.post("/tests/run", {"test_id": test["id"]}, 202)
    jobs = run_with(
        monkeypatch, Done(JobResult(outcome="failed", line=8, message="no"), {"screenshot.png": b"PNG"}), run["id"]
    )
    assert 'page.get_by_role("button", name="Log in", exact=True).click()' in jobs[0].code
    assert jobs[0].url.startswith("https://web.devtunnel.test/")
    got = ann.get(path)["runs"][0]
    assert (got["status"], got["failed_step"], got["artifacts"]) == ("failed", 1, ["screenshot.png"])
    r = ann.get(f"/tests/runs/{run['id']}/screenshot.png", None)
    assert (r.content, r.headers["content-type"]) == (b"PNG", "image/png")
    ann.get(f"/tests/runs/{run['id']}/trace.zip", 404)
    assert run_with(monkeypatch, Done(JobResult(outcome="passed")), run["id"]) == [], "delivered twice, run once"

    # Changing the steps takes the approval back; renaming does not.
    assert ann.patch(path, {"name": "New"})["approved_at"]
    steps = [*test["steps"], {"action": "expect_text", "targets": [], "value": "Hello"}]
    assert ann.patch(path, {"steps": steps})["approved_at"] is None
    ann.post("/tests/run", {"test_id": test["id"]}, 409)
    ann.delete(path)
    assert storage.get(storage.run_prefix(uuid.UUID(ws["id"]), uuid.UUID(run["id"])) + "screenshot.png") is None


def test_run_trouble_is_reported(world: World, ready, monkeypatch: pytest.MonkeyPatch):
    ann, _ws, test, connect = ready
    connect()
    ann.post(f"/tests/{test['id']}/approve", None, 200)
    start = lambda status=202: ann.post("/tests/run", {"test_id": test["id"]}, status)  # noqa: E731
    run_with(monkeypatch, RunnerError("Docker is not installed"), start()["id"])
    run_with(monkeypatch, ValueError("internal detail"), start()["id"])
    runs = ann.get(f"/tests/{test['id']}")["runs"]
    assert [r["status"] for r in runs] == ["error", "error"]
    assert "internal detail" not in runs[0]["message"]
    for _ in range(3):
        start()
    start(429)
    with engine().begin() as c:
        c.execute(text("update test_runs set created_at = now() - interval '1 hour' where status = 'queued'"))
    assert "No worker" in ann.get(f"/tests/{test['id']}")["runs"][-1]["message"]
    start()


@pytest.mark.parametrize(
    "bad",
    [
        {"action": "goto", "value": "https://evil.example/"},
        {"action": "goto", "value": "//evil.example/"},
        {"action": "goto", "value": "/\\evil.example"},
        {"action": "press", "value": "x') or exit("},
        {"action": "click", "targets": [{"by": "role", "role": 'x"', "value": "a"}]},
        {"action": "click", "targets": [{"by": "text", "value": "a"}], "target": 1},
        {"action": "eval", "value": "1"},
    ],
)
def test_steps_cannot_leave_the_application(ready, bad):
    ann, _, test, _ = ready
    ann.patch(f"/tests/{test['id']}", {"steps": [bad]}, 400)


def test_deleting_a_workspace_deletes_its_files(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    recording = record(world, ann, ws)
    key = storage.recording_prefix(uuid.UUID(ws["id"]), uuid.UUID(recording)) + "000001.json.gz"
    assert storage.get(key)
    ann.delete(f"/workspaces/{ws['id']}")
    assert storage.get(key) is None
