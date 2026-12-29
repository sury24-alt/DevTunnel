"""The real backend, gateway and CLI together, the way a team uses them."""

import http.server
import json
import os
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import websockets.sync.client
import websockets.sync.server

from backend.tests.conftest import Person, World

ROOT = Path(__file__).parents[2]
pytestmark = [
    pytest.mark.skipif(not shutil.which("go"), reason="needs Go"),
    pytest.mark.xdist_group("end_to_end"),
]


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def until(check: Callable[[], Any], what: str, seconds: float = 10) -> Any:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if value := check():
            return value
        time.sleep(0.05)
    pytest.fail(f"timed out waiting for {what}")


def answers(url: str, host: str = "localhost") -> bool:
    try:
        return httpx.get(url, headers={"Host": host}, trust_env=False).status_code == 200
    except httpx.HTTPError:
        return False


@pytest.fixture(scope="module")
def binaries(tmp_path_factory) -> Path:
    out = tmp_path_factory.mktemp("bin")
    subprocess.run(["go", "build", "-o", f"{out}/", "./agent", "./gateway"], cwd=ROOT, check=True)
    return out


@pytest.fixture
def procs() -> Iterator[list[subprocess.Popen]]:
    started: list[subprocess.Popen] = []
    yield started
    for p in reversed(started):
        p.terminate()
    for p in started:
        p.wait(15)


@pytest.fixture
def stack(world: World, binaries: Path, tmp_path: Path, procs: list[subprocess.Popen]) -> SimpleNamespace:
    api_port, gw_port = free_port(), free_port()
    base = f"http://devtunnel.localhost:{gw_port}"
    env = {**os.environ, "DEVTUNNEL_PUBLIC_URL": base}

    def start_backend() -> subprocess.Popen:
        p = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "backend.main:app", "--port", str(api_port), "--log-level", "warning"],
            cwd=ROOT,
            env=env,
        )
        procs.append(p)
        until(lambda: answers(f"http://127.0.0.1:{api_port}/healthz"), "the backend", 20)
        return p

    backend = start_backend()
    gw = subprocess.Popen(
        [binaries / "gateway", "serve", "--data-dir", tmp_path / "gw", "--listen", f"127.0.0.1:{gw_port}",
         "--public-url", base, "--control-plane-url", f"http://127.0.0.1:{api_port}", "--gateway-id", "gw"],
        env=env, stderr=subprocess.DEVNULL,
    )  # fmt: skip
    procs.append(gw)
    until(lambda: answers(f"http://127.0.0.1:{gw_port}/healthz", "devtunnel.localhost"), "the gateway")

    def cli(who: str, *args: str, stdin: str = "") -> subprocess.CompletedProcess:
        e = {**env, "DEVTUNNEL_CONFIG": str(tmp_path / f"{who}.json")}
        return subprocess.run([binaries / "agent", *args], env=e, input=stdin, text=True, capture_output=True)

    def expose(who: str, port: int, *args: str) -> SimpleNamespace:
        e = {**env, "DEVTUNNEL_CONFIG": str(tmp_path / f"{who}.json")}
        p = subprocess.Popen(
            [binaries / "agent", "expose", "--port", str(port), *args],
            env=e, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )  # fmt: skip
        procs.append(p)
        lines: queue.Queue[str] = queue.Queue()
        threading.Thread(target=lambda: [lines.put(x) for x in p.stdout or []], daemon=True).start()
        seen: list[str] = []

        def shows(text: str) -> bool:
            while not lines.empty():
                seen.append(lines.get())
            return any(text in x for x in seen)

        until(lambda: shows("Waiting for incoming") or p.poll() is not None, "the tunnel")
        assert shows("Waiting for incoming"), seen
        return SimpleNamespace(process=p, output=seen, shows=shows)

    def browse(name: str, path: str = "/", client: httpx.Client | None = None, **kw: Any) -> httpx.Response:
        # Not every resolver knows *.localhost, so connect by address.
        c = client or httpx.Client(trust_env=False)
        headers = {"Host": f"{name}.devtunnel.localhost:{gw_port}", **kw.pop("headers", {})}
        return c.get(f"http://127.0.0.1:{gw_port}{path}", headers=headers, **kw)

    return SimpleNamespace(
        cli=cli, expose=expose, browse=browse, backend=backend, start_backend=start_backend, gateway=gw,
        port=gw_port, base=base,
    )  # fmt: skip


