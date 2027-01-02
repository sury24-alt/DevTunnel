VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/sury24-alt/devtunnel/agent/cmd.Version=$(VERSION)
SYSTEMS := linux-amd64 linux-arm64 darwin-amd64 darwin-arm64 windows-amd64
UNAME_S := $(shell uname -s 2>/dev/null)
ifeq ($(filter Darwin Linux,$(UNAME_S)),)
VENV ?= .venv-win32
PYTHON ?= $(VENV)/Scripts/python.exe
else
VENV ?= $(if $(filter Darwin,$(UNAME_S)),.venv-darwin,.venv-linux)
PYTHON ?= $(VENV)/bin/python
endif

.PHONY: dev recorder build release-cli test test-backend test-production fuzz bench bench-production
dev:
	python3 scripts/dev.py

# After changing sdk/browser-recorder. The result is committed, so that building
# the gateway needs only Go.
recorder:
	cd sdk/browser-recorder && npm ci && npm run build

build:
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/devtunnel ./agent
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/devtunnel-gateway ./gateway

# The CLI for each system, with checksums, in dist/.
release-cli: $(SYSTEMS:%=dist/devtunnel-%)
	mv dist/devtunnel-windows-amd64 dist/devtunnel-windows-amd64.exe
	cd dist && sha256sum devtunnel-* > SHA256SUMS

dist/devtunnel-%:
	CGO_ENABLED=0 GOOS=$(word 1,$(subst -, ,$*)) GOARCH=$(word 2,$(subst -, ,$*)) \
		go build -trimpath -ldflags "$(LDFLAGS)" -o $@ ./agent

test:
	go vet ./...
	go test -count=1 -race ./...

# Needs PostgreSQL and Redis, for example from `docker compose up -d`, and
# `$(PYTHON) -m pip install -r backend/requirements-dev.txt`.
test-backend:
	cd backend && "$(abspath $(PYTHON))" -m pytest

# Starts the production containers here and uses them. Needs ports 80, 443 and
# 3000, and the packages of test-backend.
test-production:
	go build -o bin/devtunnel ./agent
	"$(PYTHON)" tests/production/smoke.py

fuzz:
	go test ./gateway/protocol -run '^$$' -fuzz FuzzDecode -fuzztime 30s

bench: build
	go run ./tests/performance

bench-production: build
	"$(PYTHON)" tests/production/smoke.py --bench
