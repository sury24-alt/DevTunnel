"use client";

import { ExternalLink, Globe, Lock, Share2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { DemoConnectHelp, DemoShareDialog } from "@/components/demo-ui";
import { Card, Empty, PageHeader, Status } from "@/components/page";
import { TrafficChart } from "@/components/traffic-chart";
import { Button } from "@/components/ui/button";
import { useDemo } from "@/hooks/use-demo";
import { atLeast } from "@/lib/api";
import { cn, compact } from "@/lib/utils";

const RANGES: { hours: 1 | 24 | 168; label: string }[] = [
  { hours: 1, label: "1 hour" },
  { hours: 24, label: "24 hours" },
  { hours: 168, label: "7 days" },
];

export default function Page() {
  const { workspace, workspaceData, simulateOpen } = useDemo();
  const [sharing, setSharing] = useState(false);
  const [hours, setHours] = useState<1 | 24 | 168>(24);
  const { tunnels, routes } = workspaceData;
  const metrics = workspaceData.metrics[hours];

  return (
    <>
      <PageHeader title={workspace.name} description="Fictional overview data — no live tunnels or gateway connection." />
      {tunnels.length === 0 ? (
        <Card>
          {atLeast(workspace.role, "developer") ? (
            <Empty title="Connect your first service">
              <DemoConnectHelp />
            </Empty>
          ) : (
            <Empty title="Nothing is connected yet">
              <p className="text-muted-foreground">Services appear here when a developer connects one.</p>
            </Empty>
          )}
        </Card>
      ) : (
        <div className="grid gap-8 *:min-w-0">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-4 border-b p-4">
              <div className="min-w-0">
                <h2 className="text-muted-foreground">Shared address (fictional)</h2>
                <p className="truncate font-mono text-base font-medium">{workspace.url}</p>
                <p className="mt-1 flex items-center gap-1.5 text-muted-foreground [&_svg]:size-3.5">
                  {workspace.public ? <Globe aria-hidden /> : <Lock aria-hidden />}
                  {workspace.public ? "Public: anyone can open it (simulated)" : "Private: opens with an access link (simulated)"}
                </p>
              </div>
              <div className="flex gap-2">
                {!workspace.public && (
                  <Button variant="outline" onClick={() => setSharing(true)}>
                    <Share2 /> Share
                  </Button>
                )}
                <Button onClick={() => simulateOpen(workspace.url)}>
                  <ExternalLink /> Open
                </Button>
              </div>
            </div>
            {routes.length === 0 ? (
              <Empty title="No paths lead anywhere yet">
                <p className="text-muted-foreground">Send each path of the shared address to somebody&apos;s tunnel.</p>
                <Button variant="outline" asChild>
                  <Link href="/demo/routing">Set up routing</Link>
                </Button>
              </Empty>
            ) : (
              <ul className="divide-y">
                {routes.map((r) => {
                  const t = tunnels.find((x) => x.id === r.tunnel_id);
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
            )}
          </Card>

          <section>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold">Traffic (sample data)</h2>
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
            <Card>
              <dl className="grid grid-cols-2 border-b sm:grid-cols-4">
                <Stat label="Connected tunnels" value={String(tunnels.filter((t) => t.connected).length)} />
                <Stat label="Requests" value={compact.format(metrics.requests)} />
                <Stat
                  label="Response time, P95"
                  value={metrics.p95_ms === null ? "–" : `${Math.round(metrics.p95_ms).toLocaleString("en")} ms`}
                />
                <Stat label="Server error rate" value={metrics.requests ? `${((100 * metrics.errors) / metrics.requests).toFixed(1)}%` : "–"} />
              </dl>
              <div className="p-4">
                {metrics.requests > 0 ? (
                  <TrafficChart metrics={metrics} />
                ) : (
                  <p className="py-8 text-center text-muted-foreground">No fictional requests in this period.</p>
                )}
              </div>
            </Card>
          </section>
        </div>
      )}
      {sharing && <DemoShareDialog address={workspace.url} onClose={() => setSharing(false)} />}
    </>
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
