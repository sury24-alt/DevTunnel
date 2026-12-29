FROM golang:1.27.5-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY gateway gateway
RUN CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o /devtunnel-gateway ./gateway

FROM alpine:3.25
COPY --from=build /devtunnel-gateway /usr/local/bin/
USER nobody
ENTRYPOINT ["devtunnel-gateway"]
