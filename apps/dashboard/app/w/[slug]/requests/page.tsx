"use client";

import { useState } from "react";
import { mutate as mutateGlobal } from "swr";
import useSWRInfinite from "swr/infinite";
import { Card, Empty, Loaded, PageHeader, Table } from "@/components/page";
import { HttpStatus, RequestDialog } from "@/components/request-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, get, type RequestSummary } from "@/lib/api";
import { FAULTS } from "@/lib/faults";

const PAGE = 100;

export default function Page() {
  const w = useWorkspace();
  const admin = atLeast(w.role, "admin");
  const { busy, run } = useAction();
  const [asking, setAsking] = useState(false);
  const [path, setPath] = useState("");
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<RequestSummary | null>(null);
  const { data, error, size, setSize, mutate, isValidating } = useSWRInfinite<RequestSummary[]>(
    (_, previous) => {
      if (previous && previous.length < PAGE) return null;
      const q = new URLSearchParams({ workspace_id: w.id, limit: String(PAGE), path, failed: String(failed) });
      if (previous) q.set("before", String(previous[previous.length - 1].id));
      return `/requests?${q}`;
    },
    get,
    { refreshInterval: w.inspect_requests ? 3000 : 0, keepPreviousData: true },
  );

  async function turn(on: boolean) {
    const ok = await run(
      () => call("PATCH", `/workspaces/${w.id}`, { inspect_requests: on }).then(() => true),
      on ? "Inspection is on. New requests appear here." : "Inspection is off",
    );
    if (ok) setAsking(false);
    await mutateGlobal("/workspaces");
  }

  return (
    <>
      <PageHeader title="Requests" description="What went through your tunnels in the last day, with passwords, tokens and cookies removed.">
        {admin &&
          (w.inspect_requests ? (
            <Button variant="outline" disabled={busy} onClick={() => turn(false)}>
              Turn off inspection
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => setAsking(true)}>
              Turn on inspection
            </Button>
          ))}
      </PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-4">
        <Input className="max-w-72" type="search" aria-label="Filter by path" placeholder="Filter by path" value={path} onChange={(e) => setPath(e.target.value)} />
        <label className="flex items-center gap-2">
          <input type="checkbox" className="size-4 accent-primary" checked={failed} onChange={(e) => setFailed(e.target.checked)} />
          Only failed
        </label>
      </div>
      <Card>
        <Loaded data={data?.flat()} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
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
                <Empty title={w.inspect_requests ? "No requests yet" : "Inspection is off"}>
                  <p className="max-w-prose text-muted-foreground">
                    {w.inspect_requests
                      ? "Open one of your services, and its requests appear here within seconds."
                      : `Only requests made during a bug recording are kept. ${admin ? "Turn inspection on" : "An admin can turn inspection on"} to see all requests.`}
                  </p>
                </Empty>
              )
            ) : (
              <Table headers={["Time", "Request", "Status", "Duration", "Service"]}>
                {list.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap text-muted-foreground tabular-nums">{new Date(r.at).toLocaleTimeString()}</td>
                    <td className="w-full max-w-0">
                      <button type="button" className="block w-full truncate text-left font-mono text-[13px] hover:underline" title={r.path} onClick={() => setOpen(r)}>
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
            )
          }
        </Loaded>
      </Card>
      {data && data[data.length - 1].length === PAGE && (
        <Button variant="outline" className="mt-4" disabled={isValidating} onClick={() => setSize(size + 1)}>
          Show older
        </Button>
      )}
      {open && <RequestDialog request={open} onClose={() => setOpen(null)} />}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Turn on request inspection?"
        description="Addresses, headers and small JSON or form bodies of every request are kept for a day. Developers in this workspace can read them. Fields that look like secrets are removed first, but other personal data is not."
        action="Turn on inspection"
        busy={busy}
        onConfirm={() => turn(true)}
      />
    </>
  );
}
