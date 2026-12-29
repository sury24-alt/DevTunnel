"""Runs one generated test in a container of its own.

The page under test is somebody's unfinished application, so the browser that
opens it is not trusted. Its container has no network, no privileges and a
read-only disk. The browser's connections come out through the container's
standard output, and this module decides where each may go: to the application
under test and to public web servers, never to this machine or its network.
"""

import asyncio
import hashlib
import ipaddress
import json
import shutil
import socket
import struct
import uuid
from collections.abc import Coroutine
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import SplitResult, urlsplit

from pydantic import ValidationError

from backend.config import get_settings
from backend.schemas.debugging import JobResult

CONTAINER = Path(__file__).parent / "container"
TIMEOUT = 180
BUILD_TIMEOUT = 1500
MAX_FILE = 40 * 1024 * 1024
MAX_CONNECTIONS = 256
FILES = ("screenshot.png", "trace.zip")

# Frames on the container's standard streams: type, connection, length, data.
HEAD = struct.Struct(">BII")
JOB, OPEN, OPENED, DATA, CLOSE, RESULT, FILE = range(7)
MAX_FRAME = 64 * 1024

LIMITS = [
    "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--tmpfs=/tmp:rw,nosuid,nodev,size=768m,mode=1777", "--shm-size=512m",
    "--memory=2g", "--memory-swap=2g", "--cpus=2", "--pids-limit=512", "--user=pwuser",
]  # fmt: skip


class RunnerError(Exception):
    """The test could not be run. The message is shown to people."""


@dataclass
class Job:
    id: uuid.UUID
    code: str
    url: str  # an access link to the application
    token: str
    width: int
    height: int


@dataclass
class Done:
    result: JobResult
    files: dict[str, bytes] = field(default_factory=dict)


def run(job: Job) -> Done:
    if not shutil.which("docker"):
        raise RunnerError("Docker is not installed where the worker runs.")
    return asyncio.run(_run(job))


async def _docker(*args: str, timeout: float) -> tuple[int, str]:
    p = await asyncio.create_subprocess_exec(
        "docker",
        *args,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
    )
    try:
        out, _ = await asyncio.wait_for(p.communicate(), timeout)
    except TimeoutError:
        p.kill()
        await p.wait()
        return 1, "timed out"
    return p.returncode or 0, out.decode(errors="replace")


async def image() -> str:
    """Builds the image on first use, and again when its files change."""
    if ready := get_settings().runner_image:
        return ready
    digest = hashlib.sha256()
    for f in sorted(CONTAINER.iterdir()):
        if f.is_file():
            digest.update(f.name.encode() + b"\0" + f.read_bytes())
    tag = f"devtunnel-test-runner:{digest.hexdigest()[:12]}"
    code, _ = await _docker("image", "inspect", tag, timeout=30)
    if code:
        code, out = await _docker("build", "--tag", tag, str(CONTAINER), timeout=BUILD_TIMEOUT)
        if code:
            raise RunnerError("The test browser's image could not be built:\n" + out[-1500:])
    return tag


async def _run(job: Job) -> Done:
    tag = await image()
    name = f"devtunnel-test-{job.id}"
    p = await asyncio.create_subprocess_exec(
        "docker", "run", "--rm", "--interactive", f"--name={name}", *LIMITS, tag,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )  # fmt: skip
    if not (p.stdin and p.stdout and p.stderr):
        raise AssertionError("all three streams are pipes")
    log = asyncio.create_task(_tail(p.stderr))
    link = Link(p.stdout, p.stdin, urlsplit(job.url))
    try:
        await link.send(JOB, 0, json.dumps(_settings(job)).encode())
        done = await asyncio.wait_for(link.serve(), TIMEOUT)
    except TimeoutError:
        raise RunnerError(f"The test did not finish within {TIMEOUT // 60} minutes.") from None
    except (ConnectionError, asyncio.IncompleteReadError):
        done = None
    finally:
        link.close()
        await _docker("kill", name, timeout=30)
        await p.wait()
    if done is None:
        raise RunnerError("The test browser stopped unexpectedly.\n" + (await log)[-1500:])
    return done


def _settings(job: Job) -> dict[str, object]:
    u = urlsplit(job.url)
    https = u.scheme == "https"
    local = _is_local(u.hostname or "")
    return {
        "code": job.code,
        "base_url": f"{u.scheme}://{u.netloc}",
        "viewport": {"width": job.width, "height": job.height},
        "ignore_https_errors": https and local,  # a development certificate
        "cookies": [{
            # The names that gateway/proxy uses.
            "name": "__Host-devtunnel_access" if https else "devtunnel_access",
            "value": job.token, "domain": u.hostname, "path": "/", "expires": -1,
            "httpOnly": True, "secure": https, "sameSite": "Lax",
        }],
    }  # fmt: skip


