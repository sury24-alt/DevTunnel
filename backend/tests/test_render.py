import secrets

import pytest
from fastapi.testclient import TestClient

from backend.render import DashboardAPI


def test_render_requires_dashboard_token():
    with pytest.raises(ValueError, match="DEVTUNNEL_API_TOKEN"):
        DashboardAPI("")
    token = secrets.token_hex(32)
    with TestClient(DashboardAPI(token)) as client:
        assert client.get("/healthz").json() == {"status": "ok"}
        assert client.get("/api/v1/me").status_code == 403
        client.headers["X-DevTunnel-Dashboard-Token"] = "wrong"
        assert client.post("/api/v1/auth/login").status_code == 403
        client.headers["X-DevTunnel-Dashboard-Token"] = token
        for path in ("/agent/v1/register", "/internal/sync", "/recorder/example"):
            assert client.post(path).status_code == 404
        assert client.get("/api/v1/me").status_code == 401
        assert client.post("/api/v1/tunnels").status_code == 503
        user = {"email": "render@example.com", "password": "local test password"}
        assert client.post("/api/v1/auth/signup", json=user).status_code == 200
        session = client.post("/api/v1/auth/login", json=user).json()
        client.headers["Authorization"] = "Bearer " + session["access_token"]
        assert client.get("/api/v1/me").json()["email"] == user["email"]
        assert client.post("/api/v1/workspaces", json={"name": "Render", "slug": "renderdemo"}).status_code == 201
        assert client.get("/api/v1/workspaces").json()[0]["slug"] == "renderdemo"
