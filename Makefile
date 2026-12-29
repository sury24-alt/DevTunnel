VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/sury24-alt/devtunnel/agent/cmd.Version=$(VERSION)

.PHONY: dev build test test-backend fuzz bench
dev:
	python3 scripts/dev.py

build:
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/devtunnel ./agent
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/devtunnel-gateway ./gateway

test:
	go vet ./...
	go test -race ./...

# Needs PostgreSQL and Redis, for example from `docker compose up -d`, and
# `.venv/bin/python -m pip install -r backend/requirements-dev.txt`.
test-backend:
	cd backend && ../.venv/bin/python -m pytest

fuzz:
	go test ./gateway/protocol -run '^$$' -fuzz FuzzDecode -fuzztime 30s

bench: build
	go run ./tests/performance
