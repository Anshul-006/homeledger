"""Pydantic v2 schemas for Rooms, Categories, and Smart Inventory."""

from datetime import date, datetime
from decimal import Decimal
from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.domain import ItemCondition, ItemUnit, TransactionType

MIN_VALID_DATE = date(2000, 1, 1)
MAX_VALID_DATE = date(2100, 12, 31)


def _validate_sane_date(value: Optional[date], field_label: str) -> Optional[date]:
    if value is None:
        return None
    if value < MIN_VALID_DATE or value > MAX_VALID_DATE:
        raise ValueError(f"{field_label} must be between {MIN_VALID_DATE} and {MAX_VALID_DATE}")
    return value


class RoomCreate(BaseModel):
    """Payload to create a household room."""

    name: str = Field(..., min_length=1, max_length=100)
    icon: Optional[str] = Field(default=None, max_length=50)
    description: Optional[str] = Field(default=None, max_length=255)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Room name cannot be blank")
        return cleaned


class RoomUpdate(BaseModel):
    """Payload to update an existing room."""

    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    icon: Optional[str] = Field(default=None, max_length=50)
    description: Optional[str] = Field(default=None, max_length=255)

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Room name cannot be blank")
        return cleaned


class RoomOut(BaseModel):
    """Room details enriched with item count and total asset value."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    household_id: int
    name: str
    icon: Optional[str] = None
    description: Optional[str] = None
    created_at: datetime
    item_count: int = 0
    total_asset_value: Decimal = Decimal("0.00")


class CategoryCreate(BaseModel):
    """Payload to create an inventory/expense category."""

    name: str = Field(..., min_length=1, max_length=100)
    icon: Optional[str] = Field(default=None, max_length=50)
    is_perishable: bool = False
    default_expiry_alert_days: int = Field(default=7, ge=0, le=365)
    color_hex: str = Field(default="#0F766E", pattern=r"^#[0-9A-Fa-f]{6}$")

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Category name cannot be blank")
        return cleaned


class CategoryUpdate(BaseModel):
    """Payload to update an existing category."""

    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    icon: Optional[str] = Field(default=None, max_length=50)
    is_perishable: Optional[bool] = None
    default_expiry_alert_days: Optional[int] = Field(default=None, ge=0, le=365)
    color_hex: Optional[str] = Field(default=None, pattern=r"^#[0-9A-Fa-f]{6}$")

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Category name cannot be blank")
        return cleaned


class CategoryOut(BaseModel):
    """Category details enriched with item count and current month spend."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    household_id: int
    name: str
    icon: Optional[str] = None
    is_perishable: bool
    default_expiry_alert_days: int
    color_hex: str
    created_at: datetime
    item_count: int = 0
    monthly_spend: Decimal = Decimal("0.00")


class InventoryItemCreate(BaseModel):
    """Payload to create a new inventory item."""

    name: str = Field(..., min_length=1, max_length=150)
    room_id: Optional[int] = Field(default=None, gt=0)
    category_id: Optional[int] = Field(default=None, gt=0)
    description: Optional[str] = None
    barcode: Optional[str] = Field(default=None, max_length=64)
    brand: Optional[str] = Field(default=None, max_length=100)
    serial_number: Optional[str] = Field(default=None, max_length=120)
    current_quantity: Decimal = Field(default=Decimal("0"), ge=0)
    unit: ItemUnit = ItemUnit.PCS
    min_threshold: Decimal = Field(default=Decimal("0"), ge=0)
    last_purchase_price: Optional[Decimal] = Field(default=None, ge=0)
    estimated_current_value: Optional[Decimal] = Field(default=None, ge=0)
    expiry_date: Optional[date] = None
    warranty_end_date: Optional[date] = None
    condition: ItemCondition = ItemCondition.GOOD
    notes: Optional[str] = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Item name cannot be blank")
        return cleaned

    @field_validator("expiry_date")
    @classmethod
    def check_expiry_date(cls, value: Optional[date]) -> Optional[date]:
        return _validate_sane_date(value, "expiry_date")

    @field_validator("warranty_end_date")
    @classmethod
    def check_warranty_date(cls, value: Optional[date]) -> Optional[date]:
        return _validate_sane_date(value, "warranty_end_date")


