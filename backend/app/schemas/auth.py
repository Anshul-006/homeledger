"""Pydantic v2 schemas for authentication, user profiles, and household membership."""

from datetime import datetime
from typing import Dict, List, Optional

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.models.domain import HouseholdRole

CURRENCY_SYMBOL_TO_CODE: Dict[str, str] = {
    "₹": "INR",
    "$": "USD",
    "€": "EUR",
}


class RegisterRequest(BaseModel):
    """Payload to register a new user and bootstrap their default household."""

    full_name: str = Field(..., min_length=1, max_length=120)
    email: EmailStr
    password: str = Field(..., min_length=6, max_length=128)
    household_name: str = Field(..., min_length=1, max_length=120)

    @field_validator("full_name", "household_name")
    @classmethod
    def strip_non_empty(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Field cannot be blank")
        return cleaned

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: EmailStr) -> str:
        return str(value).strip().lower()


class LoginRequest(BaseModel):
    """Payload to authenticate an existing user."""

    email: EmailStr
    password: str = Field(..., min_length=1, max_length=128)

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: EmailStr) -> str:
        return str(value).strip().lower()


class UserProfileUpdate(BaseModel):
    """Payload to update the current user's profile and active household currency."""

    full_name: Optional[str] = Field(default=None, min_length=1, max_length=120)
    avatar_url: Optional[str] = Field(default=None, max_length=500)
    currency_symbol: Optional[str] = Field(default=None, max_length=10)

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Full name cannot be blank")
        return cleaned

    @field_validator("currency_symbol")
    @classmethod
    def validate_currency_symbol(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if cleaned not in CURRENCY_SYMBOL_TO_CODE:
            allowed = ", ".join(CURRENCY_SYMBOL_TO_CODE.keys())
            raise ValueError(f"Unsupported currency symbol. Choose one of: {allowed}")
        return cleaned


class HouseholdInviteRequest(BaseModel):
    """Payload to add an existing registered user to a household."""

    email: EmailStr
    role: HouseholdRole = HouseholdRole.MEMBER

    @field_validator("email")
    @classmethod
    def normalize_email(cls, value: EmailStr) -> str:
        return str(value).strip().lower()


class UserOut(BaseModel):
    """Public representation of a user."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr
    full_name: str
    avatar_url: Optional[str] = None
    is_active: bool
    created_at: datetime


class HouseholdSummary(BaseModel):
    """Household metadata paired with the current user's role."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    currency_code: str
    currency_symbol: str
    invite_code: Optional[str] = None
    role: HouseholdRole


class AuthResponse(BaseModel):
    """JWT token response returned on registration and login."""

    access_token: str
    token_type: str = "bearer"
    user: UserOut
    household: Optional[HouseholdSummary] = None
    households: List[HouseholdSummary] = Field(default_factory=list)


class UserProfileResponse(BaseModel):
    """Authenticated user profile with active household and all memberships."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr
    full_name: str
    avatar_url: Optional[str] = None
    is_active: bool
    created_at: datetime
    active_household: Optional[HouseholdSummary] = None
    households: List[HouseholdSummary] = Field(default_factory=list)


class HouseholdMemberOut(BaseModel):
    """Household member representation for roster views."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    user_id: int
    full_name: str
    email: EmailStr
    avatar_url: Optional[str] = None
    role: HouseholdRole
    joined_at: datetime
