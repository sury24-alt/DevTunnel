#!/usr/bin/env python3
"""Runs all of DevTunnel on this computer: python3 scripts/dev.py

Needs Go 1.27, Node.js 22, Python 3.12 and Docker. With --no-docker it uses the
PostgreSQL, Redis and S3 storage that .env points to. Ctrl+C stops everything
except the three containers; `docker compose stop` stops those.
"""

import argparse
import os
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.request
import venv
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
WINDOWS = os.name == "nt"
def venv_name(platform: str = sys.platform) -> str:
    """Deterministic per-platform venv name; legacy .venv is never touched."""
    if platform == "win32":
        return ".venv-win32"
    if platform == "darwin":
        return ".venv-darwin"
    if platform.startswith("linux"):
        return ".venv-linux"
    return f".venv-{platform}"


def venv_python(venv_dir: Path, windows: bool = WINDOWS) -> Path:
    return venv_dir / ("Scripts/python.exe" if windows else "bin/python")


def select_venv(root: Path, platform: str = sys.platform) -> Path:
    return root / venv_name(platform)


VENV = select_venv(ROOT)
EXE = ".exe" if WINDOWS else ""
PYTHON = venv_python(VENV)


def run(*command: object, cwd: Path = ROOT, env: dict[str, str] | None = None) -> None:
    print(">", *command, flush=True)
    if subprocess.run([str(c) for c in command], cwd=cwd, env=env).returncode:
        sys.exit(f"\nThis step failed: {' '.join(str(c) for c in command)}")


def settings() -> dict[str, str]:
    path = ROOT / ".env"
    if not path.exists():
        text = (ROOT / ".env.example").read_text()
        for name in ("DEVTUNNEL_SIGNING_SECRET", "DEVTUNNEL_GATEWAY_TOKEN"):
            text = text.replace(f"{name}=\n", f"{name}={secrets.token_urlsafe(32)}\n")
        path.touch(mode=0o600)
        path.write_text(text)
        print("> created .env with new secrets")
    values = {}
    for line in path.read_text().splitlines():
        name, sep, value = line.partition("=")
        if sep and not name.startswith("#"):
            values[name.strip()] = value.strip()
    # Real environment variables win, as they do for the backend.
    return {**values, **os.environ}


def newer(source: Path, stamp: Path) -> bool:
    return not stamp.exists() or source.stat().st_mtime > stamp.stat().st_mtime


def prepare(
    env: dict[str, str],
    docker: bool,
    root: Path | None = None,
    windows: bool | None = None,
    platform: str | None = None,
) -> None:
    base = ROOT if root is None else root
    plat = sys.platform if platform is None else platform
    is_windows = (plat == "win32") if windows is None else windows
    exe = ".exe" if is_windows else ""
    venv_dir = select_venv(base, plat)
    python = venv_python(venv_dir, is_windows)

    needed = ["go", "npm"] + (["docker"] if docker else [])
    if missing := [t for t in needed if not shutil.which(t)]:
        sys.exit(f"Please install: {', '.join(missing)}")
    if sys.version_info < (3, 12):
        sys.exit("Please use Python 3.12 or later")
    if docker:
        run("docker", "compose", "up", "--detach", "--wait", cwd=base)

    requirements, stamp = base / "backend/requirements.txt", python.parent / ".requirements-installed"
    if not python.exists():
        print(f"> creating {venv_dir.name}")
        venv.create(venv_dir, with_pip=True)
    if newer(requirements, stamp):
        run(python, "-m", "pip", "install", "--quiet", "--requirement", requirements, cwd=base)
        stamp.touch()
    run(python, "-m", "alembic", "-c", "backend/alembic.ini", "upgrade", "head", cwd=base, env=env)

    (base / "bin").mkdir(exist_ok=True)
    run("go", "build", "-o", f"bin/devtunnel{exe}", "./agent", cwd=base)
    run("go", "build", "-o", f"bin/devtunnel-gateway{exe}", "./gateway", cwd=base)

    dashboard = base / "apps/dashboard"
    if newer(dashboard / "package-lock.json", dashboard / "node_modules/.package-lock.json"):
        run(shutil.which("npm"), "ci", cwd=dashboard)


def serve(env: dict[str, str]) -> int:
    python = venv_python(select_venv(ROOT))
    gateway, site, api = (
        urlsplit(env[f"DEVTUNNEL_{k}_URL"]) for k in ("PUBLIC", "DASHBOARD", "API")
    )
    next_cli = ROOT / "apps/dashboard/node_modules/next/dist/bin/next"
    commands = {
        "backend": ([python, "-m", "uvicorn", "backend.main:app", "--port", api.port, "--no-access-log"], ROOT),
        "gateway": (
            [ROOT / f"bin/devtunnel-gateway{EXE}", "serve", "--listen", f"127.0.0.1:{gateway.port}",
             "--public-url", gateway.geturl(), "--control-plane-url", api.geturl(), "--region", "Local"],
            ROOT,
        ),
        # Threads work on every system; the browsers run in containers anyway.
        "worker": (
            [python, "-m", "celery", "-A", "workers.app", "--quiet", "worker", "--pool", "threads", "--concurrency", "2",
             "--loglevel", "warning"],
            ROOT,
        ),
        "dashboard": (
            ["node", next_cli, "dev", "--hostname", site.hostname, "--port", site.port],
            ROOT / "apps/dashboard",
        ),
    }  # fmt: skip
    processes: dict[str, subprocess.Popen[str]] = {}

    def show(name: str, p: "subprocess.Popen[str]") -> None:
        for line in p.stdout or []:
            print(f"{name:>9} │ {line}", end="", flush=True)

    def start(name: str) -> None:
        command, cwd = commands[name]
        p = subprocess.Popen(
            [str(c) for c in command], cwd=cwd, env=env, text=True, encoding="utf-8", errors="replace",
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        )  # fmt: skip
        processes[name] = p
        threading.Thread(target=show, args=(name, p), daemon=True).start()

    def answers(url: str) -> bool:
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(url, timeout=30) as r:
                return r.status == 200
        except OSError:
            return False

    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        start("backend")
        while not answers(api.geturl() + "/healthz") and processes["backend"].poll() is None:
            time.sleep(0.2)
        start("gateway")
        start("worker")
        start("dashboard")
        while not answers(site.geturl() + "/login") and processes["dashboard"].poll() is None:
            time.sleep(0.3)
        if all(p.poll() is None for p in processes.values()):
            print(f"\n✓ DevTunnel is running. Open {site.geturl()}\n  The CLI is bin/devtunnel{EXE}\n", flush=True)
        while True:
            for name, p in processes.items():
                if p.poll() is not None:
                    print(f"\n{name} stopped, so everything else stops too.", flush=True)
                    return 1
            time.sleep(0.5)
    except KeyboardInterrupt:
        return 0
    finally:
        for p in reversed(processes.values()):
            if p.poll() is None:
                p.terminate()
        for p in processes.values():
            try:
                p.wait(15)
            except subprocess.TimeoutExpired:
                p.kill()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--no-docker", action="store_true", help="use the databases that .env points to")
    options = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")  # type: ignore[union-attr]  # old Windows consoles
    environment = settings()
    prepare(environment, docker=not options.no_docker)
    sys.exit(serve(environment))
