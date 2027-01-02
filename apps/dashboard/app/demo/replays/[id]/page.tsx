"use client";

import { EyeOff, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { DemoNotFound, DemoRoleGate } from "@/components/demo-ui";
import { Card, PageHeader, Table } from "@/components/page";
import { ReplayStatus } from "@/components/replay-status";
import { HttpStatus, Message } from "@/components/request-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import type { Difference, Exchange, ReplayDetail } from "@/lib/api";
import { FAULTS } from "@/lib/faults";
import { dateTime } from "@/lib/utils";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { workspaceData } = useDemo();
  const replay = workspaceData.replays.find((r) => r.id === id);
  return (
    <DemoRoleGate needs="developer" label="Replays">
      {replay ? <Result replay={replay} /> : <DemoNotFound title="Replay not found" backHref="/demo/replays" backLabel="Back to replays" />}
    </DemoRoleGate>
  );
}

function Result({ replay: r }: { replay: ReplayDetail }) {
  const { updateReplayIgnore, deleteReplay } = useDemo();
  const router = useRouter();
  const [field, setField] = useState("");
  const c = r.comparison;

  return (
    <>
      <Link href="/demo/replays" className="text-muted-foreground hover:underline">
        Replays
      </Link>
      <PageHeader
        title={`${r.method} ${r.path.split("?")[0]}`}
        description={`Simulated replay to ${r.host} by ${r.created_by ?? "demo user"}, ${dateTime(r.created_at)}.`}
      >
        <Button
          variant="outline"
          size="icon"
          className="size-9"
          aria-label="Delete the replay"
          title="Delete (simulated)"
          onClick={() => {
            deleteReplay(r.id);
            router.push("/demo/replays");
          }}
        >
          <Trash2 />
        </Button>
      </PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <Card className="grid gap-3 p-4" aria-live="polite">
          <h2 className="text-base font-medium">
            <ReplayStatus replay={r} />
          </h2>
          {r.message && <p>{r.message}</p>}
          {r.result && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
              <Answer label="Before" of={r.original} />
              <Answer label="Now" of={r.result} />
            </dl>
          )}
          {c?.notes.map((n) => (
            <p key={n} className="text-warning">
              {n}
            </p>
          ))}
        </Card>
        {c && (
          <Card>
            <div className="border-b p-4">
              <h2 className="font-medium">Differences (computed locally)</h2>
              <p className="text-muted-foreground">
                {c.differences.length + c.more === 0 ? "None" : `${(c.differences.length + c.more).toLocaleString("en")} found`}
                {c.ignored > 0 && `, ${c.ignored.toLocaleString("en")} ignored`}. Try ignoring a field below to recompute the verdict.
              </p>
            </div>
            {c.differences.length > 0 && (
              <Table headers={["Field", "Before", "Now", ""]}>
                {c.differences.map((d, i) => (
                  <tr key={i} className="align-top">
                    <td className="min-w-36 font-mono text-[13px] break-all">
                      {d.field || "Whole body"}
                      {d.part === "header" && <span className="block font-sans text-muted-foreground">Header</span>}
                    </td>
                    <Value text={d.before} missing={d.change === "added"} />
                    <Value text={d.after} missing={d.change === "removed"} />
                    <td className="text-right">
                      {d.part !== "status" && d.field && (
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`Ignore ${rule(d)}`}
                          title={`Ignore ${rule(d)}`}
                          onClick={() => updateReplayIgnore(r.id, [...r.ignore, rule(d)])}
                        >
                          <EyeOff />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            <div className="grid gap-3 border-t p-4">
              <h3 className="font-medium">Ignored fields</h3>
              {r.ignore.length > 0 && (
                <ul className="flex flex-wrap gap-2">
                  {r.ignore.map((x) => (
                    <li key={x} className="flex items-center gap-1 rounded-md bg-muted pl-2.5 font-mono text-[13px]">
                      {x}
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Compare ${x} again`}
                        title="Compare again"
                        onClick={() => updateReplayIgnore(r.id, r.ignore.filter((y) => y !== x))}
                      >
                        <X />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="flex max-w-md gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  updateReplayIgnore(r.id, [...r.ignore, field]);
                  setField("");
                }}
              >
                <Input
                  aria-label="Field to ignore"
                  className="font-mono text-[13px]"
                  placeholder="updated_at"
                  value={field}
                  onChange={(e) => setField(e.target.value)}
                  maxLength={300}
                  required
                />
                <Button type="submit" variant="outline">
                  Ignore
                </Button>
              </form>
            </div>
          </Card>
        )}
        {r.result && (
          <Card className="grid gap-6 p-4 *:min-w-0 md:grid-cols-2">
            <Message title="Answer before (fictional)" message={r.original.response} />
            <Message title="Answer now (fictional)" message={r.result.response} />
          </Card>
        )}
        <Card className="p-4">
          <details>
            <summary className="cursor-pointer font-medium">{r.result ? "Request as sent (fictional)" : "Original request"}</summary>
            <div className="mt-4 grid gap-4 *:min-w-0">
              <p className="font-mono text-[13px] break-all">{(r.result ?? r.original).path}</p>
              <Message title="Request" message={(r.result ?? r.original).request} />
            </div>
          </details>
        </Card>
      </div>
    </>
  );
}

const rule = (d: Difference) => d.field.replace(/\[\d+\]/g, "[]");

function Answer({ label, of: e }: { label: string; of: Exchange }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>
        <HttpStatus status={e.status} /> in {Math.round(e.duration_ms).toLocaleString("en")} ms, {dateTime(e.at)}, at {e.host}
        {e.fault && <span className="text-warning">, disturbed by the network lab ({FAULTS[e.fault].label.toLowerCase()})</span>}
      </dd>
    </>
  );
}

function Value({ text, missing }: { text: string | null; missing: boolean }) {
  if (missing) return <td className="text-muted-foreground">Missing</td>;
  return <td className="min-w-32 font-mono text-[13px] break-all whitespace-pre-wrap">{text}</td>;
}
