# DevTunnel backend

FastAPI, SQLAlchemy, PostgreSQL, Redis and S3 storage. The test worker in
`workers/` shares its models and settings. `python3 scripts/dev.py` in the
repository root runs it together with everything else.

```sh
.venv/bin/python -m pip install -r backend/requirements-dev.txt
make test-backend
.venv/bin/python -m alembic -c backend/alembic.ini revision --autogenerate -m "what changed"
```

Tests need PostgreSQL, Redis and the storage from `docker-compose.yml`; those of
bug recording also need Docker and Chromium. They create databases that end in `_test`, one
per parallel worker, and use Redis databases 8 to 15. Set
`DEVTUNNEL_TEST_DATABASE_URL` and `DEVTUNNEL_TEST_REDIS_URL` (without a database
number) if yours are not on the default ports.
