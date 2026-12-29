from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine
from sqlalchemy.orm import Session

from backend.config import get_settings


@lru_cache
def engine() -> Engine:
    return create_engine(get_settings().database_url, pool_size=20, max_overflow=20, pool_pre_ping=True)


def get_db() -> Iterator[Session]:
    # Handlers commit explicitly; anything uncommitted is rolled back here.
    with Session(engine(), expire_on_commit=False) as db:
        yield db
