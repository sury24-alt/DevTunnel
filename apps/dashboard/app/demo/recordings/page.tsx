"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Card, Empty, PageHeader, Snippet, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import type { RecordingCreated } from "@/lib/api";
import { ago, dateTime } from "@/lib/utils";

const STATUS = { waiting: "Not started", recording: "Recording now", complete: "Finished" };

export default function Page() {
  const { workspaceData } = useDemo();
  const [creating, setCreating] = useState(false);
  const list = workspaceData.recordings;

  return (
    <>
      <PageHeader
        title="Bug recordings"
        description="Fictional recordings with simulated timeline playback. No real browser sessions or tunnels are recorded."
      >
        <Button onClick={() => setCreating(true)}>
          <Plus /> Record a bug
        </Button>
      </PageHeader>
      <Card>
        {list.length === 0 ? (
          <Empty title="No sample recordings yet">
            <p className="max-w-prose text-muted-foreground">
              Create a simulated recording link to preview the workflow. Nothing is recorded in this demo.
            </p>
          </Empty>
        ) : (
          <Table headers={["Bug", "Status", "Steps", "Errors", "Created"]}>
            {list.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/demo/recordings/${r.id}`} className="font-medium hover:underline">
                    {r.title}
                  </Link>
                  <p className="text-muted-foreground">
                    {r.host}
                    {r.app_version && `, version ${r.app_version}`}
                  </p>
                </td>
                <td className="whitespace-nowrap">{STATUS[r.status]}</td>
                <td className="tabular-nums">{r.steps}</td>
                <td className="tabular-nums">{r.errors}</td>
                <td>
                  <p className="whitespace-nowrap">{ago(r.created_at)}</p>
                  <p className="text-muted-foreground">{r.created_by}</p>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {creating && <CreateDialog onClose={() => setCreating(false)} />}
    </>
  );
}

function CreateDialog({ onClose }: { onClose: () => void }) {
  const { workspace, workspaceData, createRecording } = useDemo();
  const [made, setMade] = useState<RecordingCreated | null>(null);

  if (made)
    return (
      <Dialog
        open
        onOpenChange={onClose}
        title="Simulated recording link"
        description={`Placeholder link only — no real session will start. Simulated expiry: ${dateTime(made.expires_at)}.`}
      >
        <Snippet text={made.url} label="Copy the fictional recording link" />
        <Button variant="outline" asChild>
          <Link href={`/demo/recordings/${made.id}`} onClick={onClose}>
            Open sample entry
          </Link>
        </Button>
      </Dialog>
    );

  return (
    <Dialog open onOpenChange={onClose} title="Record a bug (simulated)">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setMade(
            createRecording({
              title: String(f.get("title") ?? ""),
              tunnel_id: String(f.get("where") ?? "") || null,
              app_version: String(f.get("version") ?? "").trim() || null,
              keep_inputs: f.get("inputs") === "on",
            }),
          );
        }}
      >
        <Field label="What is the bug?">
          {(ids) => <Input {...ids} name="title" maxLength={80} placeholder="Coupon does not change the total" required autoFocus />}
        </Field>
        <Field label="Where">
          {(ids) => (
            <Select {...ids} name="where">
              <option value="">Shared address, {workspace.slug}</option>
              {workspaceData.tunnels
                .filter((t) => t.connected)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="Application version, optional">
          {(ids) => <Input {...ids} name="version" maxLength={80} placeholder="2.4.2-demo" />}
        </Field>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" name="inputs" className="mt-0.5 size-4 accent-primary" />
          <span>
            Record what is typed (simulated flag)
            <span className="block text-muted-foreground">Passwords, card numbers and similar fields always stay hidden in DevTunnel.</span>
          </span>
        </label>
        <Button type="submit">Create simulated link</Button>
      </form>
    </Dialog>
  );
}
