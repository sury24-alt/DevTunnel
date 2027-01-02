// Read only server configuration. Never derive trusted origins from request headers.
export function deployment(env: Record<string, string | undefined>) {
  const hosted = env.VERCEL === "1" && env.VERCEL_ENV !== "development";
  const preview = env.VERCEL_ENV === "preview";
  const domain = preview
    ? env.VERCEL_BRANCH_URL || env.VERCEL_URL
    : env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  const dashboard = env.DEVTUNNEL_DASHBOARD_URL?.trim() ||
    (hosted ? (domain && `https://${domain}`) : "http://localhost:3001");
  const api = env.DEVTUNNEL_API_URL?.trim() || (hosted ? undefined : "http://127.0.0.1:8000");

  function parse(value?: string) {
    if (!value || !URL.canParse(value)) return null;
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
    if (hosted && (url.protocol !== "https:" || /^(localhost|127\..*|0\.0\.0\.0|\[::1\])$/.test(url.hostname))) return null;
    return url;
  }

  const site = parse(dashboard);
  const origin = site?.pathname === "/" ? site.origin : null;
  const backend = parse(api);
  // All callers already include /api/v1. Accept a pasted API base with that suffix.
  const base = backend && backend.origin !== origin
    ? backend.origin + backend.pathname.replace(/\/+$/, "").replace(/\/api\/v1$/, "")
    : null;
  return { origin, base, secure: hosted || site?.protocol === "https:" };
}
