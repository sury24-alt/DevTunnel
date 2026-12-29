"use client";

import { FlaskConical, Trash2 } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useRef, useState } from "react";
import useSWR from "swr";
import { Card, Loaded, PageHeader } from "@/components/page";
import type { ReplayHandle } from "@/components/replay";
import { HttpStatus, RequestDialog } from "@/components/request-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { useAction } from "@/hooks/use-action";
import { useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, get, type RecordingDetail, type RequestSummary, type TestDetail, type User } from "@/lib/api";
import { clock, describeStep } from "@/lib/steps";
import { cn, dateTime } from "@/lib/utils";

// The player needs a browser.
const Replay = dynamic(() => import("@/components/replay").then((m) => m.Replay), { ssr: false });

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { data, error, mutate } = useSWR<RecordingDetail>(`/recordings/${id}`, get, {
    refreshInterval: (r) => (r?.status === "complete" ? 0 : 3000),
  });
  return (
    <Loaded data={data} error={error} retry={() => mutate()}>
      {(r) => <Details recording={r} changed={() => mutate()} />}
    </Loaded>
  );
}

type Entry = { t: number; kind: "step" | "error" | "request"; bad: boolean; text: string; detail?: string; request?: RequestSummary };

function Details({ recording: r, changed }: { recording: RecordingDetail; changed: () => void }) {
  const w = useWorkspace();
  const router = useRouter();
  const developer = atLeast(w.role, "developer");
  const { data: me } = useSWR<User>("/me", get);
  const requests = useSWR<RequestSummary[]>(developer ? `/requests?workspace_id=${w.id}&recording_id=${r.id}&limit=2000` : null, get, {
    // The last ones arrive a few seconds after the recording ends.
    refreshInterval: 5000,
  });
  const { busy, run } = useAction();
  const player = useRef<ReplayHandle>(null);
  const [deleting, setDeleting] = useState(false);
  const [open, setOpen] = useState<RequestSummary | null>(null);
  const [show, setShow] = useState<"all" | "problems">("all");

  const entries: Entry[] = [
    ...r.recorded_steps.map((s): Entry => ({ t: s.t, kind: "step", bad: false, text: describeStep(s), detail: s.value ?? (s.action === "fill" ? "hidden" : undefined) })),
    ...r.recorded_errors.map((e): Entry => ({ t: e.t, kind: "error", bad: true, text: e.message, detail: e.stack })),
    ...(requests.data ?? []).map((q): Entry => ({
      t: new Date(q.at).getTime() + r.clock_offset_ms,
      kind: "request",
      bad: q.status >= 400 || q.status === 0,
      text: `${q.method} ${q.path}`,
      request: q,
    })),
  ].sort((a, b) => a.t - b.t);
  const start = entries[0]?.t ?? 0;
  const problems = entries.filter((e) => e.bad).length;

  async function generate() {
    const t = await run(() => call<TestDetail>("POST", "/tests/generate", { recording_id: r.id }));
    if (t) router.push(`/w/${w.slug}/tests/${t.id}`);
  }
  async function remove() {
    const ok = await run(() => call("DELETE", `/recordings/${r.id}`).then(() => true), "Deleted the recording");
    if (ok) router.push(`/w/${w.slug}/recordings`);
  }

  return (
    <>
      <Link href={`/w/${w.slug}/recordings`} className="text-muted-foreground hover:underline">
        Bug recordings
      </Link>
      <PageHeader title={r.title} description={r.note || undefined}>
        <div className="flex gap-2">
          {(atLeast(w.role, "admin") || r.created_by === me?.email) && (
            <Button variant="outline" size="icon" className="size-9" aria-label="Delete the recording" title="Delete" onClick={() => setDeleting(true)}>
              <Trash2 />
            </Button>
          )}
          {r.status === "recording" && (
            <Button variant="outline" disabled={busy} onClick={() => run(() => call("POST", `/recordings/${r.id}/finish`), "Finished the recording").then(changed)}>
              Finish
            </Button>
          )}
          {developer && r.recorded_steps.length > 0 && (
            <Button disabled={busy} onClick={generate}>
              <FlaskConical /> Generate test
            </Button>
          )}
        </div>
      </PageHeader>
      <dl className="mb-6 flex flex-wrap gap-x-8 gap-y-2">
        <Fact label="Address" value={r.host + (r.start_url ?? "")} />
        <Fact label="Version" value={r.app_version ?? "Unknown"} />
        {r.started_at && <Fact label="Recorded" value={dateTime(r.started_at)} />}
        {r.width && <Fact label="Window" value={`${r.width} × ${r.height}`} />}
        {r.user_agent && <Fact label="Browser" value={browser(r.user_agent)} title={r.user_agent} />}
      </dl>
      {r.status === "waiting" ? (
        <Card className="p-6">
          <p>Nobody has started this recording yet. It appears here as soon as someone opens its link and presses Start recording.</p>
        </Card>
      ) : (
        <div className="grid items-start gap-6 *:min-w-0 xl:grid-cols-[1.7fr_1fr]">
          <Card className="overflow-hidden">
            <Replay recording={r} marks={entries.filter((e) => e.bad || e.kind === "step").map(({ t, bad }) => ({ t, bad }))} ref={player} />
          </Card>
          <Card>
            <div role="group" aria-label="Show" className="flex gap-1 border-b p-2">
              {(["all", "problems"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={show === k}
                  onClick={() => setShow(k)}
                  className={cn("rounded-md px-3 py-1", show === k ? "bg-accent font-medium" : "text-muted-foreground hover:text-foreground")}
                >
                  {k === "all" ? "Everything" : `Problems (${problems})`}
                </button>
              ))}
            </div>
            <ol className="max-h-[65dvh] divide-y overflow-y-auto">
              {entries
                .filter((e) => show === "all" || e.bad)
                .map((e, i) => (
                  <li key={i} className="flex gap-3 px-3 py-2">
                    <button
                      type="button"
                      className="h-fit text-muted-foreground tabular-nums hover:underline"
                      title="Show this moment"
                      onClick={() => player.current?.seek(e.t)}
                    >
                      {clock(e.t - start)}
                    </button>
                    <div className="min-w-0 flex-1">
                      {e.request ? (
                        <button type="button" className="flex w-full gap-2 text-left font-mono text-[13px] hover:underline" onClick={() => setOpen(e.request ?? null)}>
                          <span className="min-w-0 flex-1 truncate">{e.text}</span>
                          <HttpStatus status={e.request.status} />
                        </button>
                      ) : e.kind === "error" ? (
                        <details>
                          <summary className="cursor-pointer break-words text-destructive">{e.text}</summary>
                          <pre className="mt-1 overflow-x-auto font-mono text-[13px] text-muted-foreground">{e.detail || "No stack trace"}</pre>
                        </details>
                      ) : (
                        <p className="break-words">
                          {e.text} {e.detail && <span className="font-mono text-[13px] text-muted-foreground">{e.detail}</span>}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
            </ol>
            {show === "problems" && problems === 0 && <p className="p-4 text-muted-foreground">No errors or failed requests.</p>}
          </Card>
        </div>
      )}
      {open && <RequestDialog request={open} onClose={() => setOpen(null)} />}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this recording?"
        description="Its playback, errors and requests are gone for good. Tests made from it stay."
        action="Delete recording"
        busy={busy}
        onConfirm={remove}
      />
    </>
  );
}

function Fact({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function browser(ua: string): string {
  const m = /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(ua.replace(/Chrome\/\S+(?=.*(?:Edg|OPR)\/)/, ""));
  return m ? `${{ Edg: "Edge", OPR: "Opera", Version: "Safari" }[m[1]] ?? m[1]} ${m[2]}` : "Unknown";
}
