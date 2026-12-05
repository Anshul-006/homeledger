"""Monthly budget calculations, burn rate projections, and threshold alerts."""

import calendar
from datetime import date
from decimal import Decimal
from typing import Dict, List, Tuple

from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.models.domain import (
    Budget,
    BudgetCategory,
    Category,
    Expense,
    Notification,
    NotificationType,
)
from app.schemas.budget_purchase import BudgetCategoryStatusOut, BudgetSummaryOut
from app.services.notification_service import (
    _resolve_notifications,
    _upsert_unread_notification,
)


def _month_date_range(year: int, month: int) -> Tuple[date, date]:
    start = date(year, month, 1)
    end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    return start, end


def _classify_utilization(
    spent: Decimal,
    limit: Decimal,
    *,
    treat_zero_limit_as_unbudgeted: bool = False,
) -> Tuple[Decimal, Decimal, str]:
    """Return (remaining, utilization_pct, status) for a spend/limit pair."""
    remaining = (limit - spent).quantize(Decimal("0.01"))
    if limit <= Decimal("0"):
        pct = Decimal("0.00")
        if treat_zero_limit_as_unbudgeted:
            return remaining, pct, "SAFE"
        status = "EXCEEDED" if spent > Decimal("0") else "SAFE"
        return remaining, pct, status

    pct = ((spent / limit) * Decimal("100")).quantize(Decimal("0.01"))
    if pct > Decimal("100"):
        status = "EXCEEDED"
    elif pct >= Decimal("80"):
        status = "WARNING"
    else:
        status = "SAFE"
    return remaining, pct, status


def get_monthly_budget_summary(
    db: Session, household_id: int, year: int, month: int
) -> BudgetSummaryOut:
    """Compute monthly budget utilization, daily burn rate, and per-category status."""
    month_start, month_end = _month_date_range(year, month)
    days_in_month = calendar.monthrange(year, month)[1]
    today = date.today()

    if (year, month) == (today.year, today.month):
        elapsed_days = max(today.day, 1)
    elif (year, month) < (today.year, today.month):
        elapsed_days = days_in_month
    else:
        elapsed_days = 1

    total_spent_raw = db.scalar(
        select(func.coalesce(func.sum(Expense.amount), Decimal("0"))).where(
            Expense.household_id == household_id,
            Expense.expense_date >= month_start,
            Expense.expense_date < month_end,
        )
    )
    total_spent = Decimal(str(total_spent_raw or "0")).quantize(Decimal("0.01"))

    cat_spend_rows = db.execute(
        select(
            Expense.category_id,
            func.coalesce(func.sum(Expense.amount), Decimal("0")),
        )
        .where(
            Expense.household_id == household_id,
            Expense.category_id.is_not(None),
            Expense.expense_date >= month_start,
            Expense.expense_date < month_end,
        )
        .group_by(Expense.category_id)
    ).all()
    spent_by_cat: Dict[int, Decimal] = {
        cat_id: Decimal(str(amount)).quantize(Decimal("0.01"))
        for cat_id, amount in cat_spend_rows
    }

    budget = db.scalar(
        select(Budget)
        .options(joinedload(Budget.category_allocations))
        .where(
            Budget.household_id == household_id,
            Budget.year == year,
            Budget.month == month,
        )
    )

    alloc_by_cat: Dict[int, Decimal] = {}
    if budget is not None:
        alloc_by_cat = {
            alloc.category_id: Decimal(str(alloc.allocated_amount)).quantize(Decimal("0.01"))
            for alloc in budget.category_allocations
        }

    categories = db.scalars(
        select(Category)
        .where(Category.household_id == household_id)
        .order_by(Category.name.asc())
    ).all()

    category_statuses: List[BudgetCategoryStatusOut] = []
    for cat in categories:
        allocated = alloc_by_cat.get(cat.id, Decimal("0.00"))
        cat_spent = spent_by_cat.get(cat.id, Decimal("0.00"))
        cat_rem, cat_pct, cat_status = _classify_utilization(
            cat_spent, allocated, treat_zero_limit_as_unbudgeted=(allocated <= Decimal("0"))
        )
        category_statuses.append(
            BudgetCategoryStatusOut(
                category_id=cat.id,
                category_name=cat.name,
                color_hex=cat.color_hex,
                allocated=allocated,
                spent=cat_spent,
                remaining=cat_rem,
                utilization_pct=cat_pct,
                status=cat_status,
            )
        )

    has_budget = budget is not None
    total_limit = (
        Decimal(str(budget.total_limit)).quantize(Decimal("0.01"))
        if budget is not None
        else Decimal("0.00")
    )
    remaining_budget, utilization_pct, status_label = _classify_utilization(
        total_spent, total_limit, treat_zero_limit_as_unbudgeted=(not has_budget)
    )

    daily_burn_rate = (total_spent / Decimal(elapsed_days)).quantize(Decimal("0.01"))
    if (year, month) < (today.year, today.month):
        projected_month_end_spend = total_spent
    else:
        projected_month_end_spend = (daily_burn_rate * Decimal(days_in_month)).quantize(
            Decimal("0.01")
        )

    return BudgetSummaryOut(
        id=budget.id if budget else None,
        household_id=household_id,
        year=year,
        month=month,
        has_budget=has_budget,
        total_limit=total_limit,
        total_spent=total_spent,
        remaining_budget=remaining_budget,
        utilization_pct=utilization_pct,
        daily_burn_rate=daily_burn_rate,
        projected_month_end_spend=projected_month_end_spend,
        status=status_label,
        notes=budget.notes if budget else None,
        categories=category_statuses,
    )


