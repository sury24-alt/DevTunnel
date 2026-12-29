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
| PATCH | `/workspaces/{id}` | Name, public address, public tunnels | admin |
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
| GET | `/metrics?workspace_id=&hours=1\|24\|168` | Traffic summary | viewer |
| GET | `/audit-logs?workspace_id=&before=` | Audit history, newest first | admin |

Only owners can manage admins and other owners.

Two more groups are not for general use: `/agent/v1`, which the CLI reaches
through the gateway, and `/internal/v1`, which only the gateway may call.

Request history, recordings, test generation, replay and fault simulation come
in phases 3 and 4.
