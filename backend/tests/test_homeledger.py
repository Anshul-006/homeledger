"""Comprehensive end-to-end API tests for HomeLedger."""

from datetime import date, timedelta
from decimal import Decimal
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.core.config import settings
from app.models.domain import Category, Notification, Room


def test_health_and_frontend_serving(client: TestClient) -> None:
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["status"] == "ok"

    landing = client.get("/")
    assert landing.status_code == 200
    assert "HomeLedger" in landing.text

    dash = client.get("/dashboard.html")
    assert dash.status_code == 200


def test_register_seeding_login_and_profile(
    client: TestClient,
    register_user,
    db_session_factory: sessionmaker[Session],
) -> None:
    reg = register_user()
    hh_id = reg["household"]["id"]

    with db_session_factory() as db:
        rooms = db.scalars(select(Room).where(Room.household_id == hh_id)).all()
        cats = db.scalars(select(Category).where(Category.household_id == hh_id)).all()
        assert len(rooms) == 5
        assert len(cats) == 6

    dup = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Duplicate",
            "email": "ANSHUL@example.com",
            "password": "password123",
            "household_name": "Dup Home",
        },
    )
    assert dup.status_code == 409

    short_pw = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Short",
            "email": "short@example.com",
            "password": "123",
            "household_name": "Short Home",
        },
    )
    assert short_pw.status_code == 422

    login = client.post(
        "/api/v1/auth/login",
        json={"email": "anshul@example.com", "password": "password123"},
    )
    assert login.status_code == 200
    assert len(login.json()["households"]) == 1

    upd = client.put(
        "/api/v1/users/me",
        headers=reg["headers"],
        json={"full_name": "Anshul S.", "currency_symbol": "$"},
    )
    assert upd.status_code == 200
    assert upd.json()["full_name"] == "Anshul S."
    assert upd.json()["active_household"]["currency_symbol"] == "$"
    assert upd.json()["active_household"]["currency_code"] == "USD"


def test_household_isolation_and_member_invite(client: TestClient, register_user) -> None:
    owner = register_user(email="owner@example.com", household_name="Home One")
    other = register_user(
        full_name="Priya Verma",
        email="priya@example.com",
        household_name="Home Two",
    )
    hh1_id = owner["household"]["id"]

    forbid = client.get(
        "/api/v1/households/members",
        headers={
            "Authorization": f"Bearer {other['access_token']}",
            "X-Household-ID": str(hh1_id),
        },
    )
    assert forbid.status_code == 403

    inv = client.post(
        f"/api/v1/households/{hh1_id}/members",
        headers=owner["headers"],
        json={"email": "priya@example.com", "role": "MEMBER"},
    )
    assert inv.status_code == 201

    members = client.get(
        "/api/v1/households/members",
        headers={
            "Authorization": f"Bearer {other['access_token']}",
            "X-Household-ID": str(hh1_id),
        },
    )
    assert members.status_code == 200
    assert len(members.json()) == 2


