"use client";

import Link from "next/link";
import { DemoRoleGate } from "@/components/demo-ui";
import { Card, Empty, PageHeader, Table } from "@/components/page";
import { ReplayStatus } from "@/components/replay-status";
import { Button } from "@/components/ui/button";
import { useDemo } from "@/hooks/use-demo";
import { ago } from "@/lib/utils";

export default function Page() {
  const { workspaceData } = useDemo();
  const list = workspaceData.replays;

  return (
    <DemoRoleGate needs="developer" label="Replays">
      <PageHeader title="Replays" description="Simulated request replays comparing fictional before/after responses. No HTTP requests are sent." />
      <Card>
        {list.length === 0 ? (
          <Empty title="No sample replays yet">
            <p className="max-w-prose text-muted-foreground">Open a fictional request and press Send again (simulated).</p>
            <Button asChild variant="outline">
              <Link href="/demo/requests">Go to requests</Link>
            </Button>
          </Empty>
        ) : (
          <Table headers={["Request", "Result", "Sent to", "When"]}>
            {list.map((r) => (
              <tr key={r.id}>
                <td className="w-full max-w-0">
                  <Link href={`/demo/replays/${r.id}`} className="block truncate font-mono text-[13px] hover:underline" title={r.path}>
                    <span className="mr-2 text-muted-foreground">{r.method}</span>
                    {r.path}
                  </Link>
                </td>
                <td>
                  <ReplayStatus replay={r} />
                </td>
                <td className="whitespace-nowrap">{r.host}</td>
                <td className="whitespace-nowrap text-muted-foreground" title={r.created_by ?? undefined}>
                  {ago(r.created_at)}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </DemoRoleGate>
  );
}
