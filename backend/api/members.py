import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from backend.api.deps import ClientIp, CurrentUser, Db
from backend.config import get_settings
from backend.models import ApiKey, Invite, Membership, Role, User, Workspace
from backend.schemas import InviteCreated, InviteIn, InviteOut, InvitePreview, InviteToken, MemberOut, RoleIn
from backend.services import audit, tokens
from backend.services.access import require

router = APIRouter(tags=["team"])
INVITE_TTL = timedelta(days=7)


def _may_manage(actor: Role, *others: Role) -> None:
    """Owners manage everyone. Others manage only roles below their own."""
    if actor is not Role.OWNER and any(o.rank >= actor.rank for o in others):
        raise HTTPException(403, "only an owner can manage admins and owners")


def _member(db: Session, workspace_id: uuid.UUID, user_id: uuid.UUID) -> tuple[Membership, User]:
    row = db.execute(
        select(Membership, User)
        .join(User, User.id == Membership.user_id)
        .where(Membership.workspace_id == workspace_id, Membership.user_id == user_id)
    ).one_or_none()
    if row is None:
        raise HTTPException(404, "member not found")
    return row[0], row[1]


def _keep_an_owner(db: Session, workspace_id: uuid.UUID, leaving: Role) -> None:
    if leaving is Role.OWNER:
        owners = db.scalar(
            select(func.count()).where(Membership.workspace_id == workspace_id, Membership.role == Role.OWNER)
        )
        if owners == 1:
            raise HTTPException(409, "a workspace needs at least one owner; make someone else an owner first")


def _cancel_invites_from(db: Session, workspace_id: uuid.UUID, user_id: uuid.UUID) -> None:
    db.execute(delete(Invite).where(Invite.workspace_id == workspace_id, Invite.invited_by == user_id))


