"""Input that nobody sends by accident, and rules that hold for every route."""

import json
import os
import re
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from backend.main import app
from backend.tests.conftest import World
from backend.tests.test_debugging import captured, report
from backend.tests.test_team import MATRIX

NUL = "a\x00b"
# Checked elsewhere, or open to everybody on purpose.
WITHOUT_A_WORKSPACE = {
    ("POST", "/auth/signup"), ("POST", "/auth/login"), ("POST", "/auth/refresh"),
    ("POST", "/auth/logout"), ("GET", "/me"), ("GET", "/workspaces"), ("POST", "/workspaces"),
    ("POST", "/invites/preview"), ("POST", "/invites/accept"),
}  # fmt: skip
OPEN = {("POST", "/auth/signup"), ("POST", "/auth/login"), ("POST", "/auth/refresh")}


def routes() -> set[tuple[str, str]]:
    return {
        (method.upper(), path.removeprefix("/api/v1"))
        for path, methods in app.openapi()["paths"].items()
        if path.startswith("/api/v1")
        for method in methods
    }


def test_every_route_is_in_the_permission_matrix():
    """Fails when somebody adds a route and forgets to say who may use it."""
    checked = [(m, p.split("?")[0]) for m, p, _, _ in MATRIX]
    missing = {
        (m, p)
        for m, p in routes() - WITHOUT_A_WORKSPACE
        if not any(m == cm and _same_shape(p, cp) for cm, cp in checked)
    }
    assert missing == set()


def _same_shape(route: str, path: str) -> bool:
    a, b = route.split("/"), path.split("/")
    return len(a) == len(b) and all(x == y or x.startswith("{") for x, y in zip(a, b, strict=True))


def test_nothing_works_without_signing_in(world: World):
    for method, path in sorted(routes() - OPEN):
        url = "/api/v1" + re.sub(r"\{\w+\}", "00000000-0000-0000-0000-000000000000", path)
        for headers in ({}, {"Authorization": "Bearer x.y.z"}):
            r = world.http.request(method, url, headers=headers, params={"workspace_id": "x"}, json={})
            assert r.status_code == 401, f"{method} {path}: {r.status_code}"


def test_text_and_numbers_that_cannot_be_stored(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    w = ws["id"]
    r = world.http.post("/api/v1/auth/signup", json={"email": "a\x00@example.com", "password": "correct horse"})
    assert r.status_code == 400
    ann.patch(f"/workspaces/{w}", {"name": NUL}, 400)
    ann.post(f"/workspaces/{w}/invites", {"email": "a\x00@example.com", "role": "viewer"}, 400)
    ann.post("/api-keys", {"workspace_id": w, "name": NUL}, 400)
    ann.get("/requests", 400, workspace_id=w, before=10**30)
    ann.get(f"/requests/{10**30}", 400)
    ann.get("/audit-logs", 400, workspace_id=w, before=10**30)
    r = world.agent(world.key(ann, ws), "POST", "/access-links", {"name": NUL, "ttl_seconds": 60})
    assert r.status_code == 400

    link = ann.post("/recordings", {"workspace_id": w, "title": "x"})["url"]
    headers = {"Authorization": "Bearer " + parse_qs(urlsplit(link).query)["__devtunnel_record"][0]}

    def recorder(path: str, body: dict) -> httpx.Response:
        return world.http.post("/recorder/v1/recording" + path, json=body, headers=headers)

    start = {"clock_offset_ms": 0, "url": "/", "user_agent": "x", "width": 800, "height": 600, "app_version": None}
    assert recorder("/start", {**start, "width": 10**12}).status_code == 400
    assert recorder("/start", {**start, "url": NUL}).status_code == 400
    assert recorder("/start", start).status_code == 200
    step = {"t": 1, "action": "fill", "targets": [], "value": NUL}
    assert recorder("/chunks", {"seq": 1, "events": [], "steps": [step], "errors": []}).status_code == 400
    assert recorder("/stop", {"note": "still works"}).status_code == 200


@pytest.mark.parametrize(
    "bad", [{"path": NUL}, {"status": 10**12}, {"fault": "x" * 100}, {"at": "yesterday"}, {"workspace_id": "x"}]
)
def test_one_bad_capture_does_not_cost_the_others(world: World, bad):
    ann = world.person("ann")
    ws = world.workspace(ann)
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    report(world, captured(ws, t["id"], **bad), captured(ws, t["id"], path="/good"))
    assert [r["path"] for r in ann.get("/requests", workspace_id=ws["id"])] == ["/good"]


def test_bodies_are_limited(world: World):
    big = json.dumps({"email": "a@example.com", "password": "x" * 70_000})
    r = world.http.post("/api/v1/auth/login", content=big, headers={"Content-Type": "application/json"})
    assert r.status_code == 413


def test_metrics_name_nobody(world: World):
    from prometheus_client import generate_latest

    ann = world.person("ann")
    ws = world.workspace(ann, "secret-project")
    ann.get(f"/workspaces/{ws['id']}/members")
    world.http.request("BREW", "/no/such/path")
    text = generate_latest().decode()
    assert 'route="/workspaces/{workspace_id}/members",status="200"' in text
    assert 'method="other",route="none",status="404"' in text
    for private in (ws["id"], "secret-project", "ann@", "BREW", "/no/such"):
        assert private not in text
    assert world.http.get("/metrics").status_code == 404
    assert "DEVTUNNEL_METRICS_LISTEN" not in os.environ
