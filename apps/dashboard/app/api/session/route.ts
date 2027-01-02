import type { NextRequest } from "next/server";
import { accessToken, backend, clearSession, foreignOrigin, isSession, saveSession } from "@/lib/session";

export async function POST(req: NextRequest) {
  const refused = foreignOrigin(req);
  if (refused) return refused;
  const input = await req.json().catch(() => null);
  if (typeof input?.email !== "string" || typeof input.password !== "string" ||
      (input.signup !== undefined && typeof input.signup !== "boolean")) {
    return Response.json({ error: "invalid sign-in request" }, { status: 400 });
  }
  const { signup, email, password } = input;
  const r = await backend(req, `/api/v1/auth/${signup ? "signup" : "login"}`, {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const error = typeof body?.error === "string" ? body.error : "sign-in failed";
    return Response.json({ error }, { status: r.status });
  }
  const session = signup ? body?.session : body;
  if (signup && session === null) return Response.json({ confirm: true });
  if (!isSession(session)) {
    return Response.json({ error: "invalid sign-in response. Check DEVTUNNEL_API_URL" }, { status: 502 });
  }
  await saveSession(session);
  return Response.json({ confirm: false });
}

export async function DELETE(req: NextRequest) {
  const refused = foreignOrigin(req);
  if (refused) return refused;
  const token = await accessToken();
  if (token) await backend(req, "/api/v1/auth/logout", { method: "POST" }, token);
  await clearSession();
  return new Response(null, { status: 204 });
}
