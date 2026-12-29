import jwt
import pytest
from sqlalchemy import text

from backend import cache
from backend.db import engine
from backend.services import metrics
from backend.tests.conftest import World


@pytest.mark.parametrize("name", ["ab", "-ab", "ab-", "Abc", "a--b", "a.b", "www", "a" * 51, "t-x", "é" * 5, "abc\n"])
def test_bad_names(world: World, name):
    ann = world.person("ann")
    ws = world.workspace(ann)
    ann.post("/tunnels", {"workspace_id": ws["id"], "name": name}, 400)
    ann.post("/workspaces", {"name": "x", "slug": name}, 400)
    assert world.agent(world.key(ann, ws), "POST", "/tunnel-tokens", {"name": name}).status_code == 400


def test_names_are_unique_across_tunnels_and_workspaces(world: World):
    ann, eve = world.person("ann"), world.person("eve")
    a, e = world.workspace(ann), world.workspace(eve, "evil-corp")
    ann.post("/tunnels", {"workspace_id": a["id"], "name": "web"})
    eve.post("/tunnels", {"workspace_id": e["id"], "name": "web"}, 409)
    eve.post("/tunnels", {"workspace_id": e["id"], "name": "acme"}, 409)
    eve.post("/workspaces", {"name": "x", "slug": "web"}, 409)
    eve.post("/workspaces", {"name": "x", "slug": "acme"}, 409)
    key = world.key(eve, e)
    assert world.agent(key, "POST", "/tunnel-tokens", {"name": "web"}).status_code == 403
    assert world.agent(key, "POST", "/access-links", {"name": "web", "ttl_seconds": 60}).status_code == 404
    # A workspace's own address is not a tunnel name either.
    assert world.agent(world.key(ann, a), "POST", "/tunnel-tokens", {"name": "acme"}).status_code == 409