def _sync_budget_threshold_alert(
    db: Session,
    *,
    household_id: int,
    entity_type: str,
    entity_id: int,
    label: str,
    utilization_pct: Decimal,
    spent: Decimal,
    limit: Decimal,
    period_label: str,
    generated: List[Notification],
) -> None:
    """Emit or resolve 80% WARNING and 100% EXCEEDED notifications for a budget target."""
    if limit <= Decimal("0"):
        return

    if utilization_pct >= Decimal("100"):
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type=entity_type,
            related_entity_id=entity_id,
            notification_types=[NotificationType.BUDGET_WARNING],
        )
        generated.append(
            _upsert_unread_notification(
                db,
                household_id=household_id,
                notification_type=NotificationType.BUDGET_EXCEEDED,
                title=f"Budget limit reached: {label}",
                message=(
                    f"{label} ({period_label}) reached {utilization_pct:g}% "
                    f"({spent:.2f} spent of {limit:.2f} limit)."
                ),
                related_entity_type=entity_type,
                related_entity_id=entity_id,
            )
        )
    elif utilization_pct >= Decimal("80"):
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type=entity_type,
            related_entity_id=entity_id,
            notification_types=[NotificationType.BUDGET_EXCEEDED],
        )
        generated.append(
            _upsert_unread_notification(
                db,
                household_id=household_id,
                notification_type=NotificationType.BUDGET_WARNING,
                title=f"Budget warning: {label}",
                message=(
                    f"{label} ({period_label}) is at {utilization_pct:g}% "
                    f"({spent:.2f} of {limit:.2f})."
                ),
                related_entity_type=entity_type,
                related_entity_id=entity_id,
            )
        )
    else:
        _resolve_notifications(
            db,
            household_id=household_id,
            related_entity_type=entity_type,
            related_entity_id=entity_id,
            notification_types=[NotificationType.BUDGET_WARNING, NotificationType.BUDGET_EXCEEDED],
        )


def evaluate_budget_alerts(
    db: Session, household_id: int, year: int, month: int
) -> List[Notification]:
    """Check monthly overall & category budgets and trigger 80%/100% alerts."""
    summary = get_monthly_budget_summary(db, household_id, year, month)
    if not summary.has_budget or summary.id is None:
        return []

    period_label = f"{year}-{month:02d}"
    generated: List[Notification] = []

    _sync_budget_threshold_alert(
        db,
        household_id=household_id,
        entity_type="budget",
        entity_id=summary.id,
        label="Monthly Household Budget",
        utilization_pct=summary.utilization_pct,
        spent=summary.total_spent,
        limit=summary.total_limit,
        period_label=period_label,
        generated=generated,
    )

    alloc_rows = db.scalars(
        select(BudgetCategory).where(BudgetCategory.budget_id == summary.id)
    ).all()
    alloc_id_by_cat = {row.category_id: row.id for row in alloc_rows}

    for cat in summary.categories:
        bc_id = alloc_id_by_cat.get(cat.category_id)
        if bc_id is None or cat.allocated <= Decimal("0"):
            continue
        _sync_budget_threshold_alert(
            db,
            household_id=household_id,
            entity_type="budget_category",
            entity_id=bc_id,
            label=f"{cat.category_name} Budget",
            utilization_pct=cat.utilization_pct,
            spent=cat.spent,
            limit=cat.allocated,
            period_label=period_label,
            generated=generated,
        )

    return generated
