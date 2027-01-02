import type {
  ApiKey,
  AuditEntry,
  Difference,
  Exchange,
  Fault,
  HttpMessage,
  Invite,
  Member,
  Metrics,
  RecordingDetail,
  ReplayDetail,
  RequestDetail,
  Route,
  TestDetail,
  TestStep,
  Tunnel,
  User,
  Workspace,
} from "@/lib/api";

// All data in this module is strictly fictional and uses RFC 2606/6761/5737
// reserved domains, emails, and IP addresses. No real API calls, credentials,
// tokens, or tunnels exist here.

export const DEMO_GATEWAY_URL = "https://devtunnel.demo.example";
export const DEMO_USER: User = { id: "demo-user-maya", email: "maya.lin@example.com" };

const BASE_MS = Date.parse("2027-01-02T07:00:00.000Z");
const minutesBefore = (m: number) => new Date(BASE_MS - m * 60_000).toISOString();
const hoursBefore = (h: number) => new Date(BASE_MS - h * 3_600_000).toISOString();
const daysBefore = (d: number) => new Date(BASE_MS - d * 86_400_000).toISOString();
const minutesAfter = (m: number) => new Date(BASE_MS + m * 60_000).toISOString();

export type DemoRecording = RecordingDetail & {
  /** Duration in ms for the simulated storyboard player. */
  duration_ms: number;
};

export type DemoFault = Fault & {
  /** Initial countdown seconds shown for pre-seeded active demo faults. */
  initial_remaining_seconds?: number;
};

export type DemoWorkspaceData = {
  tunnels: Tunnel[];
  routes: Route[];
  members: Member[];
  invites: Invite[];
  apiKeys: ApiKey[];
  audit: AuditEntry[];
  recordings: DemoRecording[];
  requests: RequestDetail[];
  tests: TestDetail[];
  replays: ReplayDetail[];
  faults: DemoFault[];
  metrics: Record<1 | 24 | 168, Metrics>;
};

export type DemoState = {
  workspaces: Workspace[];
  activeWorkspaceId: string;
  data: Record<string, DemoWorkspaceData>;
  nextSeq: number;
};

function buildSeries(hours: 1 | 24 | 168, seed: number): Metrics {
  const buckets = hours === 1 ? 12 : hours === 24 ? 24 : 28;
  const stepSeconds = Math.round((hours * 3600) / buckets);
  const series: { at: string; requests: number; errors: number }[] = [];
  let total = 0;
  let errors = 0;
  for (let i = buckets - 1; i >= 0; i--) {
    const wave = Math.sin((i + seed) * 0.55) * 0.4 + Math.cos((i + seed) * 0.25) * 0.3 + 1.05;
    const base = hours === 1 ? 38 : hours === 24 ? 95 : 420;
    const reqs = Math.max(4, Math.round(base * wave * (seed === 1 ? 1 : 0.45)));
    const spike = i === Math.floor(buckets * 0.35) || i === Math.floor(buckets * 0.7);
    const errs = spike ? Math.max(1, Math.round(reqs * 0.06)) : i % 5 === 0 ? 1 : 0;
    series.push({
      at: new Date(BASE_MS - i * stepSeconds * 1000).toISOString(),
      requests: reqs,
      errors: Math.min(errs, reqs),
    });
    total += reqs;
    errors += Math.min(errs, reqs);
  }
  return {
    hours,
    step_seconds: stepSeconds,
    active_tunnels: seed === 1 ? 3 : 1,
    requests: total,
    errors,
    p95_ms: seed === 1 ? (hours === 1 ? 148 : hours === 24 ? 214 : 265) : 132,
    series,
  };
}

