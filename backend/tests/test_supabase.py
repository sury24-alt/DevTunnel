"""The Supabase provider against a stand-in for Supabase's HTTP API."""

import json
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, HTTPServer

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import HTTPException
from pydantic import ValidationError

from backend.config import Settings
from backend.services.identity import SupabaseProvider

SECRETS = {"signing_secret": "s" * 32, "gateway_token": "g" * 32}
KEY, OTHER = ec.generate_private_key(ec.SECP256R1()), ec.generate_private_key(ec.SECP256R1())


@pytest.fixture
def supabase():
    jwk = {**json.loads(jwt.algorithms.ECAlgorithm.to_jwk(KEY.public_key())), "kid": "k1", "alg": "ES256", "use": "sig"}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            assert self.path == "/auth/v1/.well-known/jwks.json"
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"keys": [jwk]}).encode())

        def log_message(self, *a):
            pass

    def api(r: httpx.Request) -> httpx.Response:
        assert r.headers["apikey"] == "pk"
        body = json.loads(r.content)
        if r.url.path.endswith("/signup"):
            return httpx.Response(200, json={"id": "x"})  # confirmation e-mail sent
        if body.get("password") == "right" or body.get("refresh_token") == "r1":
            return httpx.Response(200, json={"access_token": "a", "refresh_token": "r2", "expires_in": 3600})
        return httpx.Response(400, json={"error_code": "invalid_credentials", "msg": "Invalid login credentials"})

    srv = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    s = Settings(
        env="development",
        auth_mode="supabase",
        supabase_url=f"http://127.0.0.1:{srv.server_port}/",
        supabase_publishable_key="pk",
        **SECRETS,
    )
    yield SupabaseProvider(s, httpx.MockTransport(api))
    srv.shutdown()


def token(p: SupabaseProvider, key=KEY, alg="ES256", kid="k1", **over):
    claims = {"iss": p.base, "aud": "authenticated", "sub": str(uuid.uuid4()), "email": "Ann@Example.com"}
    claims |= {"exp": time.time() + 60} | over
    return jwt.encode({k: v for k, v in claims.items() if v is not None}, key, algorithm=alg, headers={"kid": kid})


def test_verify(supabase: SupabaseProvider):
    assert supabase.verify(token(supabase)).email == "ann@example.com"
    bad = [
        token(supabase, key=OTHER),
        token(supabase, kid="k2"),
        token(supabase, exp=time.time() - 60),
        token(supabase, exp=None),
        token(supabase, aud="anon"),
        token(supabase, iss="https://evil.example/auth/v1"),
        token(supabase, sub="not-a-uuid"),
        token(supabase, key="k" * 32, alg="HS256"),
        "garbage",
    ]
    for t in bad:
        with pytest.raises(HTTPException) as e:
            supabase.verify(t)
        assert e.value.status_code == 401
    for over in ({"is_anonymous": True}, {"email": None}):
        with pytest.raises(HTTPException) as e:
            supabase.verify(token(supabase, **over))
        assert e.value.status_code == 403


def test_sessions(supabase: SupabaseProvider):
    assert supabase.signup(None, "a@b.c", "right") is None
    assert supabase.login(None, "a@b.c", "right").refresh_token == "r2"
    with pytest.raises(HTTPException, match="Invalid login credentials"):
        supabase.login(None, "a@b.c", "wrong")
    assert supabase.refresh(None, "r1").access_token == "a"
    with pytest.raises(HTTPException) as e:
        supabase.refresh(None, "stale")
    assert e.value.status_code == 401


def test_local_accounts_are_refused_in_production():
    with pytest.raises(ValidationError, match="only allowed"):
        Settings(env="production", auth_mode="local", **SECRETS)
    with pytest.raises(ValidationError, match="SUPABASE_URL"):
        Settings(env="production", auth_mode="supabase", supabase_url="", **SECRETS)
