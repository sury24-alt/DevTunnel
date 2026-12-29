# Benchmarks

Measured on 29 December 2026 with `make bench`, one run. The gateway, 50
separate CLI processes, the test application and the load generator all shared
the same machine.

Machine: 4 CPU cores, linux/amd64, go1.27.5. Everything ran on this machine over loopback with TLS.

Tunnels reachable at the same time: 50 of 50. Response size: 1024 bytes.

| Measurement | Requests | Success | Throughput | P50 | P95 | P99 |
|---|---|---|---|---|---|---|
| Direct to the app, 500 requests/s | 5000 | 100.000% | 500/s | 0.76 ms | 1.32 ms | 1.43 ms |
| Through DevTunnel, 500 requests/s | 5000 | 100.000% | 500/s | 1.54 ms | 2.21 ms | 2.62 ms |
| Direct to the app, 100 concurrent, no pause | 835171 | 100.000% | 83512/s | 0.99 ms | 2.98 ms | 4.26 ms |
| Through DevTunnel, 100 concurrent, no pause | 64171 | 100.000% | 6411/s | 13.90 ms | 36.30 ms | 49.97 ms |

Added P95 latency at 500 requests/s: 0.89 ms

After a gateway crash and 8 s of downtime: first tunnel back in 0.1 s, 50 of 50 back in 2.7 s.

## How to read this

- **These are loopback results.** Over the internet, the distance between
  visitor, gateway and developer adds to every request and is not included.
- The two paced rows are the fair latency comparison. The "no pause" rows
  saturate all CPU cores, so their latency is mostly waiting time.
- "Direct" is plain HTTP, and the tunnel path includes TLS.
- Rate limits were raised for the test. The defaults allow 100 requests per
  second per tunnel. With default limits, 50 agents reconnecting from one
  address would take longer than shown.
- P50, P95 and P99 count successful requests only.