async def _tail(stream: asyncio.StreamReader) -> str:
    kept = b""
    while chunk := await stream.read(4096):
        kept = (kept + chunk)[-4000:]
    return kept.decode(errors="replace")


def _is_local(host: str) -> bool:
    return host == "localhost" or host.endswith(".localhost")


def is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        elif ip in ipaddress.ip_network("64:ff9b::/96") or ip.sixtofour or ip.teredo:
            return False  # other ways to write an IPv4 address
    return ip.is_global and not ip.is_multicast


async def allowed(host: str, port: int, target_host: str, target_port: int) -> str | None:
    """Returns the address to connect to, or None if this is not allowed."""
    host = host.lower().rstrip(".")
    if (host, port) == (target_host, target_port) and _is_local(host):
        return "127.0.0.1"
    if (host, port) != (target_host, target_port) and port not in (80, 443):
        return None
    try:
        found = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, UnicodeError):
        return None
    addresses = [str(a[4][0]).split("%")[0] for a in found]
    # The checked address is the one used, so a second lookup cannot differ.
    if (host, port) == (target_host, target_port) or all(is_public(a) for a in addresses):
        return addresses[0] if addresses else None
    return None


class Link:
    """The worker's end of the container's standard streams."""

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter, target: SplitResult) -> None:
        self.reader, self.writer = reader, writer
        self.target = (target.hostname or "", target.port or (443 if target.scheme == "https" else 80))
        self.incoming: dict[int, asyncio.Queue[bytes]] = {}
        self.tasks: set[asyncio.Task[None]] = set()
        self.lock = asyncio.Lock()

    async def send(self, kind: int, conn: int, data: bytes = b"") -> None:
        async with self.lock:
            self.writer.write(HEAD.pack(kind, conn, len(data)) + data)
            await self.writer.drain()

    def close(self) -> None:
        for t in self.tasks:
            t.cancel()
        self.writer.close()

    async def serve(self) -> Done:
        files: dict[str, bytes] = {}
        while True:
            kind, conn, size = HEAD.unpack(await self.reader.readexactly(HEAD.size))
            if size > (MAX_FILE if kind == FILE else MAX_FRAME):
                raise RunnerError("The test browser sent more data than allowed.")
            data = await self.reader.readexactly(size)
            # Nothing here may wait for the container to read, or both ends
            # could wait for each other.
            if kind == OPEN and conn not in self.incoming and len(self.incoming) < MAX_CONNECTIONS:
                self.incoming[conn] = asyncio.Queue()
                self._start(self._connect(conn, data))
            elif kind == OPEN:
                self._start(self.send(CLOSE, conn))
            elif kind in (DATA, CLOSE):
                if q := self.incoming.get(conn):
                    q.put_nowait(data)  # empty means closed
            elif kind == FILE:
                name = FILES[conn] if conn < len(FILES) else ""
                if name:
                    files[name] = data
            elif kind == RESULT:
                try:
                    return Done(JobResult.model_validate_json(data), files)
                except ValidationError as e:
                    raise RunnerError("The test browser sent an unreadable result.") from e

    def _start(self, work: Coroutine[None, None, None]) -> None:
        task = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def _connect(self, conn: int, where: bytes) -> None:
        q = self.incoming[conn]
        writer = None
        try:
            host, _, port = where.decode().rpartition(":")
            address = await allowed(host, int(port), *self.target)
            if address is None:
                return
            reader, writer = await asyncio.wait_for(asyncio.open_connection(address, int(port)), 10)
            await self.send(OPENED, conn)
            upload = asyncio.create_task(self._upload(q, writer))
            try:
                while data := await reader.read(MAX_FRAME):
                    await self.send(DATA, conn, data)
            finally:
                upload.cancel()
        except (OSError, ValueError, TimeoutError):
            pass
        finally:
            if writer:
                writer.close()
            self.incoming.pop(conn, None)
            await self.send(CLOSE, conn)

    @staticmethod
    async def _upload(q: asyncio.Queue[bytes], writer: asyncio.StreamWriter) -> None:
        try:
            while data := await q.get():
                writer.write(data)
                await writer.drain()
            writer.close()
        except OSError:
            writer.close()
