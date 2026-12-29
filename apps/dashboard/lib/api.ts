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
  inspect_requests: boolean;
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

// Types below mirror backend/schemas/debugging.py.

export type Target = { by: "testid" | "role" | "label" | "placeholder" | "text" | "css"; value: string; role: string | null; nth: number | null };
export type RecordedStep = { t: number; action: string; targets: Target[]; value: string | null };
export type RecordedError = { t: number; kind: "error" | "rejection" | "console"; message: string; stack: string };
export type Recording = {
  id: string;
  title: string;
  host: string;
  note: string;
  status: "waiting" | "recording" | "complete";
  app_version: string | null;
  keep_inputs: boolean;
  created_by: string | null;
  created_at: string;
  started_at: string | null;
  ended_at: string | null;
  steps: number;
  errors: number;
};
export type RecordingCreated = Recording & { url: string; expires_at: string };
export type RecordingDetail = Recording & {
  start_url: string | null;
  user_agent: string | null;
  width: number | null;
  height: number | null;
  clock_offset_ms: number;
  chunks: number[];
  recorded_steps: RecordedStep[];
  recorded_errors: RecordedError[];
};
export type RequestSummary = {
  id: number;
  host: string;
  at: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
  recording_id: string | null;
  fault: FaultKind | null;
};
export type HttpMessage = {
  headers: [string, string][];
  body: { type: string; size: number; text: string; omitted: string } | null;
};
export type RequestDetail = RequestSummary & { request: HttpMessage; response: HttpMessage };
export type TestAction = "goto" | "click" | "fill" | "select" | "check" | "uncheck" | "press" | "expect_text" | "expect_gone" | "expect_url";
export type TestStep = { action: TestAction; targets: Target[]; target: number; value: string | null };
export type Run = {
  id: string;
  status: "queued" | "running" | "passed" | "failed" | "error";
  started_by: string | null;
  failed_step: number | null;
  message: string;
  duration_ms: number | null;
  artifacts: string[];
  created_at: string;
  finished_at: string | null;
};
export type Test = {
  id: string;
  name: string;
  host: string;
  recording_id: string | null;
  created_by: string | null;
  created_at: string;
  approved_at: string | null;
  approved_by: string | null;
  last_run: Run | null;
};
export type TestDetail = Test & {
  steps: TestStep[];
  notes: string[];
  problems: { step: number | null; message: string }[];
  code: string;
  runs: Run[];
};

// Types below mirror backend/schemas/network.py.

export type FaultKind = "latency" | "bandwidth" | "timeout" | "reset" | "cut" | "http_error";
export type Fault = {
  id: string;
  host: string;
  path_prefix: string;
  percent: number;
  kind: FaultKind;
  settings: Record<string, number>;
  hits: number;
  created_by: string | null;
  created_at: string;
  expires_at: string;
  active: boolean;
};
export type Exchange = {
  host: string;
  at: string;
  method: string;
  path: string;
  status: number;
  duration_ms: number;
  fault: FaultKind | null;
  request: HttpMessage;
  response: HttpMessage;
};
export type Verdict = "same" | "different" | "unknown";
export type Difference = {
  part: "status" | "header" | "body";
  field: string;
  change: "changed" | "added" | "removed";
  before: string | null;
  after: string | null;
};
export type Replay = {
  id: string;
  host: string;
  method: string;
  path: string;
  status: "queued" | "running" | "done" | "error";
  message: string;
  created_by: string | null;
  created_at: string;
  verdict: Verdict | null;
};
export type ReplayDetail = Replay & {
  original: Exchange;
  result: Exchange | null;
  ignore: string[];
  comparison: { verdict: Verdict; differences: Difference[]; more: number; ignored: number; notes: string[] } | null;
};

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
