# Benchmarks

Measured on 29 December 2026, three runs of each. Everything ran on one machine
with 4 CPU cores (linux/amd64, go1.27.5) over loopback with TLS: 50 separate CLI
processes with one tunnel each, the test application, the load generator and
DevTunnel itself. Responses had 1,024 bytes.

## Against the targets

| Target | Measured here | Met |
|---|---|---|
| 50 tunnels at once | 50 of 50 reachable | yes |
| 100 requests at once | 100 in flight for 10 s, all successful | yes |
| Gateway adds less than 100 ms at P95 | 0.6 ms alone; 1.1 ms as deployed | yes, in this test |
| More than 99% forwarded | 100% of 60,000 requests at a fixed rate | yes |
| Agent reconnects within 5 s | All 50 within 2.6 to 2.9 s after a gateway crash | yes |

These are loopback results. Over the internet, the distance between visitor,
gateway and developer adds to every request. **Do not quote the latency as that
of a public deployment.**

## The gateway alone

`make bench`, with rate limits raised. Middle one of three runs, by P95.

| Measurement | Requests | Success | Throughput | P50 | P95 | P99 |
|---|---|---|---|---|---|---|
| Direct to the app, 500 requests/s | 5000 | 100% | 500/s | 0.69 ms | 1.19 ms | 1.30 ms |
| Through DevTunnel, 500 requests/s | 5000 | 100% | 500/s | 1.23 ms | 1.77 ms | 2.08 ms |
| Through DevTunnel, 100 in flight, application takes 200 ms | 5000 | 100% | 490/s | 201.75 ms | 202.77 ms | 203.38 ms |
| Direct to the app, 100 concurrent, no pause | 940888 | 100% | 94083/s | 0.87 ms | 2.63 ms | 4.30 ms |
| Through DevTunnel, 100 concurrent, no pause | 83571 | 100% | 8350/s | 10.93 ms | 26.73 ms | 35.55 ms |

Added P95 latency at 500 requests/s: 0.58, 0.58 and 0.57 ms.

After a gateway crash and 8 s of downtime, the first tunnel was back in 0.1 s
and all 50 in 2.6, 2.9 and 2.8 s.

## As deployed

`make bench-production`: Nginx, the gateway and the control plane in the
production containers, with the default limits and 5 workspaces.

| Run | Added P95 at 500 requests/s | P95 with 100 in flight, application takes 200 ms | Success |
|---|---|---|---|
| 1 | 1.10 ms | 203.47 ms | 100% |
| 2 | 6.91 ms | 208.07 ms | 100% |
| 3 | 1.09 ms | 203.28 ms | 100% |

A compiler was running on the same machine during run 2. It is listed because
it shows what a busy server does to the latency.

With nobody using it, the whole setup took about 750 MB of memory, 300 MB of
it for Prometheus and Grafana.

## How to read this

- The rows at a fixed rate are the fair latency comparison. The "no pause" rows
  saturate all CPU cores, so their latency is mostly waiting time.
- "Direct" is plain HTTP, and the tunnel path includes TLS.
- The default limits allow 100 requests per second per tunnel, and 2 connection
  requests per second per address. With them, 50 agents behind one address need
  about 40 seconds to connect, and a CLI that is started above the limit gives
  up with "too many requests". Raise `--api-rate` for a large office.
- P50, P95 and P99 count successful requests only.
