"use client";

import Link from "next/link";
import { Card, Empty, Loaded, PageHeader, Table } from "@/components/page";
import { RunStatus } from "@/components/run-status";
import { Button } from "@/components/ui/button";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import type { Test } from "@/lib/api";
import { ago } from "@/lib/utils";

export default function Page() {
  const w = useWorkspace();
  const { data, error, mutate } = useList<Test>("tests", 3000);
  return (
    <>
      <PageHeader title="Tests" description="Browser tests made from bug recordings. A test fails while the bug is there and passes once it is fixed." />
      <Card>
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No tests yet">
                <p className="text-muted-foreground">Open a bug recording and choose Generate test.</p>
                <Button variant="outline" asChild>
                  <Link href={`/w/${w.slug}/recordings`}>Go to bug recordings</Link>
                </Button>
              </Empty>
            ) : (
              <Table headers={["Test", "Approval", "Last run", "Created"]}>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <Link href={`/w/${w.slug}/tests/${t.id}`} className="font-medium hover:underline">
                        {t.name}
                      </Link>
                      <p className="text-muted-foreground">{t.host}</p>
                    </td>
                    <td>{t.approved_at ? "Approved" : "Draft"}</td>
                    <td>
                      {t.last_run ? (
                        <>
                          <RunStatus status={t.last_run.status} />
                          <p className="text-muted-foreground">{ago(t.last_run.created_at)}</p>
                        </>
                      ) : (
                        <span className="text-muted-foreground">Never</span>
                      )}
                    </td>
                    <td>
                      <p className="whitespace-nowrap">{ago(t.created_at)}</p>
                      <p className="text-muted-foreground">{t.created_by}</p>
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
