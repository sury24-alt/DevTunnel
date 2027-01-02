"""Starts the production containers on this computer and uses them the way a
team would. Run from the repository root:

    go build -o bin/devtunnel ./agent
    .venv-linux/bin/python tests/production/smoke.py

It needs Docker and ports 80, 443 and 3000. All its containers and data are
removed at the end; --keep leaves them running."""
# ruff: noqa: S101, S603, S607

import argparse
import contextlib
import datetime
import http.server
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID

ROOT = Path(__file__).resolve().parents[2]
DOCKER = ROOT / "infrastructure/docker"
TUNNELS, DASHBOARD = "devtunnel.localhost", "dashboard.localhost"
API = "api.localhost"
PROJECT = "devtunnel-smoke"


def step(text: str) -> None:
    print(f"✓ {text}", flush=True)


def until(check: Callable[[], Any], what: str, seconds: float = 60) -> Any:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        with contextlib.suppress(httpx.HTTPError):
            if value := check():
                return value
        time.sleep(0.3)
    raise AssertionError(f"timed out waiting for {what}")


def certificates(out: Path) -> Path:
    """A CA, and one certificate per domain where certbot would put them."""

    def name(cn: str) -> x509.Name:
        return x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, cn)])

    def build(cn: str, key: ec.EllipticCurvePrivateKey, issuer: str, signer: ec.EllipticCurvePrivateKey, ca: bool):
        now = datetime.datetime.now(datetime.UTC)
        b = (
            x509.CertificateBuilder()
            .subject_name(name(cn))
            .issuer_name(name(issuer))
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(hours=1))
            .not_valid_after(now + datetime.timedelta(days=2))
            .add_extension(x509.BasicConstraints(ca, None), critical=True)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(signer.public_key()), critical=False)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        )
        usage = dict.fromkeys(
            ("content_commitment", "key_encipherment", "data_encipherment", "key_agreement", "encipher_only",
             "decipher_only"), False,
        )  # fmt: skip
        b = b.add_extension(
            x509.KeyUsage(digital_signature=not ca, key_cert_sign=ca, crl_sign=ca, **usage), critical=True
        )
        if not ca:
            names = x509.SubjectAlternativeName([x509.DNSName(cn), x509.DNSName("*." + cn)])
            b = b.add_extension(names, critical=False)
        return b.sign(signer, hashes.SHA256()).public_bytes(serialization.Encoding.PEM)

    ca_key = ec.generate_private_key(ec.SECP256R1())
    ca = out / "ca.pem"
    ca.write_bytes(build("smoke test CA", ca_key, "smoke test CA", ca_key, True))
    for domain in (TUNNELS, DASHBOARD, API):
        key = ec.generate_private_key(ec.SECP256R1())
        d = out / "live" / domain
        d.mkdir(parents=True)
        (d / "fullchain.pem").write_bytes(build(domain, key, "smoke test CA", ca_key, False))
        plain = serialization.NoEncryption()
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, plain)
        (d / "privkey.pem").write_bytes(pem)
    return ca


class App(http.server.BaseHTTPRequestHandler):
    """The developer's application."""

    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:
        kind, body = "application/json", json.dumps({"path": self.path, "headers": dict(self.headers)})
        if self.path == "/":
            kind, body = "text/html", "<button onclick=\"document.title='x';this.textContent='Saved'\">Save</button>"
        data = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_: Any) -> None:
        pass


class Site(httpx.BaseTransport):
    """Connects every name to this computer, but checks its certificate."""

    def __init__(self, ca: Path) -> None:
        self.inner = httpx.HTTPTransport(verify=ssl.create_default_context(cafile=str(ca)))

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        # A new request: the client keeps cookies under the name in this one.
        return self.inner.handle_request(
            httpx.Request(
                request.method, request.url.copy_with(host="127.0.0.1"), headers=request.headers,
                stream=request.stream, extensions={**request.extensions, "sni_hostname": request.url.host},
            )
        )  # fmt: skip


