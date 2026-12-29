"""Sends one request again, to the gateway's own address and nowhere else.

The answer is not stored here. The gateway recognises the request by a signed
mark, removes secrets from request and answer as it does for every captured
request, and reports both to the backend. So the two answers that people
compare went through the same redaction."""

import json
import logging
import time
import uuid
from dataclasses import dataclass
from datetime import timedelta
from urllib.parse import urlsplit

import httpx
from cryptography.fernet import InvalidToken
from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from backend.db import engine
from backend.models import Replay
from backend.services import hosts, seal, tokens

log = logging.getLogger(__name__)

STALE = timedelta(minutes=5)
DEADLINE = 120  # seconds; longer than the gateway waits for an application
MAX_ANSWER = 10 * 1024 * 1024
REPORT_WAIT = 10  # the gateway reports every 2 seconds


@dataclass
class Request:
    method: str
    path: str
    headers: list[tuple[str, str]]
    body: str | None


def run(replay_id: uuid.UUID) -> None:
    with Session(engine(), expire_on_commit=False) as db:
        r = db.scalar(select(Replay).where(Replay.id == replay_id, Replay.status == "queued").with_for_update())
        if r is None or r.pending is None:
            return  # delivered twice, or deleted
        sealed, r.pending, r.status = r.pending, None, "running"
        db.commit()
        problem = "The worker failed. See its log."
        try:
            request = Request(**json.loads(seal.unseal(sealed)))
            url, access, _ = hosts.visit(db, r.workspace_id, r.host, ttl=DEADLINE + 60)
            mark = tokens.replay_mark(r.workspace_id, r.host, r.id, ttl=DEADLINE + 60)
            db.commit()  # do not hold a transaction open meanwhile
            problem = send(url, access, mark, request)
            _wait(db, r.id)
        except (httpx.ConnectError, httpx.ConnectTimeout):
            problem = "The gateway did not answer."
        except HTTPException as e:
            problem = str(e.detail)
        except InvalidToken:
            problem = "The signing secret changed meanwhile. Start the replay again."
        except Exception:
            log.exception("replay %s", replay_id)
        # Only if the gateway has reported nothing.
        db.execute(
            update(Replay).where(Replay.id == r.id, Replay.status == "running").values(status="error", message=problem)
        )
        db.commit()


def _wait(db: Session, replay_id: uuid.UUID) -> None:
    end = time.monotonic() + REPORT_WAIT
    while time.monotonic() < end:
        status = db.scalar(select(Replay.status).where(Replay.id == replay_id))
        db.commit()
        if status != "running":
            return
        time.sleep(0.25)


def send(url: str, access: str, mark: str, request: Request) -> str:
    """Returns what to tell people if the gateway does not report the answer."""
    u = urlsplit(url)
    host = u.hostname or ""
    # As in workers/test_runner: these names mean this computer, but not every resolver knows them.
    local = host.endswith(".localhost")
    port = f":{u.port}" if u.port else ""
    headers = [(k.encode(), v.encode()) for k, v in request.headers]
    headers += [
        (b"Host", u.netloc.encode()),
        (b"X-Devtunnel-Access", access.encode()),
        (b"X-Devtunnel-Replay", mark.encode()),
    ]
    end = time.monotonic() + DEADLINE
    # Redirects are answers to compare, not to follow. No proxy: trust_env is off.
    with httpx.Client(
        trust_env=False,
        verify=not local,
        follow_redirects=False,
        timeout=httpx.Timeout(DEADLINE, connect=5),
    ) as client:
        for k in ("accept", "user-agent"):  # not ours to add
            client.headers.pop(k, None)
        try:
            with client.stream(
                request.method, f"{u.scheme}://{'127.0.0.1' if local else host}{port}/", headers=headers,
                content=None if request.body is None else request.body.encode(),
                extensions={"target": request.path.encode(), "sni_hostname": host},
            ) as r:  # fmt: skip
                size = 0
                for chunk in r.iter_raw():
                    size += len(chunk)
                    if size > MAX_ANSWER or time.monotonic() > end:
                        break  # the gateway has kept what it needs
                if "x-devtunnel-error" in r.headers:
                    return f"The gateway answered {r.status_code}. Is {host.split('.')[0]} connected?"
        except (httpx.ConnectError, httpx.ConnectTimeout):
            raise
        except httpx.HTTPError:
            pass  # a broken connection is a result too, and the gateway reports it
    return "The gateway did not report the answer. Try again."
