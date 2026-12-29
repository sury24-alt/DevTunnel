"use client";

import { ExternalLink, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Card, Empty, Loaded, PageHeader, Snippet, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import { call, type Recording, type RecordingCreated, type Tunnel } from "@/lib/api";
import { ago, dateTime } from "@/lib/utils";

const STATUS = { waiting: "Not started", recording: "Recording now", complete: "Finished" };

export default function Page() {
  const w = useWorkspace();
  const { data, error, mutate } = useList<Recording>("recordings", 5000);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <PageHeader title="Bug recordings" description="Show a bug once. The team can play it back, see the errors and requests behind it, and turn it into a test.">
        <Button onClick={() => setCreating(true)}>
          <Plus /> Record a bug
        </Button>
      </PageHeader>
      <Card>
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No recordings yet">
                <p className="max-w-prose text-muted-foreground">
                  Create a link, open it, and press Start recording. The application needs no changes. You can also send the link to a tester.
                </p>
              </Empty>
            ) : (
              <Table headers={["Bug", "Status", "Steps", "Errors", "Created"]}>
                {list.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/w/${w.slug}/recordings/${r.id}`} className="font-medium hover:underline">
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
            )
          }
        </Loaded>
      </Card>
      {creating && <CreateDialog onClose={() => setCreating(false)} onDone={() => mutate()} />}
    </>
  );
}

function CreateDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const w = useWorkspace();
  const tunnels = useList<Tunnel>("tunnels");
  const { busy, run } = useAction();
  const [made, setMade] = useState<RecordingCreated | null>(null);

  if (made)
    return (
      <Dialog
        open
        onOpenChange={onClose}
        title="Open this link to record"
        description={`Nothing is recorded until someone presses Start recording. The link works for one recording, until ${dateTime(made.expires_at)}, and also gives access to ${made.host}.`}
      >
        <Snippet text={made.url} label="Copy the link" />
        <Button asChild>
          <a href={made.url} target="_blank" rel="noopener">
            <ExternalLink /> Open and record
          </a>
        </Button>
      </Dialog>
    );
  return (
    <Dialog open onOpenChange={onClose} title="Record a bug">
      <form
        className="grid gap-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const body = {
            workspace_id: w.id,
            title: f.get("title"),
            tunnel_id: f.get("where") || null,
            app_version: String(f.get("version")).trim() || null,
            keep_inputs: f.get("inputs") === "on",
          };
          const r = await run(() => call<RecordingCreated>("POST", "/recordings", body));
          if (!r) return;
          setMade(r);
          onDone();
        }}
      >
        <Field label="What is the bug?">{(ids) => <Input {...ids} name="title" maxLength={80} placeholder="Coupon does not change the total" required autoFocus />}</Field>
        <Field label="Where">
          {(ids) => (
            <Select {...ids} name="where">
              <option value="">Shared address, {w.slug}</option>
              {tunnels.data
                ?.filter((t) => t.connected)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <Field label="Application version, optional" hint="Taken from the page's app-version meta tag if you leave this empty.">
          {(ids) => <Input {...ids} name="version" maxLength={80} />}
        </Field>
        <label className="flex items-start gap-2.5">
          <input type="checkbox" name="inputs" className="mt-0.5 size-4 accent-primary" />
          <span>
            Record what is typed
            <span className="block text-muted-foreground">Saves you from entering it again for the test. Passwords, card numbers and similar fields always stay hidden.</span>
          </span>
        </label>
        <Button type="submit" disabled={busy}>
          Create link
        </Button>
      </form>
    </Dialog>
  );
}
