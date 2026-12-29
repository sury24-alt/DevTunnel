"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { mutate } from "swr";
import { Card, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Switch } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, type Workspace } from "@/lib/api";

export default function Page() {
  const w = useWorkspace();
  const router = useRouter();
  const admin = atLeast(w.role, "admin");
  const { busy, run } = useAction();
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");

  async function save(change: Partial<Workspace>, done = "Saved") {
    await run(() => call("PATCH", `/workspaces/${w.id}`, change), done);
    setPublishing(false);
    await mutate("/workspaces");
  }

  return (
    <>
      <PageHeader title="Settings" description={admin ? undefined : "Only admins can change these."} />
      <div className="grid max-w-2xl gap-6 *:min-w-0">
        <Card className="p-5">
          <form
            className="flex items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              void save({ name: String(new FormData(e.currentTarget).get("name")) });
            }}
          >
            <div className="flex-1">
              <Field label="Workspace name">{(ids) => <Input {...ids} name="name" defaultValue={w.name} maxLength={80} required disabled={!admin} />}</Field>
            </div>
            <Button type="submit" variant="outline" disabled={!admin || busy}>
              Save
            </Button>
          </form>
        </Card>
        <Card className="divide-y">
          <Setting
            label="Public shared address"
            help={`Lets anyone open ${w.url} without a link, including every service routed there.`}
            checked={w.public}
            disabled={!admin || busy}
            onChange={(on) => (on ? setPublishing(true) : void save({ public: false }, "The shared address is private again"))}
          />
          <Setting
            label="Allow public tunnels"
            help="Lets developers use devtunnel expose --public. Turning this off disconnects public tunnels that are running."
            checked={w.allow_public_tunnels}
            disabled={!admin || busy}
            onChange={(on) => void save({ allow_public_tunnels: on })}
          />
        </Card>
        {w.role === "owner" && (
          <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <h2 className="font-medium">Delete this workspace</h2>
              <p className="text-muted-foreground">Ends all its tunnels and removes its members, routes and keys.</p>
            </div>
            <Button variant="destructive" onClick={() => setDeleting(true)}>
              Delete workspace
            </Button>
          </Card>
        )}
      </div>
      <ConfirmDialog
        open={publishing}
        onOpenChange={setPublishing}
        title="Make the shared address public?"
        description={`Anyone on the internet will be able to open ${w.url} and every service routed there, even if its tunnel is private.`}
        action="Make public"
        busy={busy}
        onConfirm={() => void save({ public: true }, "The shared address is public")}
      />
      <Dialog open={deleting} onOpenChange={setDeleting} title={`Delete ${w.name}?`} description="This cannot be undone.">
        <form
          className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const ok = await run(() => call("DELETE", `/workspaces/${w.id}`).then(() => true), `Deleted ${w.name}`);
            if (!ok) return;
            router.push("/");
            await mutate("/workspaces");
          }}
        >
          <Field label={`Type ${w.slug} to confirm`}>
            {(ids) => <Input {...ids} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus />}
          </Field>
          <Button type="submit" variant="destructive" disabled={busy || typed !== w.slug}>
            Delete workspace
          </Button>
        </form>
      </Dialog>
    </>
  );
}

function Setting({
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-6 p-5">
      <div>
        <h2 className="font-medium">{label}</h2>
        <p className="text-muted-foreground">{help}</p>
      </div>
      <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}
