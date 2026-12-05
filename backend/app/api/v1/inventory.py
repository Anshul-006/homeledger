"""Smart Inventory CRUD, filtering, quick stock adjustments, and image upload endpoints."""

import uuid
from datetime import date
from decimal import Decimal
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_current_household, get_current_user
from app.core.config import settings
from app.core.database import get_db
from app.models.domain import (
    Category,
    Household,
    InventoryItem,
    InventoryTransaction,
    Room,
    TransactionType,
    User,
)
from app.schemas.inventory import (
    InventoryItemCreate,
    InventoryItemDetailOut,
    InventoryItemOut,
    InventoryItemUpdate,
    InventoryTransactionOut,
    PriceHistoryPoint,
    StockAdjustmentRequest,
)
from app.services.notification_service import evaluate_item_alerts

router = APIRouter(prefix="/api/v1/inventory", tags=["Inventory"])

MAX_IMAGE_BYTES = 5 * 1024 * 1024  # 5 MB
ALLOWED_IMAGE_EXTENSIONS = {
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
}


def _detect_image_extension(data: bytes) -> Optional[str]:
    """Verify image type via file signature magic bytes."""
    if data.startswith(b"\xff\xd8\xff"):
        return "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    return None


def _validate_room_and_category(
    db: Session,
    household_id: int,
    room_id: Optional[int],
    category_id: Optional[int],
) -> None:
    """Ensure referenced room and category belong to the current household."""
    if room_id is not None:
        exists = db.scalar(
            select(Room.id).where(Room.id == room_id, Room.household_id == household_id)
        )
        if exists is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Room not found in this household",
            )

    if category_id is not None:
        exists = db.scalar(
            select(Category.id).where(
                Category.id == category_id, Category.household_id == household_id
            )
        )
        if exists is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Category not found in this household",
            )


def _compute_item_statuses(item: InventoryItem) -> dict:
    """Compute stock, expiry, and warranty badge statuses and countdowns."""
    qty = item.current_quantity or Decimal("0")
    threshold = item.min_threshold or Decimal("0")

    if qty <= Decimal("0"):
        stock_status = "out_of_stock"
    elif threshold > Decimal("0") and qty <= threshold:
        stock_status = "low_stock"
    else:
        stock_status = "in_stock"

    today = date.today()
    expiry_status: Optional[str] = None
    days_until_expiry: Optional[int] = None
    if item.expiry_date is not None:
        days_until_expiry = (item.expiry_date - today).days
        alert_window = item.category.default_expiry_alert_days if item.category else 7
        if days_until_expiry < 0:
            expiry_status = "expired"
        elif days_until_expiry <= alert_window:
            expiry_status = "expiring_soon"
        else:
            expiry_status = "fresh"

    warranty_status: Optional[str] = None
    days_until_warranty_end: Optional[int] = None
    if item.warranty_end_date is not None:
        days_until_warranty_end = (item.warranty_end_date - today).days
        if days_until_warranty_end < 0:
            warranty_status = "expired"
        elif days_until_warranty_end <= 30:
            warranty_status = "expiring_soon"
        else:
            warranty_status = "active"

    return {
        "stock_status": stock_status,
        "expiry_status": expiry_status,
        "days_until_expiry": days_until_expiry,
        "warranty_status": warranty_status,
        "days_until_warranty_end": days_until_warranty_end,
    }


def _serialize_item(item: InventoryItem) -> InventoryItemOut:
    statuses = _compute_item_statuses(item)
    return InventoryItemOut(
        id=item.id,
        household_id=item.household_id,
        room_id=item.room_id,
        room_name=item.room.name if item.room else None,
        category_id=item.category_id,
        category_name=item.category.name if item.category else None,
        category_color=item.category.color_hex if item.category else None,
        name=item.name,
        description=item.description,
        barcode=item.barcode,
        brand=item.brand,
        serial_number=item.serial_number,
        current_quantity=item.current_quantity,
        unit=item.unit,
        min_threshold=item.min_threshold,
        last_purchase_price=item.last_purchase_price,
        estimated_current_value=item.estimated_current_value,
        expiry_date=item.expiry_date,
        warranty_end_date=item.warranty_end_date,
        condition=item.condition,
        image_url=item.image_url,
        is_deleted=item.is_deleted,
        created_at=item.created_at,
        updated_at=item.updated_at,
        **statuses,
    )


