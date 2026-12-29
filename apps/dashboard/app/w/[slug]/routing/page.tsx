"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Card, Empty, Loaded, PageHeader, Status, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, type Route, type Tunnel } from "@/lib/api";

export default function Page() {
  const w = useWorkspace();
  const { data, error, mutate } = useList<Route>("routes", 5000);
  const developer = atLeast(w.role, "developer");
  const [editing, setEditing] = useState<Route | "new" | null>(null);
  const [deleting, setDeleting] = useState<Route | null>(null);
  const { busy, run } = useAction();

  async function remove(r: Route) {
    const ok = await run(() => call("DELETE", `/routes/${r.id}`).then(() => true), `Removed ${r.path_prefix}`);
    if (ok) setDeleting(null);
    await mutate();
  }

  return (
    <>
      <PageHeader
        title="Routing"
        description="One address for several people's services. The most specific path wins, so /api can go to one computer while everything else goes to another."
      >
        {developer && (
          <Button onClick={() => setEditing("new")}>
            <Plus /> Add route
          </Button>
        )}
      </PageHeader>
      <Card>
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No routes yet">
                <p className="max-w-prose text-muted-foreground">
                  Start with / for your frontend, then add /api for your backend. If the frontend calls relative addresses such as /api/users, it needs no CORS
                  settings, and cookies work across both.
                </p>
              </Empty>
            ) : (
              <Table headers={["Path", "Goes to", "Status", "Path sent to the service", ""]}>
                {list.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-[13px]">{r.path_prefix}</td>
                    <td className="font-medium">{r.tunnel_name}</td>
                    <td>
                      <Status connected={r.connected} />
                    </td>
                    <td className="text-muted-foreground">{r.strip_prefix ? `Without ${r.path_prefix}` : "Unchanged"}</td>
                    <td>
                      {developer && (
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="icon" aria-label={`Edit the route for ${r.path_prefix}`} title="Edit" onClick={() => setEditing(r)}>
                            <Pencil />
                          </Button>
                          <Button variant="ghost" size="icon" aria-label={`Remove the route for ${r.path_prefix}`} title="Remove" onClick={() => setDeleting(r)}>
                            <Trash2 />
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )
          }
        </Loaded>
      </Card>
      {editing && <RouteDialog route={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={() => mutate()} />}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={() => setDeleting(null)}
        title={`Remove the route for ${deleting?.path_prefix}?`}
        description="The tunnel itself stays connected at its own address."
        action="Remove route"
        busy={busy}
        onConfirm={() => deleting && remove(deleting)}
      />
    </>
  );
}

function RouteDialog({ route, onClose, onDone }: { route: Route | null; onClose: () => void; onDone: () => void }) {
  const w = useWorkspace();
  const tunnels = useList<Tunnel>("tunnels");
  const { busy, run } = useAction();
  const [path, setPath] = useState(route?.path_prefix ?? "/");
  const [strip, setStrip] = useState(route?.strip_prefix ?? false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = { tunnel_id: new FormData(e.currentTarget).get("tunnel"), strip_prefix: strip && path !== "/" };
    const saved = await run(() =>
      route ? call<Route>("PATCH", `/routes/${route.id}`, body) : call<Route>("POST", "/routes", { ...body, workspace_id: w.id, path_prefix: path }),
    );
    if (!saved) return;
    onDone();
    onClose();
  }

  return (
    <Dialog open onOpenChange={onClose} title={route ? `Edit the route for ${route.path_prefix}` : "Add a route"}>
      <Loaded data={tunnels.data?.filter((t) => !t.ephemeral)} error={tunnels.error} retry={() => tunnels.mutate()}>
        {(named) =>
          named.length === 0 ? (
            <p>
              Routes need a tunnel with a fixed name. Reserve one under Tunnels, or run <code className="font-mono">devtunnel expose --name</code>.
            </p>
          ) : (
            <form className="grid gap-4" onSubmit={submit}>
              {!route && (
                <Field label="Path" hint="Also covers everything below it: /api covers /api/users.">
                  {(ids) => <Input {...ids} className="font-mono" value={path} onChange={(e) => setPath(e.target.value)} maxLength={200} required autoFocus />}
                </Field>
              )}
              <Field label="Tunnel">
                {(ids) => (
                  <Select {...ids} name="tunnel" defaultValue={route?.tunnel_id}>
                    {named.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                        {t.connected ? "" : " (offline)"}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              {path !== "/" && (
                <label className="flex items-start gap-2.5">
                  <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={strip} onChange={(e) => setStrip(e.target.checked)} />
                  <span>
                    Remove {path} before forwarding
                    <span className="block text-muted-foreground">
                      The service then sees {path}/users as /users.
                    </span>
                  </span>
                </label>
              )}
              <Button type="submit" disabled={busy}>
                {route ? "Save route" : "Add route"}
              </Button>
            </form>
          )
        }
      </Loaded>
    </Dialog>
  );
}