@pytest.fixture
def app() -> Iterator[Callable[[str], int]]:
    """Starts local applications that describe the requests they receive."""
    servers = []

    def start(label: str) -> int:
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(500 if self.path == "/broken" else 200)
                self.end_headers()
                seen = {"app": label, "path": self.path, "headers": dict(self.headers)}
                self.wfile.write(json.dumps(seen).encode())

            def log_message(self, *a):
                pass

        s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        servers.append(s)
        threading.Thread(target=s.serve_forever, daemon=True).start()
        return s.server_port

    yield start
    for s in servers:
        s.shutdown()


def login(stack: SimpleNamespace, world: World, who: str, p: Person, ws: dict[str, Any]) -> str:
    key = world.key(p, ws)
    r = stack.cli(who, "login", "--server", stack.base, stdin=key)
    assert r.returncode == 0, r.stderr
    assert p.email in r.stdout
    return key


def test_two_developers_share_one_address(world: World, stack: SimpleNamespace, app):
    ann = world.person("ann")
    ws = world.workspace(ann)
    bob = world.join(ann, ws, "bob", "developer")
    login(stack, world, "ann", ann, ws)
    login(stack, world, "bob", bob, ws)
    stack.expose("ann", app("frontend"), "--name", "web")
    stack.expose("bob", app("backend"), "--name", "shop-api")
    tunnels = {t["name"]: t for t in ann.get("/tunnels", workspace_id=ws["id"])}
    route = lambda path, name, **kw: ann.post(  # noqa: E731
        "/routes", {"workspace_id": ws["id"], "path_prefix": path, "tunnel_id": tunnels[name]["id"], **kw}
    )
    route("/", "web")
    api = route("/api", "shop-api", strip_prefix=True)
    # Private: nothing without a link, and no hint about the routes.
    until(lambda: stack.browse("acme").status_code == 401, "the routes")
    assert stack.browse("acme", "/nowhere").status_code == 401

    link = ann.post(f"/workspaces/{ws['id']}/access-links", {"ttl_seconds": 60}, 200)["url"]
    token = re.search(r"__devtunnel_access=(\S+)", link).group(1)
    r = stack.browse("acme", f"/?__devtunnel_access={token}")
    assert (r.status_code, r.headers["location"]) == (303, "/")
    cookie = {"Cookie": r.headers["set-cookie"].split(";")[0] + "; theirs=1"}
    page = stack.browse("acme", "/shop?q=1", headers=cookie).json()
    assert (page["app"], page["path"]) == ("frontend", "/shop?q=1")
    assert page["headers"]["Cookie"] == "theirs=1", "our cookie must not reach the application"
    # The second route may arrive one sync after the first.
    until(lambda: stack.browse("acme", "/api", headers=cookie).json()["app"] == "backend", "the second route")
    r = stack.browse("acme", "/api/items%2F1?q=2", headers={**cookie, "X-Forwarded-Prefix": "/forged"}).json()
    assert (r["app"], r["path"], r["headers"]["X-Forwarded-Prefix"]) == ("backend", "/items%2F1?q=2", "/api")
    assert stack.browse("acme", "/api", headers=cookie).json()["path"] == "/"

    # The two kinds of link are not interchangeable.
    assert stack.browse("web", headers={"X-Devtunnel-Access": token}).status_code == 401
    link = ann.post(f"/tunnels/{tunnels['web']['id']}/access-links", {"ttl_seconds": 60}, 200)["url"]
    own = {"X-Devtunnel-Access": link.split("=")[1]}
    assert stack.browse("web", headers=own).status_code == 200
    assert stack.browse("acme", headers=own).status_code == 401
    assert stack.browse("shop-api", headers=own).status_code == 401

    # Changes made in the dashboard take effect without a restart.
    ann.patch(f"/routes/{api['id']}", {"tunnel_id": tunnels["web"]["id"]})
    until(lambda: stack.browse("acme", "/api/x", headers=cookie).json()["app"] == "frontend", "the new route")
    ann.patch(f"/workspaces/{ws['id']}", {"public": True})
    until(lambda: stack.browse("acme").status_code == 200, "public access")

    stack.browse("acme", "/broken")
    m = until(lambda: (m := ann.get("/metrics", workspace_id=ws["id"]))["errors"] and m, "the traffic to be reported")
    assert m["active_tunnels"] == 2
    assert m["requests"] >= 5
    assert m["p95_ms"] < 1000


