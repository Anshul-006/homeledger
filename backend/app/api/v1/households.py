"""Household workspace demo data seeding endpoint."""

from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Dict, Tuple

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import get_current_household, get_current_user
from app.api.v1.auth import DEFAULT_CATEGORIES, DEFAULT_ROOMS
from app.core.database import get_db
from app.models.domain import (
    Budget,
    BudgetCategory,
    Category,
    Expense,
    Household,
    InventoryItem,
    InventoryTransaction,
    ItemCondition,
    ItemUnit,
    Notification,
    PaymentMethod,
    Purchase,
    PurchaseItem,
    Room,
    ShoppingList,
    ShoppingListItem,
    TransactionType,
    User,
)
from app.schemas.shopping_reports import DemoSeedResponse
from app.services.budget_service import evaluate_budget_alerts
from app.services.notification_service import evaluate_item_alerts

router = APIRouter(prefix="/api/v1/households", tags=["Households"])


def _shift_ym(year: int, month: int, offset: int) -> Tuple[int, int]:
    total = year * 12 + (month - 1) + offset
    return total // 12, (total % 12) + 1


def _ensure_rooms_and_categories(
    db: Session, household_id: int
) -> Tuple[Dict[str, Room], Dict[str, Category]]:
    """Ensure default rooms and categories exist and return lowercase-keyed maps."""
    rooms = db.scalars(select(Room).where(Room.household_id == household_id)).all()
    room_map = {r.name.lower(): r for r in rooms}
    for name, icon, desc in DEFAULT_ROOMS:
        if name.lower() not in room_map:
            r = Room(household_id=household_id, name=name, icon=icon, description=desc)
            db.add(r)
            db.flush()
            room_map[name.lower()] = r

    cats = db.scalars(select(Category).where(Category.household_id == household_id)).all()
    cat_map = {c.name.lower(): c for c in cats}
    for name, icon, perishable, alert_days, color in DEFAULT_CATEGORIES:
        if name.lower() not in cat_map:
            c = Category(
                household_id=household_id,
                name=name,
                icon=icon,
                is_perishable=perishable,
                default_expiry_alert_days=alert_days,
                color_hex=color,
            )
            db.add(c)
            db.flush()
            cat_map[name.lower()] = c

    return room_map, cat_map


