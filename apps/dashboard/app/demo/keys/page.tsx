"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { DemoRoleGate } from "@/components/demo-ui";
import { Card, Empty, PageHeader, Snippet, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import type { ApiKey } from "@/lib/api";
import { DEMO_GATEWAY_URL } from "@/lib/demo-data";
import { ago } from "@/lib/utils";

export default function Page() {
  const { workspaceData, revokeApiKey } = useDemo();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const list = workspaceData.apiKeys;

  return (
    <DemoRoleGate needs="developer" label="API keys">
      <PageHeader title="API keys" description="Fictional placeholders only. No real keys or credentials are created or usable.">
        <Button onClick={() => setCreating(true)}>
          <Plus /> Create key
        </Button>
      </PageHeader>
      <Card>
        {list.length === 0 ? (
          <Empty title="No sample keys yet">
            <p className="text-muted-foreground">Create a fictional placeholder key to preview the flow.</p>
          </Empty>
        ) : (
          <Table headers={["Name", "Person", "Last used", ""]}>
            {list.map((k) => (
              <tr key={k.id}>
                <td>
                  <p className="font-medium">{k.name}</p>
                  <p className="font-mono text-[13px] text-muted-foreground">dtk_{k.id}_SAMPLE_ONLY</p>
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
        )}
      </Card>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={() => setRevoking(null)}
        title={`Revoke ${revoking?.name}? (simulated)`}
        description="Removes this fictional placeholder entry from the demo list only."
        action="Revoke key"
        busy={false}
        onConfirm={() => {
          if (revoking) revokeApiKey(revoking.id);
          setRevoking(null);
        }}
      />
    </DemoRoleGate>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const { createApiKey } = useDemo();
  const [secret, setSecret] = useState("");
  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={secret ? "Fictional key placeholder" : "Create an API key (simulated)"}
      description={secret ? "Not a real credential. Shown only to demonstrate the one-time reveal UI." : "No real token is generated or stored."}
    >
      {secret ? (
        <div className="grid gap-3">
          <Snippet text={secret} label="Copy the fictional placeholder key" />
          <p className="text-muted-foreground">Example CLI command (fictional gateway):</p>
          <Snippet text={`devtunnel login --server ${DEMO_GATEWAY_URL}`} label="Copy the fictional login command" />
        </div>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            const name = String(new FormData(e.currentTarget).get("name") ?? "");
            setSecret(createApiKey(name).secret);
          }}
        >
          <Field label="Name" hint="For example, the computer you would use it on.">
            {(ids) => <Input {...ids} name="name" placeholder="Demo laptop" maxLength={80} required autoFocus />}
          </Field>
          <Button type="submit">Create placeholder key</Button>
        </form>
      )}
    </Dialog>
  );
}
