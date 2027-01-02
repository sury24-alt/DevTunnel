"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Card, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input, Switch } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast } from "@/lib/api";

export default function Page() {
  const { workspace, updateWorkspace, deleteWorkspace } = useDemo();
  const router = useRouter();
  const admin = atLeast(workspace.role, "admin");
  const [publishing, setPublishing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");

  return (
    <>
      <PageHeader
        title="Settings"
        description={admin ? "All changes are simulated in memory and reset on page reload." : "Only admins can change these."}
      />
      <div className="grid max-w-2xl gap-6 *:min-w-0">
        <Card className="p-5">
          <form
            key={workspace.id}
            className="flex items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              updateWorkspace({ name: String(new FormData(e.currentTarget).get("name") ?? "") });
            }}
          >
            <div className="flex-1">
              <Field label="Workspace name">
                {(ids) => <Input {...ids} name="name" defaultValue={workspace.name} maxLength={80} required disabled={!admin} />}
              </Field>
            </div>
            <Button type="submit" variant="outline" disabled={!admin}>
              Save
            </Button>
          </form>
        </Card>
        <Card className="divide-y">
          <Setting
            label="Public shared address"
            help={`Simulated toggle for ${workspace.url}. Does not expose any real service.`}
            checked={workspace.public}
            disabled={!admin}
            onChange={(on) =>
              on ? setPublishing(true) : updateWorkspace({ public: false }, "Simulated: Shared address marked private")
            }
          />
          <Setting
            label="Allow public tunnels"
            help="Simulated policy toggle for whether developers could run --public."
            checked={workspace.allow_public_tunnels}
            disabled={!admin}
            onChange={(on) => updateWorkspace({ allow_public_tunnels: on })}
          />
        </Card>
        {workspace.role === "owner" && (
          <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <h2 className="font-medium">Delete this workspace (simulated)</h2>
              <p className="text-muted-foreground">Removes this sample workspace from the current browser tab only.</p>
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
        title="Make the shared address public? (simulated)"
        description={`In the real product, anyone could open ${workspace.url}. Here, this only flips a sample flag in memory.`}
        action="Make public"
        busy={false}
        onConfirm={() => {
          updateWorkspace({ public: true }, "Simulated: Shared address marked public");
          setPublishing(false);
        }}
      />
      <Dialog open={deleting} onOpenChange={setDeleting} title={`Delete ${workspace.name}? (simulated)`} description="Only affects this demo session.">
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            deleteWorkspace(workspace.id);
            setDeleting(false);
            setTyped("");
            router.push("/demo");
          }}
        >
          <Field label={`Type ${workspace.slug} to confirm`}>
            {(ids) => <Input {...ids} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus />}
          </Field>
          <Button type="submit" variant="destructive" disabled={typed !== workspace.slug}>
            Delete simulated workspace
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
