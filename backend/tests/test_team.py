import re

import pytest

from backend.tests.conftest import World
from backend.tests.test_debugging import debugging_data


def test_signup_login_refresh(world: World):
    ann = world.person("ann")
    post = lambda path, **b: world.http.post("/api/v1/auth/" + path, json=b)  # noqa: E731
    assert post("signup", email="ANN@example.com", password="other password").status_code == 409
    assert post("login", email=ann.email, password="wrong password").status_code == 400
    assert post("login", email="nobody@example.com", password="wrong password").status_code == 400
    s = post("login", email="Ann@Example.com", password="correct horse").json()
    new = post("refresh", refresh_token=s["refresh_token"]).json()
    get = lambda t: world.http.get("/api/v1/me", headers={"Authorization": f"Bearer {t}"}).status_code  # noqa: E731
    assert get(new["access_token"]) == 200
    # The two kinds of token are not interchangeable.
    assert get(s["refresh_token"]) == 401
    assert post("refresh", refresh_token=s["access_token"]).status_code == 401
    assert get("") == 401


def test_errors_never_echo_input(world: World):
    r = world.http.post("/api/v1/auth/signup", json={"email": "a@b.c", "password": "s3cret"})
    assert r.status_code == 400
    assert "password" in r.json()["error"]
    assert "s3cret" not in r.text


def test_invitation(world: World):
    ann, bob, eve = world.person("ann"), world.person("bob"), world.person("eve")
    ws = world.workspace(ann)
    path = f"/workspaces/{ws['id']}/invites"
    old = ann.post(path, {"email": "Bob@Example.com", "role": "viewer"})["url"].split("#")[1]
    token = ann.post(path, {"email": bob.email, "role": "developer"})["url"].split("#")[1]
    assert len(ann.get(path)) == 1, "a second invitation replaces the first"
    assert "url" not in ann.get(path)[0]
    bob.post("/invites/accept", {"token": old}, 404)
    eve.post("/invites/accept", {"token": token}, 403)
    eve.post("/invites/preview", {"token": token}, 403)
    assert bob.post("/invites/preview", {"token": token}, 200)["workspace_name"] == "Acme"
    bob.post("/invites/accept", {"token": token}, 200)
    bob.post("/invites/accept", {"token": token}, 404)
    assert [w["role"] for w in bob.get("/workspaces")] == ["developer"]
    ann.post(path, {"email": bob.email, "role": "viewer"}, 409)


