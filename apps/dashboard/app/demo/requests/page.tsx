"use client";

import { useState } from "react";
import { DemoRequestDialog, DemoRoleGate } from "@/components/demo-ui";
import { Card, Empty, PageHeader, Table } from "@/components/page";
import { HttpStatus } from "@/components/request-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, type RequestDetail } from "@/lib/api";
import { FAULTS } from "@/lib/faults";

export default function Page() {
  const { workspace, workspaceData, updateWorkspace } = useDemo();
  const admin = atLeast(workspace.role, "admin");
  const [asking, setAsking] = useState(false);
  const [path, setPath] = useState("");
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<RequestDetail | null>(null);

  const list = workspaceData.requests.filter((r) => {
    if (path && !r.path.toLowerCase().includes(path.toLowerCase())) return false;
    if (failed && !(r.status >= 400 || r.status === 0)) return false;
    return true;
  });

  return (
    <DemoRoleGate needs="developer" label="Requests">
      <PageHeader title="Requests" description="Fictional captured HTTP requests with secret headers redacted as [redacted].">
        {admin &&
          (workspace.inspect_requests ? (
            <Button
              variant="outline"
              onClick={() => updateWorkspace({ inspect_requests: false }, "Simulated: Inspection turned off")}
            >
              Turn off inspection
            </Button>
          ) : (
            <Button onClick={() => setAsking(true)}>Turn on inspection</Button>
          ))}
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <Input
          className="max-w-72"
          type="search"
          aria-label="Filter by path"
          placeholder="Filter by path"
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4 accent-primary" checked={failed} onChange={(e) => setFailed(e.target.checked)} />
          Only failed
        </label>
      </div>
      <Card>
        {list.length === 0 ? (
          path || failed ? (
            <Empty title="No request matches">
              <Button
                variant="outline"
                onClick={() => {
                  setPath("");
                  setFailed(false);
                }}
              >
                Clear the filter
              </Button>
            </Empty>
          ) : (
            <Empty title={workspace.inspect_requests ? "No sample requests yet" : "Inspection is off (simulated)"}>
              <p className="max-w-prose text-muted-foreground">
                This sample workspace has no fictional captured requests yet. Switch to Harbor Shop to inspect sample traffic.
              </p>
            </Empty>
          )
        ) : (
          <Table headers={["Time", "Request", "Status", "Duration", "Service"]}>
            {list.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap text-muted-foreground tabular-nums">{new Date(r.at).toLocaleTimeString()}</td>
                <td className="w-full max-w-0">
                  <button
                    type="button"
                    className="block w-full truncate text-left font-mono text-[13px] hover:underline"
                    title={r.path}
                    onClick={() => setOpen(r)}
                  >
                    <span className="mr-2 text-muted-foreground">{r.method}</span>
                    {r.path}
                  </button>
                </td>
                <td>
                  <HttpStatus status={r.status} />
                  {r.fault && (
                    <span className="block whitespace-nowrap text-warning" title={`Network lab: ${FAULTS[r.fault].label.toLowerCase()}`}>
                      Simulated
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap tabular-nums">{Math.round(r.duration_ms).toLocaleString("en")} ms</td>
                <td className="whitespace-nowrap text-muted-foreground">{r.host}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && <DemoRequestDialog request={open} onClose={() => setOpen(null)} />}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Turn on request inspection? (simulated)"
        description="In sample-data mode this only toggles a local flag; no real traffic is captured or stored."
        action="Turn on inspection"
        busy={false}
        onConfirm={() => {
          updateWorkspace({ inspect_requests: true }, "Simulated: Inspection turned on");
          setAsking(false);
        }}
      />
    </DemoRoleGate>
  );
}
