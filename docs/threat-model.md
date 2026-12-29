# Threat model

"Tested" names a test in `tests/security` unless stated otherwise. Python tests
are in `backend/tests`.

| Threat | Protection | Tested |
|---|---|---|
| Stranger opens a developer's application | Private by default; signed, expiring access links | `TestTunnelsArePrivateByDefault`, `TestTokensThatMustNotWork` |
| Link leaks through history or Referer | Token moves to an HttpOnly cookie; redirect to a clean URL | `TestAccessLink` |
| Link used as an open redirect | Redirect stays on the same host | `TestAccessLinkRedirectStaysOnHost` |
| Application steals visitor credentials | DevTunnel's cookie and header are removed before forwarding | `TestAccessLink` |
| Takeover of an offline tunnel's name | Custom names stay reserved for their first user | `TestSameNameElsewhere` (integration) |
| One tunnel plants cookies in another | `Domain` removed from cookies set for the shared domain | `TestCookiesCannotSpanTunnels` |
| Stolen API key | Stored hashed; revocation ends tunnels | `TestRevokedKeyEndsTunnel`, `TestSecretsOnDisk` |
| Guessing keys | 256-bit secrets; limit per client address | `TestRateLimits` |
| Agent used to reach other machines (SSRF) | Destination fixed to one localhost port | `TestRequestSmugglingIsRefused` |
| Forged client address | Forwarding headers believed only from `--trusted-proxy` | `TestForwardingHeadersCannotBeSpoofed` |
| Interception | TLS 1.2 or later; CLI refuses plain HTTP except to this machine | `TestOldTLSIsRefused`, `TestCLIRefusesPlainHTTP` |
| Hostile agent exhausts gateway memory | Frame, stream and window limits; violation ends the connection | `TestViolationsEndTheSession` (protocol) |
| Outsider reads or changes another workspace | Every handler checks membership; outsiders get 404 | `test_permissions` (22 actions × 5 kinds of user) |
| Member exceeds their role | Same check, with a minimum role | `test_permissions`, `test_role_hierarchy` |
| Removed member keeps access | Keys revoked for good; tunnels end at the next sync | `test_removing_a_member_ends_their_tunnel` |
| Forwarded invitation lets a stranger in | Works once, for one e-mail address, for 7 days; stored hashed | `test_invitation` |
| Route points at another team's tunnel | Checked when saved, and again by the gateway | `test_routes_cannot_use_another_workspaces_tunnel` |
| Link for a tunnel opens a workspace, or the reverse | Separate token audiences | `test_two_developers_share_one_address` |
| Page behind a tunnel makes changes in the dashboard (CSRF) | `Origin` must be the dashboard's own | Checked by hand |
| Stolen dashboard token | Tokens stay in HttpOnly cookies, out of reach of scripts | Checked by hand |
| Forged sign-in token | Supabase keys only; issuer, audience and expiry checked | `test_verify` |
| Someone poses as the gateway | Separate gateway token on `/internal` | `test_sync_needs_the_gateway_token` |

## Not covered yet

- **Supabase was tested only against a stand-in**, not a real project.
- **A public workspace exposes private tunnels** that are routed there. Only
  admins can turn this on, after a warning.

- **JavaScript can still set domain-wide cookies.** Before opening the service
  to strangers, put the tunnel domain on the
  [Public Suffix List](https://publicsuffix.org/), and keep the dashboard on a
  different domain.
- **One access link cannot be cancelled** before it expires. Stopping the
  tunnel makes it useless until a tunnel with that name runs again. Changing
  the signing secret cancels all links. Links that a removed member made earlier
  keep working until they expire.
- **The gateway operator can read traffic**, because TLS ends at the gateway.
- **Public phishing pages.** There is no abuse reporting or scanning. Give API
  keys only to people you trust.
- **No bandwidth quota.** Neither the logs nor the traffic counts contain paths,
  query strings or tokens.
- No independent security review has been done.