def test_role_hierarchy(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    adam, amy = world.join(ann, ws, "adam", "admin"), world.join(ann, ws, "amy", "admin")
    dev = world.join(ann, ws, "dev", "developer")
    m = f"/workspaces/{ws['id']}/members"
    for target, role in ((ann, "viewer"), (amy, "viewer"), (dev, "admin"), (adam, "owner")):
        adam.patch(f"{m}/{target.id}", {"role": role}, 403)
    adam.delete(f"{m}/{ann.id}", 403)
    adam.delete(f"{m}/{amy.id}", 403)
    adam.post(f"/workspaces/{ws['id']}/invites", {"email": "x@example.com", "role": "admin"}, 403)
    adam.patch(f"{m}/{dev.id}", {"role": "viewer"})
    dev.patch(f"{m}/{dev.id}", {"role": "owner"}, 403)


def test_a_workspace_keeps_an_owner(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    m = f"/workspaces/{ws['id']}/members"
    ann.delete(f"{m}/{ann.id}", 409)
    ann.patch(f"{m}/{ann.id}", {"role": "admin"}, 409)
    bob = world.join(ann, ws, "bob", "developer")
    ann.patch(f"{m}/{bob.id}", {"role": "owner"})
    ann.delete(f"{m}/{ann.id}")
    ann.get(m, 404)


def test_losing_power_cancels_invitations(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    adam, carl = world.join(ann, ws, "adam", "admin"), world.person("carl")
    path = f"/workspaces/{ws['id']}"
    token = adam.post(path + "/invites", {"email": carl.email, "role": "developer"})["url"].split("#")[1]
    ann.delete(f"{path}/members/{adam.id}")
    carl.post("/invites/accept", {"token": token}, 404)


def test_removed_member_does_not_get_old_keys_back(world: World):
    ann = world.person("ann")
    ws = world.workspace(ann)
    bob = world.join(ann, ws, "bob", "developer")
    key = world.key(bob, ws)
    assert world.agent(key, "GET", "/whoami").json()["workspace"] == "acme"
    ann.delete(f"/workspaces/{ws['id']}/members/{bob.id}")
    assert world.agent(key, "GET", "/whoami").status_code == 401
    inv = ann.post(f"/workspaces/{ws['id']}/invites", {"email": bob.email, "role": "developer"})
    bob.post("/invites/accept", {"token": inv["url"].split("#")[1]}, 200)
    assert world.agent(key, "GET", "/whoami").status_code == 401


# What each role may do. "None" is somebody from another workspace, who must
# not even learn that these things exist.
OUTSIDER, VIEWER, DEVELOPER, ADMIN, OWNER = range(5)
MATRIX = [
    ("GET", "/workspaces/{ws}/members", None, VIEWER),
    ("GET", "/tunnels?workspace_id={ws}", None, VIEWER),
    ("GET", "/routes?workspace_id={ws}", None, VIEWER),
    ("GET", "/api-keys?workspace_id={ws}", None, VIEWER),
    ("GET", "/metrics?workspace_id={ws}", None, VIEWER),
    ("POST", "/workspaces/{ws}/access-links", {"ttl_seconds": 60}, VIEWER),
    ("POST", "/tunnels/{tunnel}/access-links", {"ttl_seconds": 60}, VIEWER),
    ("POST", "/workspaces/{ws}/access-links", {"ttl_seconds": 7200}, DEVELOPER),
    ("POST", "/tunnels/{tunnel}/access-links", {"ttl_seconds": 7200}, DEVELOPER),
    ("POST", "/tunnels", {"workspace_id": "{ws}", "name": "new-one"}, DEVELOPER),
    ("POST", "/routes", {"workspace_id": "{ws}", "path_prefix": "/new", "tunnel_id": "{tunnel}"}, DEVELOPER),
    ("PATCH", "/routes/{route}", {"strip_prefix": True}, DEVELOPER),
    ("DELETE", "/routes/{route}", None, DEVELOPER),
    ("POST", "/api-keys", {"workspace_id": "{ws}", "name": "k"}, DEVELOPER),
    ("DELETE", "/tunnels/{tunnel}", None, ADMIN),
    ("DELETE", "/api-keys/{key}", None, ADMIN),
    ("GET", "/audit-logs?workspace_id={ws}", None, ADMIN),
    ("GET", "/recordings?workspace_id={ws}", None, VIEWER),
    ("POST", "/recordings", {"workspace_id": "{ws}", "title": "x"}, VIEWER),
    ("GET", "/recordings/{recording}", None, VIEWER),
    ("GET", "/recordings/{recording}/chunks/1", None, VIEWER),
    ("POST", "/recordings/{recording}/finish", None, DEVELOPER),
    ("DELETE", "/recordings/{recording}", None, ADMIN),
    ("GET", "/requests?workspace_id={ws}", None, DEVELOPER),
    ("GET", "/requests/{request}", None, DEVELOPER),
    ("PATCH", "/workspaces/{ws}", {"inspect_requests": True}, ADMIN),
    ("POST", "/tests/generate", {"recording_id": "{recording}"}, DEVELOPER),
    ("GET", "/tests?workspace_id={ws}", None, DEVELOPER),
    ("GET", "/tests/{test}", None, DEVELOPER),
    ("PATCH", "/tests/{test}", {"name": "y"}, DEVELOPER),
    ("POST", "/tests/{test}/approve", None, DEVELOPER),
    ("POST", "/tests/run", {"test_id": "{test}"}, DEVELOPER),
    ("GET", "/tests/runs/{run}/screenshot.png", None, DEVELOPER),
    ("DELETE", "/tests/{test}", None, DEVELOPER),
    ("GET", "/faults?workspace_id={ws}", None, VIEWER),
    ("POST", "/faults", {"workspace_id": "{ws}", "fault": {"kind": "reset"}}, DEVELOPER),
    ("DELETE", "/faults/{fault}", None, DEVELOPER),
    ("POST", "/replay", {"request_id": "{request}"}, DEVELOPER),
    ("GET", "/replay?workspace_id={ws}", None, DEVELOPER),
    ("GET", "/replay/{replay}", None, DEVELOPER),
    ("PATCH", "/replay/{replay}", {"ignore": ["at"]}, DEVELOPER),
    ("DELETE", "/replay/{replay}", None, DEVELOPER),
    ("GET", "/workspaces/{ws}/invites", None, ADMIN),
    ("POST", "/workspaces/{ws}/invites", {"email": "n@example.com", "role": "viewer"}, ADMIN),
    ("DELETE", "/workspaces/{ws}/invites/{invite}", None, ADMIN),
    ("PATCH", "/workspaces/{ws}", {"public": True}, ADMIN),
    ("PATCH", "/workspaces/{ws}/members/{ann}", {"role": "viewer"}, OWNER),
    ("DELETE", "/workspaces/{ws}/members/{ann}", None, OWNER),
    ("DELETE", "/workspaces/{ws}", None, OWNER),
]


@pytest.mark.parametrize("who", range(5), ids=["outsider", "viewer", "developer", "admin", "owner"])
@pytest.mark.parametrize(("method", "path", "body", "needs"), MATRIX, ids=[f"{m[0]} {m[1]}" for m in MATRIX])
def test_permissions(world: World, method, path, body, needs, who):
    ann = world.person("ann")
    ws = world.workspace(ann)
    if who == OUTSIDER:
        caller = world.person("eve")
        world.workspace(caller, "evil-corp")
    else:
        caller = world.join(ann, ws, "sam", ["viewer", "developer", "admin", "owner"][who - 1])
    tunnel = ann.post("/tunnels", {"workspace_id": ws["id"], "name": "web"})
    route = ann.post("/routes", {"workspace_id": ws["id"], "path_prefix": "/", "tunnel_id": tunnel["id"]})
    ids = {"ws": ws["id"], "tunnel": tunnel["id"], "route": route["id"], "ann": ann.id}
    key = world.key(ann, ws)
    ids["key"] = key.split("_")[1]
    if re.search("recording|request|test|replay", path):
        world.sync([world.live(tunnel["id"], ws, key)])
        ids |= debugging_data(world, ann, ws, tunnel)
        ids["replay"] = ann.post("/replay", {"request_id": ids["request"]}, 202)["id"]
    ids["fault"] = ann.post("/faults", {"workspace_id": ws["id"], "fault": {"kind": "reset"}})["id"]
    invite = {"email": "guest@example.com", "role": "viewer"}
    ids["invite"] = ann.post(f"/workspaces/{ws['id']}/invites", invite)["id"]

    def fill(v):
        return v.format(**ids) if isinstance(v, str) else v

    r = caller.call(method, fill(path), json={k: fill(v) for k, v in body.items()} if body else None)
    if who == OUTSIDER:
        assert r.status_code == 404
    elif who >= needs:
        assert r.status_code < 300, r.text
    else:
        # A key that belongs to somebody else is not even confirmed to exist.
        assert r.status_code == (404 if path == "/api-keys/{key}" else 403)
