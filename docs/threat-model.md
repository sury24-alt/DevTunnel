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
| Hostile agent spells `set-cookie` its own way to get past that | Names are normalised when they arrive | `TestHeaderSpellingDoesNotBypassRules` |
| Page of a stranger's tunnel uses a visitor's access to a private one (WebSocket, POST) | `Origin` and `Sec-Fetch-Site` checked; only tunnels of the same owner may | `TestOtherTunnelsCannotUseAVisitorsAccess` |
| Stolen API key | Stored hashed; revocation ends tunnels | `TestRevokedKeyEndsTunnel`, `TestSecretsOnDisk` |
| Guessing keys | 256-bit secrets; limit per client address | `TestRateLimits` |
| Agent used to reach other machines (SSRF) | Destination fixed to one localhost port | `TestRequestSmugglingIsRefused` |
| Forged client address | Forwarding headers believed only from `--trusted-proxy` | `TestForwardingHeadersCannotBeSpoofed` |
| Interception | TLS 1.2 or later; CLI refuses plain HTTP except to this machine | `TestOldTLSIsRefused`, `TestCLIRefusesPlainHTTP` |
| Hostile agent exhausts gateway memory | Frame, stream and window limits; violation ends the connection | `TestViolationsEndTheSession` (protocol) |
| Outsider reads or changes another workspace | Every handler checks membership; outsiders get 404 | `test_permissions` (every action × 5 kinds of user) |
| Member exceeds their role | Same check, with a minimum role | `test_permissions`, `test_role_hierarchy` |
| Removed member keeps access | Keys revoked for good; tunnels end at the next sync | `test_removing_a_member_ends_their_tunnel` |
| Forwarded invitation lets a stranger in | Works once, for one e-mail address, for 7 days; stored hashed | `test_invitation` |
| Route points at another team's tunnel | Checked when saved, and again by the gateway | `test_routes_cannot_use_another_workspaces_tunnel` |
| Link for a tunnel opens a workspace, or the reverse | Separate token audiences | `test_two_developers_share_one_address` |
| Page behind a tunnel makes changes in the dashboard (CSRF) | `Origin` must be the dashboard's own | Checked by hand |
| Stolen dashboard token | Tokens stay in HttpOnly cookies, out of reach of scripts | Checked by hand |
| Forged sign-in token | Supabase keys only; issuer, audience and expiry checked | `test_verify` |
| Someone is recorded without knowing | Recording starts only when the visitor presses Start | `test_a_recorded_bug_becomes_a_test` |
| Secrets end up in recordings or inspected requests | Removed in the browser and gateway, before storage; what cannot be checked is not kept | `TestSecretsAreRemoved`, `TestWhatCannotBeCheckedIsNotKept` (gateway/inspect), `test_a_recorded_bug_becomes_a_test` |
| Recording token used for something else | Separate audience, one recording, one hour | `test_record_token_is_only_for_recording` |
| Uploads fill the storage | Limits on size, time and number of recordings | `test_recording_limits` |
| Recorded page puts code into a test | Code is generated from checked steps, every value escaped | `test_text_cannot_become_code` |
| Test is pointed at another site | Steps hold only paths; the address comes from the workspace | `test_steps_cannot_leave_the_application` |
| Test runs without review | Runs need approval; any change cancels it | `test_a_test_runs_only_after_approval` |
| Page under test attacks the worker or its network (SSRF) | Container without network, privileges or writable disk; private addresses refused | `test_isolation`, `test_public_addresses`, `test_where_a_test_may_connect` |
| Endless test blocks the worker | Time limit; container is removed | `test_endless_test_is_stopped` |
| Small request that takes huge memory to inspect | Limit on nesting; deeper JSON is not kept | `TestWhatCannotBeCheckedIsNotKept` (gateway/inspect) |
| One team's odd request costs others theirs | Captured requests are checked one by one | `test_one_bad_capture_does_not_cost_the_others` |
| New API route without a permission check | Every route must be in the permission matrix, and refuse callers without a token | `test_every_route_is_in_the_permission_matrix`, `test_nothing_works_without_signing_in` |
| Metrics reveal names or addresses | Fixed labels only; separate port, not published | `TestMetricsNameNobody`, `test_metrics_name_nobody` |
| Internal services reachable from outside | Only Nginx is published; Grafana on loopback | `tests/production/smoke.py` |
| Known vulnerability in a dependency | govulncheck, pip-audit and npm audit, on every change and weekly | CI |
| Someone poses as the gateway | Separate gateway token on `/internal` | `test_sync_needs_the_gateway_token` |
| Forgotten fault looks like a real outage | Ends after an hour at most, also when the backend is down; shown on every dashboard page; audit log | `TestEndingAFault` (gateway/lab), `test_a_fault_from_start_to_stop` |
| Fault hits another workspace | Checked when saved, and matched by workspace in the gateway | `test_a_fault_needs_an_own_tunnel`, `TestWhichFaultApplies` |
| Local process uses the lab's loopback ports | They accept only the single-use ID of a waiting request | `TestInnerServerRefusesStrangers` |
| Replay repeats a payment or deletion by accident | Methods that may change data need a confirmation; audit log | `test_a_replay_from_start_to_comparison` |
| Replay is pointed at another site (SSRF) | Only the gateway's address, and only names of the same workspace; redirects are not followed | `test_a_replay_from_start_to_comparison`, `test_replays_cannot_break_out` |
| Secrets entered for a replay leak | Encrypted in the database, removed before sending, never in the queue; the stored copy is redacted by the gateway | `test_a_replay_from_start_to_comparison`, `test_replay_shows_what_changed` |
| Visitor forges the answer to a replay | The mark is signed, for one replay at one address, for 3 minutes | `TestReplayMark` (gateway/security) |

## Not covered yet

- **Redaction works by name.** A secret in an ordinary field, in page text, or in
  an address path is stored. Use test accounts and test data when recording.
- **The team can read the values in test steps**, passwords included.
- **The worker controls Docker**, which amounts to root on its machine. Run it
  on a machine of its own when strangers can create workspaces.
- **Supabase was tested only against a stand-in**, not a real project.
- **A public workspace exposes private tunnels** that are routed there. Only
  admins can turn this on, after a warning.
- **Pages behind tunnels share a site.** The gateway refuses the dangerous
  requests between strangers' tunnels, but JavaScript can still set domain-wide
  cookies, and simple GET requests pass. Before opening the service
  to strangers, put the tunnel domain on the
  [Public Suffix List](https://publicsuffix.org/), and keep the dashboard on a
  different domain.
- **One access link cannot be cancelled** before it expires. Stopping the
  tunnel makes it useless until a tunnel with that name runs again. Changing
  the signing secret cancels all links. Links that a removed member made earlier
  keep working until they expire.
- **The gateway operator can read traffic**, because TLS ends at the gateway.
- **Public phishing pages.** There is no abuse reporting or scanning, and no
  operator page; `docs/deployment.md` shows how to end a tunnel by hand. Give API
  keys only to people you trust.
- **No bandwidth quota.**
- Logs and traffic counts contain no paths, query strings or tokens. Recordings
  and inspected requests do contain paths and redacted query strings.
- **Alerts reach nobody** until an Alertmanager is added.
- Indirect Python dependencies are not pinned, so two builds can differ.
- No independent security review has been done.
