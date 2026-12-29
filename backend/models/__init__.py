"""Database tables. PostgreSQL holds everything that must survive a restart."""

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    ARRAY,
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    Integer,
    String,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Role(enum.StrEnum):
    VIEWER = "viewer"
    DEVELOPER = "developer"
    ADMIN = "admin"
    OWNER = "owner"

    @property
    def rank(self) -> int:
        return list(Role).index(self)


ROLE_CHECK = "role in ('viewer', 'developer', 'admin', 'owner')"


class Base(DeclarativeBase):
    type_annotation_map = {datetime: DateTime(timezone=True), dict[str, Any]: JSONB}


def _created() -> Mapped[datetime]:
    return mapped_column(server_default=func.now())


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # Only local accounts log in by e-mail here; Supabase guarantees its own.
        Index(
            "uq_users_local_email",
            text("lower(email)"),
            unique=True,
            postgresql_where=text("password_hash is not null"),
        ),
    )
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320))
    password_hash: Mapped[str | None]
    created_at: Mapped[datetime] = _created()


class Workspace(Base):
    __tablename__ = "workspaces"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(80))
    slug: Mapped[str] = mapped_column(String(50), unique=True)
    # Lets anyone open the shared address without an access link.
    public: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    allow_public_tunnels: Mapped[bool] = mapped_column(default=True, server_default=text("true"))
    created_at: Mapped[datetime] = _created()


class Membership(Base):
    __tablename__ = "memberships"
    __table_args__ = (CheckConstraint(ROLE_CHECK, name="role"), Index("ix_memberships_user", "user_id"))
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    role: Mapped[str] = mapped_column(String(16))
    created_at: Mapped[datetime] = _created()


class Invite(Base):
    __tablename__ = "invites"
    __table_args__ = (CheckConstraint(ROLE_CHECK, name="role"), Index("ix_invites_workspace", "workspace_id"))
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))
    email: Mapped[str] = mapped_column(String(320))
    role: Mapped[str] = mapped_column(String(16))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    invited_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime]


class Hostname(Base):
    """Every subdomain in use. Tunnels and workspaces share one namespace, and
    this table's primary key is what stops them from colliding."""

    __tablename__ = "hostnames"
    __table_args__ = (Index("ix_hostnames_workspace", "workspace_id"),)
    name: Mapped[str] = mapped_column(String(50), primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))


class Tunnel(Base):
    __tablename__ = "tunnels"
    __table_args__ = (Index("ix_tunnels_workspace", "workspace_id"),)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))
    # Deleting the hostname deletes the tunnel.
    name: Mapped[str] = mapped_column(ForeignKey("hostnames.name", ondelete="CASCADE"), unique=True)
    # True for generated names, which are forgotten a day after their last use.
    ephemeral: Mapped[bool] = mapped_column(default=False)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    public: Mapped[bool] = mapped_column(default=False)
    local_port: Mapped[int | None]
    last_seen_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = _created()


class ServiceRoute(Base):
    __tablename__ = "service_routes"
    __table_args__ = (UniqueConstraint("workspace_id", "path_prefix"), Index("ix_service_routes_tunnel", "tunnel_id"))
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))
    path_prefix: Mapped[str] = mapped_column(String(200))
    tunnel_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("tunnels.id", ondelete="CASCADE"))
    strip_prefix: Mapped[bool] = mapped_column(default=False)
    created_at: Mapped[datetime] = _created()


class ApiKey(Base):
    """Acts for one user in one workspace, with that user's current role."""

    __tablename__ = "api_keys"
    __table_args__ = (Index("ix_api_keys_workspace_user", "workspace_id", "user_id"),)
    id: Mapped[str] = mapped_column(String(12), primary_key=True)
    secret_hash: Mapped[str] = mapped_column(String(64))
    name: Mapped[str] = mapped_column(String(80))
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = _created()
    last_used_at: Mapped[datetime | None]
    revoked_at: Mapped[datetime | None]


class TunnelMetric(Base):
    """One tunnel's traffic in one minute. Outlives the tunnel on purpose."""

    __tablename__ = "tunnel_metrics"
    __table_args__ = (Index("ix_tunnel_metrics_workspace_minute", "workspace_id", "minute"),)
    tunnel_id: Mapped[uuid.UUID] = mapped_column(primary_key=True)
    minute: Mapped[datetime] = mapped_column(primary_key=True)
    workspace_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"))
    requests: Mapped[int] = mapped_column(Integer)
    errors: Mapped[int] = mapped_column(Integer)
    # Counts per bucket of services.metrics.BOUNDS_MS, plus one for the rest.
    latency: Mapped[list[int]] = mapped_column(ARRAY(Integer))


class AuditLog(Base):
    """Has no foreign keys, so entries outlive what they describe."""

    __tablename__ = "audit_logs"
    __table_args__ = (Index("ix_audit_logs_workspace", "workspace_id", "id"),)
    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    workspace_id: Mapped[uuid.UUID]
    actor_id: Mapped[uuid.UUID | None]
    actor_email: Mapped[str | None] = mapped_column(String(320))
    action: Mapped[str] = mapped_column(String(64))
    target: Mapped[str] = mapped_column(String(400))
    detail: Mapped[dict[str, Any]] = mapped_column(server_default=text("'{}'::jsonb"))
    ip: Mapped[str | None] = mapped_column(String(64))
    created_at: Mapped[datetime] = _created()
