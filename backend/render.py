"""Restricted dashboard API for a Render web service without a gateway or workers."""

import hmac
import os
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config
from sqlalchemy import Connection, event, text
from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from backend.config import get_settings
from backend.db import engine
from backend.main import app


class DashboardAPI:
    def __init__(self, token: str) -> None:
        if len(token.strip()) < 32 or not token.isascii():
            raise ValueError("Set a random DEVTUNNEL_API_TOKEN of at least 32 ASCII characters")
        self.key = token.strip().encode()

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["path"] == "/healthz":
            return await app(scope, receive, send)

        async def reject(status: int, message: str) -> None:
            response = JSONResponse({"error": message}, status_code=status, headers={"Cache-Control": "no-store"})
            await response(scope, receive, send)

        path = scope["path"]
        if not path.startswith("/api/v1/"):
            return await reject(404, "not found")
        supplied = Headers(scope=scope).get("x-devtunnel-dashboard-token", "")
        if not hmac.compare_digest(supplied.encode(), self.key):
            return await reject(403, "dashboard token required")

        # Permit only operations that work with Postgres, Redis and Supabase Auth.
        route = path.removeprefix("/api/v1/").rstrip("/")
        if (scope["method"], route) not in {
            ("POST", "auth/signup"),
            ("POST", "auth/login"),
            ("POST", "auth/refresh"),
            ("POST", "auth/logout"),
            ("GET", "me"),
            ("GET", "workspaces"),
            ("POST", "workspaces"),
            ("GET", "tunnels"),
            ("GET", "routes"),
            ("GET", "metrics"),
            ("GET", "audit-logs"),
        }:
            return await reject(503, "This feature needs the full DevTunnel server.")
        await app(scope, receive, send)


def private_schema(connection: Connection) -> None:
    # Never fall back to Supabase's public schema, even on a pooled connection.
    connection.exec_driver_sql("SET LOCAL search_path TO devtunnel")


def migrate() -> None:
    db = engine()
    if not event.contains(db, "begin", private_schema):
        event.listen(db, "begin", private_schema)
    with db.begin() as conn:
        if conn.scalar(text("select current_schema()")) != "devtunnel":
            raise RuntimeError("Create the private devtunnel schema and grant access to devtunnel_app first")
    command.upgrade(Config(str(Path(__file__).with_name("alembic.ini"))), "head")


def main() -> None:
    settings = get_settings()
    if settings.env != "production" or settings.auth_mode != "supabase":
        raise RuntimeError("Render requires production mode and Supabase Auth")
    api = DashboardAPI(os.environ.get("DEVTUNNEL_API_TOKEN", ""))
    migrate()
    uvicorn.run(
        api,
        host="0.0.0.0",  # noqa: S104
        port=int(os.environ.get("PORT", "10000")),
        proxy_headers=False,
        access_log=False,
        ws="none",
    )


if __name__ == "__main__":
    main()
