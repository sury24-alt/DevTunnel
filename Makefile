VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
LDFLAGS := -s -w -X github.com/sury24-alt/devtunnel/agent/cmd.Version=$(VERSION)

.PHONY: build test fuzz bench
build:
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/devtunnel ./agent
	go build -trimpath -ldflags "$(LDFLAGS)" -o bin/devtunnel-gateway ./gateway

test:
	go vet ./...
	go test -race ./...

fuzz:
	go test ./gateway/protocol -run '^$$' -fuzz FuzzDecode -fuzztime 30s

bench: build
	go run ./tests/performance