class InventoryItemUpdate(BaseModel):
    """Payload to update an existing inventory item."""

    name: Optional[str] = Field(default=None, min_length=1, max_length=150)
    room_id: Optional[int] = Field(default=None, gt=0)
    category_id: Optional[int] = Field(default=None, gt=0)
    description: Optional[str] = None
    barcode: Optional[str] = Field(default=None, max_length=64)
    brand: Optional[str] = Field(default=None, max_length=100)
    serial_number: Optional[str] = Field(default=None, max_length=120)
    current_quantity: Optional[Decimal] = Field(default=None, ge=0)
    unit: Optional[ItemUnit] = None
    min_threshold: Optional[Decimal] = Field(default=None, ge=0)
    last_purchase_price: Optional[Decimal] = Field(default=None, ge=0)
    estimated_current_value: Optional[Decimal] = Field(default=None, ge=0)
    expiry_date: Optional[date] = None
    warranty_end_date: Optional[date] = None
    condition: Optional[ItemCondition] = None

    @field_validator("name")
    @classmethod
    def clean_name(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Item name cannot be blank")
        return cleaned

    @field_validator("expiry_date")
    @classmethod
    def check_expiry_date(cls, value: Optional[date]) -> Optional[date]:
        return _validate_sane_date(value, "expiry_date")

    @field_validator("warranty_end_date")
    @classmethod
    def check_warranty_date(cls, value: Optional[date]) -> Optional[date]:
        return _validate_sane_date(value, "warranty_end_date")


class StockAdjustmentRequest(BaseModel):
    """Payload for quick stock adjustments (+/-) with transaction logging."""

    transaction_type: TransactionType = TransactionType.ADJUSTMENT
    quantity: Optional[Decimal] = Field(default=None, gt=0)
    quantity_delta: Optional[Decimal] = None
    unit_price_snapshot: Optional[Decimal] = Field(default=None, ge=0)
    notes: Optional[str] = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def resolve_delta(self) -> "StockAdjustmentRequest":
        if self.quantity is None and self.quantity_delta is None:
            raise ValueError("Provide either 'quantity' or 'quantity_delta'")

        if self.quantity_delta is None:
            assert self.quantity is not None
            if self.transaction_type in (
                TransactionType.CONSUMED_OUT,
                TransactionType.CONSUME_OUT,
                TransactionType.EXPIRED_OUT,
                TransactionType.WASTE_EXPIRED,
            ):
                self.quantity_delta = -self.quantity
            else:
                self.quantity_delta = self.quantity
        elif self.quantity_delta == 0:
            raise ValueError("quantity_delta cannot be zero")

        return self


class InventoryTransactionOut(BaseModel):
    """Stock movement audit log record."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    item_id: int
    user_id: Optional[int] = None
    user_name: Optional[str] = None
    purchase_id: Optional[int] = None
    transaction_type: TransactionType
    quantity_delta: Decimal
    quantity_after: Decimal
    unit_price_snapshot: Optional[Decimal] = None
    notes: Optional[str] = None
    created_at: datetime


class PriceHistoryPoint(BaseModel):
    """Historical unit price snapshot for an inventory item."""

    date: datetime
    unit_price: Decimal
    transaction_type: TransactionType
    purchase_id: Optional[int] = None
    notes: Optional[str] = None


class InventoryItemOut(BaseModel):
    """Inventory item view with dynamic status badges and countdowns."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    household_id: int
    room_id: Optional[int] = None
    room_name: Optional[str] = None
    category_id: Optional[int] = None
    category_name: Optional[str] = None
    category_color: Optional[str] = None
    name: str
    description: Optional[str] = None
    barcode: Optional[str] = None
    brand: Optional[str] = None
    serial_number: Optional[str] = None
    current_quantity: Decimal
    unit: ItemUnit
    min_threshold: Decimal
    last_purchase_price: Optional[Decimal] = None
    estimated_current_value: Optional[Decimal] = None
    expiry_date: Optional[date] = None
    warranty_end_date: Optional[date] = None
    condition: ItemCondition
    image_url: Optional[str] = None
    is_deleted: bool
    created_at: datetime
    updated_at: datetime

    stock_status: str
    expiry_status: Optional[str] = None
    days_until_expiry: Optional[int] = None
    warranty_status: Optional[str] = None
    days_until_warranty_end: Optional[int] = None


class InventoryItemDetailOut(InventoryItemOut):
    """Full inventory item details with movement history and price timeline."""

    transactions: List[InventoryTransactionOut] = Field(default_factory=list)
    price_history: List[PriceHistoryPoint] = Field(default_factory=list)
