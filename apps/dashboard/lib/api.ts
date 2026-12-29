// Types mirror backend/schemas/__init__.py.

export type Role = "viewer" | "developer" | "admin" | "owner";
export const ROLES: Role[] = ["viewer", "developer", "admin", "owner"];
export const ROLE_HELP: Record<Role, string> = {
  viewer: "Open shared services",
  developer: "Connect tunnels and edit routes",
  admin: "Manage people and settings",
  owner: "Everything, including deletion",
};
export const atLeast = (role: Role, minimum: Role) => ROLES.indexOf(role) >= ROLES.indexOf(minimum);

export type User = { id: string; email: string };
export type Workspace = {
  id: string;
  name: string;
  slug: string;
  public: boolean;
  allow_public_tunnels: boolean;
  created_at: string;
  role: Role;
  url: string;
};
export type Member = { user_id: string; email: string; role: Role; created_at: string };
export type Invite = { id: string; email: string; role: Role; created_at: string; expires_at: string };
export type InvitePreview = { workspace_name: string; workspace_slug: string; email: string; role: Role };
export type Tunnel = {
  id: string;
  name: string;
  url: string;
  ephemeral: boolean;
  public: boolean;
  local_port: number | null;
  created_by: string | null;
  created_at: string;
  last_seen_at: string | null;
  connected: boolean;
  connected_at: string | null;
  connected_by: string | null;
  agent_version: string | null;
};
export type Route = {
  id: string;
  path_prefix: string;
  strip_prefix: boolean;
  tunnel_id: string;
  tunnel_name: string;
  connected: boolean;
};
export type ApiKey = {
  id: string;
  name: string;
  user_id: string;
  user_email: string;
  created_at: string;
  last_used_at: string | null;
};
export type Metrics = {
  hours: number;
  step_seconds: number;
  active_tunnels: number;
  requests: number;
  errors: number;
  p95_ms: number | null;
  series: { at: string; requests: number; errors: number }[];
};
export type AuditEntry = {
  id: number;
  actor_email: string | null;
  action: string;
  target: string;
  detail: Record<string, unknown>;
  ip: string | null;
  created_at: string;
};
export type AccessLink = { url: string; expires_at: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(path.startsWith("/api/") ? path : `/api/v1${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "No connection to the dashboard's server");
  }
  if (r.status === 401) {
    const here = location.pathname + location.search + location.hash;
    // A full load on purpose: it clears the data of the ended session.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    if (location.pathname !== "/login") location.assign(`/login?next=${encodeURIComponent(here)}`);
    throw new ApiError(401, "Please sign in");
  }
  const data = r.status === 204 ? undefined : await r.json().catch(() => ({}));
  if (!r.ok) {
    const message = String(data?.error ?? `Request failed (HTTP ${r.status})`);
    throw new ApiError(r.status, message[0].toUpperCase() + message.slice(1));
  }
  return data as T;
}

export const get = <T>(path: string) => call<T>("GET", path);