def raw_status(ca: Path, host: str, path: str, token: str) -> bytes:
    """The start of the answer, or nothing if the connection just ends."""
    context = ssl.create_default_context(cafile=str(ca))
    with socket.create_connection(("127.0.0.1", 443), 10) as s, context.wrap_socket(s, server_hostname=host) as t:
        t.sendall(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nX-Devtunnel-Access: {token}\r\n\r\n".encode())
        try:
            return t.recv(12)
        except OSError:
            return b""


@contextlib.contextmanager
def stack(keep: bool, build: bool, *, vercel: bool = False) -> Iterator[tuple[Path, Callable[..., str]]]:
    # Below the home directory, because some Docker installations share only that.
    tmp = Path(tempfile.mkdtemp(prefix=".devtunnel-smoke-", dir=Path.home()))
    ca = certificates(tmp)
    # init-env.sh writes next to itself, so run a copy of it.
    for f in ("init-env.sh", ".env.example"):
        shutil.copy(DOCKER / f, tmp)
    domains = [TUNNELS, DASHBOARD, API] if vercel else [TUNNELS, DASHBOARD]
    subprocess.run([tmp / "init-env.sh", *domains], check=True, stdout=subprocess.DEVNULL)
    env_file = tmp / ".env"
    assert env_file.stat().st_mode & 0o077 == 0, "the secrets must be private"
    env = {**os.environ, "LETSENCRYPT_DIR": str(tmp)}
    base = [
        "docker", "compose", "--project-name", PROJECT, "--env-file", str(env_file),
        "-f", str(DOCKER / "compose.yml"),
        *(["-f", str(DOCKER / "compose.vercel.yml")] if vercel else []),
        "-f", str(DOCKER / "compose.smoke.yml"),
    ]  # fmt: skip

    def compose(*args: str, **kw: Any) -> str:
        r = subprocess.run([*base, *args], env=env, text=True, stdout=subprocess.PIPE, **kw)
        if r.returncode:
            raise AssertionError(f"docker compose {args[0]} failed")
        return r.stdout

    try:
        start = time.monotonic()
        compose("up", "--detach", "--wait", "--quiet-pull", *(["--build"] if build else []))
        step(f"all containers are healthy after {time.monotonic() - start:.0f} s")
        yield ca, compose
    except BaseException:
        subprocess.run([*base, "logs", "--tail", "40", "--no-color"], env=env, stdout=sys.stderr)
        if shutil.which("ss"):  # "address already in use" does not say by whom
            ports = "( sport = :80 or sport = :443 or sport = :3000 )"
            subprocess.run(["ss", "--tcp", "--all", "--numeric", "--extended", "--processes", ports], stdout=sys.stderr)
        raise
    finally:
        if keep:
            print(f"Still running. Its settings are in {tmp}")
        else:
            subprocess.run([*base, "down", "--volumes", "--timeout", "5"], env=env, capture_output=True)
            shutil.rmtree(tmp)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--keep", action="store_true", help="leave everything running")
    parser.add_argument("--no-build", action="store_true", help="use the images as they are")
    parser.add_argument("--bench", action="store_true", help="measure the performance instead of checking")
    options = parser.parse_args()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), App)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with stack(options.keep, not options.no_build) as (ca, compose):
        if options.bench:
            return bench(ca)
        check(ca, compose, server.server_port)
    if not options.keep:
        # Reuse the images with the Vercel overlay and a clean database.
        with stack(False, False, vercel=True) as (ca, compose):
            check_vercel(ca, compose)
    print("Everything works.")


