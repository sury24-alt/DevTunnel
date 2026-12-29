"""Settings, read from DEVTUNNEL_* environment variables or .env."""

from functools import lru_cache
from typing import Literal, Self
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_S3_SECRET = "devtunnel-local"  # noqa: S105


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="DEVTUNNEL_", env_file=".env", extra="ignore")

    env: Literal["development", "production"] = "production"
    database_url: str = "postgresql+psycopg://devtunnel:devtunnel@127.0.0.1:5432/devtunnel"
    redis_url: str = "redis://127.0.0.1:6379/0"

    # Both are shared with the gateway.
    signing_secret: SecretStr = Field(min_length=32)
    gateway_token: SecretStr = Field(min_length=32)

    # The gateway's --public-url, and the address people open the dashboard at.
    public_url: str = "https://devtunnel.localhost:8443"
    dashboard_url: str = "http://localhost:3001"

    # "local" keeps passwords in our own database and is for development only.
    auth_mode: Literal["supabase", "local"] = "supabase"
    supabase_url: str = ""
    supabase_publishable_key: str = ""

    # Any S3-compatible server. The defaults match docker-compose.yml.
    s3_endpoint: str = "http://127.0.0.1:8333"
    s3_bucket: str = "devtunnel"
    s3_access_key: str = "devtunnel"
    s3_secret_key: SecretStr = SecretStr(DEV_S3_SECRET)

    # Where the backend and the worker answer Prometheus, for example
    # 127.0.0.1:9101. Each needs its own; empty turns it off.
    metrics_listen: str = Field("", pattern=r"^$|^[^:]*:\d{1,5}$")

    # The image that tests run in. Empty: the worker builds it on first use.
    runner_image: str = ""

    api_rate_per_minute: int = 600
    auth_rate_per_minute: int = 20

    max_workspaces_per_user: int = 10
    max_tunnels_per_workspace: int = 50
    max_routes_per_workspace: int = 50
    max_members_per_workspace: int = 100
    max_keys_per_member: int = 20
    max_recordings_per_workspace: int = 100
    max_recording_bytes: int = 30 * 1024 * 1024
    max_tests_per_workspace: int = 200
    max_active_runs_per_workspace: int = 3
    max_active_faults_per_workspace: int = 20
    max_active_replays_per_workspace: int = 5
    max_replays_per_workspace: int = 200

    @model_validator(mode="after")
    def check(self) -> Self:
        if self.auth_mode == "local" and self.env != "development":
            raise ValueError("DEVTUNNEL_AUTH_MODE=local is only allowed with DEVTUNNEL_ENV=development")
        if self.auth_mode == "supabase":
            if not self.supabase_url or not self.supabase_publishable_key:
                raise ValueError(
                    "set DEVTUNNEL_SUPABASE_URL and DEVTUNNEL_SUPABASE_PUBLISHABLE_KEY, "
                    "or use DEVTUNNEL_AUTH_MODE=local for development"
                )
            if self.env == "production" and not self.supabase_url.startswith("https://"):
                raise ValueError("DEVTUNNEL_SUPABASE_URL must use https://")
        if self.env == "production" and self.s3_secret_key.get_secret_value() == DEV_S3_SECRET:
            raise ValueError("set DEVTUNNEL_S3_SECRET_KEY; the default is for development only")
        self.supabase_url = self.supabase_url.rstrip("/")
        self.public_url = self.public_url.rstrip("/")
        self.dashboard_url = self.dashboard_url.rstrip("/")
        return self

    def tunnel_url(self, name: str) -> str:
        u = urlsplit(self.public_url)
        return f"{u.scheme}://{name}.{u.netloc}"


@lru_cache
def get_settings() -> Settings:
    return Settings()