def _get_active_item_or_404(
    db: Session, household_id: int, item_id: int, lock_row: bool = False
) -> InventoryItem:
    stmt = (
        select(InventoryItem)
        .options(joinedload(InventoryItem.room), joinedload(InventoryItem.category))
        .where(
            InventoryItem.id == item_id,
            InventoryItem.household_id == household_id,
            InventoryItem.is_deleted.is_(False),
        )
    )
    if lock_row:
        stmt = stmt.with_for_update()

    item = db.scalar(stmt)
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Inventory item not found",
        )
    return item


@router.get("", response_model=List[InventoryItemOut])
def list_inventory_items(
    search: Optional[str] = Query(default=None, max_length=120),
    category_id: Optional[int] = Query(default=None, gt=0),
    room_id: Optional[int] = Query(default=None, gt=0),
    stock_status: Optional[Literal["in_stock", "low_stock", "out_of_stock"]] = Query(default=None),
    expiry_status: Optional[Literal["expiring_soon", "expired"]] = Query(default=None),
    sort_by: Literal["name", "quantity", "price", "expiry_date"] = Query(default="name"),
    sort_order: Literal["asc", "desc"] = Query(default="asc"),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[InventoryItemOut]:
    """List household inventory items with rich search, filtering, and sorting."""
    stmt = (
        select(InventoryItem)
        .options(joinedload(InventoryItem.room), joinedload(InventoryItem.category))
        .where(
            InventoryItem.household_id == household.id,
            InventoryItem.is_deleted.is_(False),
        )
    )

    if search and search.strip():
        pattern = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                InventoryItem.name.ilike(pattern),
                InventoryItem.brand.ilike(pattern),
                InventoryItem.barcode.ilike(pattern),
            )
        )

    if category_id is not None:
        stmt = stmt.where(InventoryItem.category_id == category_id)

    if room_id is not None:
        stmt = stmt.where(InventoryItem.room_id == room_id)

    if stock_status == "out_of_stock":
        stmt = stmt.where(InventoryItem.current_quantity <= Decimal("0"))
    elif stock_status == "low_stock":
        stmt = stmt.where(
            InventoryItem.current_quantity > Decimal("0"),
            InventoryItem.min_threshold > Decimal("0"),
            InventoryItem.current_quantity <= InventoryItem.min_threshold,
        )
    elif stock_status == "in_stock":
        stmt = stmt.where(
            InventoryItem.current_quantity > Decimal("0"),
            InventoryItem.current_quantity > InventoryItem.min_threshold,
        )

    today = date.today()
    if expiry_status == "expired":
        stmt = stmt.where(
            InventoryItem.expiry_date.is_not(None),
            InventoryItem.expiry_date < today,
        )
    elif expiry_status == "expiring_soon":
        stmt = stmt.where(
            InventoryItem.expiry_date.is_not(None),
            InventoryItem.expiry_date >= today,
        )

    sort_col_map = {
        "name": func.lower(InventoryItem.name),
        "quantity": InventoryItem.current_quantity,
        "price": func.coalesce(InventoryItem.last_purchase_price, Decimal("0")),
        "expiry_date": InventoryItem.expiry_date,
    }
    order_expr = sort_col_map[sort_by]
    if sort_by == "expiry_date":
        directed = order_expr.desc().nulls_last() if sort_order == "desc" else order_expr.asc().nulls_last()
    else:
        directed = order_expr.desc() if sort_order == "desc" else order_expr.asc()

    items = db.scalars(stmt.order_by(directed, InventoryItem.id.asc())).all()
    serialized = [_serialize_item(item) for item in items]

    if expiry_status == "expiring_soon":
        serialized = [item for item in serialized if item.expiry_status == "expiring_soon"]

    return serialized