def check_vercel(ca: Path, compose: Callable[..., str]) -> None:
    values = dict(line.split("=", 1) for line in (ca.parent / ".env").read_text().splitlines() if "=" in line)
    assert values["COMPOSE_FILE"] == "compose.yml:compose.vercel.yml"
    assert "dashboard" not in compose("config", "--services").splitlines()
    assert compose("exec", "-T", "backend", "printenv", "DEVTUNNEL_DASHBOARD_URL").strip() == f"https://{DASHBOARD}"
    with httpx.Client(transport=Site(ca), base_url=f"https://{API}", timeout=20) as client:
        assert client.get("/healthz").json() == {"status": "ok"}
        assert client.get("/api/v1/me").status_code == 403
        client.headers["X-DevTunnel-Dashboard-Token"] = values["DEVTUNNEL_API_TOKEN"]
        for path in ("/internal/v1/sync", "/recorder/v1/recording", "/agent/v1/whoami", "/docs", "/metrics"):
            assert client.get(path).status_code == 404, path
        assert client.get("/api/v1/me").status_code == 401
        login = {"email": "split@example.com", "password": "test-only-password"}
        assert client.post("/api/v1/auth/signup", json=login).status_code == 200
        response = client.post("/api/v1/auth/login", json=login)
        assert response.status_code == 200
        client.headers["Authorization"] = "Bearer " + response.json()["access_token"]
        assert client.get("/api/v1/me").json()["email"] == login["email"]
        assert client.get("/api/v1/workspaces").json() == []
    step("Vercel API proxy checks the dashboard token, supports sign-in and keeps internal routes private")


