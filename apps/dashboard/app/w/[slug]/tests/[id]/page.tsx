"use client";

import { Download, Play, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import useSWR from "swr";
import { Card, CopyButton, Loaded, PageHeader } from "@/components/page";
import { RunStatus } from "@/components/run-status";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useWorkspace } from "@/hooks/use-workspace";
import { call, get, type Run, type TestDetail, type TestStep } from "@/lib/api";
import { describeStep, describeTarget } from "@/lib/steps";
import { ago, cn, dateTime } from "@/lib/utils";

const active = (r: Run | null) => r?.status === "queued" || r?.status === "running";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { data, error, mutate } = useSWR<TestDetail>(`/tests/${id}`, get, {
    refreshInterval: (t) => (t && active(t.last_run) ? 1500 : 0),
  });
  return (
    <Loaded data={data} error={error} retry={() => mutate()}>
      {(t) => <Editor test={t} changed={(next) => void mutate(next, { revalidate: !next })} />}
    </Loaded>
  );
}

function Editor({ test, changed }: { test: TestDetail; changed: (t?: TestDetail) => void }) {
  const w = useWorkspace();
  const router = useRouter();
  const { busy, run } = useAction();
  const [edited, setEdited] = useState<TestStep[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const path = `/tests/${test.id}`;
  const steps = edited ?? test.steps;
  const last = test.last_run;
  // Problems belong to the saved steps.
  const problems = edited ? [] : test.problems;

  const change = (i: number, by: Partial<TestStep>) => setEdited(steps.map((s, n) => (n === i ? { ...s, ...by } : s)));

  async function save(): Promise<boolean> {
    if (!edited) return true;
    const next = await run(() => call<TestDetail>("PATCH", path, { steps: edited }));
    if (!next) return false;
    changed(next);
    setEdited(null);
    return true;
  }
  async function approve() {
    const next = await run(() => call<TestDetail>("POST", `${path}/approve`), "Approved. You can run it now.");
    if (next) changed(next);
  }
  async function start() {
    await run(() => call("POST", "/tests/run", { test_id: test.id }));
    changed();
  }
  async function remove() {
    const ok = await run(() => call("DELETE", path).then(() => true), `Deleted ${test.name}`);
    if (ok) router.push(`/w/${w.slug}/tests`);
  }

  return (
    <>
      <Link href={`/w/${w.slug}/tests`} className="text-muted-foreground hover:underline">
        Tests
      </Link>
      <PageHeader
        title={test.name}
        description={`Runs against ${test.host}. ${test.approved_at ? `Approved by ${test.approved_by ?? "a former member"} ${ago(test.approved_at)}.` : "A draft until someone approves its steps."}`}
      >
        <div className="flex gap-2">
          <Button variant="outline" size="icon" className="size-9" aria-label="Delete the test" title="Delete" onClick={() => setDeleting(true)}>
            <Trash2 />
          </Button>
          {edited ? (
            <>
              <Button variant="outline" disabled={busy} onClick={() => setEdited(null)}>
                Discard
              </Button>
              <Button disabled={busy} onClick={save}>
                Save steps
              </Button>
            </>
          ) : test.approved_at ? (
            <Button disabled={busy || active(last)} onClick={start}>
              <Play /> Run test
            </Button>
          ) : (
            <Button disabled={busy || test.problems.length > 0} onClick={approve}>
              Approve
            </Button>
          )}
        </div>
      </PageHeader>
      <div className="grid gap-6 *:min-w-0">
        {last && <LastRun run={last} />}
        {(problems.some((p) => p.step === null) || test.notes.length > 0) && (
          <Card className="grid gap-1 p-4">
            {problems.filter((p) => p.step === null).map((p) => (
              <p key={p.message} className="text-warning">
                {p.message}
              </p>
            ))}
            {[...new Set(test.notes)].map((n) => (
              <p key={n} className="text-muted-foreground">
                {n}
              </p>
            ))}
          </Card>
        )}
        <Card>
          <h2 className="border-b p-4 font-medium">Steps</h2>
          <ol className="divide-y">
            {steps.map((s, i) => (
              <StepRow
                key={i}
                number={i + 1}
                step={s}
                problem={problems.find((p) => p.step === i)?.message}
                failed={!edited && last?.status === "failed" && last.failed_step === i}
                change={(by) => change(i, by)}
                remove={() => setEdited(steps.filter((_, n) => n !== i))}
              />
            ))}
          </ol>
          <div className="flex flex-wrap items-center gap-2 border-t p-4">
            <Button variant="outline" size="sm" onClick={() => setEdited([...steps, { action: "expect_text", targets: [], target: 0, value: "" }])}>
              <Plus /> Check for text
            </Button>
            <Button variant="outline" size="sm" onClick={() => setEdited([...steps, { action: "expect_url", targets: [], target: 0, value: "/" }])}>
              <Plus /> Check the address
            </Button>
            <p className="text-muted-foreground">Use test accounts only: the team can read the values here.</p>
          </div>
        </Card>
        <Card>
          <div className="flex items-center justify-between border-b py-2 pr-2 pl-4">
            <h2 className="font-medium">Generated Playwright test</h2>
            <CopyButton text={test.code} label="Copy the code" />
          </div>
          <pre className={cn("overflow-x-auto p-4 font-mono text-[13px]", edited && "opacity-50")}>{test.code}</pre>
        </Card>
        {test.runs.length > 1 && (
          <Card>
            <h2 className="border-b p-4 font-medium">Earlier runs</h2>
            <ul className="divide-y">
              {test.runs.slice(1).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2.5">
                  <RunStatus status={r.status} />
                  <span>{dateTime(r.created_at)}</span>
                  <span className="text-muted-foreground">{r.started_by}</span>
                  <span className="ml-auto">
                    <Files run={r} />
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${test.name}?`}
        description="Its runs, screenshots and traces are deleted too."
        action="Delete test"
        busy={busy}
        onConfirm={remove}
      />
    </>
  );
}

function StepRow({
  number,
  step: s,
  problem,
  failed,
  change,
  remove,
}: {
  number: number;
  step: TestStep;
  problem?: string;
  failed: boolean;
  change: (by: Partial<TestStep>) => void;
  remove: () => void;
}) {
  const hasValue = ["goto", "fill", "select", "press", "expect_text", "expect_url"].includes(s.action);
  const needsValue = s.value === null;
  return (
    <li className={cn("flex items-start gap-3 px-4 py-3", failed && "bg-destructive/10")}>
      <span className="w-6 shrink-0 pt-1.5 text-right text-muted-foreground tabular-nums">{number}</span>
      <div className="grid min-w-0 flex-1 gap-1.5">
        <div className="grid items-center gap-2 *:min-w-0 sm:grid-cols-2">
          <p className="py-1.5 break-words">{describeStep(s)}</p>
          {hasValue && (
            <Input
              aria-label={`Value for step ${number}`}
              className="font-mono text-[13px]"
              value={s.value ?? ""}
              placeholder={needsValue ? "Hidden in the recording" : undefined}
              maxLength={2000}
              onChange={(e) => change({ value: e.target.value })}
            />
          )}
        </div>
        {s.targets.length > 1 && (
          <details>
            <summary className="w-fit cursor-pointer text-muted-foreground">Find the element another way</summary>
            <Select
              aria-label={`How to find the element of step ${number}`}
              className="mt-2"
              value={s.target}
              onChange={(e) => change({ target: Number(e.target.value) })}
            >
              {s.targets.map((t, i) => (
                <option key={i} value={i}>
                  {describeTarget(t)}
                </option>
              ))}
            </Select>
          </details>
        )}
        {failed && <p className="font-medium text-destructive">The last run failed here.</p>}
        {problem && <p className="text-warning">{problem}</p>}
      </div>
      <Button variant="ghost" size="icon" aria-label={`Remove step ${number}`} title="Remove" onClick={remove}>
        <Trash2 />
      </Button>
    </li>
  );
}

function LastRun({ run: r }: { run: Run }) {
  const screenshot = r.artifacts.includes("screenshot.png");
  return (
    <Card className={cn("grid gap-4 p-4 *:min-w-0", screenshot && "sm:grid-cols-[1.4fr_1fr]")} aria-live="polite">
      <div className="grid content-start gap-2">
        <h2 className="text-base font-medium">
          <RunStatus status={r.status} />
        </h2>
        <p className="text-muted-foreground">
          {dateTime(r.created_at)}, started by {r.started_by ?? "a former member"}
          {r.duration_ms !== null && `, took ${(r.duration_ms / 1000).toFixed(1)} s`}
        </p>
        {active(r) && <p className="text-muted-foreground">The first run on a computer also downloads the test browser, which takes several minutes.</p>}
        {r.message && <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-[13px] whitespace-pre-wrap">{r.message}</pre>}
        <Files run={r} />
      </div>
      {screenshot && (
        <a href={`/api/v1/tests/runs/${r.id}/screenshot.png`} target="_blank" rel="noopener">
          {/* eslint-disable-next-line @next/next/no-img-element -- private, and served by our own API */}
          <img src={`/api/v1/tests/runs/${r.id}/screenshot.png`} alt="The page at the end of the run" className="w-full rounded-md border" />
        </a>
      )}
    </Card>
  );
}

function Files({ run: r }: { run: Run }) {
  if (!r.artifacts.includes("trace.zip")) return null;
  return (
    <a
      className="inline-flex w-fit items-center gap-1.5 text-primary hover:underline [&_svg]:size-4"
      href={`/api/v1/tests/runs/${r.id}/trace.zip`}
      download={`trace-${r.id.slice(0, 8)}.zip`}
      title="Open it at trace.playwright.dev or with: npx playwright show-trace"
    >
      <Download aria-hidden /> Playwright trace
    </a>
  );
}
