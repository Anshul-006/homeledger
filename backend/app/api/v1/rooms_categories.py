"""Rooms and Categories CRUD endpoints with household-level aggregation."""

from datetime import date
from decimal import Decimal
from typing import Dict, List, Tuple

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import get_current_household
from app.core.database import get_db
from app.models.domain import Category, Expense, Household, InventoryItem, Room
from app.schemas.inventory import (
    CategoryCreate,
    CategoryOut,
    CategoryUpdate,
    RoomCreate,
    RoomOut,
    RoomUpdate,
)

router = APIRouter(prefix="/api/v1")


def _month_bounds(ref: date) -> Tuple[date, date]:
    start = ref.replace(day=1)
    if ref.month == 12:
        end = date(ref.year + 1, 1, 1)
    else:
        end = date(ref.year, ref.month + 1, 1)
    return start, end


def _get_room_metrics(db: Session, household_id: int) -> Dict[int, Tuple[int, Decimal]]:
    """Aggregate active item counts and total asset value per room in one query."""
    item_value_expr = func.coalesce(
        InventoryItem.estimated_current_value,
        InventoryItem.current_quantity * func.coalesce(InventoryItem.last_purchase_price, Decimal("0")),
        Decimal("0"),
    )
    rows = db.execute(
        select(
            InventoryItem.room_id,
            func.count(InventoryItem.id),
            func.coalesce(func.sum(item_value_expr), Decimal("0")),
        )
        .where(
            InventoryItem.household_id == household_id,
            InventoryItem.is_deleted.is_(False),
            InventoryItem.room_id.is_not(None),
        )
        .group_by(InventoryItem.room_id)
    ).all()

    return {
        room_id: (int(cnt), Decimal(str(total)).quantize(Decimal("0.01")))
        for room_id, cnt, total in rows
    }


def _get_category_metrics(
    db: Session, household_id: int
) -> Tuple[Dict[int, int], Dict[int, Decimal]]:
    """Aggregate active item counts and current-month spend per category."""
    item_rows = db.execute(
        select(InventoryItem.category_id, func.count(InventoryItem.id))
        .where(
            InventoryItem.household_id == household_id,
            InventoryItem.is_deleted.is_(False),
            InventoryItem.category_id.is_not(None),
        )
        .group_by(InventoryItem.category_id)
    ).all()
    item_counts = {cat_id: int(cnt) for cat_id, cnt in item_rows}

    month_start, month_end = _month_bounds(date.today())
    spend_rows = db.execute(
        select(Expense.category_id, func.coalesce(func.sum(Expense.amount), Decimal("0")))
        .where(
            Expense.household_id == household_id,
            Expense.category_id.is_not(None),
            Expense.expense_date >= month_start,
            Expense.expense_date < month_end,
        )
        .group_by(Expense.category_id)
    ).all()
    monthly_spends = {
        cat_id: Decimal(str(total)).quantize(Decimal("0.01"))
        for cat_id, total in spend_rows
    }
    return item_counts, monthly_spends


def _build_room_out(room: Room, metrics: Dict[int, Tuple[int, Decimal]]) -> RoomOut:
    item_count, total_value = metrics.get(room.id, (0, Decimal("0.00")))
    return RoomOut(
        id=room.id,
        household_id=room.household_id,
        name=room.name,
        icon=room.icon,
        description=room.description,
        created_at=room.created_at,
        item_count=item_count,
        total_asset_value=total_value,
    )


def _build_category_out(
    category: Category,
    item_counts: Dict[int, int],
    monthly_spends: Dict[int, Decimal],
) -> CategoryOut:
    return CategoryOut(
        id=category.id,
        household_id=category.household_id,
        name=category.name,
        icon=category.icon,
        is_perishable=category.is_perishable,
        default_expiry_alert_days=category.default_expiry_alert_days,
        color_hex=category.color_hex,
        created_at=category.created_at,
        item_count=item_counts.get(category.id, 0),
        monthly_spend=monthly_spends.get(category.id, Decimal("0.00")),
    )


