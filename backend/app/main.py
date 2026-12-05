"""FastAPI application entrypoint for HomeLedger."""

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from app.api.v1.auth import router as auth_router
from app.api.v1.budgets_purchases import router as budgets_purchases_router
from app.api.v1.households import router as households_router
from app.api.v1.inventory import router as inventory_router
from app.api.v1.reports_notifications import router as reports_notifications_router
from app.api.v1.rooms_categories import router as rooms_categories_router
from app.api.v1.shopping_lists import router as shopping_lists_router
from app.core.config import settings
from app.core.database import ACTIVE_DB_BACKEND, init_db

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("homeledger.main")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Initialize upload directory and create database tables on startup."""
    settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    init_db()
    logger.info(
        "%s v%s started (db=%s, uploads=%s)",
        settings.APP_NAME,
        settings.APP_VERSION,
        ACTIVE_DB_BACKEND,
        settings.UPLOAD_DIR,
    )
    yield


app = FastAPI(
    title=settings.APP_NAME,
    description=settings.APP_DESCRIPTION,
    version=settings.APP_VERSION,
    lifespan=lifespan,
)

cors_origins = settings.cors_origins_list
app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=(cors_origins != ["*"]),
    allow_methods=["*"],
    allow_headers=["*"],
)

settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/uploads", StaticFiles(directory=str(settings.UPLOAD_DIR)), name="uploads")

app.include_router(auth_router)
app.include_router(households_router)
app.include_router(rooms_categories_router)
app.include_router(inventory_router)
app.include_router(budgets_purchases_router)
app.include_router(shopping_lists_router)
app.include_router(reports_notifications_router)


@app.get("/health", tags=["System"])
def health_check() -> dict[str, str]:
    """Return service health and active database backend."""
    return {
        "status": "ok",
        "app": settings.APP_NAME,
        "version": settings.APP_VERSION,
        "database_backend": ACTIVE_DB_BACKEND,
    }


FRONTEND_DIR = Path(__file__).resolve().parent.parent.parent / "frontend"
if FRONTEND_DIR.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
