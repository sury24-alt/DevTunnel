# Tunnel protocol, version `devtunnel.v1`

The version is the WebSocket subprotocol. Every message is binary and holds
one frame: type (1 byte), stream ID (4 bytes, big-endian), payload.

| Type | Name | Direction | Payload |
|---|---|---|---|
| 1 | HELLO | agent to gateway | JSON: `instance_id`, `public`, `version` |
| 2 | WELCOME | gateway to agent | JSON: `public_url`, `region` |
| 3 | REQUEST | gateway to agent | Request head; opens the stream |
| 4 | RESPONSE | agent to gateway | Response head |
| 5 | DATA | both | Up to 32 KiB of body |
| 6 | END | both | Nothing, or trailers; closes one direction |
| 7 | RESET | both | Code (4 bytes): 1 cancelled, 2 failed, 3 refused |
| 8 | WINDOW | both | Bytes of credit (4 bytes) |

HELLO and WELCOME use stream 0. The gateway numbers streams from 1 and never
reuses a number on one connection.

## Heads

Integers are varints, as in Go's `encoding/binary`. Strings are a length and
raw bytes, because HTTP header values need not be valid UTF-8.

- Request: method, path, host, content length (signed, -1 if unknown), headers.
- Response: status, content length, headers.
- Headers: number of pairs, then name and value of each. Order is kept among
  values of the same name.

The encoded head may be at most 128 KiB. The path must start with `/`.

## Flow control

Each direction of a stream starts with 256 KiB of credit. DATA uses it up, and
the receiver returns it with WINDOW after the application has read the data.
A sender without credit waits, and other streams continue. A peer that exceeds
its credit loses the connection.

The task that reads the connection never writes to it and never waits for a
stream. Otherwise two busy peers could each wait for the other forever.

## Upgrades

After a 101 response, DATA carries the upgraded protocol's bytes both ways.

## Close codes

| Code | Meaning | Agent retries |
|---|---|---|
| 1001 | Gateway restarting, or connection replaced | Yes |
| 4400 | Bad handshake or version | No |
| 4401 | API key revoked | No |
| 4403 | Token does not allow this | No |
| 4409 | Name in use by another agent | No |
| 4429 | Tunnel quota reached | On reconnect only |
