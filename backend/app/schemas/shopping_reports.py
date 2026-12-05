"""Pydantic v2 schemas for Smart Shopping Lists, Dashboard, Analytics, and Notifications."""

from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.models.domain import ItemUnit, NotificationType, PaymentMethod
from app.schemas.budget_purchase import ExpenseOut, PurchaseOut
from app.schemas.inventory import InventoryItemOut


class ShoppingListCreate(BaseModel):
    """Payload to create a new shopping list."""

    name: str = Field(default="Main Shopping List", min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Shopping list name cannot be blank")
        return cleaned


class ShoppingListItemCreate(BaseModel):
    """Payload to add an item to a shopping list."""

    inventory_item_id: Optional[int] = Field(default=None, gt=0)
    category_id: Optional[int] = Field(default=None, gt=0)
    name: str = Field(..., min_length=1, max_length=150)
    quantity: Decimal = Field(default=Decimal("1"), gt=0)
    unit: ItemUnit = ItemUnit.PCS
    estimated_unit_price: Optional[Decimal] = Field(default=None, ge=0)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Item name cannot be blank")
        return cleaned


class ShoppingListItemUpdate(BaseModel):
    """Payload to toggle purchased state or edit shopping list item details."""

    name: Optional[str] = Field(default=None, min_length=1, max_length=150)
    quantity: Optional[Decimal] = Field(default=None, gt=0)
    unit: Optional[ItemUnit] = None
    estimated_unit_price: Optional[Decimal] = Field(default=None, ge=0)
    category_id: Optional[int] = Field(default=None, gt=0)
    is_purchased: Optional[bool] = None
    is_checked: Optional[bool] = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Item name cannot be blank")
        return cleaned


class ShoppingListItemOut(BaseModel):
    """Shopping list item response with line estimate."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    shopping_list_id: int
    inventory_item_id: Optional[int] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    name: str
    quantity: Decimal
    unit: ItemUnit
    estimated_unit_price: Decimal
    estimated_line_total: Decimal
    is_purchased: bool
    is_checked: bool
    created_at: datetime
    updated_at: datetime


class ShoppingListOut(BaseModel):
    """Shopping list enriched with budget meter and line items."""

    id: int
    household_id: int
    name: str
    is_active: bool
    created_at: datetime
    updated_at: datetime
    item_count: int
    checked_count: int
    estimated_total: Decimal
    checked_estimated_total: Decimal
    has_budget: bool
    remaining_budget: Decimal
    budget_delta: Decimal
    within_budget: bool
    items: List[ShoppingListItemOut] = Field(default_factory=list)


class ImportLowStockResponse(ShoppingListOut):
    """Shopping list response including import summary counts."""

    added_count: int
    skipped_count: int


class ShoppingCheckoutRequest(BaseModel):
    """Optional checkout metadata when converting checked items to a Purchase."""

    store_name: str = Field(default="Restock Run", min_length=1, max_length=150)
    purchase_date: date = Field(default_factory=date.today)
    payment_method: PaymentMethod = PaymentMethod.UPI
    paid_by_user_id: Optional[int] = Field(default=None, gt=0)
    notes: Optional[str] = Field(default=None, max_length=1000)


class ShoppingCheckoutResponse(BaseModel):
    """Result of 1-click Checkout & Restock."""

    purchase: PurchaseOut
    remaining_items_count: int
    shopping_list: ShoppingListOut


class DashboardReportOut(BaseModel):
    """Single-call dashboard payload with KPIs, action queues, and recent expenses."""

    household_id: int
    currency_symbol: str
    total_items: int
    total_inventory_value: Decimal
    monthly_budget: Decimal
    monthly_spent: Decimal
    remaining_budget: Decimal
    utilization_pct: Decimal
    budget_status: str
    unread_notifications_count: int
    low_stock_items: List[InventoryItemOut] = Field(default_factory=list)
    expiring_soon_items: List[InventoryItemOut] = Field(default_factory=list)
    warranty_expiring_items: List[InventoryItemOut] = Field(default_factory=list)
    recent_expenses: List[ExpenseOut] = Field(default_factory=list)


class CategorySpendingPoint(BaseModel):
    """Donut chart slice for category spending."""

    category_id: int
    category_name: str
    color_hex: str
    spent: Decimal
    allocated: Decimal
    percentage: Decimal


class MonthlyTrendPoint(BaseModel):
    """Bar/Line chart data point for planned vs actual monthly spend."""

    year: int
    month: int
    label: str
    planned_budget: Decimal
    actual_spent: Decimal


class RoomValuationPoint(BaseModel):
    """Asset value breakdown by room."""

    room_id: Optional[int] = None
    room_name: str
    item_count: int
    total_value: Decimal


class PriceHikeOut(BaseModel):
    """Item whose latest purchase unit price increased vs. its previous purchase."""

    item_id: int
    item_name: str
    unit: str
    previous_price: Decimal
    latest_price: Decimal
    price_increase: Decimal
    pct_increase: Decimal
    last_recorded_at: datetime


class AnalyticsReportOut(BaseModel):
    """Comprehensive financial and inventory analytics payload."""

    household_id: int
    year: int
    month: int
    category_spending: List[CategorySpendingPoint] = Field(default_factory=list)
    monthly_trend: List[MonthlyTrendPoint] = Field(default_factory=list)
    room_valuation: List[RoomValuationPoint] = Field(default_factory=list)
    top_price_hikes: List[PriceHikeOut] = Field(default_factory=list)


class NotificationOut(BaseModel):
    """Alert notification record."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    household_id: int
    user_id: Optional[int] = None
    notification_type: NotificationType
    title: str
    message: str
    related_entity_type: Optional[str] = None
    related_entity_id: Optional[int] = None
    is_read: bool
    created_at: datetime


class DemoSeedResponse(BaseModel):
    """Summary returned after seeding realistic Indian household demo data."""

    detail: str
    items_created: int
    budgets_created: int
    purchases_created: int
    expenses_created: int
    shopping_list_items_created: int
    notifications_count: int
