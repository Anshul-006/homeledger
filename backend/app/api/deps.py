"""FastAPI dependencies for authentication and strict household-level isolation."""

from typing import Optional

from fastapi import Depends, Header, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jwt import InvalidTokenError
from sqlalchemy import case, select
from sqlalchemy.orm import Session, joinedload

from app.core.database import get_db
from app.core.security import decode_access_token
from app.models.domain import Household, HouseholdMember, HouseholdRole, User

bearer_scheme = HTTPBearer(auto_error=False)


def _unauthorized(detail: str = "Could not validate credentials") -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    """Decode Bearer JWT token and return the active authenticated User."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _unauthorized("Missing or invalid authorization header")

    try:
        payload = decode_access_token(credentials.credentials)
        sub = payload.get("sub")
        if sub is None:
            raise _unauthorized("Token missing subject")
        user_id = int(sub)
    except (InvalidTokenError, ValueError, TypeError):
        raise _unauthorized("Invalid or expired authentication token")

    user = db.scalar(select(User).where(User.id == user_id, User.is_active.is_(True)))
    if user is None:
        raise _unauthorized("User account not found or inactive")

    return user


def get_current_membership(
    current_user: User = Depends(get_current_user),
    x_household_id: Optional[str] = Header(default=None, alias="X-Household-ID"),
    db: Session = Depends(get_db),
) -> HouseholdMember:
    """Resolve and verify the user's HouseholdMember record for strict data isolation."""
    if x_household_id is not None and x_household_id.strip() != "":
        try:
            household_id = int(x_household_id.strip())
            if household_id <= 0:
                raise ValueError
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="X-Household-ID header must be a positive integer",
            )

        membership = db.scalar(
            select(HouseholdMember)
            .options(joinedload(HouseholdMember.household))
            .where(
                HouseholdMember.household_id == household_id,
                HouseholdMember.user_id == current_user.id,
            )
        )
        if membership is None:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You do not have access to the requested household",
            )
        return membership

    role_priority = case((HouseholdMember.role == HouseholdRole.OWNER, 0), else_=1)
    membership = db.scalar(
        select(HouseholdMember)
        .options(joinedload(HouseholdMember.household))
        .where(HouseholdMember.user_id == current_user.id)
        .order_by(role_priority.asc(), HouseholdMember.joined_at.asc(), HouseholdMember.id.asc())
    )
    if membership is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User does not belong to any household",
        )
    return membership


def get_current_household(
    membership: HouseholdMember = Depends(get_current_membership),
) -> Household:
    """Return the verified Household entity for the current request."""
    return membership.household
