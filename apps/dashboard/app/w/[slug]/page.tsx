"use client";

import { ExternalLink, Globe, Lock, Share2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { ConnectHelp } from "@/components/connect-help";
import { Card, Empty, Loaded, PageHeader, Status } from "@/components/page";
import { ShareDialog, useOpenPrivately } from "@/components/share-dialog";
import { TrafficChart } from "@/components/traffic-chart";
import { Button } from "@/components/ui/button";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import { atLeast, get, type Metrics, type Route, type Tunnel } from "@/lib/api";
import { cn, compact } from "@/lib/utils";

const RANGES = [
  { hours: 1, label: "1 hour" },
  { hours: 24, label: "24 hours" },
  { hours: 168, label: "7 days" },
];

export default function Page() {
  const w = useWorkspace();
  const tunnels = useList<Tunnel>("tunnels", 5000);
  return (
    <>
      <PageHeader title={w.name} />
      <Loaded data={tunnels.data} error={tunnels.error} retry={() => tunnels.mutate()}>
        {(list) =>
          list.length === 0 ? (
            <Card>
              {atLeast(w.role, "developer") ? (
                <Empty title="Connect your first service">
                  <ConnectHelp />
                </Empty>
              ) : (
                <Empty title="Nothing is connected yet">
                  <p className="text-muted-foreground">Services appear here when a developer connects one.</p>
                </Empty>
              )}
            </Card>
          ) : (
            <div className="grid gap-8 *:min-w-0">
              <SharedAddress tunnels={list} />
              <Traffic />
            </div>
          )
        }
      </Loaded>
    </>
  );
}

/** What the team's one address leads to right now. */
function SharedAddress({ tunnels }: { tunnels: Tunnel[] }) {
  const w = useWorkspace();
  const routes = useList<Route>("routes", 5000);
  const [sharing, setSharing] = useState(false);
  const { busy, open } = useOpenPrivately();
  const path = `/workspaces/${w.id}/access-links`;
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b p-4">
        <div className="min-w-0">
          <h2 className="text-muted-foreground">Shared address</h2>
          <p className="truncate font-mono text-base font-medium">{w.url}</p>
          <p className="mt-1 flex items-center gap-1.5 text-muted-foreground [&_svg]:size-3.5">
            {w.public ? <Globe aria-hidden /> : <Lock aria-hidden />}
            {w.public ? "Public: anyone can open it" : "Private: opens with an access link"}
          </p>
        </div>
        <div className="flex gap-2">
          {!w.public && (
            <Button variant="outline" onClick={() => setSharing(true)}>
              <Share2 /> Share
            </Button>
          )}
          <Button disabled={busy} onClick={() => (w.public ? window.open(w.url, "_blank", "noopener") : open(path))}>
            <ExternalLink /> Open
          </Button>
        </div>
      </div>
      <Loaded data={routes.data} error={routes.error} retry={() => routes.mutate()}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="No paths lead anywhere yet">
              <p className="text-muted-foreground">Send each path of the shared address to somebody&apos;s tunnel.</p>
              <Button variant="outline" asChild>
                <Link href={`/w/${w.slug}/routing`}>Set up routing</Link>
              </Button>
            </Empty>
          ) : (
            <ul className="divide-y">
              {list.map((r) => {
                const t = tunnels.find((t) => t.id === r.tunnel_id);
                return (
                  <li key={r.id} className="grid grid-cols-2 items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[1fr_1.5fr_1.5fr_auto]">
                    <code className="truncate font-mono text-[13px]">{r.path_prefix}</code>
                    <span className="truncate font-medium">{r.tunnel_name}</span>
                    <span className="truncate text-muted-foreground">
                      {t?.connected ? `${t.connected_by ?? "Unknown"}, port ${t.local_port ?? "unknown"}` : "Nobody is running this"}
                    </span>
                    <Status connected={r.connected} />
                  </li>
                );
              })}
            </ul>
          )
        }
      </Loaded>
      {sharing && <ShareDialog path={path} address={w.url} onClose={() => setSharing(false)} />}
    </Card>
  );
}

function Traffic() {
  const w = useWorkspace();
  const [hours, setHours] = useState(24);
  const m = useSWR<Metrics>(`/metrics?workspace_id=${w.id}&hours=${hours}`, get, { refreshInterval: 10_000, keepPreviousData: true });
  return (
    <section>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">Traffic</h2>
        <div role="group" aria-label="Time range" className="flex rounded-md border bg-card p-0.5">
          {RANGES.map((r) => (
            <button
              key={r.hours}
              type="button"
              aria-pressed={hours === r.hours}
              onClick={() => setHours(r.hours)}
              className={cn("rounded-[5px] px-3 py-1", hours === r.hours ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>
      <Card className={cn("transition-opacity", m.data && m.data.hours !== hours && "opacity-60")}>
        <Loaded data={m.data} error={m.error} retry={() => m.mutate()}>
          {(d) => (
            <>
              <dl className="grid grid-cols-2 border-b sm:grid-cols-4">
                <Stat label="Connected tunnels" value={String(d.active_tunnels)} />
                <Stat label="Requests" value={compact.format(d.requests)} />
                <Stat
                  label="Response time, P95"
                  value={d.p95_ms === null ? "–" : d.p95_ms >= 10_000 ? "Over 10 s" : `${Math.round(d.p95_ms).toLocaleString("en")} ms`}
                />
                <Stat label="Server error rate" value={d.requests ? `${((100 * d.errors) / d.requests).toFixed(1)}%` : "–"} />
              </dl>
              <div className="p-4">
                {d.requests ? <TrafficChart metrics={d} /> : <p className="py-8 text-center text-muted-foreground">No requests in this period.</p>}
              </div>
            </>
          )}
        </Loaded>
      </Card>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="p-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold">{value}</dd>
    </div>
  );
}
