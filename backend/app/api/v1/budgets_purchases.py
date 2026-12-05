"""Budgets, Atomic Purchases, Direct Expenses, and Split-Expense API endpoints."""

from datetime import date
from decimal import Decimal
from typing import Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.api.deps import get_current_household, get_current_user
from app.core.database import get_db
from app.models.domain import (
    Budget,
    BudgetCategory,
    Category,
    Expense,
    Household,
    HouseholdMember,
    Purchase,
    PurchaseItem,
    User,
)
from app.schemas.budget_purchase import (
    BudgetSummaryOut,
    BudgetUpsertRequest,
    ExpenseCreateRequest,
    ExpenseOut,
    ExpenseSplitSummaryOut,
    MemberSplitOut,
    PurchaseCreateRequest,
    PurchaseOut,
    SplitSettlementOut,
)
from app.services.budget_service import (
    _month_date_range,
    evaluate_budget_alerts,
    get_monthly_budget_summary,
)
from app.services.purchase_service import create_purchase_atomic, serialize_purchase

router = APIRouter(prefix="/api/v1")


def _serialize_expense(expense: Expense) -> ExpenseOut:
    return ExpenseOut(
        id=expense.id,
        household_id=expense.household_id,
        user_id=expense.user_id,
        paid_by_name=expense.user.full_name if expense.user else None,
        category_id=expense.category_id,
        category_name=expense.category.name if expense.category else None,
        category_color=expense.category.color_hex if expense.category else None,
        purchase_id=expense.purchase_id,
        store_name=expense.purchase.store_name if expense.purchase else None,
        title=expense.title,
        amount=expense.amount,
        expense_date=expense.expense_date,
        payment_method=expense.payment_method,
        is_recurring=expense.is_recurring,
        notes=expense.notes,
        created_at=expense.created_at,
    )


def _compute_settlements(members: List[MemberSplitOut]) -> List[SplitSettlementOut]:
    """Compute minimal greedy peer-to-peer transfers to balance net_balance."""
    debtors = [
        {"id": m.user_id, "name": m.full_name, "amt": (-m.net_balance)}
        for m in members
        if m.net_balance < Decimal("-0.01")
    ]
    creditors = [
        {"id": m.user_id, "name": m.full_name, "amt": m.net_balance}
        for m in members
        if m.net_balance > Decimal("0.01")
    ]
    debtors.sort(key=lambda x: x["amt"], reverse=True)
    creditors.sort(key=lambda x: x["amt"], reverse=True)

    settlements: List[SplitSettlementOut] = []
    i = j = 0
    while i < len(debtors) and j < len(creditors):
        d = debtors[i]
        c = creditors[j]
        transfer = min(d["amt"], c["amt"]).quantize(Decimal("0.01"))
        if transfer > Decimal("0.00"):
            settlements.append(
                SplitSettlementOut(
                    from_user_id=d["id"],
                    from_user_name=d["name"],
                    to_user_id=c["id"],
                    to_user_name=c["name"],
                    amount=transfer,
                )
            )
        d["amt"] = (d["amt"] - transfer).quantize(Decimal("0.01"))
        c["amt"] = (c["amt"] - transfer).quantize(Decimal("0.01"))
        if d["amt"] <= Decimal("0.01"):
            i += 1
        if c["amt"] <= Decimal("0.01"):
            j += 1
    return settlements


