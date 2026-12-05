"""Pytest fixtures providing isolated in-memory SQLite databases per test."""

from typing import Callable, Generator

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.database import Base, get_db
from app.main import app


@pytest.fixture()
def db_session_factory() -> Generator[sessionmaker[Session], None, None]:
    """Create a fresh isolated in-memory SQLite schema for each test."""
    test_engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(test_engine, "connect")
    def _enable_fk(dbapi_connection, connection_record) -> None:
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=test_engine)
    Base.metadata.create_all(bind=test_engine)

    try:
        yield TestingSessionLocal
    finally:
        Base.metadata.drop_all(bind=test_engine)
        test_engine.dispose()


@pytest.fixture()
def client(db_session_factory: sessionmaker[Session]) -> Generator[TestClient, None, None]:
    """FastAPI TestClient wired to the isolated test database."""

    def _override_get_db() -> Generator[Session, None, None]:
        db = db_session_factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = _override_get_db
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()


@pytest.fixture()
def register_user(client: TestClient) -> Callable[..., dict]:
    """Helper fixture to register a user and return auth data + headers."""

    def _register(
        *,
        full_name: str = "Anshul Sharma",
        email: str = "anshul@example.com",
        password: str = "password123",
        household_name: str = "Sharma Residence",
    ) -> dict:
        res = client.post(
            "/api/v1/auth/register",
            json={
                "full_name": full_name,
                "email": email,
                "password": password,
                "household_name": household_name,
            },
        )
        assert res.status_code == 201, res.text
        data = res.json()
        data["headers"] = {
            "Authorization": f"Bearer {data['access_token']}",
            "X-Household-ID": str(data["household"]["id"]),
        }
        return data

    return _register