def test_inventory_crud_filters_stepper_and_alerts(
    client: TestClient,
    register_user,
    db_session_factory: sessionmaker[Session],
) -> None:
    reg = register_user(email="inv@example.com")
    headers = reg["headers"]
    hh_id = reg["household"]["id"]

    rooms = client.get("/api/v1/rooms", headers=headers).json()
    cats = client.get("/api/v1/categories", headers=headers).json()
    kitchen = next(r for r in rooms if r["name"] == "Kitchen")
    groceries = next(c for c in cats if c["name"] == "Groceries")

    bad_neg = client.post(
        "/api/v1/inventory",
        headers=headers,
        json={"name": "Invalid", "current_quantity": -1, "unit": "pcs"},
    )
    assert bad_neg.status_code == 422

    today = date.today()
    created = client.post(
        "/api/v1/inventory",
        headers=headers,
        json={
            "name": "Amul Gold Milk",
            "brand": "Amul",
            "barcode": "8901262010016",
            "room_id": kitchen["id"],
            "category_id": groceries["id"],
            "current_quantity": 4,
            "unit": "L",
            "min_threshold": 2,
            "last_purchase_price": 66.00,
            "estimated_current_value": 264.00,
            "expiry_date": (today + timedelta(days=3)).isoformat(),
            "warranty_end_date": (today + timedelta(days=15)).isoformat(),
        },
    )
    assert created.status_code == 201
    item = created.json()
    assert item["stock_status"] == "in_stock"
    assert item["expiry_status"] == "expiring_soon"
    assert item["warranty_status"] == "expiring_soon"

    assert len(client.get("/api/v1/inventory?search=8901262010016", headers=headers).json()) == 1
    assert len(client.get("/api/v1/inventory?expiry_status=expiring_soon", headers=headers).json()) == 1

    # Consume 2L -> Low Stock
    adj = client.patch(
        f"/api/v1/inventory/{item['id']}/stock",
        headers=headers,
        json={"transaction_type": "CONSUMED_OUT", "quantity": 2},
    )
    assert adj.status_code == 200
    assert adj.json()["stock_status"] == "low_stock"

    # Over-consume -> 400
    over = client.patch(
        f"/api/v1/inventory/{item['id']}/stock",
        headers=headers,
        json={"transaction_type": "CONSUMED_OUT", "quantity": 5},
    )
    assert over.status_code == 400

    # Upload valid PNG and clean up file afterwards
    png_bytes = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32
    up_ok = client.post(
        f"/api/v1/inventory/{item['id']}/image",
        headers=headers,
        files={"file": ("milk.png", png_bytes, "image/png")},
    )
    assert up_ok.status_code == 200
    uploaded_name = Path(up_ok.json()["image_url"]).name
    uploaded_path = settings.UPLOAD_DIR / uploaded_name
    assert uploaded_path.exists()
    uploaded_path.unlink()

    with db_session_factory() as db:
        unread = db.scalars(
            select(Notification).where(
                Notification.household_id == hh_id,
                Notification.related_entity_id == item["id"],
                Notification.is_read.is_(False),
            )
        ).all()
        assert sorted(n.notification_type.value for n in unread) == [
            "EXPIRY_SOON",
            "LOW_STOCK",
            "WARRANTY_EXPIRY",
        ]

    # Soft delete
    assert client.delete(f"/api/v1/inventory/{item['id']}", headers=headers).status_code == 200
    assert client.get(f"/api/v1/inventory/{item['id']}", headers=headers).status_code == 404