def check(ca: Path, compose: Callable[..., str], port: int) -> None:
    http_ = httpx.Client(transport=Site(ca), timeout=30, headers={"Origin": f"https://{DASHBOARD}"})
    site = f"https://{DASHBOARD}"

    def api(method: str, path: str, body: Any = None) -> Any:
        r = http_.request(method, f"{site}/api/v1{path}", json=body)
        assert r.status_code < 300, f"{method} {path}: {r.status_code} {r.text}"
        return r.json() if r.content else None

    # --- The dashboard, through Nginx
    r = http_.post(
        f"{site}/api/session", json={"signup": True, "email": "ann@example.com", "password": "correct horse"}
    )
    assert r.status_code == 200, r.text
    assert "__Host-devtunnel_session" in http_.cookies
    ws = api("POST", "/workspaces", {"name": "Acme", "slug": "acme"})["id"]
    api("PATCH", f"/workspaces/{ws}", {"inspect_requests": True})
    key = api("POST", "/api-keys", {"workspace_id": ws, "name": "laptop"})["secret"]
    step("signed up and made a workspace in the dashboard")

    # --- A tunnel
    config = ca.parent / "cli.json"
    env = {**os.environ, "DEVTUNNEL_CONFIG": str(config), "DEVTUNNEL_SERVER": f"https://{TUNNELS}",
           "DEVTUNNEL_CA_FILE": str(ca), "DEVTUNNEL_API_KEY": key}  # fmt: skip
    agent = subprocess.Popen(
        [ROOT / "bin/devtunnel", "expose", "--port", str(port), "--name", "web"], env=env, stdout=subprocess.DEVNULL
    )
    try:
        tunnel = until(
            lambda: next((t for t in api("GET", f"/tunnels?workspace_id={ws}") if t["connected"]), None), "the tunnel"
        )
        web = f"https://web.{TUNNELS}"
        assert http_.get(web + "/").status_code == 401, "private by default"
        link = api("POST", f"/tunnels/{tunnel['id']}/access-links", {"ttl_seconds": 3600})["url"]
        token = parse_qs(urlsplit(link).query)["__devtunnel_access"][0]
        visitor = httpx.Client(transport=Site(ca), timeout=30)
        assert visitor.get(link).status_code == 303
        seen = visitor.get(web + "/api/x?a=1", headers={"X-Forwarded-For": "6.6.6.6"}).json()
        assert seen["path"] == "/api/x?a=1"
        assert "6.6.6.6" not in str(seen), "a forged address got through"
        assert seen["headers"]["X-Forwarded-Proto"] == "https"
        step("opened a private tunnel with an access link")

        # --- What must not be reachable
        for path in ("/metrics", "/internal/v1/sync", "/api/v1/workspaces", "/docs"):
            assert http_.get(f"https://{TUNNELS}{path}").status_code == 404, path
        for path in ("/api/v1/../../internal/v1/sync", "/internal/v1/sync", "/metrics"):
            assert http_.get(site + path).status_code == 404, path
        assert httpx.get("http://127.0.0.1/", headers={"Host": TUNNELS}, trust_env=False).status_code == 308
        published = {
            (p["URL"], p["PublishedPort"])
            for line in compose("ps", "--format", "json").splitlines()
            for p in json.loads(line)["Publishers"]
            if p["PublishedPort"]
        }
        assert {port for _, port in published} == {80, 443, 3000}, published
        assert {url for url, port in published if port == 3000} == {"127.0.0.1"}
        anonymous = (
            "import urllib.request as u, urllib.error as e\n"
            "try: print(u.urlopen('http://storage:8333/devtunnel').status)\n"
            "except e.HTTPError as x: print(x.code)"
        )
        assert compose("exec", "-T", "backend", "python", "-c", anonymous).strip() == "403"
        step("nothing internal is reachable")

        # --- Network lab: visitors see a broken connection, not an error page
        fault = {"workspace_id": ws, "tunnel_id": tunnel["id"], "path_prefix": "/broken", "fault": {"kind": "reset"}}
        api("POST", "/faults", fault)
        until(lambda: raw_status(ca, f"web.{TUNNELS}", "/broken", token) == b"", "the fault", 10)
        assert raw_status(ca, f"web.{TUNNELS}", "/fine", token) == b"HTTP/1.1 200"
        step("the network lab breaks connections through Nginx")

        # --- Replay, by the worker
        request = until(
            lambda: next((r for r in api("GET", f"/requests?workspace_id={ws}&path=/api/x")), None), "the request"
        )
        replay = api("POST", "/replay", {"request_id": request["id"]})["id"]
        done = until(lambda: (x := api("GET", f"/replay/{replay}"))["status"] in ("done", "error") and x, "the replay")
        assert done["status"] == "done", done["message"]
        step("the worker replayed a request")

        # --- A recording becomes a test, which runs in a browser container
        recording = api("POST", "/recordings", {"workspace_id": ws, "tunnel_id": tunnel["id"], "title": "Save"})
        tester = httpx.Client(transport=Site(ca), timeout=30, headers={"Origin": web}, follow_redirects=True)
        assert "/__devtunnel/recorder.js" in tester.get(recording["url"], headers={"Accept": "text/html"}).text
        now = int(time.time() * 1000)
        button = [{"by": "role", "role": "button", "value": "Save"}]
        saved = [{"by": "text", "value": "Saved"}]
        steps = [
            {"t": now, "action": "navigate", "targets": [], "value": "/"},
            {"t": now + 1, "action": "click", "targets": button, "value": None},
            {"t": now + 2, "action": "expect_text", "targets": saved, "value": "Saved"},
        ]
        start = {
            "clock_offset_ms": 0,
            "url": "/",
            "user_agent": "smoke",
            "width": 800,
            "height": 600,
            "app_version": None,
        }
        for path, body in (
            ("start", start), ("chunks", {"seq": 1, "events": [], "steps": steps, "errors": []}), ("stop", {"note": ""})
        ):  # fmt: skip
            r = tester.post(f"{web}/__devtunnel/recording/{path}", json=body)
            assert r.status_code == 200, r.text
        test = api("POST", "/tests/generate", {"recording_id": recording["id"]})["id"]
        api("POST", f"/tests/{test}/approve")
        api("POST", "/tests/run", {"test_id": test})
        ended = ("passed", "failed", "error")
        run = until(lambda: (x := api("GET", f"/tests/{test}")["runs"][0])["status"] in ended and x, "the test", 120)
        assert run["status"] == "passed", run["message"]
        image = http_.get(f"{site}/api/v1/tests/runs/{run['id']}/screenshot.png").content
        assert image.startswith(b"\x89PNG")
        step(f"a recorded bug ran as a browser test in {run['duration_ms'] / 1000:.1f} s")

        monitoring(compose)

        # --- An update of the gateway
        compose("restart", "gateway", stderr=subprocess.DEVNULL)
        start_ = time.monotonic()
        until(lambda: visitor.get(web + "/again").status_code == 200, "the tunnel to come back", 30)
        step(f"the tunnel came back {time.monotonic() - start_:.1f} s after a gateway restart")

        backup(compose)
    finally:
        agent.terminate()
        agent.wait(10)


