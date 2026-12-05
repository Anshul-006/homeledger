"""Smart Shopping List endpoints with low-stock import, budget meter, and 1-click checkout."""

from datetime import date
from decimal import Decimal
from typing import List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_current_household, get_current_user
from app.core.database import get_db
from app.models.domain import (
    Category,
    Household,
    InventoryItem,
    ShoppingList,
    ShoppingListItem,
    User,
)
from app.schemas.budget_purchase import PurchaseCreateRequest, PurchaseItemIn
from app.schemas.shopping_reports import (
    ImportLowStockResponse,
    ShoppingCheckoutRequest,
    ShoppingCheckoutResponse,
    ShoppingListCreate,
    ShoppingListItemCreate,
    ShoppingListItemOut,
    ShoppingListItemUpdate,
    ShoppingListOut,
)
from app.services.budget_service import get_monthly_budget_summary
from app.services.purchase_service import create_purchase_atomic, serialize_purchase

router = APIRouter(prefix="/api/v1/shopping-lists", tags=["Shopping Lists"])


def _serialize_list_item(item: ShoppingListItem) -> ShoppingListItemOut:
    line_total = (item.quantity * item.estimated_unit_price).quantize(Decimal("0.01"))
    return ShoppingListItemOut(
        id=item.id,
        shopping_list_id=item.shopping_list_id,
        inventory_item_id=item.inventory_item_id,
        category_id=item.category_id,
        category_name=item.category.name if item.category else None,
        name=item.name,
        quantity=item.quantity,
        unit=item.unit,
        estimated_unit_price=item.estimated_unit_price,
        estimated_line_total=line_total,
        is_purchased=item.is_checked,
        is_checked=item.is_checked,
        created_at=item.created_at,
        updated_at=item.updated_at,
    )


def _serialize_shopping_list(
    db: Session, household_id: int, shopping_list: ShoppingList
) -> ShoppingListOut:
    today = date.today()
    budget_summary = get_monthly_budget_summary(db, household_id, today.year, today.month)

    serialized_items = [_serialize_list_item(item) for item in shopping_list.items]
    estimated_total = sum(
        (i.estimated_line_total for i in serialized_items), Decimal("0.00")
    ).quantize(Decimal("0.01"))
    checked_estimated_total = sum(
        (i.estimated_line_total for i in serialized_items if i.is_purchased),
        Decimal("0.00"),
    ).quantize(Decimal("0.01"))

    remaining = budget_summary.remaining_budget
    budget_delta = (remaining - estimated_total).quantize(Decimal("0.01"))
    within_budget = (not budget_summary.has_budget) or (estimated_total <= remaining)

    return ShoppingListOut(
        id=shopping_list.id,
        household_id=shopping_list.household_id,
        name=shopping_list.name,
        is_active=shopping_list.is_active,
        created_at=shopping_list.created_at,
        updated_at=shopping_list.updated_at,
        item_count=len(serialized_items),
        checked_count=sum(1 for i in serialized_items if i.is_purchased),
        estimated_total=estimated_total,
        checked_estimated_total=checked_estimated_total,
        has_budget=budget_summary.has_budget,
        remaining_budget=remaining,
        budget_delta=budget_delta,
        within_budget=within_budget,
        items=serialized_items,
    )


def _get_shopping_list_or_404(
    db: Session, household_id: int, list_id: int
) -> ShoppingList:
    shopping_list = db.scalar(
        select(ShoppingList)
        .options(
            joinedload(ShoppingList.items).joinedload(ShoppingListItem.category)
        )
        .where(
            ShoppingList.id == list_id,
            ShoppingList.household_id == household_id,
        )
    )
    if shopping_list is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Shopping list not found",
        )
    return shopping_list


