"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { useGatewayUrl } from "@/components/connect-help";
import { Card, Empty, Loaded, PageHeader, Snippet, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, type ApiKey } from "@/lib/api";
import { ago } from "@/lib/utils";

export default function Page() {
  const w = useWorkspace();
  const { data, error, mutate } = useList<ApiKey>("api-keys");
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const { busy, run } = useAction();

  async function revoke(k: ApiKey) {
    const ok = await run(() => call("DELETE", `/api-keys/${k.id}`).then(() => true), `Revoked ${k.name}`);
    if (ok) setRevoking(null);
    await mutate();
  }

  return (
    <>
      <PageHeader title="API keys" description="A key signs the CLI in to this workspace as you. Use one per computer.">
        {atLeast(w.role, "developer") && (
          <Button onClick={() => setCreating(true)}>
            <Plus /> Create key
          </Button>
        )}
      </PageHeader>
      <Card>
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No keys yet">
                <p className="text-muted-foreground">Create one, then run devtunnel login.</p>
              </Empty>
            ) : (
              <Table headers={["Name", "Person", "Last used", ""]}>
                {list.map((k) => (
                  <tr key={k.id}>
                    <td>
                      <p className="font-medium">{k.name}</p>
                      <p className="font-mono text-[13px] text-muted-foreground">dtk_{k.id}_…</p>
                    </td>
                    <td>{k.user_email}</td>
                    <td className="text-muted-foreground">{k.last_used_at ? ago(k.last_used_at) : "Never"}</td>
                    <td className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(k)}>
                        Revoke
                      </Button>
                    </td>
                  </tr>
                ))}
              </Table>
            )
          }
        </Loaded>
      </Card>
      {creating && <CreateDialog onClose={() => setCreating(false)} onDone={() => mutate()} />}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={() => setRevoking(null)}
        title={`Revoke ${revoking?.name}?`}
        description="Tunnels that use this key end within seconds. This cannot be undone."
        action="Revoke key"
        busy={busy}
        onConfirm={() => revoking && revoke(revoking)}
      />
    </>
  );
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const w = useWorkspace();
  const gateway = useGatewayUrl();
  const { busy, run } = useAction();
  const [secret, setSecret] = useState("");
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={secret ? "Copy your key now" : "Create an API key"}
      description={secret ? "It is shown only once." : undefined}
    >
      {secret ? (
        <>
          <Snippet text={secret} label="Copy the key" />
          <p>Run this, and paste the key when asked:</p>
          <Snippet text={`devtunnel login --server ${gateway}`} label="Copy the login command" />
        </>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const name = new FormData(e.currentTarget).get("name");
            const k = await run(() => call<{ secret: string }>("POST", "/api-keys", { workspace_id: w.id, name }));
            if (!k) return;
            setSecret(k.secret);
            onDone();
          }}
        >
          <Field label="Name" hint="For example, the computer you will use it on.">
            {(ids) => <Input {...ids} name="name" placeholder="Work laptop" maxLength={80} required autoFocus />}
          </Field>
          <Button type="submit" disabled={busy}>
            Create key
          </Button>
        </form>
      )}
    </Dialog>
  );
}
