"use client";

import { FlaskConical, Pause, Play, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { DemoNotFound, DemoRequestDialog } from "@/components/demo-ui";
import { Card, PageHeader } from "@/components/page";
import { HttpStatus } from "@/components/request-dialog";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, type RequestDetail } from "@/lib/api";
import type { DemoRecording } from "@/lib/demo-data";
import { DEMO_USER } from "@/lib/demo-data";
import { clock, describeStep } from "@/lib/steps";
import { cn, dateTime } from "@/lib/utils";

type Entry = { t: number; kind: "step" | "error" | "request"; bad: boolean; text: string; detail?: string; request?: RequestDetail };

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { workspaceData } = useDemo();
  const recording = workspaceData.recordings.find((r) => r.id === id);
  if (!recording) return <DemoNotFound title="Recording not found" backHref="/demo/recordings" backLabel="Back to bug recordings" />;
  return <Details recording={recording} />;
}

function Details({ recording: r }: { recording: DemoRecording }) {
  const { workspace, workspaceData, finishRecording, deleteRecording, generateTest } = useDemo();
  const router = useRouter();
  const developer = atLeast(workspace.role, "developer");
  const [deleting, setDeleting] = useState(false);
  const [open, setOpen] = useState<RequestDetail | null>(null);
  const [show, setShow] = useState<"all" | "problems">("all");
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const atRef = useRef(0);
  const [speed, setSpeed] = useState(1);

  function seek(to: number, nextPlaying: boolean) {
    const clamped = Math.min(Math.max(to, 0), length);
    atRef.current = clamped;
    setAt(clamped);
    setPlaying(nextPlaying);
  }

  const relatedRequests = developer ? workspaceData.requests.filter((q) => q.recording_id === r.id) : [];
  const entries: Entry[] = [
    ...r.recorded_steps.map((s): Entry => ({
      t: s.t,
      kind: "step",
      bad: false,
      text: describeStep(s),
      detail: s.value ?? (s.action === "fill" ? "hidden" : undefined),
    })),
    ...r.recorded_errors.map((e): Entry => ({ t: e.t, kind: "error", bad: true, text: e.message, detail: e.stack })),
    ...relatedRequests.map((q): Entry => ({
      t: new Date(q.at).getTime() + r.clock_offset_ms,
      kind: "request",
      bad: q.status >= 400 || q.status === 0,
      text: `${q.method} ${q.path}`,
      request: q,
    })),
  ].sort((a, b) => a.t - b.t);

  const start = entries[0]?.t ?? 0;
  const end = entries.length > 0 ? entries[entries.length - 1].t : start;
  const length = Math.max(r.duration_ms, end - start, 1000);
  const problems = entries.filter((e) => e.bad).length;
  const currentEntry = entries.reduce<Entry | null>((acc, e) => (e.t - start <= at ? e : acc), entries[0] ?? null);

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const next = atRef.current + 100 * speed;
      if (next >= length) {
        atRef.current = length;
        setAt(length);
        setPlaying(false);
      } else {
        atRef.current = next;
        setAt(next);
      }
    }, 100);
    return () => clearInterval(timer);
  }, [length, playing, speed]);

  return (
    <>
      <Link href="/demo/recordings" className="text-muted-foreground hover:underline">
        Bug recordings
      </Link>
      <PageHeader title={r.title} description={r.note || undefined}>
        <div className="flex gap-2">
          {(atLeast(workspace.role, "admin") || r.created_by === DEMO_USER.email) && (
            <Button variant="outline" size="icon" className="size-9" aria-label="Delete the recording" title="Delete (simulated)" onClick={() => setDeleting(true)}>
              <Trash2 />
            </Button>
          )}
          {r.status === "recording" && (
            <Button variant="outline" onClick={() => finishRecording(r.id)}>
              Finish (sim)
            </Button>
          )}
          {developer && r.recorded_steps.length > 0 && (
            <Button
              onClick={() => {
                const t = generateTest(r.id);
                if (t) router.push(`/demo/tests/${t.id}`);
              }}
            >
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
      </dl>

      {r.status === "waiting" ? (
        <Card className="p-6">
          <p className="text-muted-foreground">Simulated placeholder: nobody has started this fictional recording yet.</p>
        </Card>
      ) : (
        <div className="grid items-start gap-6 *:min-w-0 xl:grid-cols-[1.7fr_1fr]">
          <Card className="overflow-hidden">
            <div className="grid min-h-72 content-center justify-items-center gap-3 bg-muted p-8 text-center">
              <span className="rounded-full border bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                Simulated playback preview (no rrweb video loaded)
              </span>
              <p className="font-mono text-xs text-muted-foreground">
                {r.host}
                {r.start_url ?? "/"} · {clock(at)}
              </p>
              {currentEntry ? (
                <div className="max-w-md rounded-lg border bg-card p-4 text-left shadow-sm">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    {currentEntry.kind === "step" ? "User action" : currentEntry.kind === "error" ? "Console error" : "HTTP request"}
                  </p>
                  <p className={cn("mt-1 font-medium", currentEntry.bad && "text-destructive")}>{currentEntry.text}</p>
                  {currentEntry.detail && <p className="mt-1 font-mono text-[13px] text-muted-foreground">{currentEntry.detail}</p>}
                </div>
              ) : (
                <p className="text-muted-foreground">No fictional events in this recording.</p>
              )}
            </div>
            <div className="flex items-center gap-3 border-t p-3">
              <Button
                size="icon"
                aria-label={playing ? "Pause" : "Play"}
                onClick={() => seek(at >= length ? 0 : at, !playing)}
              >
                {playing ? <Pause /> : <Play />}
              </Button>
              <span className="whitespace-nowrap tabular-nums">
                {clock(at)} / {clock(length)}
              </span>
              <div className="relative flex-1">
                <input
                  type="range"
                  aria-label="Position in the simulated recording"
                  aria-valuetext={clock(at)}
                  className="block w-full accent-primary"
                  min={0}
                  max={length}
                  value={Math.min(at, length)}
                  onChange={(e) => seek(Number(e.target.value), false)}
                />
                <div aria-hidden className="pointer-events-none absolute inset-x-2 -bottom-1.5 h-1">
                  {entries.map((m, i) => (
                    <span
                      key={i}
                      className={`absolute size-1 rounded-full ${m.bad ? "bg-destructive" : "bg-muted-foreground"}`}
                      style={{ left: `${Math.min(100, Math.max(0, ((m.t - start) / length) * 100))}%` }}
                    />
                  ))}
                </div>
              </div>
              <Select aria-label="Speed" className="w-20" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
                {[0.5, 1, 2, 4].map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </Select>
            </div>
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
                      title="Jump to this moment"
                      onClick={() => seek(e.t - start, false)}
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
            {show === "problems" && problems === 0 && <p className="p-4 text-muted-foreground">No fictional errors or failed requests.</p>}
          </Card>
        </div>
      )}
      {open && <DemoRequestDialog request={open} onClose={() => setOpen(null)} />}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this recording? (simulated)"
        description="Removes this fictional recording from the current demo session only."
        action="Delete recording"
        busy={false}
        onConfirm={() => {
          deleteRecording(r.id);
          router.push("/demo/recordings");
        }}
      />
    </>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
