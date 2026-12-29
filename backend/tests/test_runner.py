"""What a hostile page or browser can do from inside the test container."""

import http.server
import shutil
import subprocess
import threading
import uuid

import pytest

from workers import test_runner
from workers.test_runner import Job, RunnerError, run

pytestmark = [
    pytest.mark.skipif(not shutil.which("docker"), reason="needs Docker"),
    pytest.mark.xdist_group("docker"),
]


@pytest.fixture
def site():
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b"<h1>hello</h1>" + self.headers.get("Cookie", "").encode())

        def log_message(self, *a):
            pass

    s = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    yield s.server_port
    s.shutdown()


def job(port: int, *lines: str) -> Job:
    body = "\n".join("    " + x for x in lines)
    code = f"from playwright.sync_api import Page, expect\n\ndef test_x(page: Page) -> None:\n{body}\n"
    return Job(uuid.uuid4(), code, f"http://web.devtunnel.localhost:{port}/?x", "the-token", 800, 600)


def test_isolation(site):
    other = f"http://other.devtunnel.localhost:{site}/"
    done = run(job(
        site,
        'page.goto("/")',
        'expect(page.locator("body")).to_contain_text("hello")',
        'expect(page.locator("body")).to_contain_text("devtunnel_access=the-token")',
        "import os, pathlib, socket",
        "found = []",
        f'for url in ["{other}", "http://localhost:{site}/", "http://127.0.0.1:6379/", "http://169.254.169.254/", '
        '"http://172.17.0.1/", "http://host.docker.internal/"]:',
        "    try:",
        "        page.goto(url)",
        "        found.append(url)",
        "    except Exception as e:",
        '        assert "ERR_SOCKS" in str(e) or "ERR_CONNECTION" in str(e), str(e)',
        'for address in ["1.1.1.1", "172.17.0.1"]:',
        "    try:",
        "        socket.create_connection((address, 80), 2)",
        "        found.append(address)",
        "    except OSError:",
        "        pass",
        'for path in ["/runner/x", "/home/pwuser/x", "/etc/x"]:',
        "    try:",
        '        pathlib.Path(path).write_text("x")',
        "        found.append(path)",
        "    except OSError:",
        "        pass",
        "assert os.getuid() != 0",
        'assert "CapEff:\\t0000000000000000" in pathlib.Path("/proc/self/status").read_text()',
        "assert found == [], found",
    ))  # fmt: skip
    assert (done.result.outcome, done.result.message) == ("passed", "")
    assert set(done.files) == {"screenshot.png", "trace.zip"}


def test_endless_test_is_stopped(site, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(test_runner, "TIMEOUT", 8)
    j = job(site, "while True: pass")
    with pytest.raises(RunnerError, match="did not finish"):
        run(j)
    left = subprocess.run(["docker", "ps", "-aq", "--filter", f"name={j.id}"], capture_output=True, text=True)
    assert left.stdout == ""


def test_large_frames_are_refused(site):
    with pytest.raises(RunnerError, match="more data than allowed"):
        run(job(site, "import os", 'os.write(os.open("/proc/1/fd/3", os.O_WRONLY), b"\\x03" + b"\\xff" * 8)'))
