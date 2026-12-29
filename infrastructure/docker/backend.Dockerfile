FROM python:3.13-slim AS backend
WORKDIR /app
COPY backend/requirements.txt backend/
RUN pip install --no-cache-dir --root-user-action=ignore -r backend/requirements.txt
COPY backend backend
COPY workers workers
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER nobody
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]

# The worker starts each test in a container of its own, through the Docker
# socket that compose.yml gives it.
FROM backend AS worker
COPY --from=docker:29-cli /usr/local/bin/docker /usr/local/bin/
CMD ["celery", "-A", "workers.app", "worker", "--pool", "threads", "--concurrency", "2", "--loglevel", "warning"]
