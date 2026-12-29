import "server-only";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";

// The browser never sees the tokens. They live in HttpOnly cookies, and the
// dashboard's server adds them to each request to the backend.

const API = (process.env.DEVTUNNEL_API_URL ?? "http://127.0.0.1:8000").replace(/\/$/, "");
const SITE = new URL(process.env.DEVTUNNEL_DASHBOARD_URL ?? "http://localhost:3001");
const secure = SITE.protocol === "https:";
const prefix = secure ? "__Host-" : "";
const ACCESS = `${prefix}devtunnel_session`;
const REFRESH = `${prefix}devtunnel_refresh`;

export type Session = { access_token: string; refresh_token: string; expires_in: number };

const cookie = { httpOnly: true, secure, sameSite: "lax", path: "/" } as const;

export async function saveSession(s: Session) {
  const jar = await cookies();
  // Dropped a little early, so that we refresh before the backend refuses it.
  jar.set(ACCESS, s.access_token, { ...cookie, maxAge: Math.max(s.expires_in - 30, 1) });
  jar.set(REFRESH, s.refresh_token, { ...cookie, maxAge: 30 * 24 * 3600 });
}

export async function clearSession() {
  const jar = await cookies();
  jar.set(ACCESS, "", { ...cookie, maxAge: 0 });
  jar.set(REFRESH, "", { ...cookie, maxAge: 0 });
}

export async function accessToken() {
  return (await cookies()).get(ACCESS)?.value;
}

/**
 * Refuses writes that another site started. SameSite cookies are not enough:
 * applications behind tunnels may share this site's parent domain.
 */
export function foreignOrigin(req: NextRequest): Response | null {
  if (req.headers.get("origin") === SITE.origin) return null;
  return Response.json({ error: `open the dashboard at ${SITE.origin}` }, { status: 403 });
}

export async function backend(req: NextRequest, path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const from = req.headers.get("x-forwarded-for");
  if (from) headers.set("X-Forwarded-For", from);
  try {
    return await fetch(API + path, { ...init, headers, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(20_000) });
  } catch {
    return Response.json({ error: "the DevTunnel backend is unreachable" }, { status: 502 });
  }
}

// A page makes several requests at once. A refresh token may work only once,
// so requests that need a refresh at the same time share one.
const refreshing = new Map<string, Promise<Session | number>>();

/** Returns a new access token, or the status that explains why there is none. */
export async function refresh(req: NextRequest): Promise<string | number> {
  const token = (await cookies()).get(REFRESH)?.value;
  if (!token) return 401;
  let work = refreshing.get(token);
  if (!work) {
    work = backend(req, "/api/v1/auth/refresh", { method: "POST", body: JSON.stringify({ refresh_token: token }) }).then(
      async (r) => (r.ok ? ((await r.json()) as Session) : r.status),
    );
    refreshing.set(token, work);
    setTimeout(() => refreshing.delete(token), 10_000);
  }
  const result = await work;
  if (typeof result === "number") {
    // Only a clear refusal signs the person out, not an outage.
    if (result === 401) await clearSession();
    return result;
  }
  await saveSession(result);
  return result.access_token;
}
