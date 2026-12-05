"""Authentication, user profile, and household membership endpoints."""

import secrets
from typing import List

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import case, select
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_current_household, get_current_membership, get_current_user
from app.core.database import get_db
from app.core.security import create_access_token, hash_password, verify_password
from app.models.domain import (
    Category,
    Household,
    HouseholdMember,
    HouseholdRole,
    Room,
    User,
)
from app.schemas.auth import (
    CURRENCY_SYMBOL_TO_CODE,
    AuthResponse,
    HouseholdInviteRequest,
    HouseholdMemberOut,
    HouseholdSummary,
    LoginRequest,
    RegisterRequest,
    UserOut,
    UserProfileResponse,
    UserProfileUpdate,
)

router = APIRouter(prefix="/api/v1")

DEFAULT_ROOMS: tuple[tuple[str, str, str], ...] = (
    ("Kitchen", "utensils", "Cooking appliances, pantry staples & cookware"),
    ("Living Room", "sofa", "Entertainment systems, lighting & shared electronics"),
    ("Master Bedroom", "bed-double", "Wardrobe, bedding & personal devices"),
    ("Bathroom", "bath", "Toiletries, medicines & hygiene supplies"),
    ("Utility Balcony", "washing-machine", "Laundry, cleaning & maintenance tools"),
)

DEFAULT_CATEGORIES: tuple[tuple[str, str, bool, int, str], ...] = (
    ("Groceries", "shopping-basket", True, 5, "#0F766E"),
    ("Medicines", "pill", True, 30, "#EF4444"),
    ("Electronics & Appliances", "cpu", False, 30, "#2563EB"),
    ("Cleaning Supplies", "sparkles", False, 14, "#0891B2"),
    ("Personal Care", "heart-handshake", True, 14, "#D97706"),
    ("Utilities & Bills", "receipt", False, 7, "#475569"),
)


def _generate_unique_invite_code(db: Session) -> str:
    """Generate a short, collision-free household invite code."""
    for _ in range(10):
        code = f"HL-{secrets.token_hex(3).upper()}"
        existing = db.scalar(select(Household.id).where(Household.invite_code == code))
        if existing is None:
            return code
    return f"HL-{secrets.token_hex(5).upper()}"


def _seed_default_workspace(db: Session, household_id: int) -> None:
    """Seed default rooms and categories for a newly created household."""
    for name, icon, description in DEFAULT_ROOMS:
        db.add(
            Room(
                household_id=household_id,
                name=name,
                icon=icon,
                description=description,
            )
        )

    for name, icon, is_perishable, alert_days, color_hex in DEFAULT_CATEGORIES:
        db.add(
            Category(
                household_id=household_id,
                name=name,
                icon=icon,
                is_perishable=is_perishable,
                default_expiry_alert_days=alert_days,
                color_hex=color_hex,
            )
        )


def _get_user_households(db: Session, user_id: int) -> List[HouseholdSummary]:
    """Return all households a user belongs to with their role."""
    role_priority = case((HouseholdMember.role == HouseholdRole.OWNER, 0), else_=1)
    memberships = db.scalars(
        select(HouseholdMember)
        .options(joinedload(HouseholdMember.household))
        .where(HouseholdMember.user_id == user_id)
        .order_by(role_priority.asc(), HouseholdMember.joined_at.asc(), HouseholdMember.id.asc())
    ).all()

    return [
        HouseholdSummary(
            id=m.household.id,
            name=m.household.name,
            currency_code=m.household.currency_code,
            currency_symbol=m.household.currency_symbol,
            invite_code=m.household.invite_code,
            role=m.role,
        )
        for m in memberships
    ]


def _to_household_summary(household: Household, role: HouseholdRole) -> HouseholdSummary:
    return HouseholdSummary(
        id=household.id,
        name=household.name,
        currency_code=household.currency_code,
        currency_symbol=household.currency_symbol,
        invite_code=household.invite_code,
        role=role,
    )


@router.post(
    "/auth/register",
    response_model=AuthResponse,
    status_code=status.HTTP_201_CREATED,
    tags=["Authentication"],
)
def register(payload: RegisterRequest, db: Session = Depends(get_db)) -> AuthResponse:
    """Register a user, create their default household, and seed rooms & categories."""
    existing_user = db.scalar(select(User.id).where(User.email == payload.email))
    if existing_user is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists",
        )

    try:
        user = User(
            email=payload.email,
            full_name=payload.full_name,
            hashed_password=hash_password(payload.password),
            is_active=True,
        )
        db.add(user)
        db.flush()

        household = Household(
            name=payload.household_name,
            currency_code="INR",
            currency_symbol="₹",
            invite_code=_generate_unique_invite_code(db),
            created_by_user_id=user.id,
        )
        db.add(household)
        db.flush()

        membership = HouseholdMember(
            household_id=household.id,
            user_id=user.id,
            role=HouseholdRole.OWNER,
        )
        db.add(membership)
        _seed_default_workspace(db, household.id)

        db.commit()
        db.refresh(user)
        db.refresh(household)
    except Exception:
        db.rollback()
        raise

    household_summary = _to_household_summary(household, HouseholdRole.OWNER)
    token = create_access_token(
        subject=user.id,
        extra_claims={"email": user.email, "household_id": household.id},
    )

    return AuthResponse(
        access_token=token,
        user=UserOut.model_validate(user),
        household=household_summary,
        households=[household_summary],
    )