@router.post("/seed-demo", response_model=DemoSeedResponse)
def seed_demo_workspace(
    household: Household = Depends(get_current_household),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> DemoSeedResponse:
    """Populate realistic Indian household inventory, budgets, 6-month history, shopping list, and alerts."""
    today = date.today()
    now_utc = datetime.now(timezone.utc)
    room_map, cat_map = _ensure_rooms_and_categories(db, household.id)

    existing_item_names = {
        name.lower()
        for name in db.scalars(
            select(InventoryItem.name).where(
                InventoryItem.household_id == household.id,
                InventoryItem.is_deleted.is_(False),
            )
        ).all()
    }

    demo_items_spec = [
        {
            "name": "Amul Taaza Toned Milk",
            "brand": "Amul",
            "barcode": "8901262010016",
            "room": "kitchen",
            "category": "groceries",
            "qty": Decimal("1"),
            "unit": ItemUnit.L,
            "min_threshold": Decimal("2"),
            "prev_price": Decimal("54.00"),
            "price": Decimal("58.00"),
            "val": Decimal("58.00"),
            "expiry": today + timedelta(days=2),
            "warranty": None,
            "condition": ItemCondition.NEW,
        },
        {
            "name": "Aashirvaad Whole Wheat Atta",
            "brand": "Aashirvaad",
            "barcode": "8901725121105",
            "room": "kitchen",
            "category": "groceries",
            "qty": Decimal("2"),
            "unit": ItemUnit.KG,
            "min_threshold": Decimal("3"),
            "prev_price": None,
            "price": Decimal("345.00"),
            "val": Decimal("690.00"),
            "expiry": today + timedelta(days=45),
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Fortune Sunlite Refined Oil",
            "brand": "Fortune",
            "barcode": "8901491101837",
            "room": "kitchen",
            "category": "groceries",
            "qty": Decimal("3"),
            "unit": ItemUnit.L,
            "min_threshold": Decimal("1"),
            "prev_price": Decimal("145.00"),
            "price": Decimal("165.00"),
            "val": Decimal("495.00"),
            "expiry": today + timedelta(days=90),
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Tata Sampann Toor Dal",
            "brand": "Tata Sampann",
            "barcode": "8904043901123",
            "room": "kitchen",
            "category": "groceries",
            "qty": Decimal("1"),
            "unit": ItemUnit.KG,
            "min_threshold": Decimal("2"),
            "prev_price": Decimal("170.00"),
            "price": Decimal("185.00"),
            "val": Decimal("185.00"),
            "expiry": today + timedelta(days=120),
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Nescafe Classic Instant Coffee",
            "brand": "Nescafe",
            "barcode": "8901058851234",
            "room": "kitchen",
            "category": "groceries",
            "qty": Decimal("0"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("1"),
            "prev_price": None,
            "price": Decimal("320.00"),
            "val": Decimal("0.00"),
            "expiry": None,
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Philips Air Fryer HD9252",
            "brand": "Philips",
            "barcode": "8710103965411",
            "room": "kitchen",
            "category": "electronics & appliances",
            "qty": Decimal("1"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("1"),
            "prev_price": None,
            "price": Decimal("7999.00"),
            "val": Decimal("7500.00"),
            "expiry": None,
            "warranty": today + timedelta(days=220),
            "condition": ItemCondition.GOOD,
        },
        {
            "name": 'LG 43" 4K Smart TV',
            "brand": "LG",
            "barcode": "8806091452108",
            "room": "living room",
            "category": "electronics & appliances",
            "qty": Decimal("1"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("1"),
            "prev_price": None,
            "price": Decimal("34990.00"),
            "val": Decimal("32000.00"),
            "expiry": None,
            "warranty": today + timedelta(days=18),
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Dyson V12 Cordless Vacuum",
            "brand": "Dyson",
            "barcode": "5025155068123",
            "room": "master bedroom",
            "category": "electronics & appliances",
            "qty": Decimal("1"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("1"),
            "prev_price": None,
            "price": Decimal("42900.00"),
            "val": Decimal("39000.00"),
            "expiry": None,
            "warranty": today + timedelta(days=150),
            "condition": ItemCondition.NEW,
        },
        {
            "name": "Dolo 650 Paracetamol",
            "brand": "Micro Labs",
            "barcode": "8906000123456",
            "room": "master bedroom",
            "category": "medicines",
            "qty": Decimal("2"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("1"),
            "prev_price": None,
            "price": Decimal("34.00"),
            "val": Decimal("68.00"),
            "expiry": today + timedelta(days=14),
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Sensodyne Fresh Mint Toothpaste",
            "brand": "Sensodyne",
            "barcode": "8901571010452",
            "room": "bathroom",
            "category": "personal care",
            "qty": Decimal("1"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("2"),
            "prev_price": None,
            "price": Decimal("135.00"),
            "val": Decimal("135.00"),
            "expiry": today + timedelta(days=180),
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
        {
            "name": "Dove Cream Beauty Bar (4-Pack)",
            "brand": "Dove",
            "barcode": "8901030876543",
            "room": "bathroom",
            "category": "personal care",
            "qty": Decimal("4"),
            "unit": ItemUnit.PCS,
            "min_threshold": Decimal("2"),
            "prev_price": None,
            "price": Decimal("280.00"),
            "val": Decimal("280.00"),
            "expiry": today + timedelta(days=240),
            "warranty": None,
            "condition": ItemCondition.NEW,
        },
        {
            "name": "Surf Excel Matic Liquid",
            "brand": "Surf Excel",
            "barcode": "8901030712345",
            "room": "utility balcony",
            "category": "cleaning supplies",
            "qty": Decimal("0.500"),
            "unit": ItemUnit.L,
            "min_threshold": Decimal("1"),
            "prev_price": Decimal("390.00"),
            "price": Decimal("420.00"),
            "val": Decimal("210.00"),
            "expiry": None,
            "warranty": None,
            "condition": ItemCondition.GOOD,
        },
    ]

    created_items: Dict[str, InventoryItem] = {}
    items_created = 0
    for spec in demo_items_spec:
        if spec["name"].lower() in existing_item_names:
            continue
        room_obj = room_map.get(spec["room"])
        cat_obj = cat_map.get(spec["category"])
        inv = InventoryItem(
            household_id=household.id,
            room_id=room_obj.id if room_obj else None,
            category_id=cat_obj.id if cat_obj else None,
            name=spec["name"],
            brand=spec["brand"],
            barcode=spec["barcode"],
            current_quantity=spec["qty"],
            unit=spec["unit"],
            min_threshold=spec["min_threshold"],
            last_purchase_price=spec["price"],
            estimated_current_value=spec["val"],
            expiry_date=spec["expiry"],
            warranty_end_date=spec["warranty"],
            condition=spec["condition"],
        )
        db.add(inv)
        db.flush()

        if spec["prev_price"] is not None:
            db.add(
                InventoryTransaction(
                    household_id=household.id,
                    item_id=inv.id,
                    user_id=current_user.id,
                    transaction_type=TransactionType.PURCHASE_IN,
                    quantity_delta=Decimal("2"),
                    quantity_after=Decimal("2"),
                    unit_price_snapshot=spec["prev_price"],
                    notes="Previous month purchase snapshot",
                    created_at=now_utc - timedelta(days=32),
                )
            )

        db.add(
            InventoryTransaction(
                household_id=household.id,
                item_id=inv.id,
                user_id=current_user.id,
                transaction_type=TransactionType.INITIAL,
                quantity_delta=spec["qty"],
                quantity_after=spec["qty"],
                unit_price_snapshot=spec["price"],
                notes="Demo seed initial stock",
                created_at=now_utc - timedelta(days=2),
            )
        )
        db.flush()
        db.refresh(inv)
        evaluate_item_alerts(db, household.id, inv)
        created_items[spec["name"]] = inv
        items_created += 1

    # Seed 6 months of budgets and realistic spending history
    budgets_created = 0
    purchases_created = 0
    expenses_created = 0

    groc_cat = cat_map["groceries"]
    util_cat = cat_map["utilities & bills"]
    care_cat = cat_map["personal care"]
    clean_cat = cat_map["cleaning supplies"]
    med_cat = cat_map["medicines"]
    elec_cat = cat_map["electronics & appliances"]

    monthly_allocations = [
        (groc_cat.id, Decimal("10000.00")),
        (util_cat.id, Decimal("5000.00")),
        (care_cat.id, Decimal("3000.00")),
        (clean_cat.id, Decimal("2000.00")),
        (med_cat.id, Decimal("2000.00")),
        (elec_cat.id, Decimal("3000.00")),
    ]

    historical_offsets = [
        (-5, Decimal("22000.00"), Decimal("19400.00")),
        (-4, Decimal("22000.00"), Decimal("21150.00")),
        (-3, Decimal("24000.00"), Decimal("23600.00")),
        (-2, Decimal("24000.00"), Decimal("20900.00")),
        (-1, Decimal("25000.00"), Decimal("24350.00")),
        (0, Decimal("25000.00"), Decimal("0.00")),
    ]

    for offset, plan_limit, hist_total in historical_offsets:
        y, m = _shift_ym(today.year, today.month, offset)
        existing_b = db.scalar(
            select(Budget).where(
                Budget.household_id == household.id,
                Budget.year == y,
                Budget.month == m,
            )
        )
        if existing_b is None:
            b = Budget(
                household_id=household.id,
                year=y,
                month=m,
                total_limit=plan_limit,
                notes="Monthly Indian household budget",
            )
            db.add(b)
            db.flush()
            for cat_id, alloc_amt in monthly_allocations:
                db.add(
                    BudgetCategory(
                        budget_id=b.id,
                        category_id=cat_id,
                        allocated_amount=alloc_amt,
                    )
                )
            budgets_created += 1

        if offset < 0:
            existing_exp = db.scalar(
                select(func.count(Expense.id)).where(
                    Expense.household_id == household.id,
                    Expense.expense_date >= date(y, m, 1),
                    Expense.expense_date < date(*_shift_ym(y, m, 1), 1),
                )
            )
            if not existing_exp:
                groc_amt = (hist_total * Decimal("0.45")).quantize(Decimal("0.01"))
                util_amt = (hist_total * Decimal("0.25")).quantize(Decimal("0.01"))
                care_amt = (hist_total * Decimal("0.15")).quantize(Decimal("0.01"))
                clean_amt = (hist_total - groc_amt - util_amt - care_amt).quantize(Decimal("0.01"))
                for title, cat_id, amt, day_num, recurring in [
                    ("BigBasket Monthly Groceries", groc_cat.id, groc_amt, 6, False),
                    ("BESCOM & Broadband Bills", util_cat.id, util_amt, 10, True),
                    ("Nykaa & Pharmacy Essentials", care_cat.id, care_amt, 14, False),
                    ("DMart Home Cleaning Run", clean_cat.id, clean_amt, 20, False),
                ]:
                    db.add(
                        Expense(
                            household_id=household.id,
                            user_id=current_user.id,
                            category_id=cat_id,
                            title=title,
                            amount=amt,
                            expense_date=date(y, m, day_num),
                            payment_method=PaymentMethod.UPI,
                            is_recurring=recurring,
                        )
                    )
                    expenses_created += 1

    # Seed current month realistic purchases & recurring expenses if empty
    cur_month_start = date(today.year, today.month, 1)
    next_y, next_m = _shift_ym(today.year, today.month, 1)
    cur_month_end = date(next_y, next_m, 1)
    cur_exp_count = db.scalar(
        select(func.count(Expense.id)).where(
            Expense.household_id == household.id,
            Expense.expense_date >= cur_month_start,
            Expense.expense_date < cur_month_end,
        )
    )
    if not cur_exp_count:
        p1_date = max(cur_month_start, today - timedelta(days=4))
        p1 = Purchase(
            household_id=household.id,
            paid_by_user_id=current_user.id,
            store_name="DMart Ready",
            payment_method=PaymentMethod.UPI,
            total_amount=Decimal("4280.00"),
            purchase_date=p1_date,
            notes="Monthly pantry & cleaning haul",
        )
        db.add(p1)
        db.flush()
        milk_item = created_items.get("Amul Taaza Toned Milk")
        oil_item = created_items.get("Fortune Sunlite Refined Oil")
        db.add_all(
            [
                PurchaseItem(
                    purchase_id=p1.id,
                    inventory_item_id=milk_item.id if milk_item else None,
                    category_id=groc_cat.id,
                    item_name="Amul Taaza Toned Milk & Dairy",
                    quantity=Decimal("10"),
                    unit=ItemUnit.L,
                    unit_price=Decimal("58.00"),
                    line_total=Decimal("580.00"),
                ),
                PurchaseItem(
                    purchase_id=p1.id,
                    inventory_item_id=oil_item.id if oil_item else None,
                    category_id=groc_cat.id,
                    item_name="Pantry Staples & Cooking Oil",
                    quantity=Decimal("1"),
                    unit=ItemUnit.PCS,
                    unit_price=Decimal("2860.00"),
                    line_total=Decimal("2860.00"),
                ),
                PurchaseItem(
                    purchase_id=p1.id,
                    category_id=clean_cat.id,
                    item_name="Laundry & Surface Cleaners",
                    quantity=Decimal("2"),
                    unit=ItemUnit.L,
                    unit_price=Decimal("420.00"),
                    line_total=Decimal("840.00"),
                ),
            ]
        )
        purchases_created += 1

        for title, cat_id, amt, exp_day, pm, rec, pid in [
            ("DMart Ready - Groceries", groc_cat.id, Decimal("3440.00"), p1_date, PaymentMethod.UPI, False, p1.id),
            ("DMart Ready - Cleaning Supplies", clean_cat.id, Decimal("840.00"), p1_date, PaymentMethod.UPI, False, p1.id),
            ("Electricity & Piped Gas", util_cat.id, Decimal("3250.00"), max(cur_month_start, today - timedelta(days=3)), PaymentMethod.NET_BANKING, True, None),
            ("Airtel Fiber Broadband", util_cat.id, Decimal("1199.00"), max(cur_month_start, today - timedelta(days=2)), PaymentMethod.CARD, True, None),
            ("Blinkit Fresh Produce", groc_cat.id, Decimal("2680.00"), max(cur_month_start, today - timedelta(days=1)), PaymentMethod.UPI, False, None),
            ("Apollo Pharmacy Refill", med_cat.id, Decimal("940.00"), today, PaymentMethod.UPI, False, None),
            ("Personal Care & Toiletries", care_cat.id, Decimal("1850.00"), today, PaymentMethod.CARD, False, None),
        ]:
            db.add(
                Expense(
                    household_id=household.id,
                    user_id=current_user.id,
                    category_id=cat_id,
                    purchase_id=pid,
                    title=title,
                    amount=amt,
                    expense_date=exp_day,
                    payment_method=pm,
                    is_recurring=rec,
                )
            )
            expenses_created += 1

    # Seed active shopping list if household has none
    shopping_list_items_created = 0
    existing_list = db.scalar(
        select(ShoppingList).where(ShoppingList.household_id == household.id)
    )
    if existing_list is None:
        slist = ShoppingList(
            household_id=household.id,
            name="Weekly Household Essentials",
            is_active=True,
            created_by_user_id=current_user.id,
        )
        db.add(slist)
        db.flush()

        for item_name, qty, unit, est_price, checked, cat_id in [
            ("Amul Taaza Toned Milk", Decimal("3"), ItemUnit.L, Decimal("58.00"), True, groc_cat.id),
            ("Nescafe Classic Instant Coffee", Decimal("1"), ItemUnit.PCS, Decimal("320.00"), True, groc_cat.id),
            ("Aashirvaad Whole Wheat Atta", Decimal("5"), ItemUnit.KG, Decimal("345.00"), False, groc_cat.id),
            ("Surf Excel Matic Liquid", Decimal("2"), ItemUnit.L, Decimal("420.00"), False, clean_cat.id),
        ]:
            inv_match = created_items.get(item_name)
            db.add(
                ShoppingListItem(
                    shopping_list_id=slist.id,
                    inventory_item_id=inv_match.id if inv_match else None,
                    category_id=cat_id,
                    name=item_name,
                    quantity=qty,
                    unit=unit,
                    estimated_unit_price=est_price,
                    is_checked=checked,
                    added_by_user_id=current_user.id,
                )
            )
            shopping_list_items_created += 1

    db.flush()
    evaluate_budget_alerts(db, household.id, today.year, today.month)
    db.commit()

    notif_count = db.scalar(
        select(func.count(Notification.id)).where(
            Notification.household_id == household.id,
            Notification.is_read.is_(False),
        )
    )

    return DemoSeedResponse(
        detail="Realistic Indian household demo workspace seeded successfully",
        items_created=items_created,
        budgets_created=budgets_created,
        purchases_created=purchases_created,
        expenses_created=expenses_created,
        shopping_list_items_created=shopping_list_items_created,
        notifications_count=int(notif_count or 0),
    )
