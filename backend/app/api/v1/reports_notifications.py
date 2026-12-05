"""Dashboard KPIs, Analytics engine, and Notifications endpoints."""

import calendar
from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Dict, List, Optional, Tuple

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_current_household
from app.api.v1.budgets_purchases import _serialize_expense
from app.api.v1.inventory import _serialize_item
from app.core.database import get_db
from app.models.domain import (
    Budget,
    Expense,
    Household,
    InventoryItem,
    InventoryTransaction,
    Notification,
    Room,
)
from app.schemas.shopping_reports import (
    AnalyticsReportOut,
    CategorySpendingPoint,
    DashboardReportOut,
    MonthlyTrendPoint,
    NotificationOut,
    PriceHikeOut,
    RoomValuationPoint,
)
from app.services.budget_service import get_monthly_budget_summary

router = APIRouter(prefix="/api/v1")


def _shift_year_month(year: int, month: int, offset: int) -> Tuple[int, int]:
    """Shift (year, month) by a signed month offset."""
    total_months = year * 12 + (month - 1) + offset
    new_year = total_months // 12
    new_month = (total_months % 12) + 1
    return new_year, new_month


@router.get("/reports/dashboard", response_model=DashboardReportOut, tags=["Reports"])
def get_dashboard_report(
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> DashboardReportOut:
    """Return all Dashboard KPIs, urgent action lists, and recent expenses in one request."""
    items = db.scalars(
        select(InventoryItem)
        .options(joinedload(InventoryItem.room), joinedload(InventoryItem.category))
        .where(
            InventoryItem.household_id == household.id,
            InventoryItem.is_deleted.is_(False),
        )
    ).all()

    total_inventory_value = Decimal("0.00")
    serialized_items = []
    for item in items:
        if item.estimated_current_value is not None:
            val = Decimal(str(item.estimated_current_value))
        elif item.last_purchase_price is not None:
            val = Decimal(str(item.current_quantity)) * Decimal(str(item.last_purchase_price))
        else:
            val = Decimal("0.00")
        total_inventory_value += val
        serialized_items.append(_serialize_item(item))

    low_stock_items = sorted(
        [i for i in serialized_items if i.stock_status in ("low_stock", "out_of_stock")],
        key=lambda x: (x.current_quantity, x.name.lower()),
    )
    expiring_soon_items = sorted(
        [i for i in serialized_items if i.expiry_status in ("expiring_soon", "expired")],
        key=lambda x: (x.expiry_date or date.max, x.name.lower()),
    )
    warranty_expiring_items = sorted(
        [i for i in serialized_items if i.warranty_status == "expiring_soon"],
        key=lambda x: (x.warranty_end_date or date.max, x.name.lower()),
    )

    today = date.today()
    budget_summary = get_monthly_budget_summary(db, household.id, today.year, today.month)

    unread_count = db.scalar(
        select(func.count(Notification.id)).where(
            Notification.household_id == household.id,
            Notification.is_read.is_(False),
        )
    )

    recent_expense_rows = db.scalars(
        select(Expense)
        .options(
            joinedload(Expense.user),
            joinedload(Expense.category),
            joinedload(Expense.purchase),
        )
        .where(Expense.household_id == household.id)
        .order_by(Expense.expense_date.desc(), Expense.id.desc())
        .limit(8)
    ).all()

    return DashboardReportOut(
        household_id=household.id,
        currency_symbol=household.currency_symbol,
        total_items=len(serialized_items),
        total_inventory_value=total_inventory_value.quantize(Decimal("0.01")),
        monthly_budget=budget_summary.total_limit,
        monthly_spent=budget_summary.total_spent,
        remaining_budget=budget_summary.remaining_budget,
        utilization_pct=budget_summary.utilization_pct,
        budget_status=budget_summary.status,
        unread_notifications_count=int(unread_count or 0),
        low_stock_items=low_stock_items,
        expiring_soon_items=expiring_soon_items,
        warranty_expiring_items=warranty_expiring_items,
        recent_expenses=[_serialize_expense(e) for e in recent_expense_rows],
    )


@router.get("/reports/analytics", response_model=AnalyticsReportOut, tags=["Reports"])
def get_analytics_report(
    year: Optional[int] = Query(default=None, ge=2000, le=2100),
    month: Optional[int] = Query(default=None, ge=1, le=12),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> AnalyticsReportOut:
    """Return chart-ready analytics for category spending, 6-month trend, room valuation, and price hikes."""
    today = date.today()
    target_year = year or today.year
    target_month = month or today.month

    # 1. Category spending for Donut chart
    budget_summary = get_monthly_budget_summary(db, household.id, target_year, target_month)
    total_cat_spend = sum(
        (c.spent for c in budget_summary.categories), Decimal("0.00")
    )
    category_spending = sorted(
        [
            CategorySpendingPoint(
                category_id=c.category_id,
                category_name=c.category_name,
                color_hex=c.color_hex,
                spent=c.spent,
                allocated=c.allocated,
                percentage=(
                    ((c.spent / total_cat_spend) * Decimal("100")).quantize(Decimal("0.01"))
                    if total_cat_spend > Decimal("0")
                    else Decimal("0.00")
                ),
            )
            for c in budget_summary.categories
        ],
        key=lambda x: x.spent,
        reverse=True,
    )

    # 2. Last 6 months planned vs actual trend
    months_window = [_shift_year_month(target_year, target_month, offset) for offset in range(-5, 1)]
    first_y, first_m = months_window[0]
    next_y, next_m = _shift_year_month(target_year, target_month, 1)
    window_start = date(first_y, first_m, 1)
    window_end = date(next_y, next_m, 1)

    budgets = db.scalars(
        select(Budget).where(Budget.household_id == household.id)
    ).all()
    budget_by_ym: Dict[Tuple[int, int], Decimal] = {
        (b.year, b.month): Decimal(str(b.total_limit)).quantize(Decimal("0.01"))
        for b in budgets
    }

    expense_rows = db.execute(
        select(Expense.expense_date, Expense.amount).where(
            Expense.household_id == household.id,
            Expense.expense_date >= window_start,
            Expense.expense_date < window_end,
        )
    ).all()
    spend_by_ym: Dict[Tuple[int, int], Decimal] = defaultdict(lambda: Decimal("0.00"))
    for exp_date, amt in expense_rows:
        ym = (exp_date.year, exp_date.month)
        spend_by_ym[ym] = (spend_by_ym[ym] + Decimal(str(amt))).quantize(Decimal("0.01"))

    monthly_trend = [
        MonthlyTrendPoint(
            year=y,
            month=m,
            label=f"{calendar.month_abbr[m]} {y}",
            planned_budget=budget_by_ym.get((y, m), Decimal("0.00")),
            actual_spent=spend_by_ym.get((y, m), Decimal("0.00")),
        )
        for y, m in months_window
    ]

    # 3. Room valuation
    rooms = db.scalars(
        select(Room).where(Room.household_id == household.id).order_by(Room.name.asc())
    ).all()

    items = db.scalars(
        select(InventoryItem).where(
            InventoryItem.household_id == household.id,
            InventoryItem.is_deleted.is_(False),
        )
    ).all()

    room_counts: Dict[Optional[int], int] = defaultdict(int)
    room_values: Dict[Optional[int], Decimal] = defaultdict(lambda: Decimal("0.00"))
    for item in items:
        if item.estimated_current_value is not None:
            val = Decimal(str(item.estimated_current_value))
        elif item.last_purchase_price is not None:
            val = Decimal(str(item.current_quantity)) * Decimal(str(item.last_purchase_price))
        else:
            val = Decimal("0.00")
        room_counts[item.room_id] += 1
        room_values[item.room_id] = (room_values[item.room_id] + val).quantize(Decimal("0.01"))

    room_valuation: List[RoomValuationPoint] = [
        RoomValuationPoint(
            room_id=r.id,
            room_name=r.name,
            item_count=room_counts.get(r.id, 0),
            total_value=room_values.get(r.id, Decimal("0.00")),
        )
        for r in rooms
    ]
    if room_counts.get(None, 0) > 0:
        room_valuation.append(
            RoomValuationPoint(
                room_id=None,
                room_name="Unassigned",
                item_count=room_counts[None],
                total_value=room_values[None],
            )
        )
    room_valuation.sort(key=lambda x: x.total_value, reverse=True)

    # 4. Top price hikes (latest unit price vs immediately preceding recorded unit price)
    price_tx_rows = db.scalars(
        select(InventoryTransaction)
        .options(joinedload(InventoryTransaction.item))
        .where(
            InventoryTransaction.household_id == household.id,
            InventoryTransaction.unit_price_snapshot.is_not(None),
        )
        .order_by(InventoryTransaction.created_at.asc(), InventoryTransaction.id.asc())
    ).all()

    history_by_item: Dict[int, List[InventoryTransaction]] = defaultdict(list)
    for tx in price_tx_rows:
        if tx.item is not None and not tx.item.is_deleted:
            history_by_item[tx.item_id].append(tx)

    top_price_hikes: List[PriceHikeOut] = []
    for item_id, tx_list in history_by_item.items():
        if len(tx_list) < 2:
            continue
        prev_tx = tx_list[-2]
        latest_tx = tx_list[-1]
        prev_price = Decimal(str(prev_tx.unit_price_snapshot)).quantize(Decimal("0.01"))
        latest_price = Decimal(str(latest_tx.unit_price_snapshot)).quantize(Decimal("0.01"))
        if latest_price > prev_price and prev_price > Decimal("0.00"):
            diff = (latest_price - prev_price).quantize(Decimal("0.01"))
            pct = ((diff / prev_price) * Decimal("100")).quantize(Decimal("0.01"))
            inv = latest_tx.item
            unit_val = inv.unit.value if hasattr(inv.unit, "value") else str(inv.unit)
            top_price_hikes.append(
                PriceHikeOut(
                    item_id=inv.id,
                    item_name=inv.name,
                    unit=unit_val,
                    previous_price=prev_price,
                    latest_price=latest_price,
                    price_increase=diff,
                    pct_increase=pct,
                    last_recorded_at=latest_tx.created_at,
                )
            )

    top_price_hikes.sort(key=lambda x: (x.pct_increase, x.price_increase), reverse=True)

    return AnalyticsReportOut(
        household_id=household.id,
        year=target_year,
        month=target_month,
        category_spending=category_spending,
        monthly_trend=monthly_trend,
        room_valuation=room_valuation,
        top_price_hikes=top_price_hikes,
    )


@router.get("/notifications", response_model=List[NotificationOut], tags=["Notifications"])
def list_notifications(
    unread_only: bool = Query(default=False),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[NotificationOut]:
    """List household alerts ordered by unread status and newest first."""
    stmt = select(Notification).where(Notification.household_id == household.id)
    if unread_only:
        stmt = stmt.where(Notification.is_read.is_(False))

    notifications = db.scalars(
        stmt.order_by(
            Notification.is_read.asc(),
            Notification.created_at.desc(),
            Notification.id.desc(),
        )
    ).all()
    return [NotificationOut.model_validate(n) for n in notifications]


@router.patch(
    "/notifications/{notification_id}/read",
    response_model=NotificationOut,
    tags=["Notifications"],
)
def mark_notification_read(
    notification_id: int,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> NotificationOut:
    """Mark a single notification as read."""
    notif = db.scalar(
        select(Notification).where(
            Notification.id == notification_id,
            Notification.household_id == household.id,
        )
    )
    if notif is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Notification not found",
        )

    notif.is_read = True
    db.commit()
    db.refresh(notif)
    return NotificationOut.model_validate(notif)


@router.post("/notifications/read-all", tags=["Notifications"])
def mark_all_notifications_read(
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> dict[str, int]:
    """Mark all unread household notifications as read."""
    result = db.execute(
        update(Notification)
        .where(
            Notification.household_id == household.id,
            Notification.is_read.is_(False),
        )
        .values(is_read=True)
    )
    db.commit()
    return {"updated_count": int(result.rowcount or 0)}