@router.post("/auth/login", response_model=AuthResponse, tags=["Authentication"])
def login(payload: LoginRequest, db: Session = Depends(get_db)) -> AuthResponse:
    """Authenticate credentials and return JWT plus all household memberships."""
    user = db.scalar(select(User).where(User.email == payload.email))
    if user is None or not verify_password(payload.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User account is inactive",
        )

    households = _get_user_households(db, user.id)
    primary_household = households[0] if households else None
    token = create_access_token(
        subject=user.id,
        extra_claims={
            "email": user.email,
            "household_id": primary_household.id if primary_household else None,
        },
    )

    return AuthResponse(
        access_token=token,
        user=UserOut.model_validate(user),
        household=primary_household,
        households=households,
    )


@router.get("/users/me", response_model=UserProfileResponse, tags=["Users"])
def get_me(
    current_user: User = Depends(get_current_user),
    membership: HouseholdMember = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> UserProfileResponse:
    """Return the authenticated user's profile and household preferences."""
    households = _get_user_households(db, current_user.id)
    active_household = _to_household_summary(membership.household, membership.role)
    return UserProfileResponse(
        id=current_user.id,
        email=current_user.email,
        full_name=current_user.full_name,
        avatar_url=current_user.avatar_url,
        is_active=current_user.is_active,
        created_at=current_user.created_at,
        active_household=active_household,
        households=households,
    )


@router.put("/users/me", response_model=UserProfileResponse, tags=["Users"])
def update_me(
    payload: UserProfileUpdate,
    current_user: User = Depends(get_current_user),
    membership: HouseholdMember = Depends(get_current_membership),
    db: Session = Depends(get_db),
) -> UserProfileResponse:
    """Update authenticated user profile and active household currency preference."""
    if payload.full_name is not None:
        current_user.full_name = payload.full_name
    if payload.avatar_url is not None:
        current_user.avatar_url = payload.avatar_url or None

    household = membership.household
    if payload.currency_symbol is not None:
        household.currency_symbol = payload.currency_symbol
        household.currency_code = CURRENCY_SYMBOL_TO_CODE[payload.currency_symbol]

    db.commit()
    db.refresh(current_user)
    db.refresh(household)

    households = _get_user_households(db, current_user.id)
    active_household = _to_household_summary(household, membership.role)
    return UserProfileResponse(
        id=current_user.id,
        email=current_user.email,
        full_name=current_user.full_name,
        avatar_url=current_user.avatar_url,
        is_active=current_user.is_active,
        created_at=current_user.created_at,
        active_household=active_household,
        households=households,
    )


@router.post(
    "/households/{household_id}/members",
    response_model=HouseholdMemberOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Households"],
)
def invite_household_member(
    household_id: int,
    payload: HouseholdInviteRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> HouseholdMemberOut:
    """Allow a household OWNER to add an existing registered user by email."""
    household = db.scalar(select(Household).where(Household.id == household_id))
    if household is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Household not found",
        )

    caller_membership = db.scalar(
        select(HouseholdMember).where(
            HouseholdMember.household_id == household_id,
            HouseholdMember.user_id == current_user.id,
        )
    )
    if caller_membership is None or caller_membership.role != HouseholdRole.OWNER:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only household owners can invite members",
        )

    target_user = db.scalar(
        select(User).where(User.email == payload.email, User.is_active.is_(True))
    )
    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No active registered user found with this email",
        )

    existing_membership = db.scalar(
        select(HouseholdMember.id).where(
            HouseholdMember.household_id == household_id,
            HouseholdMember.user_id == target_user.id,
        )
    )
    if existing_membership is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="User is already a member of this household",
        )

    new_membership = HouseholdMember(
        household_id=household_id,
        user_id=target_user.id,
        role=payload.role,
    )
    db.add(new_membership)
    db.commit()
    db.refresh(new_membership)

    return HouseholdMemberOut(
        id=new_membership.id,
        user_id=target_user.id,
        full_name=target_user.full_name,
        email=target_user.email,
        avatar_url=target_user.avatar_url,
        role=new_membership.role,
        joined_at=new_membership.joined_at,
    )


@router.get(
    "/households/members",
    response_model=List[HouseholdMemberOut],
    tags=["Households"],
)
def list_household_members(
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[HouseholdMemberOut]:
    """List all members belonging to the current household."""
    role_priority = case((HouseholdMember.role == HouseholdRole.OWNER, 0), else_=1)
    memberships = db.scalars(
        select(HouseholdMember)
        .options(joinedload(HouseholdMember.user))
        .where(HouseholdMember.household_id == household.id)
        .order_by(role_priority.asc(), HouseholdMember.joined_at.asc(), HouseholdMember.id.asc())
    ).all()

    return [
        HouseholdMemberOut(
            id=m.id,
            user_id=m.user.id,
            full_name=m.user.full_name,
            email=m.user.email,
            avatar_url=m.user.avatar_url,
            role=m.role,
            joined_at=m.joined_at,
        )
        for m in memberships
    ]
