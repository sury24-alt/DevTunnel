"use client";

import { ExternalLink, Plus, Share2, Trash2 } from "lucide-react";
import { useState } from "react";
import { ConnectHelp } from "@/components/connect-help";
import { Card, CopyButton, Empty, Loaded, PageHeader, Status, Table } from "@/components/page";
import { ShareDialog, useOpenPrivately } from "@/components/share-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import useSWR from "swr";
import { atLeast, call, get, type Tunnel, type User } from "@/lib/api";
import { ago } from "@/lib/utils";

export default function Page() {
  const w = useWorkspace();
  const { data: me } = useSWR<User>("/me", get);
  const { data, error, mutate } = useList<Tunnel>("tunnels", 5000);
  const developer = atLeast(w.role, "developer");
  const [adding, setAdding] = useState(false);
  const [sharing, setSharing] = useState<Tunnel | null>(null);
  const [deleting, setDeleting] = useState<Tunnel | null>(null);
  const { busy, run } = useAction();
  const privately = useOpenPrivately();

  async function remove(t: Tunnel) {
    const ok = await run(() => call("DELETE", `/tunnels/${t.id}`).then(() => true), `Deleted ${t.name}`);
    if (ok) setDeleting(null);
    await mutate();
  }

  return (
    <>
      <PageHeader title="Tunnels" description="Each tunnel leads to one local port on somebody's computer.">
        {developer && (
          <Button onClick={() => setAdding(true)}>
            <Plus /> Reserve a name
          </Button>
        )}
      </PageHeader>
      <Card>
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No tunnels yet">
                {developer ? <ConnectHelp /> : <p className="text-muted-foreground">They appear here when a developer connects one.</p>}
              </Empty>
            ) : (
              <Table headers={["Tunnel", "Status", "Runs on", "Access", ""]}>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <p className="font-medium">{t.name}</p>
                      <p className="flex items-center gap-1 font-mono text-[13px] whitespace-nowrap text-muted-foreground">
                        {t.url}
                        <CopyButton text={t.url} label={`Copy the address of ${t.name}`} />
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
                            aria-label={`Open ${t.name}`}
                            title="Open"
                            disabled={privately.busy}
                            onClick={() =>
                              t.public ? window.open(t.url, "_blank", "noopener") : privately.open(`/tunnels/${t.id}/access-links`)
                            }
                          >
                            <ExternalLink />
                          </Button>
                        )}
                        {!t.public && (
                          <Button variant="ghost" size="icon" aria-label={`Share ${t.name}`} title="Share" onClick={() => setSharing(t)}>
                            <Share2 />
                          </Button>
                        )}
                        {(atLeast(w.role, "admin") || (developer && me && t.created_by === me.email)) && (
                          <Button variant="ghost" size="icon" aria-label={`Delete ${t.name}`} title="Delete" onClick={() => setDeleting(t)}>
                            <Trash2 />
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </Table>
            )
          }
        </Loaded>
      </Card>
      {adding && <ReserveDialog onClose={() => setAdding(false)} onDone={() => mutate()} />}
      {sharing && <ShareDialog path={`/tunnels/${sharing.id}/access-links`} address={sharing.url} onClose={() => setSharing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={() => setDeleting(null)}
        title={`Delete ${deleting?.name}?`}
        description="This disconnects it, removes its routes and frees the name for others."
        action="Delete tunnel"
        busy={busy}
        onConfirm={() => deleting && remove(deleting)}
      />
    </>
  );
}

function ReserveDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const w = useWorkspace();
  const { busy, run } = useAction();
  const [created, setCreated] = useState<Tunnel | null>(null);
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={created ? `${created.name} is reserved` : "Reserve a name"}
      description={created ? "Now connect it from your computer." : "Keeps a subdomain for this workspace, so that you can route to it before anyone connects."}
    >
      {created ? (
        <ConnectHelp name={created.name} />
      ) : (
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const name = new FormData(e.currentTarget).get("name");
            const t = await run(() => call<Tunnel>("POST", "/tunnels", { workspace_id: w.id, name }));
            if (!t) return;
            setCreated(t);
            onDone();
          }}
        >
          <Field label="Name" hint="Lower-case letters, digits and hyphens.">
            {(ids) => <Input {...ids} name="name" className="font-mono" placeholder="techresolve-web" minLength={3} maxLength={50} required autoFocus />}
          </Field>
          <Button type="submit" disabled={busy}>
            Reserve name
          </Button>
        </form>
      )}
    </Dialog>
  );
}