@router.get("", response_model=List[ShoppingListOut])
def list_shopping_lists(
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[ShoppingListOut]:
    """List household shopping lists with live estimated totals vs. remaining budget."""
    lists = db.scalars(
        select(ShoppingList)
        .options(
            joinedload(ShoppingList.items).joinedload(ShoppingListItem.category)
        )
        .where(ShoppingList.household_id == household.id)
        .order_by(ShoppingList.is_active.desc(), ShoppingList.created_at.desc(), ShoppingList.id.desc())
    ).unique().all()
    return [_serialize_shopping_list(db, household.id, s) for s in lists]


@router.post("", response_model=ShoppingListOut, status_code=status.HTTP_201_CREATED)
def create_shopping_list(
    payload: ShoppingListCreate,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ShoppingListOut:
    """Create a new active shopping list for the household."""
    shopping_list = ShoppingList(
        household_id=household.id,
        name=payload.name,
        is_active=True,
        created_by_user_id=current_user.id,
    )
    db.add(shopping_list)
    db.commit()
    refreshed = _get_shopping_list_or_404(db, household.id, shopping_list.id)
    return _serialize_shopping_list(db, household.id, refreshed)


@router.post(
    "/{list_id}/items",
    response_model=ShoppingListItemOut,
    status_code=status.HTTP_201_CREATED,
)
def add_shopping_list_item(
    list_id: int,
    payload: ShoppingListItemCreate,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ShoppingListItemOut:
    """Add an item (linked to inventory or ad-hoc) to a shopping list."""
    shopping_list = _get_shopping_list_or_404(db, household.id, list_id)

    inv_item: Optional[InventoryItem] = None
    if payload.inventory_item_id is not None:
        inv_item = db.scalar(
            select(InventoryItem).where(
                InventoryItem.id == payload.inventory_item_id,
                InventoryItem.household_id == household.id,
                InventoryItem.is_deleted.is_(False),
            )
        )
        if inv_item is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Linked inventory item not found in this household",
            )

    category_id = payload.category_id
    if category_id is not None:
        cat_exists = db.scalar(
            select(Category.id).where(
                Category.id == category_id,
                Category.household_id == household.id,
            )
        )
        if cat_exists is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Category not found in this household",
            )
    elif inv_item is not None:
        category_id = inv_item.category_id

    est_price = (
        payload.estimated_unit_price
        if payload.estimated_unit_price is not None
        else (
            inv_item.last_purchase_price
            if inv_item is not None and inv_item.last_purchase_price is not None
            else Decimal("0.00")
        )
    )

    item = ShoppingListItem(
        shopping_list_id=shopping_list.id,
        inventory_item_id=inv_item.id if inv_item else None,
        category_id=category_id,
        name=payload.name,
        quantity=payload.quantity,
        unit=payload.unit,
        estimated_unit_price=est_price.quantize(Decimal("0.01")),
        is_checked=False,
        added_by_user_id=current_user.id,
    )
    db.add(item)
    db.commit()

    refreshed = db.scalar(
        select(ShoppingListItem)
        .options(joinedload(ShoppingListItem.category))
        .where(ShoppingListItem.id == item.id)
    )
    return _serialize_list_item(refreshed)


@router.patch("/{list_id}/items/{item_id}", response_model=ShoppingListItemOut)
def update_shopping_list_item(
    list_id: int,
    item_id: int,
    payload: ShoppingListItemUpdate,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> ShoppingListItemOut:
    """Toggle purchased status or edit quantity/price of a shopping list item."""
    _get_shopping_list_or_404(db, household.id, list_id)
    item = db.scalar(
        select(ShoppingListItem)
        .options(joinedload(ShoppingListItem.category))
        .where(
            ShoppingListItem.id == item_id,
            ShoppingListItem.shopping_list_id == list_id,
        )
    )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Shopping list item not found",
        )

    if payload.name is not None:
        item.name = payload.name
    if payload.quantity is not None:
        item.quantity = payload.quantity
    if payload.unit is not None:
        item.unit = payload.unit
    if payload.estimated_unit_price is not None:
        item.estimated_unit_price = payload.estimated_unit_price.quantize(Decimal("0.01"))
    if payload.category_id is not None:
        cat_exists = db.scalar(
            select(Category.id).where(
                Category.id == payload.category_id,
                Category.household_id == household.id,
            )
        )
        if cat_exists is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Category not found in this household",
            )
        item.category_id = payload.category_id

    if payload.is_purchased is not None:
        item.is_checked = payload.is_purchased
    elif payload.is_checked is not None:
        item.is_checked = payload.is_checked

    db.commit()
    db.refresh(item)
    refreshed = db.scalar(
        select(ShoppingListItem)
        .options(joinedload(ShoppingListItem.category))
        .where(ShoppingListItem.id == item.id)
    )
    return _serialize_list_item(refreshed)