@router.get("/rooms", response_model=List[RoomOut], tags=["Rooms"])
def list_rooms(
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[RoomOut]:
    """List all rooms in the household with item counts and asset values."""
    rooms = db.scalars(
        select(Room).where(Room.household_id == household.id).order_by(Room.name.asc())
    ).all()
    metrics = _get_room_metrics(db, household.id)
    return [_build_room_out(room, metrics) for room in rooms]


@router.post(
    "/rooms",
    response_model=RoomOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Rooms"],
)
def create_room(
    payload: RoomCreate,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> RoomOut:
    """Create a new room in the current household."""
    duplicate = db.scalar(
        select(Room.id).where(
            Room.household_id == household.id,
            func.lower(Room.name) == payload.name.lower(),
        )
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Room '{payload.name}' already exists in this household",
        )

    room = Room(
        household_id=household.id,
        name=payload.name,
        icon=payload.icon,
        description=payload.description,
    )
    db.add(room)
    db.commit()
    db.refresh(room)
    return _build_room_out(room, {})


@router.put("/rooms/{room_id}", response_model=RoomOut, tags=["Rooms"])
def update_room(
    room_id: int,
    payload: RoomUpdate,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> RoomOut:
    """Update a room belonging to the current household."""
    room = db.scalar(
        select(Room).where(Room.id == room_id, Room.household_id == household.id)
    )
    if room is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Room not found")

    if payload.name is not None:
        duplicate = db.scalar(
            select(Room.id).where(
                Room.household_id == household.id,
                func.lower(Room.name) == payload.name.lower(),
                Room.id != room_id,
            )
        )
        if duplicate is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Room '{payload.name}' already exists in this household",
            )
        room.name = payload.name

    if payload.icon is not None:
        room.icon = payload.icon or None
    if payload.description is not None:
        room.description = payload.description or None

    db.commit()
    db.refresh(room)
    metrics = _get_room_metrics(db, household.id)
    return _build_room_out(room, metrics)


@router.delete("/rooms/{room_id}", tags=["Rooms"])
def delete_room(
    room_id: int,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Delete a room from the current household (items remain with room_id=NULL)."""
    room = db.scalar(
        select(Room).where(Room.id == room_id, Room.household_id == household.id)
    )
    if room is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Room not found")

    db.delete(room)
    db.commit()
    return {"detail": "Room deleted"}


@router.get("/categories", response_model=List[CategoryOut], tags=["Categories"])
def list_categories(
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[CategoryOut]:
    """List all categories in the household with item counts and monthly spend."""
    categories = db.scalars(
        select(Category)
        .where(Category.household_id == household.id)
        .order_by(Category.name.asc())
    ).all()
    item_counts, monthly_spends = _get_category_metrics(db, household.id)
    return [_build_category_out(cat, item_counts, monthly_spends) for cat in categories]


@router.post(
    "/categories",
    response_model=CategoryOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Categories"],
)
def create_category(
    payload: CategoryCreate,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> CategoryOut:
    """Create a new category in the current household."""
    duplicate = db.scalar(
        select(Category.id).where(
            Category.household_id == household.id,
            func.lower(Category.name) == payload.name.lower(),
        )
    )
    if duplicate is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Category '{payload.name}' already exists in this household",
        )

    category = Category(
        household_id=household.id,
        name=payload.name,
        icon=payload.icon,
        is_perishable=payload.is_perishable,
        default_expiry_alert_days=payload.default_expiry_alert_days,
        color_hex=payload.color_hex,
    )
    db.add(category)
    db.commit()
    db.refresh(category)
    return _build_category_out(category, {}, {})


@router.put("/categories/{category_id}", response_model=CategoryOut, tags=["Categories"])
def update_category(
    category_id: int,
    payload: CategoryUpdate,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> CategoryOut:
    """Update a category belonging to the current household."""
    category = db.scalar(
        select(Category).where(
            Category.id == category_id, Category.household_id == household.id
        )
    )
    if category is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found")

    if payload.name is not None:
        duplicate = db.scalar(
            select(Category.id).where(
                Category.household_id == household.id,
                func.lower(Category.name) == payload.name.lower(),
                Category.id != category_id,
            )
        )
        if duplicate is not None:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Category '{payload.name}' already exists in this household",
            )
        category.name = payload.name

    if payload.icon is not None:
        category.icon = payload.icon or None
    if payload.is_perishable is not None:
        category.is_perishable = payload.is_perishable
    if payload.default_expiry_alert_days is not None:
        category.default_expiry_alert_days = payload.default_expiry_alert_days
    if payload.color_hex is not None:
        category.color_hex = payload.color_hex

    db.commit()
    db.refresh(category)
    item_counts, monthly_spends = _get_category_metrics(db, household.id)
    return _build_category_out(category, item_counts, monthly_spends)


@router.delete("/categories/{category_id}", tags=["Categories"])
def delete_category(
    category_id: int,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Delete a category from the current household."""
    category = db.scalar(
        select(Category).where(
            Category.id == category_id, Category.household_id == household.id
        )
    )
    if category is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Category not found")

    db.delete(category)
    db.commit()
    return {"detail": "Category deleted"}
