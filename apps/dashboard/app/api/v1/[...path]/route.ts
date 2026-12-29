import type { NextRequest } from "next/server";
import { accessToken, backend, foreignOrigin, refresh } from "@/lib/session";

async function forward(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  if (req.method !== "GET") {
    const refused = foreignOrigin(req);
    if (refused) return refused;
  }
  const { path } = await params;
  // Encoded again so that no segment can climb out of /api/v1.
  if (path[0] === "auth" || path.some((s) => s === "." || s === "..")) {
    return Response.json({ error: "not found" }, { status: 404 });
  }
  const target = `/api/v1/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  const body = req.method === "GET" ? undefined : await req.text();
  const send = (token: string) => backend(req, target, { method: req.method, body: body || undefined }, token);

  let token: string | number | undefined = await accessToken();
  let r = token ? await send(token) : null;
  if (!r || r.status === 401) {
    token = await refresh(req);
    if (typeof token === "number") {
      const error = token === 401 ? "please sign in" : "the DevTunnel backend is unreachable";
      return Response.json({ error }, { status: token });
    }
    r = await send(token);
  }
  const headers = new Headers({ "Cache-Control": "no-store" });
  const type = r.headers.get("content-type");
  if (type) headers.set("Content-Type", type);
  return new Response(r.status === 204 ? null : await r.arrayBuffer(), { status: r.status, headers });
}

export { forward as GET, forward as POST, forward as PATCH, forward as DELETE };
