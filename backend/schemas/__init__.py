"""Request and response bodies."""

import re
import uuid
from datetime import datetime
from typing import Annotated, Any

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

from backend.models import Role
from backend.services import names


def _email(v: str) -> str:
    if not re.fullmatch(r"[^@\s]+@[^@\s]+", v):
        raise ValueError("enter a valid e-mail address")
    return v.lower()


def _path_prefix(v: str) -> str:
    v = "/" + v.strip("/")
    if v != "/" and not re.fullmatch(r"(/[A-Za-z0-9._~-]+)+", v):
        raise ValueError("a path may use letters, digits, '-', '_', '.', '~' and '/'")
    if any(s in (".", "..") for s in v.split("/")):
        raise ValueError("a path may not contain '.' or '..' segments")
    return v


Email = Annotated[str, StringConstraints(strip_whitespace=True, max_length=320), AfterValidator(_email)]
Password = Annotated[str, StringConstraints(min_length=8, max_length=200)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Name = Annotated[str, AfterValidator(names.check)]
PathPrefix = Annotated[str, StringConstraints(max_length=200), AfterValidator(_path_prefix)]
LinkTTL = Annotated[int, Field(ge=1, le=7 * 24 * 3600)]


class In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Credentials(In):
    email: Email
    password: Password


class RefreshIn(In):
    refresh_token: Annotated[str, StringConstraints(max_length=4096)]


class SessionOut(Out):
    access_token: str
    refresh_token: str
    expires_in: int


class SignupOut(Out):
    session: SessionOut | None  # None: the address must be confirmed first


class UserOut(Out):
    id: uuid.UUID
    email: str


class WorkspaceIn(In):
    name: Label
    slug: Name


class WorkspacePatch(In):
    name: Label | None = None
    public: bool | None = None
    allow_public_tunnels: bool | None = None
    inspect_requests: bool | None = None


class WorkspaceOut(Out):
    id: uuid.UUID
    name: str
    slug: str
    public: bool
    allow_public_tunnels: bool
    inspect_requests: bool
    created_at: datetime
    role: Role
    url: str


class MemberOut(Out):
    user_id: uuid.UUID
    email: str
    role: Role
    created_at: datetime


class RoleIn(In):
    role: Role


class InviteIn(In):
    email: Email
    role: Role


class InviteOut(Out):
    id: uuid.UUID
    email: str
    role: Role
    created_at: datetime
    expires_at: datetime


class InviteCreated(InviteOut):
    url: str


class InviteToken(In):
    token: Annotated[str, StringConstraints(max_length=100)]


class InvitePreview(Out):
    workspace_name: str
    workspace_slug: str
    email: str
    role: Role


class TunnelIn(In):
    workspace_id: uuid.UUID
    name: Name


class TunnelOut(Out):
    id: uuid.UUID
    name: str
    url: str
    ephemeral: bool
    public: bool
    local_port: int | None
    created_by: str | None
    created_at: datetime
    last_seen_at: datetime | None
    connected: bool
    connected_at: datetime | None = None
    connected_by: str | None = None
    agent_version: str | None = None


class LinkIn(In):
    ttl_seconds: LinkTTL = 3600


class LinkOut(Out):
    url: str
    expires_at: datetime


class RouteIn(In):
    workspace_id: uuid.UUID
    path_prefix: PathPrefix
    tunnel_id: uuid.UUID
    strip_prefix: bool = False


class RoutePatch(In):
    tunnel_id: uuid.UUID | None = None
    strip_prefix: bool | None = None


class RouteOut(Out):
    id: uuid.UUID
    path_prefix: str
    strip_prefix: bool
    tunnel_id: uuid.UUID
    tunnel_name: str
    connected: bool


class ApiKeyIn(In):
    workspace_id: uuid.UUID
    name: Label


class ApiKeyOut(Out):
    id: str
    name: str
    user_id: uuid.UUID
    user_email: str
    created_at: datetime
    last_used_at: datetime | None


class ApiKeyCreated(ApiKeyOut):
    secret: str


class MetricPoint(Out):
    at: datetime
    requests: int
    errors: int


class MetricsOut(Out):
    hours: int
    step_seconds: int
    active_tunnels: int
    requests: int
    errors: int
    p95_ms: float | None
    series: list[MetricPoint]


class AuditOut(Out):
    id: int
    actor_email: str | None
    action: str
    target: str
    detail: dict[str, Any]
    ip: str | None
    created_at: datetime


# --- Agent API. The CLI sees these through the gateway.


class TunnelTokenIn(BaseModel):
    name: str = ""
    public: bool = False


class AgentLinkIn(BaseModel):
    name: str
    ttl_seconds: LinkTTL


# --- Gateway sync.


class LiveTunnel(BaseModel):
    connection_id: str
    tunnel_id: uuid.UUID
    workspace_id: uuid.UUID
    key_id: str
    public: bool
    local_port: int = Field(ge=0, le=65535)
    agent_version: str
    connected_at: AwareDatetime


class TrafficDelta(BaseModel):
    tunnel_id: uuid.UUID
    workspace_id: uuid.UUID
    requests: int = Field(ge=0)
    errors: int = Field(ge=0)
    latency: list[int]


class SyncIn(BaseModel):
    gateway_id: str = Field(min_length=1, max_length=64)
    tunnels: list[LiveTunnel]
    traffic: list[TrafficDelta]
    routes_version: str = ""
    fault_hits: dict[uuid.UUID, Annotated[int, Field(ge=0, le=2**62)]] = {}


class GatewayRoute(BaseModel):
    path_prefix: str
    tunnel: str
    strip_prefix: bool


class GatewayWorkspace(BaseModel):
    id: uuid.UUID
    slug: str
    public: bool
    routes: list[GatewayRoute]


class GatewayFault(Out):
    id: uuid.UUID
    workspace_id: uuid.UUID
    host: str
    path_prefix: str
    percent: int
    kind: str
    settings: dict[str, Any]
    # A duration, because the gateway's clock may differ from ours.
    ttl_seconds: float


class SyncOut(BaseModel):
    close: list[str]
    routes_version: str
    # None when the gateway already has this version.
    workspaces: list[GatewayWorkspace] | None
    # Workspaces whose requests the gateway should capture.
    inspect: list[uuid.UUID]
    faults: list[GatewayFault]
