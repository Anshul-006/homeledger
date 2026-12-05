"""Application configuration using Pydantic Settings."""

from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent


class Settings(BaseSettings):
    """Centralized application settings loaded from environment variables and .env."""

    APP_NAME: str = "HomeLedger"
    APP_DESCRIPTION: str = "Budget Smart Home Inventory Manager"
    APP_VERSION: str = "1.0.0"

    DATABASE_URL: str = "postgresql+psycopg2://postgres:postgres@localhost:5432/homeledger"
    SQLITE_FALLBACK_URL: str = "sqlite:///./smart_home.db"

    SECRET_KEY: str = "homeledger-dev-secret-key-change-in-production"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 1440

    CORS_ORIGINS: str = "*"
    UPLOAD_DIR: Path = BACKEND_DIR / "uploads"

    model_config = SettingsConfigDict(
        env_file=(str(BACKEND_DIR / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def cors_origins_list(self) -> List[str]:
        """Parse comma-separated CORS origins into a list."""
        raw = self.CORS_ORIGINS.strip()
        if not raw or raw == "*":
            return ["*"]
        return [origin.strip() for origin in raw.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings instance."""
    return Settings()


settings = get_settings()
