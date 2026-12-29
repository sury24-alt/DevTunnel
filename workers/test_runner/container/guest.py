# ruff: noqa: S108
"""Runs inside the test container; see workers/test_runner/__init__.py.

Offers the browser a SOCKS proxy whose connections leave through this
process's standard output, because the container has no network."""

import asyncio
import itertools
import json
import os
import shutil
import struct
import sys
from pathlib import Path

HEAD = struct.Struct(">BII")
JOB, OPEN, OPENED, DATA, CLOSE, RESULT, FILE = range(7)
CHUNK = 32 * 1024
MAX_FILE = 40 * 1024 * 1024
WORK, OUT = Path("/tmp/work"), Path("/tmp/out")

numbers = itertools.count(1)
connections: dict[int, asyncio.Queue[tuple[int, bytes]]] = {}
output = os.fdopen(os.dup(1), "wb", buffering=0)
os.dup2(2, 1)  # anything printed goes to the log instead


def send(kind: int, conn: int, data: bytes = b"") -> None:
    # Blocks while the worker is busy, which is fine: nothing else can be sent.
    view = memoryview(HEAD.pack(kind, conn, len(data)) + data)
    while view:
        view = view[output.write(view) :]


async def receive(stream: asyncio.StreamReader) -> None:
    while True:
        kind, conn, size = HEAD.unpack(await stream.readexactly(HEAD.size))
        data = await stream.readexactly(size)
        if conn in connections:
            connections[conn].put_nowait((kind, data))


async def socks(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
    conn = next(numbers)
    inbox = connections[conn] = asyncio.Queue()
    upload = None
    try:
        _, methods = await reader.readexactly(2)
        await reader.readexactly(methods)
        writer.write(b"\x05\x00")
        _, command, _, kind = await reader.readexactly(4)
        if kind == 3:
            host = (await reader.readexactly((await reader.readexactly(1))[0])).decode()
        elif kind == 1:
            host = ".".join(str(b) for b in await reader.readexactly(4))
        else:
            raw = (await reader.readexactly(16)).hex()
            host = ":".join(raw[i : i + 4] for i in range(0, 32, 4))
        port = int.from_bytes(await reader.readexactly(2), "big")
        answer = CLOSE
        if command == 1:
            send(OPEN, conn, f"{host}:{port}".encode())
            answer, _ = await inbox.get()
        writer.write(bytes([5, 0 if answer == OPENED else 2, 0, 1, 0, 0, 0, 0, 0, 0]))
        if answer != OPENED:
            return

        async def forward() -> None:
            while data := await reader.read(CHUNK):
                send(DATA, conn, data)
            send(CLOSE, conn)

        upload = asyncio.create_task(forward())
        while True:
            answer, data = await inbox.get()
            if answer == CLOSE:
                return
            writer.write(data)
            await writer.drain()
    except (asyncio.IncompleteReadError, ConnectionError):
        send(CLOSE, conn)
    finally:
        if upload:
            upload.cancel()
        del connections[conn]
        writer.close()


async def main() -> None:
    stream = asyncio.StreamReader(limit=1 << 20)
    await asyncio.get_running_loop().connect_read_pipe(lambda: asyncio.StreamReaderProtocol(stream), sys.stdin.buffer)
    _, _, size = HEAD.unpack(await stream.readexactly(HEAD.size))
    job = json.loads(await stream.readexactly(size))
    WORK.mkdir()
    (WORK / "test_recording.py").write_text(job.pop("code"), encoding="utf-8")
    shutil.copy("/runner/conftest.py", WORK)
    receiving = asyncio.create_task(receive(stream))
    proxy = await asyncio.start_server(socks, "127.0.0.1", 0)
    job["proxy"] = f"socks5://127.0.0.1:{proxy.sockets[0].getsockname()[1]}"
    pytest = await asyncio.create_subprocess_exec(
        sys.executable, "-m", "pytest", "-p", "no:cacheprovider", "--tracing=on", "--screenshot=on", f"--output={OUT}",
        "test_recording.py", cwd=WORK, env={**os.environ, "DEVTUNNEL_JOB": json.dumps(job)},
        stdin=asyncio.subprocess.DEVNULL,
    )  # fmt: skip
    await pytest.wait()
    receiving.cancel()
    for i, pattern in enumerate(("*.png", "trace.zip")):
        for f in sorted(OUT.rglob(pattern))[-1:]:
            if f.stat().st_size <= MAX_FILE:
                send(FILE, i, f.read_bytes())
    try:
        result = Path("/tmp/result.json").read_bytes()
    except FileNotFoundError:
        result = b'{"outcome": "error", "message": "The browser did not start."}'
    send(RESULT, 0, result)
    os._exit(0)


asyncio.run(main())