@router.get("/budgets/current", response_model=BudgetSummaryOut, tags=["Budgets"])
def get_current_budget(
    year: Optional[int] = Query(default=None, ge=2000, le=2100),
    month: Optional[int] = Query(default=None, ge=1, le=12),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> BudgetSummaryOut:
    """View monthly budget utilization, burn rate, and per-category breakdown."""
    today = date.today()
    target_year = year or today.year
    target_month = month or today.month
    return get_monthly_budget_summary(db, household.id, target_year, target_month)


@router.post("/budgets", response_model=BudgetSummaryOut, tags=["Budgets"])
def upsert_budget(
    payload: BudgetUpsertRequest,
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> BudgetSummaryOut:
    """Create or update a monthly budget and its category-wise allocations."""
    if payload.category_allocations:
        cat_ids = {a.category_id for a in payload.category_allocations}
        valid_ids = set(
            db.scalars(
                select(Category.id).where(
                    Category.household_id == household.id,
                    Category.id.in_(cat_ids),
                )
            ).all()
        )
        missing = cat_ids - valid_ids
        if missing:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Category ID(s) not found in household: {sorted(missing)}",
            )

    budget = db.scalar(
        select(Budget)
        .options(joinedload(Budget.category_allocations))
        .where(
            Budget.household_id == household.id,
            Budget.year == payload.year,
            Budget.month == payload.month,
        )
    )

    if budget is None:
        budget = Budget(
            household_id=household.id,
            year=payload.year,
            month=payload.month,
            total_limit=payload.total_limit,
            notes=payload.notes,
        )
        db.add(budget)
        db.flush()
    else:
        budget.total_limit = payload.total_limit
        budget.notes = payload.notes
        budget.category_allocations.clear()
        db.flush()

    for alloc in payload.category_allocations:
        db.add(
            BudgetCategory(
                budget_id=budget.id,
                category_id=alloc.category_id,
                allocated_amount=alloc.allocated_amount,
            )
        )

    db.flush()
    evaluate_budget_alerts(db, household.id, payload.year, payload.month)
    db.commit()

    return get_monthly_budget_summary(db, household.id, payload.year, payload.month)


@router.get("/purchases", response_model=List[PurchaseOut], tags=["Purchases"])
def list_purchases(
    month: Optional[int] = Query(default=None, ge=1, le=12),
    year: Optional[int] = Query(default=None, ge=2000, le=2100),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[PurchaseOut]:
    """List household purchase receipts with line items."""
    stmt = (
        select(Purchase)
        .options(
            joinedload(Purchase.paid_by_user),
            joinedload(Purchase.items).joinedload(PurchaseItem.category),
        )
        .where(Purchase.household_id == household.id)
    )

    if year is not None and month is not None:
        start, end = _month_date_range(year, month)
        stmt = stmt.where(Purchase.purchase_date >= start, Purchase.purchase_date < end)
    elif year is not None:
        stmt = stmt.where(
            Purchase.purchase_date >= date(year, 1, 1),
            Purchase.purchase_date < date(year + 1, 1, 1),
        )

    purchases = db.scalars(
        stmt.order_by(Purchase.purchase_date.desc(), Purchase.id.desc())
    ).unique().all()
    return [serialize_purchase(p) for p in purchases]


@router.post(
    "/purchases",
    response_model=PurchaseOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Purchases"],
)
def create_purchase(
    payload: PurchaseCreateRequest,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PurchaseOut:
    """Atomically save purchase receipt, increment inventory stock, record expenses, and check budgets."""
    purchase = create_purchase_atomic(
        db, household=household, current_user=current_user, payload=payload
    )
    return serialize_purchase(purchase)


@router.get("/expenses", response_model=List[ExpenseOut], tags=["Expenses"])
def list_expenses(
    month: Optional[int] = Query(default=None, ge=1, le=12),
    year: Optional[int] = Query(default=None, ge=2000, le=2100),
    category_id: Optional[int] = Query(default=None, gt=0),
    paid_by_user_id: Optional[int] = Query(default=None, gt=0),
    is_recurring: Optional[bool] = Query(default=None),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> List[ExpenseOut]:
    """List all household expenses (both direct bills and purchase-synced entries)."""
    stmt = (
        select(Expense)
        .options(
            joinedload(Expense.user),
            joinedload(Expense.category),
            joinedload(Expense.purchase),
        )
        .where(Expense.household_id == household.id)
    )

    if month is not None and year is None:
        year = date.today().year

    if year is not None and month is not None:
        start, end = _month_date_range(year, month)
        stmt = stmt.where(Expense.expense_date >= start, Expense.expense_date < end)
    elif year is not None:
        stmt = stmt.where(
            Expense.expense_date >= date(year, 1, 1),
            Expense.expense_date < date(year + 1, 1, 1),
        )

    if category_id is not None:
        stmt = stmt.where(Expense.category_id == category_id)
    if paid_by_user_id is not None:
        stmt = stmt.where(Expense.user_id == paid_by_user_id)
    if is_recurring is not None:
        stmt = stmt.where(Expense.is_recurring.is_(is_recurring))

    expenses = db.scalars(
        stmt.order_by(Expense.expense_date.desc(), Expense.id.desc())
    ).all()
    return [_serialize_expense(e) for e in expenses]


@router.post(
    "/expenses",
    response_model=ExpenseOut,
    status_code=status.HTTP_201_CREATED,
    tags=["Expenses"],
)
def create_expense(
    payload: ExpenseCreateRequest,
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExpenseOut:
    """Log a direct non-inventory expense or recurring bill and update budget alerts."""
    paid_by_user_id = payload.paid_by_user_id or current_user.id

    payer_member = db.scalar(
        select(HouseholdMember.id).where(
            HouseholdMember.household_id == household.id,
            HouseholdMember.user_id == paid_by_user_id,
        )
    )
    if payer_member is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="paid_by_user_id must belong to the current household",
        )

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

    expense = Expense(
        household_id=household.id,
        user_id=paid_by_user_id,
        category_id=payload.category_id,
        title=payload.title,
        amount=payload.amount.quantize(Decimal("0.01")),
        expense_date=payload.expense_date,
        payment_method=payload.payment_method,
        is_recurring=payload.is_recurring,
        notes=payload.notes,
    )
    db.add(expense)
    db.flush()

    evaluate_budget_alerts(
        db, household.id, payload.expense_date.year, payload.expense_date.month
    )
    db.commit()

    refreshed = db.scalar(
        select(Expense)
        .options(
            joinedload(Expense.user),
            joinedload(Expense.category),
            joinedload(Expense.purchase),
        )
        .where(Expense.id == expense.id)
    )
    return _serialize_expense(refreshed)


@router.get(
    "/expenses/split-summary",
    response_model=ExpenseSplitSummaryOut,
    tags=["Expenses"],
)
def get_expense_split_summary(
    year: Optional[int] = Query(default=None, ge=2000, le=2100),
    month: Optional[int] = Query(default=None, ge=1, le=12),
    household: Household = Depends(get_current_household),
    db: Session = Depends(get_db),
) -> ExpenseSplitSummaryOut:
    """Calculate member-wise total paid vs. equal share and suggested settlements."""
    memberships = db.scalars(
        select(HouseholdMember)
        .options(joinedload(HouseholdMember.user))
        .where(HouseholdMember.household_id == household.id)
        .order_by(HouseholdMember.joined_at.asc(), HouseholdMember.id.asc())
    ).all()

    spend_stmt = select(
        Expense.user_id,
        func.coalesce(func.sum(Expense.amount), Decimal("0")),
    ).where(Expense.household_id == household.id)

    if month is not None and year is None:
        year = date.today().year

    if year is not None and month is not None:
        start, end = _month_date_range(year, month)
        spend_stmt = spend_stmt.where(
            Expense.expense_date >= start, Expense.expense_date < end
        )
    elif year is not None:
        spend_stmt = spend_stmt.where(
            Expense.expense_date >= date(year, 1, 1),
            Expense.expense_date < date(year + 1, 1, 1),
        )

    paid_rows = db.execute(spend_stmt.group_by(Expense.user_id)).all()
    paid_by_user: Dict[int, Decimal] = {
        uid: Decimal(str(amt)).quantize(Decimal("0.01"))
        for uid, amt in paid_rows
        if uid is not None
    }

    member_count = len(memberships)
    total_spend = sum(
        (paid_by_user.get(m.user_id, Decimal("0.00")) for m in memberships),
        Decimal("0.00"),
    ).quantize(Decimal("0.01"))

    per_person_share = (
        (total_spend / Decimal(member_count)).quantize(Decimal("0.01"))
        if member_count > 0
        else Decimal("0.00")
    )

    member_splits: List[MemberSplitOut] = []
    for m in memberships:
        paid = paid_by_user.get(m.user_id, Decimal("0.00"))
        net = (paid - per_person_share).quantize(Decimal("0.01"))
        member_splits.append(
            MemberSplitOut(
                user_id=m.user.id,
                full_name=m.user.full_name,
                email=m.user.email,
                role=m.role.value,
                total_paid=paid,
                equal_share=per_person_share,
                net_balance=net,
            )
        )

    settlements = _compute_settlements(member_splits)

    return ExpenseSplitSummaryOut(
        household_id=household.id,
        year=year,
        month=month,
        total_spend=total_spend,
        member_count=member_count,
        per_person_share=per_person_share,
        members=member_splits,
        settlements=settlements,
    )
