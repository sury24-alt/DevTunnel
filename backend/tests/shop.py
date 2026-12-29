"""A small web shop with a bug: a coupon makes its API fail."""
# ruff: noqa: E501

import http.server
import json
import threading

SECRET = "S3CRET-value"
HEAD = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="app-version" content="2.7"><title>Shop</title></head><body>'
LOGIN = f"""{HEAD}<h1>Welcome</h1><form id="f"><input type="hidden" name="csrf" value="{SECRET}">
<label>Email <input name="email"></label><label>Password <input type="password" name="password"></label>
<button>Sign in</button></form><script>
f.onsubmit = async (e) => {{ e.preventDefault();
  await fetch("/api/login", {{method: "POST", headers: {{"Content-Type": "application/json", "Authorization": "Bearer {SECRET}"}},
    body: JSON.stringify({{email: f.email.value, password: f.password.value}})}});
  location.href = "/cart?session_token={SECRET}"; }};
</script>"""
CART = f"""{HEAD}<h1>Cart</h1><label>Coupon <input id="code"></label>
<label>Delivery <select id="d"><option>Standard</option><option>Express</option></select></label>
<label><input type="checkbox" id="g"> Gift wrap</label>
<button id="apply" onclick="apply_()"><span>Apply</span></button><p id="total">Total: ₹500</p>
<script>
async function apply_() {{
  const r = await fetch("/api/coupon?code=" + document.getElementById("code").value);
  if (!r.ok) {{ console.error("coupon failed", r.status, "{SECRET}".length); throw new Error("Cannot read total"); }}
  document.getElementById("total").textContent = "Total: ₹" + (await r.json()).total;
}}
</script>"""


class Shop:
    def __init__(self) -> None:
        self.fixed = False
        self.seen: list[tuple[str, dict[str, str]]] = []
        shop = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def answer(self, status: int, kind: str, body: str) -> None:
                data = body.encode()
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(data)))
                if kind == "text/html":
                    self.send_header("Content-Security-Policy", "style-src 'self'; frame-ancestors 'none'")
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self) -> None:
                shop.seen.append((self.path, dict(self.headers)))
                path = self.path.split("?")[0]
                if path == "/api/coupon":
                    if shop.fixed:
                        self.answer(200, "application/json", '{"total": 400}')
                    else:
                        self.answer(500, "application/json", json.dumps({"error": "no such column", "api_key": SECRET}))
                elif path in ("/login", "/cart"):
                    self.answer(200, "text/html", LOGIN if path == "/login" else CART)
                else:
                    self.answer(404, "text/plain", "not here")

            def do_POST(self) -> None:
                self.rfile.read(int(self.headers["Content-Length"]))
                self.answer(200, "application/json", json.dumps({"access_token": SECRET, "name": "Tess"}))

            def log_message(self, *args: object) -> None:
                pass

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self.server.server_port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
