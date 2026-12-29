import type { NextRequest } from "next/server";
import { accessToken, backend, clearSession, foreignOrigin, saveSession, type Session } from "@/lib/session";

export async function POST(req: NextRequest) {
  const refused = foreignOrigin(req);
  if (refused) return refused;
  const { signup, email, password } = await req.json();
  const r = await backend(req, `/api/v1/auth/${signup ? "signup" : "login"}`, {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  const body = await r.json().catch(() => ({ error: "sign-in failed" }));
  if (!r.ok) return Response.json(body, { status: r.status });
  const session: Session | null = signup ? body.session : body;
  if (!session) return Response.json({ confirm: true });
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
