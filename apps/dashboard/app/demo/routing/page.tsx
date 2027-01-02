"use client";

import { Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Card, Empty, PageHeader, Status, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, type Route } from "@/lib/api";

export default function Page() {
  const { workspace, workspaceData, deleteRoute } = useDemo();
  const developer = atLeast(workspace.role, "developer");
  const [editing, setEditing] = useState<Route | "new" | null>(null);
  const [deleting, setDeleting] = useState<Route | null>(null);
  const list = workspaceData.routes;

  return (
    <>
      <PageHeader
        title="Routing"
        description="Preview how one shared address splits paths across teammates' tunnels. Changes are simulated in memory."
      >
        {developer && (
          <Button onClick={() => setEditing("new")}>
            <Plus /> Add route
          </Button>
        )}
      </PageHeader>
      <Card>
        {list.length === 0 ? (
          <Empty title="No routes yet">
            <p className="max-w-prose text-muted-foreground">
              Start with / for your frontend, then add /api for your backend. All sample routes are local to this demo tab.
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
                      <Button variant="ghost" size="icon" aria-label={`Edit the route for ${r.path_prefix}`} title="Edit (simulated)" onClick={() => setEditing(r)}>
                        <Pencil />
                      </Button>
                      <Button variant="ghost" size="icon" aria-label={`Remove the route for ${r.path_prefix}`} title="Remove (simulated)" onClick={() => setDeleting(r)}>
                        <Trash2 />
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {editing && <RouteDialog route={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={() => setDeleting(null)}
        title={`Remove the route for ${deleting?.path_prefix}? (simulated)`}
        description="Removes this fictional route from the demo workspace only."
        action="Remove route"
        busy={false}
        onConfirm={() => {
          if (deleting) deleteRoute(deleting.id);
          setDeleting(null);
        }}
      />
    </>
  );
}

function RouteDialog({ route, onClose }: { route: Route | null; onClose: () => void }) {
  const { workspaceData, createRoute, updateRoute } = useDemo();
  const named = workspaceData.tunnels.filter((t) => !t.ephemeral);
  const [path, setPath] = useState(route?.path_prefix ?? "/");
  const [strip, setStrip] = useState(route?.strip_prefix ?? false);

  return (
    <Dialog open onOpenChange={onClose} title={route ? `Edit the route for ${route.path_prefix} (simulated)` : "Add a route (simulated)"}>
      {named.length === 0 ? (
        <p>Reserve a fictional tunnel under Tunnels first to route a path to it.</p>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const tunnel_id = String(new FormData(e.currentTarget).get("tunnel") ?? "");
            if (route) updateRoute(route.id, { tunnel_id, strip_prefix: strip && path !== "/" });
            else createRoute({ path_prefix: path, tunnel_id, strip_prefix: strip && path !== "/" });
            onClose();
          }}
        >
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
                <span className="block text-muted-foreground">The service then sees {path}/users as /users.</span>
              </span>
            </label>
          )}
          <Button type="submit">{route ? "Save simulated route" : "Add simulated route"}</Button>
        </form>
      )}
    </Dialog>
  );
}
