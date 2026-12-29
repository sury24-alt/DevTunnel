"""Tests run against real PostgreSQL and Redis; see backend/README.md."""

import contextlib
import os
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any

import pytest

WORKER = os.environ.get("PYTEST_XDIST_WORKER", "gw0")
os.environ.update(
    DEVTUNNEL_ENV="development",
    DEVTUNNEL_AUTH_MODE="local",
    DEVTUNNEL_SIGNING_SECRET="test-signing-secret-that-is-long-enough",
    DEVTUNNEL_GATEWAY_TOKEN="test-gateway-token-that-is-long-enough",
    DEVTUNNEL_PUBLIC_URL="https://devtunnel.test",
    DEVTUNNEL_DASHBOARD_URL="https://dash.test",
    DEVTUNNEL_AUTH_RATE_PER_MINUTE="100000",
    DEVTUNNEL_API_RATE_PER_MINUTE="100000",
    DEVTUNNEL_S3_BUCKET="devtunnel-test",
    # Not the development database: the tests delete everything. Parallel
    # workers get one each.
    DEVTUNNEL_DATABASE_URL=os.environ.get(
        "DEVTUNNEL_TEST_DATABASE_URL", "postgresql+psycopg://devtunnel:devtunnel@127.0.0.1:5432/devtunnel"
    )
    + f"_{WORKER}_test",
    DEVTUNNEL_REDIS_URL=os.environ.get("DEVTUNNEL_TEST_REDIS_URL", "redis://127.0.0.1:6379")
    + f"/{8 + int(WORKER[2:]) % 8}",
)

import httpx
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, make_url, text

from backend import cache, storage
from backend.db import engine
from backend.main import app
from backend.models import Base


@pytest.fixture(scope="session", autouse=True)
def database() -> None:
    url = make_url(os.environ["DEVTUNNEL_DATABASE_URL"])
    assert url.database
    assert url.database.endswith("_test"), "refusing to wipe a database whose name does not end in _test"
    admin = create_engine(url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as c:
        c.execute(text(f'drop database if exists "{url.database}" with (force)'))
        c.execute(text(f'create database "{url.database}"'))
    config = Config(os.path.join(os.path.dirname(__file__), "..", "alembic.ini"))
    command.upgrade(config, "head")
    command.check(config)  # the migrations and the models agree
    s3 = storage._client()
    with contextlib.suppress(s3.exceptions.BucketAlreadyExists, s3.exceptions.BucketAlreadyOwnedByYou):
        s3.create_bucket(Bucket="devtunnel-test")


@pytest.fixture(autouse=True)
def clean(database: None) -> None:
    tables = ", ".join(t.name for t in Base.metadata.sorted_tables)
    with engine().begin() as c:
        c.execute(text(f"truncate {tables} restart identity cascade"))
    cache.client().flushdb()


@dataclass
class Person:
    http: TestClient
    id: str
    email: str
    headers: dict[str, str]

    def call(self, method: str, path: str, status: int | None = None, **kw: Any) -> Any:
        r = self.http.request(method, "/api/v1" + path, headers=self.headers, **kw)
        assert status is None or r.status_code == status, r.text
        return (r.json() if r.content else None) if status else r

    def get(self, path: str, status: int | None = 200, **params: Any) -> Any:
        return self.call("GET", path, status, params=params or None)

    def post(self, path: str, json: Any, status: int | None = 201) -> Any:
        return self.call("POST", path, status, json=json)

    def patch(self, path: str, json: Any, status: int | None = 200) -> Any:
        return self.call("PATCH", path, status, json=json)

    def delete(self, path: str, status: int | None = 204) -> Any:
        return self.call("DELETE", path, status)


class World:
    def __init__(self, http: TestClient) -> None:
        self.http = http

    def person(self, name: str) -> Person:
        email = f"{name}@example.com"
        r = self.http.post("/api/v1/auth/signup", json={"email": email, "password": "correct horse"})
        assert r.status_code == 200, r.text
        headers = {"Authorization": "Bearer " + r.json()["session"]["access_token"]}
        me = self.http.get("/api/v1/me", headers=headers).json()
        return Person(self.http, me["id"], email, headers)

    def workspace(self, owner: Person, slug: str = "acme") -> dict[str, Any]:
        return owner.post("/workspaces", {"name": slug.title(), "slug": slug})

    def join(self, owner: Person, ws: dict[str, Any], name: str, role: str) -> Person:
        p = self.person(name)
        inv = owner.post(f"/workspaces/{ws['id']}/invites", {"email": p.email, "role": role})
        p.post("/invites/accept", {"token": inv["url"].split("#")[1]}, 200)
        return p

    def key(self, p: Person, ws: dict[str, Any]) -> str:
        return p.post("/api-keys", {"workspace_id": ws["id"], "name": "laptop"})["secret"]

    def agent(self, key: str, method: str, path: str, json: Any = None) -> httpx.Response:
        return self.http.request(method, "/agent/v1" + path, json=json, headers={"Authorization": f"Bearer {key}"})

    def sync(self, tunnels: Any = (), traffic: Any = (), routes_version: str = "") -> dict[str, Any]:
        body = {
            "gateway_id": "gw1",
            "tunnels": list(tunnels),
            "traffic": list(traffic),
            "routes_version": routes_version,
        }
        token = os.environ["DEVTUNNEL_GATEWAY_TOKEN"]
        r = self.http.post("/internal/v1/sync", json=body, headers={"Authorization": f"Bearer {token}"})
        assert r.status_code == 200, r.text
        return r.json()

    def live(self, tunnel_id: str, ws: dict[str, Any], key: str, **over: Any) -> dict[str, Any]:
        """What the gateway reports for a connected tunnel."""
        return {
            "connection_id": uuid.uuid4().hex,
            "tunnel_id": tunnel_id,
            "workspace_id": ws["id"],
            "key_id": key.split("_")[1],
            "public": False,
            "local_port": 3000,
            "agent_version": "test",
            "connected_at": "2026-01-01T00:00:00Z",
            **over,
        }


@pytest.fixture
def world() -> Iterator[World]:
    with TestClient(app) as http:
        yield World(http)
