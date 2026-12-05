"""Atomic closed-loop purchase processing service."""

from collections import defaultdict
from decimal import Decimal
from typing import Dict, Optional

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.models.domain import (
    Category,
    Expense,
    Household,
    HouseholdMember,
    InventoryItem,
    InventoryTransaction,
    Purchase,
    PurchaseItem,
    TransactionType,
    User,
)
from app.schemas.budget_purchase import PurchaseCreateRequest, PurchaseItemOut, PurchaseOut
from app.services.budget_service import evaluate_budget_alerts
from app.services.notification_service import evaluate_item_alerts


def serialize_purchase(purchase: Purchase) -> PurchaseOut:
    """Serialize a Purchase ORM object with line items and category/payer names."""
    return PurchaseOut(
        id=purchase.id,
        household_id=purchase.household_id,
        paid_by_user_id=purchase.paid_by_user_id,
        paid_by_name=purchase.paid_by_user.full_name if purchase.paid_by_user else None,
        store_name=purchase.store_name,
        payment_method=purchase.payment_method,
        total_amount=purchase.total_amount,
        purchase_date=purchase.purchase_date,
        receipt_image_url=purchase.receipt_image_url,
        notes=purchase.notes,
        created_at=purchase.created_at,
        items=[
            PurchaseItemOut(
                id=line.id,
                inventory_item_id=line.inventory_item_id,
                category_id=line.category_id,
                category_name=line.category.name if line.category else None,
                item_name=line.item_name,
                quantity=line.quantity,
                unit=line.unit,
                unit_price=line.unit_price,
                line_total=line.line_total,
                expiry_date=line.expiry_date,
            )
            for line in purchase.items
        ],
    )


def create_purchase_atomic(
    db: Session,
    *,
    household: Household,
    current_user: User,
    payload: PurchaseCreateRequest,
    commit: bool = True,
) -> Purchase:
    """Atomically record a purchase, sync inventory stock & price history, create expenses, and evaluate budgets."""
    paid_by_user_id = payload.paid_by_user_id or current_user.id

    payer_member = db.scalar(
        select(HouseholdMember).where(
            HouseholdMember.household_id == household.id,
            HouseholdMember.user_id == paid_by_user_id,
        )
    )
    if payer_member is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="paid_by_user_id must belong to the current household",
        )

    inv_ids = {line.inventory_item_id for line in payload.items if line.inventory_item_id is not None}
    inv_map: Dict[int, InventoryItem] = {}
    if inv_ids:
        inv_rows = db.scalars(
            select(InventoryItem)
            .options(joinedload(InventoryItem.category))
            .where(
                InventoryItem.household_id == household.id,
                InventoryItem.is_deleted.is_(False),
                InventoryItem.id.in_(inv_ids),
            )
            .with_for_update()
        ).all()
        inv_map = {item.id: item for item in inv_rows}
        missing_inv = inv_ids - set(inv_map.keys())
        if missing_inv:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Inventory item(s) not found in household: {sorted(missing_inv)}",
            )

    cat_ids = {line.category_id for line in payload.items if line.category_id is not None}
    for inv_item in inv_map.values():
        if inv_item.category_id is not None:
            cat_ids.add(inv_item.category_id)

    cat_map: Dict[int, Category] = {}
    if cat_ids:
        cat_rows = db.scalars(
            select(Category).where(
                Category.household_id == household.id,
                Category.id.in_(cat_ids),
            )
        ).all()
        cat_map = {cat.id: cat for cat in cat_rows}
        requested_cat_ids = {line.category_id for line in payload.items if line.category_id is not None}
        missing_cats = requested_cat_ids - set(cat_map.keys())
        if missing_cats:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Category ID(s) not found in household: {sorted(missing_cats)}",
            )

    line_totals = [
        (line.quantity * line.unit_price).quantize(Decimal("0.01"))
        for line in payload.items
    ]
    total_amount = sum(line_totals, Decimal("0.00")).quantize(Decimal("0.01"))

    try:
        purchase = Purchase(
            household_id=household.id,
            paid_by_user_id=paid_by_user_id,
            store_name=payload.store_name,
            payment_method=payload.payment_method,
            total_amount=total_amount,
            purchase_date=payload.purchase_date,
            notes=payload.notes,
        )
        db.add(purchase)
        db.flush()

        spend_by_category: Dict[Optional[int], Decimal] = defaultdict(lambda: Decimal("0.00"))

        for line, line_total in zip(payload.items, line_totals):
            inv_item = inv_map.get(line.inventory_item_id) if line.inventory_item_id else None
            effective_category_id = (
                line.category_id
                if line.category_id is not None
                else (inv_item.category_id if inv_item is not None else None)
            )

            db.add(
                PurchaseItem(
                    purchase_id=purchase.id,
                    inventory_item_id=inv_item.id if inv_item is not None else None,
                    category_id=effective_category_id,
                    item_name=line.item_name,
                    quantity=line.quantity,
                    unit=line.unit,
                    unit_price=line.unit_price,
                    line_total=line_total,
                    expiry_date=line.expiry_date,
                )
            )

            if inv_item is not None:
                inv_item.current_quantity = inv_item.current_quantity + line.quantity
                inv_item.last_purchase_price = line.unit_price
                if line.expiry_date is not None:
                    inv_item.expiry_date = line.expiry_date

                db.add(
                    InventoryTransaction(
                        household_id=household.id,
                        item_id=inv_item.id,
                        user_id=current_user.id,
                        purchase_id=purchase.id,
                        transaction_type=TransactionType.PURCHASE_IN,
                        quantity_delta=line.quantity,
                        quantity_after=inv_item.current_quantity,
                        unit_price_snapshot=line.unit_price,
                        notes=f"Purchase at {payload.store_name}",
                    )
                )
                evaluate_item_alerts(db, household.id, inv_item)

            spend_by_category[effective_category_id] = (
                spend_by_category[effective_category_id] + line_total
            ).quantize(Decimal("0.01"))

        multi_category = len(spend_by_category) > 1
        for cat_id, cat_amount in spend_by_category.items():
            if cat_amount <= Decimal("0.00") and total_amount > Decimal("0.00"):
                continue
            cat_name = cat_map[cat_id].name if cat_id in cat_map else "General"
            expense_title = (
                f"{payload.store_name} - {cat_name}" if multi_category else payload.store_name
            )
            db.add(
                Expense(
                    household_id=household.id,
                    user_id=paid_by_user_id,
                    category_id=cat_id,
                    purchase_id=purchase.id,
                    title=expense_title,
                    amount=cat_amount,
                    expense_date=payload.purchase_date,
                    payment_method=payload.payment_method,
                    is_recurring=False,
                    notes=payload.notes,
                )
            )

        db.flush()
        evaluate_budget_alerts(
            db,
            household.id,
            payload.purchase_date.year,
            payload.purchase_date.month,
        )
        if commit:
            db.commit()
    except Exception:
        db.rollback()
        raise

    if not commit:
        db.flush()

    return db.scalar(
        select(Purchase)
        .options(
            joinedload(Purchase.paid_by_user),
            joinedload(Purchase.items).joinedload(PurchaseItem.category),
        )
        .where(Purchase.id == purchase.id)
    )
