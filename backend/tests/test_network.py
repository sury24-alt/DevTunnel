"""The network lab and replay, up to but without a gateway."""

import json
import uuid
from datetime import UTC, datetime
from typing import Any

import jwt
import pytest
from sqlalchemy import text

from backend.config import get_settings
from backend.db import engine
from backend.tests.conftest import Person, World
from backend.tests.test_debugging import captured, report
from workers import replay, tasks

LATENCY = {"kind": "latency", "delay_ms": 3000}


@pytest.fixture
def team(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    tunnel = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    key = world.key(ann, ws)

    def sync(**kw: Any) -> dict[str, Any]:
        return world.sync([world.live(tunnel["id"], ws, key)], **kw)

    return ann, ws, tunnel, sync


def test_a_fault_from_start_to_stop(world: World, team):
    ann, ws, tunnel, sync = team
    f = ann.post("/faults", {"workspace_id": ws["id"], "path_prefix": "api/", "percent": 50, "fault": LATENCY})
    assert (f["host"], f["path_prefix"], f["active"], f["hits"]) == ("acme", "/api", True, 0)
    error = {"kind": "http_error", "status": 503}
    g = ann.post("/faults", {"workspace_id": ws["id"], "tunnel_id": tunnel["id"], "fault": error})
    sent = sync()["faults"]
    assert [x["id"] for x in sent] == [g["id"], f["id"]], "newest first"
    assert 590 < sent[1].pop("ttl_seconds") <= 600
    assert sent[1] == {
        "id": f["id"], "workspace_id": ws["id"], "host": "acme", "path_prefix": "/api", "percent": 50,
        "kind": "latency", "settings": {"delay_ms": 3000, "jitter_ms": 0},
    }  # fmt: skip
    assert world.sync()["faults"] == [], "only for workspaces with a tunnel here"
    ann.delete(f"/faults/{f['id']}")
    ann.delete(f"/faults/{f['id']}")
    # The last hits arrive after the stop, and a restarted gateway counts from zero.
    hits = {f["id"]: 7, str(uuid.uuid4()): 3}
    world.http.post(
        "/internal/v1/sync",
        json={"gateway_id": "gw1", "tunnels": [], "traffic": [], "fault_hits": hits},
        headers={"Authorization": "Bearer test-gateway-token-that-is-long-enough"},
    )
    assert [x["id"] for x in sync()["faults"]] == [g["id"]]
    shown = {x["id"]: x for x in ann.get("/faults", workspace_id=ws["id"])}
    assert (shown[f["id"]]["active"], shown[f["id"]]["hits"]) == (False, 7)
    actions = [a["action"] for a in ann.get("/audit-logs", workspace_id=ws["id"])]
    assert actions[:3] == ["fault.stop", "fault.start", "fault.start"]
    with engine().begin() as c:
        c.execute(text("update faults set expires_at = now() - interval '8 days'"))
    tasks.cleanup()
    assert ann.get("/faults", workspace_id=ws["id"]) == []


@pytest.mark.parametrize(
    "bad",
    [
        {"fault": {"kind": "latency", "delay_ms": 60_000}},
        {"fault": {"kind": "latency"}},
        {"fault": {"kind": "http_error", "status": 200}},
        {"fault": {"kind": "explode"}},
        {"fault": {**LATENCY, "status": 500}},
        {"fault": LATENCY, "percent": 0},
        {"fault": LATENCY, "minutes": 61},
        {"fault": LATENCY, "path_prefix": "/a/../b"},
    ],
)
def test_faults_have_limits(team, bad):
    ann, ws, _, _ = team
    ann.post("/faults", {"workspace_id": ws["id"], **bad}, 400)


def test_a_fault_needs_an_own_tunnel(world: World, team, monkeypatch: pytest.MonkeyPatch):
    ann, ws, tunnel, _ = team
    eve = world.person("eve")
    evil = world.workspace(eve, "evil-corp")
    eve.post("/faults", {"workspace_id": evil["id"], "tunnel_id": tunnel["id"], "fault": LATENCY}, 404)
    monkeypatch.setattr(get_settings(), "max_active_faults_per_workspace", 1)
    ann.post("/faults", {"workspace_id": ws["id"], "fault": LATENCY})
    ann.post("/faults", {"workspace_id": ws["id"], "fault": LATENCY}, 403)


def capture(world: World, ann: Person, ws: dict[str, Any], tunnel: dict[str, Any], **over: Any) -> int:
    report(world, captured(ws, tunnel["id"], **over))
    return ann.get("/requests", workspace_id=ws["id"])[0]["id"]


def message(body: Any = None, *headers: list[str], **kept: Any) -> dict[str, Any]:
    b = {"type": "application/json", "size": 9, **kept} if kept else None
    return {"headers": list(headers), "body": {"type": "application/json", "size": 9, "text": body} if body else b}


def run(monkeypatch: pytest.MonkeyPatch, replay_id: str, answer: Any = "nothing came") -> list[replay.Request]:
    sent: list[Any] = []

    def fake(url: str, access: str, mark: str, request: replay.Request) -> str:
        sent.append(SimpleSent(url, access, mark, request))
        if isinstance(answer, Exception):
            raise answer
        if callable(answer):
            answer()
        return "nothing came"

    monkeypatch.setattr(replay, "send", fake)
    monkeypatch.setattr(replay, "REPORT_WAIT", 0.3)
    tasks.replay_request(replay_id)
    return sent


class SimpleSent:
    def __init__(self, url: str, access: str, mark: str, request: replay.Request) -> None:
        self.url, self.access, self.mark, self.request = url, access, mark, request


def test_a_replay_from_start_to_comparison(world: World, team, monkeypatch: pytest.MonkeyPatch):
    ann, ws, tunnel, sync = team
    request = message(
        '{"password": "[redacted]", "n": 1}', ["Accept", "*/*"], ["Authorization", "[redacted]"], ["Host", "x"],
        ["X-Forwarded-For", "1.2.3.4"], ["Origin", "https://web.devtunnel.test"], ["Content-Length", "9"],
    )  # fmt: skip
    answer = message('{"v": 1, "t": 1}')
    source = capture(world, ann, ws, tunnel, method="POST", path="/api/x?a=1", request=request, response=answer)
    staging = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web-new"})
    start = lambda status=202, **kw: ann.post("/replay", {"request_id": source, **kw}, status)  # noqa: E731
    assert "may change data" in start(409)["error"]
    assert "[redacted]" in start(409, may_change_data=True)["error"]
    good = {"may_change_data": True, "body": '{"password": "hunter2", "n": 1}'}
    assert "nobody is running" in start(409, **good)["error"]
    sync()
    start(404, **good, host="somebody-elses")
    assert "nobody is running web-new" in start(409, **good, host="web-new")["error"]
    key = world.key(ann, ws)
    world.sync([world.live(staging["id"], ws, key)])
    r = start(**good, host="web-new")
    assert (r["status"], r["host"], r["comparison"]) == ("queued", "web-new", None)
    assert "hunter2" not in json.dumps(r)
    with engine().connect() as c:
        assert b"hunter2" not in bytes(c.execute(text("select pending from replays")).scalar_one())

    def gateway_reports() -> None:
        answer = message('{"v": 2, "t": 2}')
        entry = captured(ws, staging["id"], replay_id=r["id"], host="web-new", method="POST", response=answer)
        report(world, entry)

    sent = run(monkeypatch, r["id"], gateway_reports)[0]
    assert sent.url.startswith("https://web-new.devtunnel.test/")
    assert sent.request.body == good["body"]
    assert sent.request.headers == [["Accept", "*/*"], ["Origin", "https://web-new.devtunnel.test"]]
    claims = jwt.decode(sent.mark, options={"verify_signature": False})
    assert (claims["aud"], claims["tunnel"], claims["rpl"]) == ("devtunnel-replay", "web-new", r["id"])
    with engine().connect() as c:
        assert c.execute(text("select pending from replays")).scalar_one() is None
    path = f"/replay/{r['id']}"
    got = ann.get(path)
    assert (got["status"], got["verdict"]) == ("done", "different")
    assert [d["field"] for d in got["comparison"]["differences"]] == ["v", "t"]
    assert [d["field"] for d in ann.patch(path, {"ignore": ["t", "t"]})["comparison"]["differences"]] == ["v"]
    assert ann.get("/requests", workspace_id=ws["id"])[0]["id"] == source, "replays are not mixed with visitors"
    assert start(**good, host="web-new")["ignore"] == ["t"], "the choice is remembered"
    assert run(monkeypatch, r["id"]) == [], "delivered twice, sent once"

    # It outlives the request that it repeats.
    with engine().begin() as c:
        c.execute(text("truncate inspected_requests"))
    assert ann.get(path)["original"]["path"] == "/api/x?a=1"
    ann.delete(path)
    ann.get(path, 404)


def test_replay_trouble_is_reported(world: World, team, monkeypatch: pytest.MonkeyPatch):
    ann, ws, tunnel, sync = team
    sync()
    source = capture(world, ann, ws, tunnel)
    start = lambda status=202, **kw: ann.post("/replay", {"request_id": source, **kw}, status)  # noqa: E731
    a, b = start(), start()
    run(monkeypatch, a["id"])
    run(monkeypatch, b["id"], ValueError("internal detail"))
    assert ann.get(f"/replay/{a['id']}")["message"] == "nothing came"
    assert "internal detail" not in ann.get(f"/replay/{b['id']}")["message"]
    for _ in range(5):
        start()
    start(429)
    with engine().begin() as c:
        c.execute(text("update replays set created_at = now() - interval '1 hour' where status = 'queued'"))
    assert "No worker" in ann.get("/replay", workspace_id=ws["id"])[-1]["message"]
    with engine().connect() as c:
        assert c.execute(text("select count(pending) from replays")).scalar_one() == 0
    monkeypatch.setattr(get_settings(), "max_replays_per_workspace", 3)
    start()
    assert len(ann.get("/replay", workspace_id=ws["id"])) == 3


@pytest.mark.parametrize(
    "bad",
    [
        {"path": "//evil.example/ x"},
        {"path": "https://evil.example/"},
        {"path": "/a\r\nHost: evil"},
        {"headers": [["X", "a\r\nY: b"]]},
        {"headers": [["X y", "a"]]},
    ],
)
def test_replays_cannot_break_out(world: World, team, bad):
    ann, ws, tunnel, sync = team
    sync()
    ann.post("/replay", {"request_id": capture(world, ann, ws, tunnel), **bad}, 400)


def test_what_cannot_be_replayed(world: World, team):
    ann, ws, tunnel, sync = team
    sync()
    upgrade = capture(world, ann, ws, tunnel, status=101)
    assert "WebSocket" in ann.post("/replay", {"request_id": upgrade}, 409)["error"]
    big = capture(world, ann, ws, tunnel, request=message(omitted="larger than 32 KB"))
    assert "larger than 32 KB" in ann.post("/replay", {"request_id": big}, 409)["error"]
    ann.post("/replay", {"request_id": big, "body": "{}"}, 202)


def test_a_report_cannot_touch_another_workspaces_replay(world: World, team):
    ann, ws, tunnel, sync = team
    sync()
    r = ann.post("/replay", {"request_id": capture(world, ann, ws, tunnel)}, 202)
    evil = world.workspace(world.person("eve"), "evil-corp")
    report(world, captured(evil, tunnel["id"], replay_id=r["id"], at=datetime.now(UTC).isoformat()))
    assert ann.get(f"/replay/{r['id']}")["result"] is None
