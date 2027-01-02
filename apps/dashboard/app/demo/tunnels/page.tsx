"use client";

import { ExternalLink, Plus, Share2, Trash2 } from "lucide-react";
import { useState } from "react";
import { DemoConnectHelp, DemoShareDialog } from "@/components/demo-ui";
import { Card, CopyButton, Empty, PageHeader, Status, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, type Tunnel } from "@/lib/api";
import { DEMO_USER } from "@/lib/demo-data";
import { ago } from "@/lib/utils";

export default function Page() {
  const { workspace, workspaceData, createTunnel, deleteTunnel, simulateOpen } = useDemo();
  const developer = atLeast(workspace.role, "developer");
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState<Tunnel | null>(null);
  const [deleting, setDeleting] = useState<Tunnel | null>(null);
  const list = workspaceData.tunnels;

  return (
    <>
      <PageHeader title="Tunnels" description="Sample tunnels only. No local ports or public HTTPS endpoints are opened.">
        {developer && (
          <Button onClick={() => setAdding(true)}>
            <Plus /> Reserve a name
          </Button>
        )}
      </PageHeader>
      <Card>
        {list.length === 0 ? (
          <Empty title="No tunnels yet">
            {developer ? <DemoConnectHelp /> : <p className="text-muted-foreground">They appear here when a developer connects one.</p>}
          </Empty>
        ) : (
          <Table headers={["Tunnel", "Status", "Runs on", "Access", ""]}>
            {list.map((t) => (
              <tr key={t.id}>
                <td>
                  <p className="font-medium">{t.name}</p>
                  <p className="flex items-center gap-1 font-mono text-[13px] whitespace-nowrap text-muted-foreground">
                    {t.url}
                    <CopyButton text={t.url} label={`Copy the fictional address of ${t.name}`} />
                  </p>
                </td>
                <td>
                  <Status connected={t.connected} />
                  <p className="whitespace-nowrap text-muted-foreground">
                    {t.connected && t.connected_at
                      ? `since ${ago(t.connected_at)}`
                      : t.last_seen_at
                        ? `last seen ${ago(t.last_seen_at)}`
                        : "never connected"}
                  </p>
                </td>
                <td>
                  {t.connected ? (
                    <>
                      <p>localhost:{t.local_port ?? "?"}</p>
                      <p className="text-muted-foreground">{t.connected_by}</p>
                    </>
                  ) : (
                    <span className="text-muted-foreground">–</span>
                  )}
                </td>
                <td>{t.public ? "Public" : "Private"}</td>
                <td>
                  <div className="flex justify-end gap-1">
                    {t.connected && (
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Open ${t.name} (simulated)`}
                        title="Open (simulated)"
                        onClick={() => simulateOpen(t.url)}
                      >
                        <ExternalLink />
                      </Button>
                    )}
                    {!t.public && (
                      <Button variant="ghost" size="icon" aria-label={`Share ${t.name} (simulated)`} title="Share (simulated)" onClick={() => setSharing(t)}>
                        <Share2 />
                      </Button>
                    )}
                    {(atLeast(workspace.role, "admin") || (developer && t.created_by === DEMO_USER.email)) && (
                      <Button variant="ghost" size="icon" aria-label={`Delete ${t.name}`} title="Delete (simulated)" onClick={() => setDeleting(t)}>
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {adding && <ReserveDialog onClose={() => setAdding(false)} onCreate={createTunnel} />}
      {sharing && <DemoShareDialog address={sharing.url} onClose={() => setSharing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={() => setDeleting(null)}
        title={`Delete ${deleting?.name}? (simulated)`}
        description="Removes this fictional tunnel and its sample routes from the current demo session only."
        action="Delete tunnel"
        busy={false}
        onConfirm={() => {
          if (deleting) deleteTunnel(deleting.id);
          setDeleting(null);
        }}
      />
    </>
  );
}

function ReserveDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string) => Tunnel }) {
  const [created, setCreated] = useState<Tunnel | null>(null);
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={created ? `${created.name} is reserved (simulated)` : "Reserve a name (simulated)"}
      description={created ? "Fictional CLI instructions shown for demo preview only." : "Adds a fictional subdomain inside this browser tab only."}
    >
      {created ? (
        <DemoConnectHelp name={created.name} />
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "");
            setCreated(onCreate(name));
          }}
        >
          <Field label="Name" hint="Lower-case letters, digits and hyphens.">
            {(ids) => <Input {...ids} name="name" className="font-mono" placeholder="harbor-staging" minLength={3} maxLength={50} required autoFocus />}
          </Field>
          <Button type="submit">Reserve simulated name</Button>
        </form>
      )}
    </Dialog>
  );
}