def test_closed_loop_purchase_budget_and_split_math(client: TestClient, register_user) -> None:
    owner = register_user(email="bowner@example.com", household_name="Split Home")
    roommate = register_user(
        full_name="Rohan",
        email="rohan@example.com",
        household_name="Rohan Home",
    )
    hh_id = owner["household"]["id"]
    h1 = owner["headers"]

    client.post(
        f"/api/v1/households/{hh_id}/members",
        headers=h1,
        json={"email": "rohan@example.com", "role": "MEMBER"},
    )

    cats = client.get("/api/v1/categories", headers=h1).json()
    groceries = next(c for c in cats if c["name"] == "Groceries")
    utilities = next(c for c in cats if c["name"] == "Utilities & Bills")

    milk = client.post(
        "/api/v1/inventory",
        headers=h1,
        json={
            "name": "Milk",
            "category_id": groceries["id"],
            "current_quantity": 0,
            "unit": "L",
            "min_threshold": 2,
        },
    ).json()

    today = date.today()
    client.post(
        "/api/v1/budgets",
        headers=h1,
        json={
            "year": today.year,
            "month": today.month,
            "total_limit": 1000.00,
            "category_allocations": [
                {"category_id": groceries["id"], "allocated_amount": 500.00},
                {"category_id": utilities["id"], "allocated_amount": 500.00},
            ],
        },
    )

    p = client.post(
        "/api/v1/purchases",
        headers=h1,
        json={
            "store_name": "Blinkit",
            "purchase_date": today.isoformat(),
            "payment_method": "UPI",
            "paid_by_user_id": roommate["user"]["id"],
            "items": [
                {
                    "inventory_item_id": milk["id"],
                    "item_name": "Milk",
                    "quantity": 4,
                    "unit": "L",
                    "unit_price": 70.00,
                }
            ],
        },
    )
    assert p.status_code == 201
    assert Decimal(str(p.json()["total_amount"])) == Decimal("280.00")

    milk_after = client.get(f"/api/v1/inventory/{milk['id']}", headers=h1).json()
    assert Decimal(str(milk_after["current_quantity"])) == Decimal("4.000")
    assert milk_after["stock_status"] == "in_stock"

    # Rollback atomicity check
    bad_p = client.post(
        "/api/v1/purchases",
        headers=h1,
        json={
            "store_name": "Broken",
            "items": [
                {
                    "inventory_item_id": milk["id"],
                    "item_name": "Milk",
                    "quantity": 2,
                    "unit": "L",
                    "unit_price": 70.00,
                },
                {
                    "inventory_item_id": 999999,
                    "item_name": "Missing",
                    "quantity": 1,
                    "unit": "pcs",
                    "unit_price": 10.00,
                },
            ],
        },
    )
    assert bad_p.status_code == 404
    assert Decimal(
        str(client.get(f"/api/v1/inventory/{milk['id']}", headers=h1).json()["current_quantity"])
    ) == Decimal("4.000")

    # Direct expense by owner pushes total to 1080 (EXCEEDED)
    client.post(
        "/api/v1/expenses",
        headers=h1,
        json={
            "title": "Electricity",
            "amount": 800.00,
            "category_id": utilities["id"],
            "expense_date": today.isoformat(),
            "is_recurring": True,
        },
    )

    budget = client.get("/api/v1/budgets/current", headers=h1).json()
    assert budget["status"] == "EXCEEDED"
    assert Decimal(str(budget["remaining_budget"])) == Decimal("-80.00")

    split = client.get(
        f"/api/v1/expenses/split-summary?year={today.year}&month={today.month}",
        headers=h1,
    ).json()
    assert Decimal(str(split["total_spend"])) == Decimal("1080.00")
    assert Decimal(str(split["per_person_share"])) == Decimal("540.00")
    assert split["settlements"][0]["from_user_id"] == roommate["user"]["id"]
    assert Decimal(str(split["settlements"][0]["amount"])) == Decimal("260.00")


def test_demo_seed_shopping_checkout_and_analytics(client: TestClient, register_user) -> None:
    reg = register_user(email="demo@example.com")
    h = reg["headers"]

    seed = client.post("/api/v1/households/seed-demo", headers=h)
    assert seed.status_code == 200
    assert seed.json()["items_created"] == 12

    dash = client.get("/api/v1/reports/dashboard", headers=h).json()
    assert dash["total_items"] == 12
    assert Decimal(str(dash["monthly_budget"])) == Decimal("25000.00")

    ana = client.get("/api/v1/reports/analytics", headers=h).json()
    assert len(ana["monthly_trend"]) == 6
    assert len(ana["category_spending"]) == 6
    assert len(ana["top_price_hikes"]) >= 2

    lists = client.get("/api/v1/shopping-lists", headers=h).json()
    sl_id = lists[0]["id"]
    imp = client.post(f"/api/v1/shopping-lists/{sl_id}/import-low-stock", headers=h)
    assert imp.status_code == 200

    chk = client.post(
        f"/api/v1/shopping-lists/{sl_id}/checkout",
        headers=h,
        json={"store_name": "Test Restock"},
    )
    assert chk.status_code == 200
    assert Decimal(str(chk.json()["purchase"]["total_amount"])) > Decimal("0")

    read_all = client.post("/api/v1/notifications/read-all", headers=h)
    assert read_all.status_code == 200
