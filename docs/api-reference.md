# API reference

The backend serves these under `/api/v1`. In development, <http://127.0.0.1:8000/docs>
has every field and lets you try them.

Send `Authorization: Bearer <access token>`. Errors have the form
`{"error": "message"}`. People outside a workspace get 404 for everything in it.

| Method | Path | Purpose | Minimum role |
|---|---|---|---|
| POST | `/auth/signup`, `/auth/login`, `/auth/refresh`, `/auth/logout` | Sessions | – |
| GET | `/me` | The signed-in person | – |
| POST, GET | `/workspaces` | Create, list | – |
| PATCH | `/workspaces/{id}` | Name, public address, public tunnels, request inspection | admin |
| DELETE | `/workspaces/{id}` | Delete | owner |
| POST | `/workspaces/{id}/access-links` | Link to the shared address | viewer, up to 1 hour; developer, up to 7 days |
| GET | `/workspaces/{id}/members` | List the team | viewer |
| PATCH, DELETE | `/workspaces/{id}/members/{user}` | Change a role, remove | admin; anyone may leave |
| GET, POST | `/workspaces/{id}/invites` | List, invite | admin |
| DELETE | `/workspaces/{id}/invites/{invite}` | Cancel an invitation | admin |
| POST | `/invites/preview`, `/invites/accept` | Look at, accept an invitation | the invited person |
| POST | `/tunnels` | Reserve a tunnel name | developer |
| GET | `/tunnels?workspace_id=` | List, with live status | viewer |
| DELETE | `/tunnels/{id}` | End a tunnel and free its name | its creator, or admin |
| POST | `/tunnels/{id}/access-links` | Link to one tunnel | as for workspaces |
| POST, PATCH, DELETE | `/routes`, `/routes/{id}` | Service routing | developer |
| GET | `/routes?workspace_id=` | List routes | viewer |
| POST | `/api-keys` | Create a key for the CLI | developer |
| GET | `/api-keys?workspace_id=` | Your keys; admins see all | viewer |
| DELETE | `/api-keys/{id}` | Revoke | its owner, or admin |
| POST | `/recordings` | Create a recording link | viewer |
| GET | `/recordings?workspace_id=`, `/recordings/{id}` | List; steps, errors and details | viewer |
| GET | `/recordings/{id}/chunks/{seq}` | Browser events, in rrweb's format | viewer |
| POST | `/recordings/{id}/finish` | End one whose tab was closed | its creator, or developer |
| DELETE | `/recordings/{id}` | Delete | its creator, or admin |
| GET | `/requests?workspace_id=`, `/requests/{id}` | Inspected requests | developer |
| POST | `/tests/generate` | Draft a test from a recording | developer |
| GET | `/tests?workspace_id=`, `/tests/{id}` | List; steps, code and runs | developer |
| PATCH | `/tests/{id}` | Change steps, which cancels the approval | developer |
| POST | `/tests/{id}/approve` | Allow the test to run | developer |
| POST | `/tests/run` | Run an approved test | developer |
| GET | `/tests/runs/{run}/{file}` | Screenshot or trace | developer |
| DELETE | `/tests/{id}` | Delete | developer |
| POST | `/faults` | Simulate a failure for 1 to 60 minutes | developer |
| GET | `/faults?workspace_id=` | List active and ended ones | viewer |
| DELETE | `/faults/{id}` | Stop | developer |
| POST | `/replay` | Send an inspected request again | developer |
| GET | `/replay?workspace_id=`, `/replay/{id}` | List; both answers and their differences | developer |
| PATCH | `/replay/{id}` | Fields that the comparison ignores | developer |
| DELETE | `/replay/{id}` | Delete | developer |
| GET | `/metrics?workspace_id=&hours=1\|24\|168` | Traffic summary | viewer |
| GET | `/audit-logs?workspace_id=&before=` | Audit history, newest first | admin |

Only owners can manage admins and other owners.

Three more groups are not for general use: `/agent/v1`, which the CLI reaches
through the gateway; `/recorder/v1`, which the recording script reaches the same
way; and `/internal/v1`, which only the gateway may call.

## Faults

```json
{"workspace_id": "…", "tunnel_id": null, "path_prefix": "/api", "percent": 50,
 "minutes": 10, "fault": {"kind": "latency", "delay_ms": 3000, "jitter_ms": 500}}
```

Without `tunnel_id`, the fault applies at the shared address. The kinds are
`latency` (`delay_ms`, `jitter_ms`), `bandwidth` (`kb_per_second`), `timeout`
(`after_ms`), `reset` (`after_ms`), `cut` (`after_bytes`) and `http_error`
(`status`: 429, 500, 502, 503 or 504; `retry_after`). Simulated HTTP errors carry the
header `X-Devtunnel-Fault`.

## Replay

`{"request_id": 12}` repeats a request as it was. `host`, `path`, `headers` and
`body` replace parts of it. Methods other than GET, HEAD and OPTIONS need
`"may_change_data": true`. The answer comes later: ask `/replay/{id}` until
`status` is `done` or `error`.
