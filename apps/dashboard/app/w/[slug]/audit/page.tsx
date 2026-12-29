"use client";

import useSWRInfinite from "swr/infinite";
import { Card, Loaded, PageHeader, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useWorkspace } from "@/hooks/use-workspace";
import { type AuditEntry, get } from "@/lib/api";
import { dateTime } from "@/lib/utils";

const PAGE = 50;

const ACTIONS: Record<string, string> = {
  "workspace.create": "Created the workspace",
  "workspace.update": "Changed settings",
  "member.role": "Changed a role",
  "member.remove": "Removed a member",
  "member.leave": "Left the workspace",
  "invite.create": "Invited",
  "invite.cancel": "Cancelled an invitation",
  "invite.accept": "Joined",
  "tunnel.create": "Created a tunnel",
  "tunnel.delete": "Deleted a tunnel",
  "route.create": "Added a route",
  "route.update": "Changed a route",
  "route.delete": "Removed a route",
  "api_key.create": "Created an API key",
  "api_key.revoke": "Revoked an API key",
  "access_link.create": "Created an access link",
  "recording.create": "Created a recording link",
  "recording.delete": "Deleted a recording",
  "test.create": "Generated a test",
  "test.approve": "Approved a test",
  "test.run": "Ran a test",
  "test.delete": "Deleted a test",
  "fault.start": "Started simulating a failure",
  "fault.stop": "Stopped simulating a failure",
  "request.replay": "Sent a request again",
};

export default function Page() {
  const w = useWorkspace();
  const { data, error, size, setSize, mutate, isValidating } = useSWRInfinite<AuditEntry[]>(
    (_, previous) => {
      if (previous && previous.length < PAGE) return null;
      const before = previous ? `&before=${previous[previous.length - 1].id}` : "";
      return `/audit-logs?workspace_id=${w.id}&limit=${PAGE}${before}`;
    },
    get,
  );
  return (
    <>
      <PageHeader title="Audit log" description="Who changed what in this workspace." />
      <Card>
        <Loaded data={data?.flat()} error={error} retry={() => mutate()}>
          {(entries) => (
            <Table headers={["When", "Who", "What", "Details"]}>
              {entries.map((e) => (
                <tr key={e.id} className="align-top">
                  <td className="whitespace-nowrap text-muted-foreground">{dateTime(e.created_at)}</td>
                  <td>
                    <p>{e.actor_email}</p>
                    <p className="text-muted-foreground">{e.ip}</p>
                  </td>
                  <td>
                    <p>{ACTIONS[e.action] ?? e.action}</p>
                    <p className="font-medium">{e.target}</p>
                  </td>
                  <td className="font-mono text-[13px] text-muted-foreground">
                    {Object.entries(e.detail).map(([k, v]) => (
                      <p key={k}>
                        {k}: {String(v)}
                      </p>
                    ))}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Loaded>
      </Card>
      {data && data[data.length - 1].length === PAGE && (
        <Button variant="outline" className="mt-4" disabled={isValidating} onClick={() => setSize(size + 1)}>
          Show older
        </Button>
      )}
    </>
  );
}
