"use client";

import Link from "next/link";
import { DemoRoleGate } from "@/components/demo-ui";
import { Card, Empty, PageHeader, Table } from "@/components/page";
import { RunStatus } from "@/components/run-status";
import { Button } from "@/components/ui/button";
import { useDemo } from "@/hooks/use-demo";
import { ago } from "@/lib/utils";

export default function Page() {
  const { workspaceData } = useDemo();
  const list = workspaceData.tests;

  return (
    <DemoRoleGate needs="developer" label="Tests">
      <PageHeader
        title="Tests"
        description="Sample Playwright tests generated from fictional bug recordings. Runs are simulated in memory — no containers or browsers launch."
      />
      <Card>
        {list.length === 0 ? (
          <Empty title="No sample tests yet">
            <p className="text-muted-foreground">Open a sample bug recording and choose Generate test.</p>
            <Button variant="outline" asChild>
              <Link href="/demo/recordings">Go to bug recordings</Link>
            </Button>
          </Empty>
        ) : (
          <Table headers={["Test", "Approval", "Last run", "Created"]}>
            {list.map((t) => (
              <tr key={t.id}>
                <td>
                  <Link href={`/demo/tests/${t.id}`} className="font-medium hover:underline">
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
        )}
      </Card>
    </DemoRoleGate>
  );
}
