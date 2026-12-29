from fastapi import APIRouter, Depends

from backend.api.deps import Bearer, CurrentUser, Db, auth_rate_limit
from backend.schemas import Credentials, RefreshIn, SessionOut, SignupOut, UserOut
from backend.services.identity import provider

router = APIRouter(tags=["auth"])
limited = [Depends(auth_rate_limit)]


@router.post("/auth/signup", dependencies=limited)
def signup(body: Credentials, db: Db) -> SignupOut:
    return SignupOut(session=provider().signup(db, body.email, body.password))


@router.post("/auth/login", dependencies=limited)
def login(body: Credentials, db: Db) -> SessionOut:
    return provider().login(db, body.email, body.password)


@router.post("/auth/refresh", dependencies=limited)
def refresh(body: RefreshIn, db: Db) -> SessionOut:
    return provider().refresh(db, body.refresh_token)


@router.post("/auth/logout", status_code=204)
def logout(token: Bearer, _: CurrentUser) -> None:
    provider().logout(token)


@router.get("/me")
def me(user: CurrentUser) -> UserOut:
    return UserOut.model_validate(user)
