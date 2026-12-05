"""SQLAlchemy 2.0 database engine, session management, and smart PostgreSQL -> SQLite fallback."""

import logging
from typing import Generator

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import settings

logger = logging.getLogger("homeledger.database")


class Base(DeclarativeBase):
    """Base declarative class for all SQLAlchemy ORM models."""


@event.listens_for(Engine, "connect")
def _set_sqlite_pragma(dbapi_connection, connection_record) -> None:
    """Enable foreign key enforcement on SQLite connections."""
    module_name = type(dbapi_connection).__module__
    if module_name.startswith("sqlite3"):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()


def _create_sqlite_engine(sqlite_url: str) -> Engine:
    """Create a SQLite engine configured for FastAPI multithreaded usage."""
    return create_engine(
        sqlite_url,
        connect_args={"check_same_thread": False},
        pool_pre_ping=True,
    )


def _normalize_database_url(raw_url: str) -> str:
    """Ensure Render/Heroku-style postgres:// URLs use the psycopg2 SQLAlchemy driver."""
    url = raw_url.strip()
    if url.startswith("postgres://"):
        return "postgresql+psycopg2://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        return "postgresql+psycopg2://" + url[len("postgresql://") :]
    return url


def _init_engine() -> tuple[Engine, str]:
    """Initialize primary database engine with automatic fallback to local SQLite."""
    db_url = _normalize_database_url(settings.DATABASE_URL)

    if db_url.startswith("sqlite"):
        return _create_sqlite_engine(db_url), "sqlite"

    try:
        connect_args = {"connect_timeout": 3} if "postgresql" in db_url else {}
        pg_engine = create_engine(
            db_url,
            connect_args=connect_args,
            pool_pre_ping=True,
        )
        with pg_engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        logger.info("Connected to primary database backend successfully.")
        return pg_engine, "postgresql"
    except (SQLAlchemyError, OSError) as exc:
        logger.warning(
            "Primary database (%s) unreachable (%s). Falling back to local SQLite at %s.",
            db_url.split("@")[-1],
            exc.__class__.__name__,
            settings.SQLITE_FALLBACK_URL,
        )
        return _create_sqlite_engine(settings.SQLITE_FALLBACK_URL), "sqlite"


engine, ACTIVE_DB_BACKEND = _init_engine()

SessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    bind=engine,
    class_=Session,
)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def init_db() -> None:
    """Import domain models and create all missing database tables."""
    # Ensure models are registered on Base.metadata before create_all.
    import app.models.domain  # noqa: F401

    Base.metadata.create_all(bind=engine)