def test_agent_tokens(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    key = world.key(ann, ws)
    r = world.agent(key, "POST", "/tunnel-tokens", {"name": "", "public": False}).json()
    assert r["name"].startswith("t-")
    c = jwt.decode(
        r["token"], "test-signing-secret-that-is-long-enough", algorithms=["HS256"], audience="devtunnel-connect"
    )
    assert (c["sub"], c["tunnel"], c["kid"], c["allow_public"]) == (ws["id"], r["name"], key.split("_")[1], False)
    # Reconnecting keeps the name and the tunnel.
    again = world.agent(key, "POST", "/tunnel-tokens", {"name": r["name"]}).json()
    assert again["name"] == r["name"]
    assert len(ann.get("/tunnels", workspace_id=ws["id"])) == 1
    for bad in ("", "dtk_x", key[:-1], key + "x", "dtk_" + key.split("_")[1] + "_"):
        assert world.agent(bad, "GET", "/whoami").status_code == 401


def test_public_tunnels_can_be_forbidden(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    key = world.key(ann, ws)
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    live = world.live(t["id"], ws, key, public=True)
    assert world.sync([live])["close"] == []
    ann.patch(f"/workspaces/{ws['id']}", {"allow_public_tunnels": False})
    assert world.sync([live])["close"] == [live["connection_id"]]
    assert world.agent(key, "POST", "/tunnel-tokens", {"name": "web", "public": True}).status_code == 403
    assert world.agent(key, "POST", "/tunnel-tokens", {"name": "web"}).status_code == 200


def test_sync_shows_and_ends_tunnels(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    bob = world.join(ann, ws, "bob", "developer")
    key = world.key(bob, ws)
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    live = world.live(t["id"], ws, key)
    get = lambda: ann.get("/tunnels", workspace_id=ws["id"])[0]  # noqa: E731

    assert not get()["connected"]
    assert world.sync([live])["close"] == []
    seen = get()
    assert (seen["connected"], seen["connected_by"], seen["local_port"]) == (True, bob.email, 3000)
    world.sync([])
    assert not get()["connected"]

    ann.patch(f"/workspaces/{ws['id']}/members/{bob.id}", {"role": "viewer"})
    assert world.sync([live])["close"] == [live["connection_id"]], "a viewer may not run a tunnel"
    assert not get()["connected"]
    ann.patch(f"/workspaces/{ws['id']}/members/{bob.id}", {"role": "developer"})
    assert world.sync([live])["close"] == []
    bob.delete(f"/api-keys/{key.split('_')[1]}")
    assert world.sync([live])["close"] == [live["connection_id"]]

    key = world.key(ann, ws)
    live = world.live(t["id"], ws, key)
    assert world.sync([live])["close"] == []
    ann.delete(f"/tunnels/{t['id']}")
    assert world.sync([live])["close"] == [live["connection_id"]]
    # Even if the name is registered again at once, the old connection ends.
    ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    assert world.sync([live])["close"] == [live["connection_id"]]


def test_sync_needs_the_gateway_token(world: World):
    ann = world.person("ann")
    for headers in ({}, ann.headers, {"Authorization": "Bearer x"}):
        assert world.http.post("/internal/v1/sync", json={}, headers=headers).status_code == 401


def test_routes_reach_the_gateway(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    web = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    api = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "shop-api"})
    add = lambda path, t, status=201, **kw: ann.post(  # noqa: E731
        "/routes", {"workspace_id": ws["id"], "path_prefix": path, "tunnel_id": t, **kw}, status
    )
    first = world.sync()
    assert first["workspaces"] == []
    assert world.sync(routes_version=first["routes_version"])["workspaces"] is None
    add("/", web["id"])
    route = add("api/", api["id"], strip_prefix=True)
    assert route["path_prefix"] == "/api"
    add("/api", web["id"], 409)
    for bad in ("/a/../b", "/a b", "/a%2fb", "/a//b", "/a?x"):
        add(bad, web["id"], 400)

    s = world.sync(routes_version=first["routes_version"])
    assert s["workspaces"][0]["slug"] == "acme"
    assert sorted((r["path_prefix"], r["tunnel"], r["strip_prefix"]) for r in s["workspaces"][0]["routes"]) == [
        ("/", "web", False),
        ("/api", "shop-api", True),
    ]
    for change in (
        lambda: ann.patch(f"/routes/{route['id']}", {"tunnel_id": web["id"]}),
        lambda: ann.patch(f"/workspaces/{ws['id']}", {"public": True}),
        lambda: ann.delete(f"/tunnels/{web['id']}"),
    ):
        change()
        new = world.sync(routes_version=s["routes_version"])
        assert new["workspaces"] is not None, "every change must reach the gateway"
        s = new
    assert s["workspaces"] == [], "deleting a tunnel deletes its routes"


def test_routes_cannot_use_another_workspaces_tunnel(world: World):
    ann, eve = world.person("ann"), world.person("eve")
    a, e = world.workspace(ann), world.workspace(eve, "evil-corp")
    t = ann.post("/tunnels", {"workspace_id": a["id"], "name": "web"})
    mine = eve.post("/tunnels", {"workspace_id": e["id"], "name": "mine"})
    body = {"workspace_id": e["id"], "path_prefix": "/", "tunnel_id": t["id"]}
    eve.post("/routes", body, 404)
    r = eve.post("/routes", {**body, "tunnel_id": mine["id"]})
    eve.patch(f"/routes/{r['id']}", {"tunnel_id": t["id"]}, 404)


def test_routes_need_a_fixed_name(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    world.agent(world.key(ann, ws), "POST", "/tunnel-tokens", {})
    t = ann.get("/tunnels", workspace_id=ws["id"])[0]
    ann.post("/routes", {"workspace_id": ws["id"], "path_prefix": "/", "tunnel_id": t["id"]}, 400)


def test_metrics(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    t = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    latency = [0] * 16
    latency[2] = 10
    d = {"tunnel_id": t["id"], "workspace_id": ws["id"], "requests": 10, "errors": 1, "latency": latency}
    world.sync(traffic=[d])
    world.sync(traffic=[d])
    for hours, points in ((1, 60), (24, 48), (168, 56)):
        m = ann.get("/metrics", workspace_id=ws["id"], hours=hours)
        assert (m["requests"], m["errors"], len(m["series"])) == (20, 2, points)
        assert 10 < m["p95_ms"] <= 25
    ann.get("/metrics", 400, workspace_id=ws["id"], hours=5)
    ann.delete(f"/tunnels/{t['id']}")
    assert ann.get("/metrics", workspace_id=ws["id"])["requests"] == 20, "history outlives the tunnel"
    # Traffic that arrives after its workspace was deleted is dropped quietly.
    ann.delete(f"/workspaces/{ws['id']}")
    world.sync(traffic=[d])


def test_quantile():
    assert metrics.quantile([0] * 16, 0.95) is None
    assert metrics.quantile([100] + [0] * 15, 0.95) == 4.8
    assert metrics.quantile([0] * 15 + [1], 0.95) == 10000


def test_unused_generated_names_are_forgotten(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    world.agent(world.key(ann, ws), "POST", "/tunnel-tokens", {})
    ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    with engine().begin() as c:
        c.execute(text("update tunnels set created_at = now() - interval '2 days'"))
    cache.client().flushdb()
    world.sync()
    assert [t["name"] for t in ann.get("/tunnels", workspace_id=ws["id"])] == ["web"]


def test_audit_log(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    key = world.key(ann, ws)
    world.agent(key, "POST", "/tunnel-tokens", {"name": "web"})
    log = ann.get("/audit-logs", workspace_id=ws["id"])
    assert [e["action"] for e in log] == ["tunnel.create", "api_key.create", "workspace.create"]
    assert key.split("_", 2)[2] not in str(log)
    older = ann.get("/audit-logs", workspace_id=ws["id"], before=log[0]["id"], limit=1)
    assert [e["action"] for e in older] == ["api_key.create"]


def test_limits(world: World, monkeypatch):
    from backend.config import get_settings

    ann = world.person("ann")
    ws = world.workspace(ann)
    for name in ("max_tunnels_per_workspace", "max_keys_per_member", "max_workspaces_per_user"):
        monkeypatch.setattr(get_settings(), name, 1)
    ann.post("/workspaces", {"name": "b", "slug": "second"}, 403)
    ann.post("/tunnels", {"workspace_id": ws["id"], "name": "one"})
    ann.post("/tunnels", {"workspace_id": ws["id"], "name": "two"}, 403)
    world.key(ann, ws)
    ann.post("/api-keys", {"workspace_id": ws["id"], "name": "k"}, 403)
    monkeypatch.setattr(get_settings(), "api_rate_per_minute", 0)
    assert ann.get("/me", None).status_code == 429
    monkeypatch.setattr(get_settings(), "auth_rate_per_minute", 0)
    r = world.http.post("/api/v1/auth/login", json={"email": "a@b.c", "password": "x" * 8})
    assert r.status_code == 429


def test_large_bodies_are_refused(world: World):
    r = world.http.post("/api/v1/auth/login", content=b"x" * 70_000)
    assert r.status_code == 413