@router.get("/workspaces/{workspace_id}/members")
def list_members(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[MemberOut]:
    require(db, user.id, workspace_id)
    rows = db.execute(
        select(Membership, User.email)
        .join(User, User.id == Membership.user_id)
        .where(Membership.workspace_id == workspace_id)
        .order_by(Membership.created_at)
    )
    return [MemberOut(user_id=m.user_id, email=email, role=Role(m.role), created_at=m.created_at) for m, email in rows]


@router.patch("/workspaces/{workspace_id}/members/{user_id}")
def change_role(
    workspace_id: uuid.UUID, user_id: uuid.UUID, body: RoleIn, user: CurrentUser, db: Db, ip: ClientIp
) -> MemberOut:
    _, actor = require(db, user.id, workspace_id, Role.ADMIN, lock=True)
    member, person = _member(db, workspace_id, user_id)
    old = Role(member.role)
    _may_manage(actor, old, body.role)
    if body.role is not old:
        _keep_an_owner(db, workspace_id, old)
        member.role = body.role
        if body.role.rank < old.rank:
            _cancel_invites_from(db, workspace_id, user_id)
        audit.record(db, workspace_id, user, ip, "member.role", person.email, old=old, new=body.role)
        db.commit()
    return MemberOut(user_id=user_id, email=person.email, role=body.role, created_at=member.created_at)


@router.delete("/workspaces/{workspace_id}/members/{user_id}", status_code=204)
def remove_member(workspace_id: uuid.UUID, user_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    """Removes a member, or lets one leave. Their API keys stop working, which
    ends their tunnels at the gateway's next sync."""
    leaving = user_id == user.id
    _, actor = require(db, user.id, workspace_id, Role.VIEWER if leaving else Role.ADMIN, lock=True)
    member, person = _member(db, workspace_id, user_id)
    if not leaving:
        _may_manage(actor, Role(member.role))
    _keep_an_owner(db, workspace_id, Role(member.role))
    db.delete(member)
    _cancel_invites_from(db, workspace_id, user_id)
    # Revoked for good, so that they do not come back with a later invitation.
    db.execute(
        update(ApiKey)
        .where(ApiKey.workspace_id == workspace_id, ApiKey.user_id == user_id, ApiKey.revoked_at.is_(None))
        .values(revoked_at=func.now())
    )
    audit.record(db, workspace_id, user, ip, "member.leave" if leaving else "member.remove", person.email)
    db.commit()


@router.get("/workspaces/{workspace_id}/invites")
def list_invites(workspace_id: uuid.UUID, user: CurrentUser, db: Db) -> list[InviteOut]:
    require(db, user.id, workspace_id, Role.ADMIN)
    rows = db.scalars(
        select(Invite)
        .where(Invite.workspace_id == workspace_id, Invite.expires_at > func.now())
        .order_by(Invite.created_at)
    )
    return [InviteOut.model_validate(i) for i in rows]


@router.post("/workspaces/{workspace_id}/invites", status_code=201)
def invite(workspace_id: uuid.UUID, body: InviteIn, user: CurrentUser, db: Db, ip: ClientIp) -> InviteCreated:
    """Returns the invitation link once. We do not send e-mail."""
    _, actor = require(db, user.id, workspace_id, Role.ADMIN, lock=True)
    _may_manage(actor, body.role)
    if db.scalar(
        select(User.id)
        .join(Membership, Membership.user_id == User.id)
        .where(Membership.workspace_id == workspace_id, func.lower(User.email) == body.email)
    ):
        raise HTTPException(409, "this person is already a member")
    # A new invitation replaces an older one to the same address.
    db.execute(delete(Invite).where(Invite.workspace_id == workspace_id, Invite.email == body.email))
    members = db.scalar(select(func.count()).where(Membership.workspace_id == workspace_id)) or 0
    invites = db.scalar(select(func.count()).where(Invite.workspace_id == workspace_id)) or 0
    if members + invites >= get_settings().max_members_per_workspace:
        raise HTTPException(403, "this workspace has reached its member limit")
    token = secrets.token_urlsafe(32)
    row = Invite(
        workspace_id=workspace_id, email=body.email, role=body.role, token_hash=tokens.hash_secret(token),
        invited_by=user.id, expires_at=datetime.now(UTC) + INVITE_TTL,
    )  # fmt: skip
    db.add(row)
    audit.record(db, workspace_id, user, ip, "invite.create", body.email, role=body.role)
    db.commit()
    # In the fragment, the token never reaches a server log or a Referer.
    url = f"{get_settings().dashboard_url}/invite#{token}"
    return InviteCreated(**InviteOut.model_validate(row).model_dump(), url=url)


@router.delete("/workspaces/{workspace_id}/invites/{invite_id}", status_code=204)
def cancel_invite(workspace_id: uuid.UUID, invite_id: uuid.UUID, user: CurrentUser, db: Db, ip: ClientIp) -> None:
    _, actor = require(db, user.id, workspace_id, Role.ADMIN, lock=True)
    row = db.scalar(select(Invite).where(Invite.id == invite_id, Invite.workspace_id == workspace_id))
    if row is None:
        raise HTTPException(404, "invitation not found")
    _may_manage(actor, Role(row.role))
    db.delete(row)
    audit.record(db, workspace_id, user, ip, "invite.cancel", row.email)
    db.commit()


def _open_invite(db: Session, token: str, user: User, *, lock: bool = False) -> tuple[Invite, Workspace]:
    q = (
        select(Invite, Workspace)
        .join(Workspace, Workspace.id == Invite.workspace_id)
        .where(Invite.token_hash == tokens.hash_secret(token), Invite.expires_at > func.now())
    )
    row = db.execute(q.with_for_update() if lock else q).one_or_none()
    if row is None:
        raise HTTPException(404, "this invitation has expired or was cancelled")
    # The link alone is not enough: a forwarded link must not let others in.
    if row[0].email != user.email.lower():
        raise HTTPException(403, "this invitation is for a different e-mail address")
    return row[0], row[1]


@router.post("/invites/preview")
def preview_invite(body: InviteToken, user: CurrentUser, db: Db) -> InvitePreview:
    row, w = _open_invite(db, body.token, user)
    return InvitePreview(workspace_name=w.name, workspace_slug=w.slug, email=row.email, role=Role(row.role))


@router.post("/invites/accept")
def accept_invite(body: InviteToken, user: CurrentUser, db: Db, ip: ClientIp) -> InvitePreview:
    row, w = _open_invite(db, body.token, user, lock=True)
    if db.get(Membership, (w.id, user.id)):
        raise HTTPException(409, "you are already a member of this workspace")
    db.add(Membership(workspace_id=w.id, user_id=user.id, role=row.role))
    db.delete(row)
    audit.record(db, w.id, user, ip, "invite.accept", row.email, role=row.role)
    db.commit()
    return InvitePreview(workspace_name=w.name, workspace_slug=w.slug, email=row.email, role=Role(row.role))