export function generatePlaywrightCode(name: string, host: string, steps: TestStep[]): string {
  const safeName = name.replaceAll("'", "\\'");
  const lines = [
    `import { test, expect } from '@playwright/test';`,
    ``,
    `// Fictional preview only — generated inside sample-data demo mode.`,
    `test('${safeName}', async ({ page }) => {`,
    `  const baseUrl = 'https://${host}';`,
  ];
  for (const s of steps) {
    const target = s.targets[s.target];
    const value = (s.value ?? "").replaceAll("'", "\\'");
    const locator = !target
      ? `page.locator('body')`
      : target.by === "testid"
        ? `page.getByTestId('${target.value.replaceAll("'", "\\'")}')`
        : target.by === "role"
          ? `page.getByRole('${(target.role ?? "button").replaceAll("'", "\\'")}', { name: '${target.value.replaceAll("'", "\\'")}' })`
          : target.by === "label"
            ? `page.getByLabel('${target.value.replaceAll("'", "\\'")}')`
            : target.by === "placeholder"
              ? `page.getByPlaceholder('${target.value.replaceAll("'", "\\'")}')`
              : target.by === "text"
                ? `page.getByText('${target.value.replaceAll("'", "\\'")}')`
                : `page.locator('${target.value.replaceAll("'", "\\'")}')`;

    switch (s.action) {
      case "goto":
        lines.push(`  await page.goto(baseUrl + '${value || "/"}');`);
        break;
      case "click":
        lines.push(`  await ${locator}.click();`);
        break;
      case "fill":
        lines.push(`  await ${locator}.fill('${value}');`);
        break;
      case "select":
        lines.push(`  await ${locator}.selectOption('${value}');`);
        break;
      case "check":
        lines.push(`  await ${locator}.check();`);
        break;
      case "uncheck":
        lines.push(`  await ${locator}.uncheck();`);
        break;
      case "press":
        lines.push(`  await ${target ? locator : "page.keyboard"}.press('${value || "Enter"}');`);
        break;
      case "expect_text":
        lines.push(`  await expect(${locator}).toContainText('${value}');`);
        break;
      case "expect_gone":
        lines.push(`  await expect(${locator}).toBeHidden();`);
        break;
      case "expect_url":
        lines.push(`  await expect(page).toHaveURL(new RegExp('${value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}'));`);
        break;
    }
  }
  lines.push(`});`);
  return lines.join("\n");
}

