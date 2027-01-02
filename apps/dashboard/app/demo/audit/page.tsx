"use client";

import { DemoRoleGate } from "@/components/demo-ui";
import { Card, Empty, PageHeader, Table } from "@/components/page";
import { useDemo } from "@/hooks/use-demo";
import { dateTime } from "@/lib/utils";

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
  "recording.finish": "Finished a recording",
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
  const { workspaceData } = useDemo();
  const entries = workspaceData.audit;

  return (
    <DemoRoleGate needs="admin" label="Audit log">
      <PageHeader title="Audit log" description="Fictional history plus simulated actions performed during this demo session." />
      <Card>
        {entries.length === 0 ? (
          <Empty title="No audit entries yet">
            <p className="text-muted-foreground">Try making simulated changes in other tabs to see them appear here.</p>
          </Empty>
        ) : (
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
      </Card>
    </DemoRoleGate>
  );
}