@router.delete("/{list_id}/items/{item_id}")
def delete_shopping_list_item(
    list_id: int,
    item_id: int,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> dict[str, str]:
    """Remove an item from a shopping list."""
    _get_shopping_list_or_404(db, household.id, list_id)
    item = db.scalar(
        select(ShoppingListItem).where(
            ShoppingListItem.id == item_id,
            ShoppingListItem.shopping_list_id == list_id,
        )
    )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Shopping list item not found",
        )

    db.delete(item)
    db.commit()
    return {"detail": "Shopping list item removed"}


@router.post("/{list_id}/import-low-stock", response_model=ImportLowStockResponse)
def import_low_stock_items(
    list_id: int,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ImportLowStockResponse:
    """Import all low/out-of-stock household items into the shopping list without duplicates."""
    shopping_list = _get_shopping_list_or_404(db, household.id, list_id)

    existing_inv_ids = {
        item.inventory_item_id
        for item in shopping_list.items
        if item.inventory_item_id is not None
    }

    low_stock_items = db.scalars(
        select(InventoryItem)
        .where(
            InventoryItem.household_id == household.id,
            InventoryItem.is_deleted.is_(False),
            InventoryItem.current_quantity <= InventoryItem.min_threshold,
        )
        .order_by(InventoryItem.name.asc())
    ).all()

    added_count = 0
    skipped_count = 0
    for inv in low_stock_items:
        if inv.id in existing_inv_ids:
            skipped_count += 1
            continue

        desired_qty = max(
            Decimal("1"),
            (inv.min_threshold * Decimal("2")) - inv.current_quantity,
        )
        est_price = (
            inv.last_purchase_price
            if inv.last_purchase_price is not None
            else Decimal("0.00")
        )
        db.add(
            ShoppingListItem(
                shopping_list_id=shopping_list.id,
                inventory_item_id=inv.id,
                category_id=inv.category_id,
                name=inv.name,
                quantity=desired_qty,
                unit=inv.unit,
                estimated_unit_price=est_price.quantize(Decimal("0.01")),
                is_checked=False,
                added_by_user_id=current_user.id,
            )
        )
        added_count += 1

    db.commit()
    refreshed = _get_shopping_list_or_404(db, household.id, list_id)
    base = _serialize_shopping_list(db, household.id, refreshed)
    return ImportLowStockResponse(
        **base.model_dump(),
        added_count=added_count,
        skipped_count=skipped_count,
    )


@router.post("/{list_id}/checkout", response_model=ShoppingCheckoutResponse)
def checkout_shopping_list(
    list_id: int,
    payload: Optional[ShoppingCheckoutRequest] = Body(default=None),
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ShoppingCheckoutResponse:
    """Convert checked shopping list items into an atomic Purchase, restock inventory, and clear checked items."""
    checkout_meta = payload or ShoppingCheckoutRequest()
    shopping_list = _get_shopping_list_or_404(db, household.id, list_id)

    checked_items = [item for item in shopping_list.items if item.is_checked]
    if not checked_items:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No checked items selected for checkout",
        )

    purchase_payload = PurchaseCreateRequest(
        store_name=checkout_meta.store_name,
        purchase_date=checkout_meta.purchase_date,
        payment_method=checkout_meta.payment_method,
        paid_by_user_id=checkout_meta.paid_by_user_id,
        notes=checkout_meta.notes or f"Checkout from {shopping_list.name}",
        items=[
            PurchaseItemIn(
                inventory_item_id=item.inventory_item_id,
                category_id=item.category_id,
                item_name=item.name,
                quantity=item.quantity,
                unit=item.unit,
                unit_price=item.estimated_unit_price,
            )
            for item in checked_items
        ],
    )

    purchase = create_purchase_atomic(
        db,
        household=household,
        current_user=current_user,
        payload=purchase_payload,
        commit=False,
    )

    for item in checked_items:
        db.delete(item)

    db.commit()

    refreshed_list = _get_shopping_list_or_404(db, household.id, list_id)
    serialized_list = _serialize_shopping_list(db, household.id, refreshed_list)
    return ShoppingCheckoutResponse(
        purchase=serialize_purchase(purchase),
        remaining_items_count=serialized_list.item_count,
        shopping_list=serialized_list,
    )
