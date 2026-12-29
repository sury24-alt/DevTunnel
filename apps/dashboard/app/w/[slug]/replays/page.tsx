"use client";

import Link from "next/link";
import { Card, Empty, Loaded, PageHeader, Table } from "@/components/page";
import { ReplayStatus } from "@/components/replay-status";
import { Button } from "@/components/ui/button";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import type { Replay } from "@/lib/api";
import { ago } from "@/lib/utils";

export default function Page() {
  const w = useWorkspace();
  const { data, error, mutate } = useList<Replay>("replay", 5000);
  return (
    <>
      <PageHeader title="Replays" description="Requests sent again, to see whether a new version of your code still gives the same answer." />
      <Card>
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No replays yet">
                <p className="max-w-prose text-muted-foreground">Open a captured request and press Send again.</p>
                <Button asChild variant="outline">
                  <Link href={`/w/${w.slug}/requests`}>Go to requests</Link>
                </Button>
              </Empty>
            ) : (
              <Table headers={["Request", "Result", "Sent to", "When"]}>
                {list.map((r) => (
                  <tr key={r.id}>
                    <td className="w-full max-w-0">
                      <Link href={`/w/${w.slug}/replays/${r.id}`} className="block truncate font-mono text-[13px] hover:underline" title={r.path}>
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
            )
          }
        </Loaded>
      </Card>
    </>
  );
}
