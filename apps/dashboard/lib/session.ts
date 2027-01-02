import "server-only";
import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { deployment } from "@/lib/deployment";

// The browser never sees the tokens. They live in HttpOnly cookies, and the
// dashboard's server adds them to each request to the backend.

const { origin, base, secure } = deployment(process.env);
const prefix = secure ? "__Host-" : "";
const ACCESS = `${prefix}devtunnel_session`;
const REFRESH = `${prefix}devtunnel_refresh`;

export type Session = { access_token: string; refresh_token: string; expires_in: number };

export function isSession(value: unknown): value is Session {
  const s = value as Partial<Session> | null;
  return typeof s?.access_token === "string" && s.access_token.length > 0 &&
    typeof s.refresh_token === "string" && s.refresh_token.length > 0 &&
    typeof s.expires_in === "number" && Number.isSafeInteger(s.expires_in) && s.expires_in > 0;
}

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
  if (!origin) return Response.json({ error: "check DEVTUNNEL_DASHBOARD_URL in the dashboard settings" }, { status: 503 });
  if (req.headers.get("origin") === origin) return null;
  return Response.json({ error: `open the dashboard at ${origin}` }, { status: 403 });
}

export async function backend(req: NextRequest, path: string, init: RequestInit = {}, token?: string): Promise<Response> {
  if (!base) {
    return Response.json({ error: "configure DEVTUNNEL_API_URL with the FastAPI backend address" }, { status: 503 });
  }
  const headers = new Headers({ "Content-Type": "application/json" });
  // Only the server knows the shared key for the optional Vercel proxy.
  const proxyToken = process.env.DEVTUNNEL_API_TOKEN?.trim();
  if (proxyToken) headers.set("X-DevTunnel-Dashboard-Token", proxyToken);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const from = req.headers.get("x-forwarded-for");
  if (from) headers.set("X-Forwarded-For", from);
  try {
    const response = await fetch(base + path, { ...init, headers, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(20_000) });
    if (response.status >= 300 && response.status < 400) {
      return Response.json({ error: "the backend redirected the request. Check DEVTUNNEL_API_URL" }, { status: 502 });
    }
    return response;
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
      async (r) => {
        if (!r.ok) return r.status;
        const session: unknown = await r.json().catch(() => null);
        return isSession(session) ? session : 502;
      },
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
