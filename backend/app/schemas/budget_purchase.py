"""Pydantic v2 schemas for Monthly Budgets, Multi-Item Purchases, Expenses, and Splits."""

from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.domain import ItemUnit, PaymentMethod


class BudgetCategoryAllocationIn(BaseModel):
    """Per-category monthly budget allocation input."""

    category_id: int = Field(..., gt=0)
    allocated_amount: Decimal = Field(..., ge=0)


class BudgetUpsertRequest(BaseModel):
    """Payload to create or update a monthly household budget and category allocations."""

    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)
    total_limit: Decimal = Field(..., ge=0)
    notes: Optional[str] = Field(default=None, max_length=500)
    category_allocations: List[BudgetCategoryAllocationIn] = Field(default_factory=list)

    @model_validator(mode="after")
    def ensure_unique_categories(self) -> "BudgetUpsertRequest":
        seen: set[int] = set()
        for alloc in self.category_allocations:
            if alloc.category_id in seen:
                raise ValueError(f"Duplicate category_id {alloc.category_id} in allocations")
            seen.add(alloc.category_id)
        return self


class BudgetCategoryStatusOut(BaseModel):
    """Spend vs. allocation breakdown for a single category."""

    category_id: int
    category_name: str
    color_hex: str
    allocated: Decimal
    spent: Decimal
    remaining: Decimal
    utilization_pct: Decimal
    status: str  # SAFE | WARNING | EXCEEDED


class BudgetSummaryOut(BaseModel):
    """Comprehensive monthly budget utilization, burn rate, and category breakdown."""

    id: Optional[int] = None
    household_id: int
    year: int
    month: int
    has_budget: bool
    total_limit: Decimal
    total_spent: Decimal
    remaining_budget: Decimal
    utilization_pct: Decimal
    daily_burn_rate: Decimal
    projected_month_end_spend: Decimal
    status: str  # SAFE | WARNING | EXCEEDED
    notes: Optional[str] = None
    categories: List[BudgetCategoryStatusOut] = Field(default_factory=list)


class PurchaseItemIn(BaseModel):
    """Single line item in a purchase receipt."""

    inventory_item_id: Optional[int] = Field(default=None, gt=0)
    category_id: Optional[int] = Field(default=None, gt=0)
    item_name: str = Field(..., min_length=1, max_length=150)
    quantity: Decimal = Field(..., gt=0)
    unit: ItemUnit = ItemUnit.PCS
    unit_price: Decimal = Field(..., ge=0)
    expiry_date: Optional[date] = None

    @field_validator("item_name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Item name cannot be blank")
        return cleaned


class PurchaseCreateRequest(BaseModel):
    """Atomic multi-item purchase receipt payload."""

    store_name: str = Field(..., min_length=1, max_length=150)
    purchase_date: date = Field(default_factory=date.today)
    payment_method: PaymentMethod = PaymentMethod.UPI
    paid_by_user_id: Optional[int] = Field(default=None, gt=0)
    notes: Optional[str] = Field(default=None, max_length=1000)
    items: List[PurchaseItemIn] = Field(..., min_length=1)

    @field_validator("store_name")
    @classmethod
    def clean_store(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Store name cannot be blank")
        return cleaned


class PurchaseItemOut(BaseModel):
    """Persisted purchase line item response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    inventory_item_id: Optional[int] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    item_name: str
    quantity: Decimal
    unit: ItemUnit
    unit_price: Decimal
    line_total: Decimal
    expiry_date: Optional[date] = None


class PurchaseOut(BaseModel):
    """Persisted purchase receipt response."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    household_id: int
    paid_by_user_id: int
    paid_by_name: Optional[str] = None
    store_name: str
    payment_method: PaymentMethod
    total_amount: Decimal
    purchase_date: date
    receipt_image_url: Optional[str] = None
    notes: Optional[str] = None
    created_at: datetime
    items: List[PurchaseItemOut] = Field(default_factory=list)


class ExpenseCreateRequest(BaseModel):
    """Payload to record a direct non-inventory expense or recurring bill."""

    title: str = Field(..., min_length=1, max_length=180)
    amount: Decimal = Field(..., gt=0)
    category_id: Optional[int] = Field(default=None, gt=0)
    expense_date: date = Field(default_factory=date.today)
    payment_method: PaymentMethod = PaymentMethod.UPI
    paid_by_user_id: Optional[int] = Field(default=None, gt=0)
    is_recurring: bool = False
    notes: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("title")
    @classmethod
    def clean_title(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Expense title cannot be blank")
        return cleaned


class ExpenseOut(BaseModel):
    """Expense record enriched with payer, category, and linked store info."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    household_id: int
    user_id: Optional[int] = None
    paid_by_name: Optional[str] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    category_color: Optional[str] = None
    purchase_id: Optional[int] = None
    store_name: Optional[str] = None
    title: str
    amount: Decimal
    expense_date: date
    payment_method: PaymentMethod
    is_recurring: bool
    notes: Optional[str] = None
    created_at: datetime


class MemberSplitOut(BaseModel):
    """Individual household member's paid total vs. equal share."""

    user_id: int
    full_name: str
    email: str
    role: str
    total_paid: Decimal
    equal_share: Decimal
    net_balance: Decimal


class SplitSettlementOut(BaseModel):
    """Suggested peer-to-peer transfer to settle shared household expenses."""

    from_user_id: int
    from_user_name: str
    to_user_id: int
    to_user_name: str
    amount: Decimal


class ExpenseSplitSummaryOut(BaseModel):
    """Complete household split-expense breakdown and settlement plan."""

    household_id: int
    year: Optional[int] = None
    month: Optional[int] = None
    total_spend: Decimal
    member_count: int
    per_person_share: Decimal
    members: List[MemberSplitOut] = Field(default_factory=list)
    settlements: List[SplitSettlementOut] = Field(default_factory=list)