def test_removing_a_member_ends_their_tunnel(world: World, stack: SimpleNamespace, app):
    ann = world.person("ann")
    ws = world.workspace(ann)
    bob = world.join(ann, ws, "bob", "developer")
    login(stack, world, "bob", bob, ws)
    port = app("x")
    t = stack.expose("bob", port, "--name", "web", "--public")
    assert stack.browse("web").status_code == 200
    until(lambda: ann.get("/tunnels", workspace_id=ws["id"])[0]["connected"], "the dashboard to show it")
    shown = ann.get("/tunnels", workspace_id=ws["id"])[0]
    assert (shown["local_port"], shown["connected_by"], shown["public"]) == (port, bob.email, True)

    start = time.monotonic()
    ann.delete(f"/workspaces/{ws['id']}/members/{bob.id}")
    assert t.process.wait(10) == 1, "the CLI must not keep retrying"
    assert time.monotonic() - start < 5
    until(lambda: t.shows("revoked"), "the reason")
    assert stack.browse("web").status_code == 404
    assert "revoked" in stack.cli("bob", "whoami").stderr


def test_tunnels_survive_a_control_plane_outage(world: World, stack: SimpleNamespace, app):
    ann = world.person("ann")
    ws = world.workspace(ann)
    login(stack, world, "ann", ann, ws)
    t = stack.expose("ann", app("x"), "--name", "web", "--public")
    stack.backend.terminate()
    stack.backend.wait(10)
    time.sleep(3)  # longer than one sync
    assert stack.browse("web").status_code == 200
    r = stack.cli("ann", "expose", "--port", "1")
    assert r.returncode == 1
    assert "control plane is unreachable" in r.stderr
    stack.start_backend()
    ann.delete(f"/tunnels/{ann.get('/tunnels', workspace_id=ws['id'])[0]['id']}")
    assert t.process.wait(10) == 1


def test_gateway_shutdown_is_reported(world: World, stack: SimpleNamespace, app):
    ann = world.person("ann")
    ws = world.workspace(ann)
    login(stack, world, "ann", ann, ws)
    stack.expose("ann", app("x"), "--name", "web", "--public")
    connected = lambda: ann.get("/tunnels", workspace_id=ws["id"])[0]["connected"]  # noqa: E731
    until(connected, "the dashboard to show it")
    stack.browse("web")
    stack.gateway.terminate()
    stack.gateway.wait(15)
    assert not connected()
    assert ann.get("/metrics", workspace_id=ws["id"])["requests"] >= 1


def test_websocket_through_a_route(world: World, stack: SimpleNamespace):
    ann = world.person("ann")
    ws = world.workspace(ann)
    login(stack, world, "ann", ann, ws)

    def echo(conn):
        for m in conn:
            conn.send(f"{conn.request.path} {m}")

    with websockets.sync.server.serve(echo, "127.0.0.1", 0) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        stack.expose("ann", srv.socket.getsockname()[1], "--name", "live")
        t = ann.get("/tunnels", workspace_id=ws["id"])[0]
        body = {"workspace_id": ws["id"], "path_prefix": "/ws", "tunnel_id": t["id"], "strip_prefix": True}
        ann.post("/routes", body)
        until(lambda: stack.browse("acme").status_code == 401, "the routes")
        link = ann.post(f"/workspaces/{ws['id']}/access-links", {"ttl_seconds": 60}, 200)["url"]
        with websockets.sync.client.connect(
            f"ws://acme.devtunnel.localhost:{stack.port}/ws/chat",
            sock=socket.create_connection(("127.0.0.1", stack.port)),
            additional_headers={"X-Devtunnel-Access": link.split("=")[1]},
        ) as c:
            c.send("hi")
            assert c.recv(timeout=5) == "/chat hi"