@router.post("", response_model=InventoryItemOut, status_code=status.HTTP_201_CREATED)
def create_inventory_item(
    payload: InventoryItemCreate,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InventoryItemOut:
    """Create a new inventory item, log INITIAL transaction, and evaluate alerts."""
    _validate_room_and_category(db, household.id, payload.room_id, payload.category_id)

    item = InventoryItem(
        household_id=household.id,
        room_id=payload.room_id,
        category_id=payload.category_id,
        name=payload.name,
        description=payload.description,
        barcode=payload.barcode,
        brand=payload.brand,
        serial_number=payload.serial_number,
        current_quantity=payload.current_quantity,
        unit=payload.unit,
        min_threshold=payload.min_threshold,
        last_purchase_price=payload.last_purchase_price,
        estimated_current_value=payload.estimated_current_value,
        expiry_date=payload.expiry_date,
        warranty_end_date=payload.warranty_end_date,
        condition=payload.condition,
    )
    db.add(item)
    db.flush()

    db.add(
        InventoryTransaction(
            household_id=household.id,
            item_id=item.id,
            user_id=current_user.id,
            transaction_type=TransactionType.INITIAL,
            quantity_delta=item.current_quantity,
            quantity_after=item.current_quantity,
            unit_price_snapshot=item.last_purchase_price,
            notes=payload.notes or "Initial inventory entry",
        )
    )
    db.flush()
    db.refresh(item)

    evaluate_item_alerts(db, household.id, item)
    db.commit()

    refreshed = _get_active_item_or_404(db, household.id, item.id)
    return _serialize_item(refreshed)


@router.get("/{item_id}", response_model=InventoryItemDetailOut)
def get_inventory_item(
    item_id: int,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> InventoryItemDetailOut:
    """Return full item specs, warranty countdown, stock history, and price history."""
    item = _get_active_item_or_404(db, household.id, item_id)

    tx_rows = db.scalars(
        select(InventoryTransaction)
        .options(joinedload(InventoryTransaction.user))
        .where(
            InventoryTransaction.household_id == household.id,
            InventoryTransaction.item_id == item.id,
        )
        .order_by(InventoryTransaction.created_at.desc(), InventoryTransaction.id.desc())
    ).all()

    transactions = [
        InventoryTransactionOut(
            id=tx.id,
            item_id=tx.item_id,
            user_id=tx.user_id,
            user_name=tx.user.full_name if tx.user else None,
            purchase_id=tx.purchase_id,
            transaction_type=tx.transaction_type,
            quantity_delta=tx.quantity_delta,
            quantity_after=tx.quantity_after,
            unit_price_snapshot=tx.unit_price_snapshot,
            notes=tx.notes,
            created_at=tx.created_at,
        )
        for tx in tx_rows
    ]

    price_history = [
        PriceHistoryPoint(
            date=tx.created_at,
            unit_price=tx.unit_price_snapshot,
            transaction_type=tx.transaction_type,
            purchase_id=tx.purchase_id,
            notes=tx.notes,
        )
        for tx in reversed(tx_rows)
        if tx.unit_price_snapshot is not None
    ]

    base = _serialize_item(item)
    return InventoryItemDetailOut(
        **base.model_dump(),
        transactions=transactions,
        price_history=price_history,
    )


@router.put("/{item_id}", response_model=InventoryItemOut)
def update_inventory_item(
    item_id: int,
    payload: InventoryItemUpdate,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InventoryItemOut:
    """Update inventory item metadata, quantity, or dates and re-evaluate alerts."""
    item = _get_active_item_or_404(db, household.id, item_id, lock_row=True)
    fields = payload.model_dump(exclude_unset=True)

    if "room_id" in fields or "category_id" in fields:
        _validate_room_and_category(
            db,
            household.id,
            fields.get("room_id", item.room_id),
            fields.get("category_id", item.category_id),
        )

    old_quantity = item.current_quantity
    for key, value in fields.items():
        setattr(item, key, value)

    if "current_quantity" in fields and item.current_quantity != old_quantity:
        delta = item.current_quantity - old_quantity
        db.add(
            InventoryTransaction(
                household_id=household.id,
                item_id=item.id,
                user_id=current_user.id,
                transaction_type=TransactionType.ADJUSTMENT,
                quantity_delta=delta,
                quantity_after=item.current_quantity,
                unit_price_snapshot=item.last_purchase_price,
                notes="Quantity updated via item edit",
            )
        )

    db.flush()
    db.refresh(item)
    evaluate_item_alerts(db, household.id, item)
    db.commit()

    refreshed = _get_active_item_or_404(db, household.id, item.id)
    return _serialize_item(refreshed)


@router.delete("/{item_id}")
def delete_inventory_item(
    item_id: int,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Soft-delete an inventory item (is_deleted=True) and clear active alerts."""
    item = _get_active_item_or_404(db, household.id, item_id)
    item.is_deleted = True
    evaluate_item_alerts(db, household.id, item)
    db.commit()
    return {"detail": "Inventory item deleted"}


@router.patch("/{item_id}/stock", response_model=InventoryItemOut)
def adjust_inventory_stock(
    item_id: int,
    payload: StockAdjustmentRequest,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> InventoryItemOut:
    """Quick +/- stock adjustment with non-negative row-level safety and alert evaluation."""
    item = _get_active_item_or_404(db, household.id, item_id, lock_row=True)

    delta = payload.quantity_delta
    assert delta is not None
    new_quantity = item.current_quantity + delta
    if new_quantity < Decimal("0"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Insufficient stock for {item.name}: current quantity is "
                f"{item.current_quantity:g}, cannot adjust by {delta:g}"
            ),
        )

    item.current_quantity = new_quantity
    if payload.unit_price_snapshot is not None:
        item.last_purchase_price = payload.unit_price_snapshot

    db.add(
        InventoryTransaction(
            household_id=household.id,
            item_id=item.id,
            user_id=current_user.id,
            transaction_type=payload.transaction_type,
            quantity_delta=delta,
            quantity_after=new_quantity,
            unit_price_snapshot=payload.unit_price_snapshot,
            notes=payload.notes,
        )
    )
    db.flush()

    evaluate_item_alerts(db, household.id, item)
    db.commit()

    refreshed = _get_active_item_or_404(db, household.id, item.id)
    return _serialize_item(refreshed)


@router.post("/{item_id}/image", response_model=InventoryItemOut)
async def upload_inventory_image(
    item_id: int,
    file: UploadFile = File(...),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> InventoryItemOut:
    """Securely upload a JPG/PNG/WEBP image (max 5MB) for an inventory item."""
    item = _get_active_item_or_404(db, household.id, item_id)

    content_type = (file.content_type or "").lower()
    if content_type and content_type not in ALLOWED_IMAGE_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Unsupported file type. Allowed formats: jpg, png, webp",
        )

    raw_bytes = await file.read(MAX_IMAGE_BYTES + 1)
    if len(raw_bytes) > MAX_IMAGE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Image exceeds the 5MB maximum file size",
        )
    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty",
        )

    ext = _detect_image_extension(raw_bytes)
    if ext is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid image file contents. Allowed formats: jpg, png, webp",
        )

    settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"item_{item.id}_{uuid.uuid4().hex[:12]}.{ext}"
    dest_path = settings.UPLOAD_DIR / filename
    dest_path.write_bytes(raw_bytes)

    item.image_url = f"/uploads/{filename}"
    db.commit()

    refreshed = _get_active_item_or_404(db, household.id, item.id)
    return _serialize_item(refreshed)