function parseJsonObject(msg: HttpMessage): Record<string, unknown> | null {
  if (!msg.body?.text) return null;
  try {
    const parsed: unknown = JSON.parse(msg.body.text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function matchesIgnore(field: string, ignore: string[]): boolean {
  if (!field) return false;
  const normalized = field.replace(/\[\d+\]/g, "[]");
  const leaf = field.split(".").pop() ?? field;
  return ignore.some((rule) => rule === field || rule === normalized || rule === leaf);
}

function diffValues(path: string, before: unknown, after: unknown, out: Difference[]) {
  if (Object.is(before, after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const len = Math.max(before.length, after.length);
    for (let i = 0; i < len; i++) {
      const nextPath = `${path}[${i}]`;
      if (i >= before.length) out.push({ part: "body", field: nextPath, change: "added", before: null, after: JSON.stringify(after[i]) });
      else if (i >= after.length) out.push({ part: "body", field: nextPath, change: "removed", before: JSON.stringify(before[i]), after: null });
      else diffValues(nextPath, before[i], after[i], out);
    }
    return;
  }
  if (before && after && typeof before === "object" && typeof after === "object") {
    const bObj = before as Record<string, unknown>;
    const aObj = after as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(bObj), ...Object.keys(aObj)])];
    for (const k of keys) {
      const nextPath = path ? `${path}.${k}` : k;
      if (!(k in bObj)) out.push({ part: "body", field: nextPath, change: "added", before: null, after: JSON.stringify(aObj[k]) });
      else if (!(k in aObj)) out.push({ part: "body", field: nextPath, change: "removed", before: JSON.stringify(bObj[k]), after: null });
      else diffValues(nextPath, bObj[k], aObj[k], out);
    }
    return;
  }
  out.push({
    part: "body",
    field: path,
    change: "changed",
    before: before === undefined ? null : JSON.stringify(before),
    after: after === undefined ? null : JSON.stringify(after),
  });
}

const VOLATILE_HEADERS = new Set(["date", "x-request-id", "etag", "content-length", "age"]);

export function computeComparison(original: Exchange, result: Exchange, ignore: string[]): NonNullable<ReplayDetail["comparison"]> {
  const raw: Difference[] = [];
  if (original.status !== result.status) {
    raw.push({
      part: "status",
      field: "status",
      change: "changed",
      before: String(original.status),
      after: String(result.status),
    });
  }

  const origHeaders = new Map(original.response.headers.map(([k, v]): [string, string] => [k.toLowerCase(), v]));
  const resHeaders = new Map(result.response.headers.map(([k, v]): [string, string] => [k.toLowerCase(), v]));
  for (const key of new Set([...origHeaders.keys(), ...resHeaders.keys()])) {
    if (VOLATILE_HEADERS.has(key)) continue;
    const before = origHeaders.get(key) ?? null;
    const after = resHeaders.get(key) ?? null;
    if (before === after || (before === "[redacted]" && after === "[redacted]")) continue;
    raw.push({
      part: "header",
      field: key,
      change: before === null ? "added" : after === null ? "removed" : "changed",
      before,
      after,
    });
  }

  const bJson = parseJsonObject(original.response);
  const aJson = parseJsonObject(result.response);
  if (bJson && aJson) {
    diffValues("", bJson, aJson, raw);
  } else if ((original.response.body?.text ?? "") !== (result.response.body?.text ?? "")) {
    raw.push({
      part: "body",
      field: "",
      change: "changed",
      before: original.response.body?.text ?? null,
      after: result.response.body?.text ?? null,
    });
  }

  const differences: Difference[] = [];
  let ignored = 0;
  for (const d of raw) {
    if (d.part !== "status" && matchesIgnore(d.field, ignore)) ignored += 1;
    else differences.push(d);
  }
  const notes: string[] = [];
  if (result.fault) notes.push(`Simulated note: the response included a fictional ${result.fault} fault.`);
  return {
    verdict: differences.length === 0 ? "same" : "different",
    differences: differences.slice(0, 50),
    more: Math.max(0, differences.length - 50),
    ignored,
    notes,
  };
}

export function createInitialDemoState(): DemoState {
  const harbor: Workspace = {
    id: "ws-harbor-shop",
    name: "Harbor Shop",
    slug: "harbor-shop",
    public: false,
    allow_public_tunnels: true,
    inspect_requests: true,
    created_at: daysBefore(24),
    role: "owner",
    url: "https://harbor-shop.demo.example",
  };
  const civic: Workspace = {
    id: "ws-civic-notes",
    name: "Civic Notes",
    slug: "civic-notes",
    public: true,
    allow_public_tunnels: false,
    inspect_requests: false,
    created_at: daysBefore(9),
    role: "developer",
    url: "https://civic-notes.demo.example",
  };

  const harborTunnels: Tunnel[] = [
    {
      id: "tun-web",
      name: "harbor-web",
      url: "https://harbor-web.demo.example",
      ephemeral: false,
      public: false,
      local_port: 3000,
      created_by: "maya.lin@example.com",
      created_at: daysBefore(14),
      last_seen_at: minutesBefore(1),
      connected: true,
      connected_at: hoursBefore(3),
      connected_by: "maya.lin@example.com",
      agent_version: "1.4.0-demo",
    },
    {
      id: "tun-api",
      name: "harbor-api",
      url: "https://harbor-api.demo.example",
      ephemeral: false,
      public: false,
      local_port: 8000,
      created_by: "samir.patel@example.com",
      created_at: daysBefore(14),
      last_seen_at: minutesBefore(1),
      connected: true,
      connected_at: hoursBefore(2),
      connected_by: "samir.patel@example.com",
      agent_version: "1.4.0-demo",
    },
    {
      id: "tun-payments",
      name: "payments-sandbox",
      url: "https://payments-sandbox.demo.example",
      ephemeral: false,
      public: true,
      local_port: 4242,
      created_by: "samir.patel@example.com",
      created_at: daysBefore(5),
      last_seen_at: minutesBefore(2),
      connected: true,
      connected_at: minutesBefore(45),
      connected_by: "samir.patel@example.com",
      agent_version: "1.4.0-demo",
    },
    {
      id: "tun-docs",
      name: "harbor-docs",
      url: "https://harbor-docs.demo.example",
      ephemeral: false,
      public: false,
      local_port: 5173,
      created_by: "elena.rossi@example.org",
      created_at: daysBefore(11),
      last_seen_at: hoursBefore(16),
      connected: false,
      connected_at: null,
      connected_by: null,
      agent_version: "1.3.2-demo",
    },
  ];

  const harborRoutes: Route[] = [
    { id: "rt-root", path_prefix: "/", strip_prefix: false, tunnel_id: "tun-web", tunnel_name: "harbor-web", connected: true },
    { id: "rt-api", path_prefix: "/api", strip_prefix: false, tunnel_id: "tun-api", tunnel_name: "harbor-api", connected: true },
    { id: "rt-webhooks", path_prefix: "/webhooks/payments", strip_prefix: true, tunnel_id: "tun-payments", tunnel_name: "payments-sandbox", connected: true },
    { id: "rt-docs", path_prefix: "/docs", strip_prefix: true, tunnel_id: "tun-docs", tunnel_name: "harbor-docs", connected: false },
  ];

  const harborMembers: Member[] = [
    { user_id: "demo-user-maya", email: "maya.lin@example.com", role: "owner", created_at: daysBefore(24) },
    { user_id: "demo-user-samir", email: "samir.patel@example.com", role: "admin", created_at: daysBefore(21) },
    { user_id: "demo-user-elena", email: "elena.rossi@example.org", role: "developer", created_at: daysBefore(15) },
    { user_id: "demo-user-devon", email: "devon.brooks@example.org", role: "viewer", created_at: daysBefore(8) },
  ];

  const harborInvites: Invite[] = [
    {
      id: "inv-qa",
      email: "nina.kapoor@example.com",
      role: "developer",
      created_at: hoursBefore(5),
      expires_at: minutesAfter(60 * 24 * 6),
    },
  ];

  const harborKeys: ApiKey[] = [
    {
      id: "sample_maya_01",
      name: "Maya laptop (fictional)",
      user_id: "demo-user-maya",
      user_email: "maya.lin@example.com",
      created_at: daysBefore(18),
      last_used_at: minutesBefore(4),
    },
    {
      id: "sample_samir_02",
      name: "Samir desktop (fictional)",
      user_id: "demo-user-samir",
      user_email: "samir.patel@example.com",
      created_at: daysBefore(14),
      last_used_at: minutesBefore(9),
    },
    {
      id: "sample_elena_03",
      name: "Elena QA box (fictional)",
      user_id: "demo-user-elena",
      user_email: "elena.rossi@example.org",
      created_at: daysBefore(6),
      last_used_at: null,
    },
  ];

  const harborRequests: RequestDetail[] = [
    {
      id: 1042,
      host: "harbor-api.demo.example",
      at: minutesBefore(28),
      method: "POST",
      path: "/api/cart/coupon",
      status: 500,
      duration_ms: 412,
      recording_id: "rec-coupon",
      fault: null,
      request: {
        headers: [
          ["host", "harbor-api.demo.example"],
          ["content-type", "application/json"],
          ["authorization", "[redacted]"],
          ["cookie", "[redacted]"],
          ["x-cart-id", "cart_demo_9821"],
        ],
        body: {
          type: "application/json",
          size: 46,
          text: JSON.stringify({ code: "SAVE20", currency: "USD", subtotal: 8400 }, null, 2),
          omitted: "",
        },
      },
      response: {
        headers: [
          ["content-type", "application/json"],
          ["x-request-id", "req_demo_1042"],
          ["date", "Sat, 02 Jan 2027 06:32:00 GMT"],
        ],
        body: {
          type: "application/json",
          size: 92,
          text: JSON.stringify(
            {
              error: "discount_rounding_error",
              message: "Discount total must be recalculated before tax",
              cart_id: "cart_demo_9821",
            },
            null,
            2,
          ),
          omitted: "",
        },
      },
    },
    {
      id: 1041,
      host: "harbor-api.demo.example",
      at: minutesBefore(27),
      method: "GET",
      path: "/api/catalog?category=jackets&limit=2",
      status: 200,
      duration_ms: 94,
      recording_id: "rec-coupon",
      fault: null,
      request: {
        headers: [
          ["host", "harbor-api.demo.example"],
          ["accept", "application/json"],
          ["cookie", "[redacted]"],
        ],
        body: null,
      },
      response: {
        headers: [
          ["content-type", "application/json"],
          ["cache-control", "public, max-age=60"],
          ["x-request-id", "req_demo_1041"],
        ],
        body: {
          type: "application/json",
          size: 215,
          text: JSON.stringify(
            {
              updated_at: "2027-01-02T06:33:00Z",
              items: [
                { id: "sku_101", name: "Storm Shell Jacket", price_cents: 12900, in_stock: true },
                { id: "sku_102", name: "Harbor Fleece", price_cents: 8400, in_stock: true },
              ],
            },
            null,
            2,
          ),
          omitted: "",
        },
      },
    },
    {
      id: 1040,
      host: "harbor-api.demo.example",
      at: minutesBefore(19),
      method: "GET",
      path: "/api/orders/ord_demo_441",
      status: 503,
      duration_ms: 2150,
      recording_id: null,
      fault: "http_error",
      request: {
        headers: [
          ["host", "harbor-api.demo.example"],
          ["accept", "application/json"],
          ["authorization", "[redacted]"],
        ],
        body: null,
      },
      response: {
        headers: [
          ["content-type", "application/json"],
          ["retry-after", "5"],
        ],
        body: {
          type: "application/json",
          size: 62,
          text: JSON.stringify({ error: "simulated_503", detail: "Injected by network lab" }, null, 2),
          omitted: "",
        },
      },
    },
    {
      id: 1039,
      host: "harbor-web.demo.example",
      at: minutesBefore(16),
      method: "GET",
      path: "/checkout",
      status: 200,
      duration_ms: 148,
      recording_id: "rec-coupon",
      fault: null,
      request: {
        headers: [
          ["host", "harbor-web.demo.example"],
          ["accept", "text/html"],
        ],
        body: null,
      },
      response: {
        headers: [["content-type", "text/html; charset=utf-8"]],
        body: { type: "text/html", size: 18420, text: "", omitted: "HTML body omitted in sample data" },
      },
    },
    {
      id: 1038,
      host: "payments-sandbox.demo.example",
      at: minutesBefore(11),
      method: "POST",
      path: "/webhooks/payments/charge-succeeded",
      status: 202,
      duration_ms: 63,
      recording_id: null,
      fault: null,
      request: {
        headers: [
          ["host", "payments-sandbox.demo.example"],
          ["content-type", "application/json"],
          ["x-webhook-signature", "[redacted]"],
        ],
        body: {
          type: "application/json",
          size: 74,
          text: JSON.stringify({ event: "charge.succeeded", order_id: "ord_demo_440", amount_cents: 8400 }, null, 2),
          omitted: "",
        },
      },
      response: {
        headers: [["content-type", "application/json"]],
        body: {
          type: "application/json",
          size: 27,
          text: JSON.stringify({ accepted: true }),
          omitted: "",
        },
      },
    },
    {
      id: 1037,
      host: "harbor-api.demo.example",
      at: minutesBefore(7),
      method: "GET",
      path: "/api/shipping/rates?zip=02110",
      status: 429,
      duration_ms: 18,
      recording_id: null,
      fault: "latency",
      request: {
        headers: [
          ["host", "harbor-api.demo.example"],
          ["accept", "application/json"],
        ],
        body: null,
      },
      response: {
        headers: [
          ["content-type", "application/json"],
          ["retry-after", "10"],
        ],
        body: {
          type: "application/json",
          size: 56,
          text: JSON.stringify({ error: "rate_limited", retry_after_seconds: 10 }, null, 2),
          omitted: "",
        },
      },
    },
  ];

  const harborRecordings: DemoRecording[] = [
    {
      id: "rec-coupon",
      title: "Coupon code does not lower checkout total",
      host: "harbor-shop.demo.example",
      note: "Fictional recording: applying SAVE20 on the checkout screen returns HTTP 500 and keeps the old total.",
      status: "complete",
      app_version: "2.4.1-demo",
      keep_inputs: true,
      created_by: "elena.rossi@example.org",
      created_at: minutesBefore(35),
      started_at: minutesBefore(30),
      ended_at: minutesBefore(26),
      steps: 4,
      errors: 1,
      start_url: "/checkout",
      user_agent: "Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36",
      width: 1440,
      height: 900,
      clock_offset_ms: 0,
      chunks: [0],
      duration_ms: 18_000,
      recorded_steps: [
        { t: Date.parse(minutesBefore(30)) + 1_000, action: "goto", targets: [], value: "/checkout" },
        {
          t: Date.parse(minutesBefore(30)) + 5_000,
          action: "fill",
          targets: [
            { by: "label", value: "Coupon code", role: null, nth: null },
            { by: "placeholder", value: "Enter promo code", role: null, nth: null },
          ],
          value: "SAVE20",
        },
        {
          t: Date.parse(minutesBefore(30)) + 9_500,
          action: "click",
          targets: [
            { by: "role", value: "Apply coupon", role: "button", nth: null },
            { by: "testid", value: "apply-coupon-btn", role: null, nth: null },
          ],
          value: null,
        },
        {
          t: Date.parse(minutesBefore(30)) + 15_000,
          action: "expect_text",
          targets: [{ by: "testid", value: "order-total", role: null, nth: null }],
          value: "$67.20",
        },
      ],
      recorded_errors: [
        {
          t: Date.parse(minutesBefore(30)) + 12_200,
          kind: "console",
          message: "Failed to apply coupon: HTTP 500 discount_rounding_error",
          stack: "at applyCoupon (checkout/coupon.ts:48:11)\nat async onClick (checkout/page.tsx:92:5)",
        },
      ],
    },
    {
      id: "rec-mobile-nav",
      title: "Mobile filter drawer stays open after apply",
      host: "harbor-shop.demo.example",
      note: "Fictional recording: tapping Apply Filters updates results but leaves the drawer visible.",
      status: "recording",
      app_version: "2.4.1-demo",
      keep_inputs: false,
      created_by: "maya.lin@example.com",
      created_at: minutesBefore(12),
      started_at: minutesBefore(10),
      ended_at: null,
      steps: 2,
      errors: 0,
      start_url: "/catalog",
      user_agent: "Mozilla/5.0 Firefox/134.0",
      width: 390,
      height: 844,
      clock_offset_ms: 0,
      chunks: [0],
      duration_ms: 10_000,
      recorded_steps: [
        { t: Date.parse(minutesBefore(10)) + 800, action: "click", targets: [{ by: "role", value: "Filters", role: "button", nth: null }], value: null },
        { t: Date.parse(minutesBefore(10)) + 4_500, action: "check", targets: [{ by: "label", value: "In stock only", role: null, nth: null }], value: null },
      ],
      recorded_errors: [],
    },
    {
      id: "rec-empty-waiting",
      title: "Invoice PDF export times out on large orders",
      host: "harbor-shop.demo.example",
      note: "",
      status: "waiting",
      app_version: null,
      keep_inputs: false,
      created_by: "samir.patel@example.com",
      created_at: minutesBefore(6),
      started_at: null,
      ended_at: null,
      steps: 0,
      errors: 0,
      start_url: null,
      user_agent: null,
      width: null,
      height: null,
      clock_offset_ms: 0,
      chunks: [],
      duration_ms: 0,
      recorded_steps: [],
      recorded_errors: [],
    },
  ];

  const couponSteps: TestStep[] = [
    { action: "goto", targets: [], target: 0, value: "/checkout" },
    {
      action: "fill",
      targets: [
        { by: "label", value: "Coupon code", role: null, nth: null },
        { by: "placeholder", value: "Enter promo code", role: null, nth: null },
      ],
      target: 0,
      value: "SAVE20",
    },
    {
      action: "click",
      targets: [
        { by: "role", value: "Apply coupon", role: "button", nth: null },
        { by: "testid", value: "apply-coupon-btn", role: null, nth: null },
      ],
      target: 0,
      value: null,
    },
    { action: "expect_text", targets: [{ by: "testid", value: "order-total", role: null, nth: null }], target: 0, value: "$67.20" },
  ];

  const cartSteps: TestStep[] = [
    { action: "goto", targets: [], target: 0, value: "/catalog" },
    { action: "click", targets: [{ by: "role", value: "Add to bag", role: "button", nth: 0 }], target: 0, value: null },
    { action: "expect_text", targets: [{ by: "testid", value: "bag-count", role: null, nth: null }], target: 0, value: "1" },
  ];

  const draftSteps: TestStep[] = [
    { action: "goto", targets: [], target: 0, value: "/account" },
    { action: "fill", targets: [{ by: "label", value: "Email", role: null, nth: null }], target: 0, value: null },
    { action: "click", targets: [{ by: "role", value: "Save preferences", role: "button", nth: null }], target: 0, value: null },
  ];

  const couponRunFailed = {
    id: "run-coupon-02",
    status: "failed" as const,
    started_by: "maya.lin@example.com",
    failed_step: 3,
    message: `Expected [data-testid="order-total"] to contain "$67.20"\nReceived: "$84.00" (HTTP 500 on POST /api/cart/coupon)`,
    duration_ms: 4200,
    artifacts: [],
    created_at: minutesBefore(18),
    finished_at: minutesBefore(18),
  };

  const cartRunPassed = {
    id: "run-cart-01",
    status: "passed" as const,
    started_by: "samir.patel@example.com",
    failed_step: null,
    message: "All 3 fictional assertions passed in simulated runner.",
    duration_ms: 2800,
    artifacts: [],
    created_at: hoursBefore(2),
    finished_at: hoursBefore(2),
  };

  const harborTests: TestDetail[] = [
    {
      id: "tst-coupon",
      name: "Applying SAVE20 lowers checkout total",
      host: "harbor-shop.demo.example",
      recording_id: "rec-coupon",
      created_by: "elena.rossi@example.org",
      created_at: minutesBefore(24),
      approved_at: minutesBefore(20),
      approved_by: "maya.lin@example.com",
      last_run: couponRunFailed,
      steps: couponSteps,
      notes: ["Sample data note: simulated runs do not launch containers or Playwright."],
      problems: [],
      code: generatePlaywrightCode("Applying SAVE20 lowers checkout total", "harbor-shop.demo.example", couponSteps),
      runs: [
        couponRunFailed,
        {
          id: "run-coupon-01",
          status: "error",
          started_by: "elena.rossi@example.org",
          failed_step: null,
          message: "Simulated runner notice: earlier draft could not reach demo host.",
          duration_ms: 1100,
          artifacts: [],
          created_at: minutesBefore(22),
          finished_at: minutesBefore(22),
        },
      ],
    },
    {
      id: "tst-cart",
      name: "Adding item updates bag count",
      host: "harbor-shop.demo.example",
      recording_id: null,
      created_by: "samir.patel@example.com",
      created_at: daysBefore(2),
      approved_at: daysBefore(2),
      approved_by: "maya.lin@example.com",
      last_run: cartRunPassed,
      steps: cartSteps,
      notes: [],
      problems: [],
      code: generatePlaywrightCode("Adding item updates bag count", "harbor-shop.demo.example", cartSteps),
      runs: [cartRunPassed],
    },
    {
      id: "tst-preferences",
      name: "Saving account preferences (draft)",
      host: "harbor-shop.demo.example",
      recording_id: null,
      created_by: "elena.rossi@example.org",
      created_at: hoursBefore(4),
      approved_at: null,
      approved_by: null,
      last_run: null,
      steps: draftSteps,
      notes: ["Enter a fictional test email value in step 2 before approving."],
      problems: [{ step: 1, message: "Step 2 was hidden during recording. Add a fictional test value." }],
      code: generatePlaywrightCode("Saving account preferences (draft)", "harbor-shop.demo.example", draftSteps),
      runs: [],
    },
  ];

  const couponOrig: Exchange = {
    host: "harbor-api.demo.example",
    at: minutesBefore(28),
    method: "POST",
    path: "/api/cart/coupon",
    status: 500,
    duration_ms: 412,
    fault: null,
    request: harborRequests[0].request,
    response: harborRequests[0].response,
  };
  const couponFixed: Exchange = {
    host: "harbor-api.demo.example",
    at: minutesBefore(8),
    method: "POST",
    path: "/api/cart/coupon",
    status: 200,
    duration_ms: 118,
    fault: null,
    request: harborRequests[0].request,
    response: {
      headers: [
        ["content-type", "application/json"],
        ["x-request-id", "req_demo_replay_01"],
        ["x-cache", "miss"],
      ],
      body: {
        type: "application/json",
        size: 86,
        text: JSON.stringify(
          {
            cart_id: "cart_demo_9821",
            code: "SAVE20",
            discount_cents: 1680,
            total_cents: 6720,
          },
          null,
          2,
        ),
        omitted: "",
      },
    },
  };

  const catalogOrig: Exchange = {
    host: "harbor-api.demo.example",
    at: minutesBefore(27),
    method: "GET",
    path: "/api/catalog?category=jackets&limit=2",
    status: 200,
    duration_ms: 94,
    fault: null,
    request: harborRequests[1].request,
    response: harborRequests[1].response,
  };
  const catalogNow: Exchange = {
    host: "harbor-api.demo.example",
    at: minutesBefore(5),
    method: "GET",
    path: "/api/catalog?category=jackets&limit=2",
    status: 200,
    duration_ms: 88,
    fault: null,
    request: harborRequests[1].request,
    response: {
      headers: [
        ["content-type", "application/json"],
        ["cache-control", "public, max-age=60"],
        ["x-request-id", "req_demo_replay_02"],
      ],
      body: {
        type: "application/json",
        size: 215,
        text: JSON.stringify(
          {
            updated_at: "2027-01-02T06:55:00Z",
            items: [
              { id: "sku_101", name: "Storm Shell Jacket", price_cents: 12900, in_stock: true },
              { id: "sku_102", name: "Harbor Fleece", price_cents: 8400, in_stock: true },
            ],
          },
          null,
          2,
        ),
        omitted: "",
      },
    },
  };

  const harborReplays: ReplayDetail[] = [
    {
      id: "rpl-coupon-fix",
      host: "harbor-api.demo.example",
      method: "POST",
      path: "/api/cart/coupon",
      status: "done",
      message: "Simulated replay completed with HTTP 200 instead of HTTP 500.",
      created_by: "samir.patel@example.com",
      created_at: minutesBefore(8),
      verdict: "different",
      original: couponOrig,
      result: couponFixed,
      ignore: [],
      comparison: computeComparison(couponOrig, couponFixed, []),
    },
    {
      id: "rpl-catalog-same",
      host: "harbor-api.demo.example",
      method: "GET",
      path: "/api/catalog?category=jackets&limit=2",
      status: "done",
      message: "Ignored updated_at timestamp — remaining catalog payload matches.",
      created_by: "maya.lin@example.com",
      created_at: minutesBefore(5),
      verdict: "same",
      original: catalogOrig,
      result: catalogNow,
      ignore: ["updated_at"],
      comparison: computeComparison(catalogOrig, catalogNow, ["updated_at"]),
    },
  ];

  const harborFaults: DemoFault[] = [
    {
      id: "flt-slow-api",
      host: "harbor-api.demo.example",
      path_prefix: "/api/shipping",
      percent: 50,
      kind: "latency",
      settings: { delay_ms: 2500, jitter_ms: 500 },
      hits: 42,
      created_by: "samir.patel@example.com",
      created_at: minutesBefore(12),
      expires_at: minutesAfter(18),
      active: true,
      initial_remaining_seconds: 18 * 60,
    },
    {
      id: "flt-old-503",
      host: "harbor-api.demo.example",
      path_prefix: "/api/orders",
      percent: 25,
      kind: "http_error",
      settings: { status: 503, retry_after: 5 },
      hits: 19,
      created_by: "maya.lin@example.com",
      created_at: hoursBefore(6),
      expires_at: hoursBefore(5),
      active: false,
    },
  ];

  const harborAudit: AuditEntry[] = [
    { id: 105, actor_email: "samir.patel@example.com", action: "fault.start", target: "harbor-api /api/shipping", detail: { kind: "latency", delay_ms: 2500 }, ip: "198.51.100.14", created_at: minutesBefore(12) },
    { id: 104, actor_email: "maya.lin@example.com", action: "test.approve", target: "Applying SAVE20 lowers checkout total", detail: { steps: 4 }, ip: "203.0.113.8", created_at: minutesBefore(20) },
    { id: 103, actor_email: "elena.rossi@example.org", action: "recording.create", target: "Coupon code does not lower checkout total", detail: { host: "harbor-shop.demo.example" }, ip: "192.0.2.42", created_at: minutesBefore(35) },
    { id: 102, actor_email: "samir.patel@example.com", action: "route.create", target: "/webhooks/payments", detail: { tunnel: "payments-sandbox", strip_prefix: true }, ip: "198.51.100.14", created_at: daysBefore(5) },
    { id: 101, actor_email: "maya.lin@example.com", action: "workspace.create", target: "Harbor Shop", detail: { slug: "harbor-shop" }, ip: "203.0.113.8", created_at: daysBefore(24) },
  ];

  const civicTunnels: Tunnel[] = [
    {
      id: "tun-civic-web",
      name: "civic-web",
      url: "https://civic-web.demo.example",
      ephemeral: false,
      public: true,
      local_port: 3000,
      created_by: "maya.lin@example.com",
      created_at: daysBefore(9),
      last_seen_at: minutesBefore(3),
      connected: true,
      connected_at: hoursBefore(1),
      connected_by: "maya.lin@example.com",
      agent_version: "1.4.0-demo",
    },
  ];

  const civicData: DemoWorkspaceData = {
    tunnels: civicTunnels,
    routes: [{ id: "rt-civic-root", path_prefix: "/", strip_prefix: false, tunnel_id: "tun-civic-web", tunnel_name: "civic-web", connected: true }],
    members: [
      { user_id: "demo-user-alex", email: "alex.rivera@example.org", role: "owner", created_at: daysBefore(9) },
      { user_id: "demo-user-maya", email: "maya.lin@example.com", role: "developer", created_at: daysBefore(8) },
    ],
    invites: [],
    apiKeys: [
      {
        id: "sample_civic_01",
        name: "Maya demo laptop (fictional)",
        user_id: "demo-user-maya",
        user_email: "maya.lin@example.com",
        created_at: daysBefore(7),
        last_used_at: hoursBefore(3),
      },
    ],
    audit: [
      { id: 201, actor_email: "alex.rivera@example.org", action: "workspace.create", target: "Civic Notes", detail: { slug: "civic-notes" }, ip: "198.51.100.77", created_at: daysBefore(9) },
    ],
    recordings: [],
    requests: [],
    tests: [],
    replays: [],
    faults: [],
    metrics: {
      1: buildSeries(1, 2),
      24: buildSeries(24, 2),
      168: buildSeries(168, 2),
    },
  };

  return {
    workspaces: [harbor, civic],
    activeWorkspaceId: harbor.id,
    data: {
      [harbor.id]: {
        tunnels: harborTunnels,
        routes: harborRoutes,
        members: harborMembers,
        invites: harborInvites,
        apiKeys: harborKeys,
        audit: harborAudit,
        recordings: harborRecordings,
        requests: harborRequests,
        tests: harborTests,
        replays: harborReplays,
        faults: harborFaults,
        metrics: {
          1: buildSeries(1, 1),
          24: buildSeries(24, 1),
          168: buildSeries(168, 1),
        },
      },
      [civic.id]: civicData,
    },
    nextSeq: 1000,
  };
}
