# HomeLedger — Budget Smart Home Inventory Manager

HomeLedger is a full-stack household inventory, closed-loop purchase sync, monthly budgeting, smart shopping list, and expense-splitting web application built with **FastAPI + SQLAlchemy 2.0** and **Vanilla HTML5 / CSS3 / ES6+ JavaScript**.

---

## Key Features

- **Multi-Household & Expense Splitting**: JWT authentication (`PyJWT` + `bcrypt`), strict `X-Household-ID` household isolation, owner member invites, and automated equal-share settlement calculations.
- **Smart Inventory Vault**: Track household items across Rooms & Categories (`kg`, `g`, `L`, `ml`, `pcs`), minimum-threshold low/out-of-stock badges, expiry countdowns, appliance warranty tracking, barcode/brand search, `+`/`-` quick stock steppers, price-hike history timelines, and image uploads (`/uploads`).
- **Closed-Loop Atomic Purchases**: Recording a multi-item purchase runs in a single atomic database transaction that saves the receipt, increments linked inventory quantities, logs `PURCHASE_IN` price snapshots, creates category-grouped `Expense` entries, and evaluates 80% / 100% budget alerts.
- **Smart Shopping Lists**: 1-click **Import Low-Stock Items** (`max(1, min_threshold * 2 - current_quantity)`), live **Cart vs. Remaining Budget** meter, and 1-click **Checkout & Restock** conversion into a formal purchase.
- **Visual Analytics & Alerts**: Interactive `Chart.js` visualizations (6-month planned vs. actual trend, category distribution donut, room asset valuation), price-hike inflation alerts, CSV export, and a 1-click realistic Indian household demo seeder (`POST /api/v1/households/seed-demo`).

---

## Project Structure

```text
homeledger/
├── backend/
│   ├── app/
│   │   ├── api/
│   │   │   ├── deps.py                 # JWT & X-Household-ID isolation dependencies
│   │   │   └── v1/                     # Auth, Households, Rooms/Categories, Inventory,
│   │   │                               # Budgets/Purchases/Expenses, Shopping Lists, Reports
│   │   ├── core/
│   │   │   ├── config.py               # Pydantic Settings (.env)
│   │   │   ├── database.py             # PostgreSQL engine + automatic SQLite fallback
│   │   │   └── security.py             # bcrypt hashing & JWT tokens
│   │   ├── models/domain.py            # 15 normalized SQLAlchemy 2.0 ORM models
│   │   ├── schemas/                    # Pydantic v2 request/response schemas
│   │   ├── services/                   # Notification, Budget & Atomic Purchase services
│   │   └── main.py                     # FastAPI entrypoint (mounts /uploads and frontend /)
│   ├── tests/                          # Pytest end-to-end API test suite
│   ├── uploads/                        # Uploaded item images
│   ├── .env.example
│   └── requirements.txt
└── frontend/
    ├── index.html                      # Public landing page with interactive preview
    ├── login.html & register.html      # Split-screen auth pages
    ├── dashboard.html                  # KPIs, donut chart, alert queues & demo seeder
    ├── inventory.html                  # Search, filters, stock steppers & history modal
    ├── budgets.html                    # Monthly & category caps + burn-rate projections
    ├── expenses.html                   # Multi-item receipt builder, bills & split summary
    ├── shopping-lists.html             # Low-stock import, budget meter & 1-click checkout
    ├── reports.html                    # 3 Chart.js visualizations, price hikes & CSV export
    ├── settings.html                   # Rooms, Categories, Members & Profile/Currency
    ├── css/                            # variables.css, layout.css, components.css, pages.css
    └── js/                             # api.js, auth.js, ui.js, pages/*.js
```

---

## Quick Start

### 1. Create Virtual Environment & Install Dependencies

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
```

### 2. Configure Environment

Copy `backend/.env.example` to `backend/.env` if needed:

```env
DATABASE_URL=postgresql+psycopg2://postgres:postgres@localhost:5432/homeledger
SECRET_KEY=replace-with-a-secure-random-secret-key
ACCESS_TOKEN_EXPIRE_MINUTES=1440
CORS_ORIGINS=*
```

> **Database Note**: HomeLedger attempts to connect to `DATABASE_URL` (PostgreSQL) on startup and automatically falls back to local SQLite (`backend/smart_home.db`) if PostgreSQL is unreachable, so local development works out of the box.

### 3. Run the Application

```powershell
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Open **`http://127.0.0.1:8000/`** in your browser (Swagger API docs are at **`http://127.0.0.1:8000/docs`**).

### 4. Run Automated Tests

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -v
```
