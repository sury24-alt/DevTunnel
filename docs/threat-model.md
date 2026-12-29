# Threat model (phase 1)

"Tested" names a test in `tests/security` unless stated otherwise.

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

## Not covered yet

- **JavaScript can still set domain-wide cookies.** Before opening the service
  to strangers, put the tunnel domain on the
  [Public Suffix List](https://publicsuffix.org/), and keep the dashboard on a
  different domain.
- **One access link cannot be cancelled** before it expires. Stopping the
  tunnel makes it useless until a tunnel with that name runs again. Changing
  the signing secret cancels all links.
- **The gateway operator can read traffic**, because TLS ends at the gateway.
- **Public phishing pages.** There is no abuse reporting or scanning. Give API
  keys only to people you trust.
- **No bandwidth quota**, and no audit log beyond the gateway's own log. The
  log has no paths, query strings or tokens.
- No independent security review has been done.