def bench(ca: Path) -> None:
    """50 tunnels of 5 workspaces, with the limits that production has."""
    http_ = httpx.Client(transport=Site(ca), timeout=30, headers={"Origin": f"https://{DASHBOARD}"})
    site = f"https://{DASHBOARD}/api"
    http_.post(f"{site}/session", json={"signup": True, "email": "ann@example.com", "password": "correct horse"})
    keys = []
    for i in range(5):
        ws = http_.post(f"{site}/v1/workspaces", json={"name": "Bench", "slug": f"team-{i}"}).json()["id"]
        keys.append(http_.post(f"{site}/v1/api-keys", json={"workspace_id": ws, "name": "bench"}).json()["secret"])
    subprocess.run(
        ["go", "run", "./tests/performance", "-server", f"https://{TUNNELS}", "-ca-file", ca,
         "-api-keys", ",".join(keys)],
        cwd=ROOT, check=True,
    )  # fmt: skip


def monitoring(compose: Callable[..., str]) -> None:
    def prometheus(path: str) -> Any:
        out = compose("exec", "-T", "prometheus", "wget", "-qO-", f"http://127.0.0.1:9090/api/v1/{path}")
        return json.loads(out)["data"]

    def all_up() -> bool:
        found = {t["labels"]["job"]: t["health"] for t in prometheus("targets")["activeTargets"]}
        return found == dict.fromkeys(("gateway", "backend", "worker", "prometheus"), "up")

    until(all_up, "Prometheus to read every service", 40)
    alerts = prometheus("rules")["groups"][0]["rules"]
    assert all(a["health"] in ("ok", "unknown") for a in alerts), alerts
    # Every query of the dashboard must be valid, and the main ones have data.
    board = json.loads((ROOT / "infrastructure/grafana/dashboards/devtunnel.json").read_text())
    password = compose("exec", "-T", "grafana", "printenv", "GF_SECURITY_ADMIN_PASSWORD").strip()
    grafana = httpx.Client(base_url="http://127.0.0.1:3000", auth=("admin", password), trust_env=False, timeout=30)
    assert httpx.get("http://127.0.0.1:3000/api/dashboards/uid/devtunnel", trust_env=False).status_code == 401
    assert grafana.get("/api/dashboards/uid/devtunnel").status_code == 200
    needed = {"Connected tunnels", "Memory", "Services that answer", "Tunnels and open requests"}

    def with_data() -> set[str]:
        found = set()
        for panel in board["panels"]:
            targets = [{**t, "intervalMs": 15000, "maxDataPoints": 100} for t in panel["targets"]]
            r = grafana.post("/api/ds/query", json={"from": "now-15m", "to": "now", "queries": targets})
            assert r.status_code == 200, f"{panel['title']}: {r.text}"
            if any(f["data"]["values"] for x in r.json()["results"].values() for f in x["frames"]):
                found.add(panel["title"])
        return found

    # The first measurements take a moment to show up.
    until(lambda: needed <= with_data(), "data in Grafana", 60)
    step(f"Prometheus reads all services, and Grafana's {len(board['panels'])} panels work")


def backup(compose: Callable[..., str]) -> None:
    """The commands of docs/deployment.md."""
    count = ["exec", "-T", "postgres", "psql", "-U", "devtunnel", "-Atc", "select count(*) from audit_logs"]
    before = compose(*count)
    dump = "pg_dump -U devtunnel -Fc devtunnel > /tmp/x && dropdb -U devtunnel --force devtunnel && "
    restore = "createdb -U devtunnel devtunnel && pg_restore -U devtunnel -d devtunnel --exit-on-error /tmp/x"
    compose("exec", "-T", "postgres", "sh", "-c", dump + restore)
    assert int(before) > 0
    assert compose(*count) == before
    step("the database came back from a backup")


if __name__ == "__main__":
    main()
