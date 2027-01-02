"use client";

import { Play, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { DemoNotFound, DemoRoleGate } from "@/components/demo-ui";
import { Card, CopyButton, PageHeader } from "@/components/page";
import { RunStatus } from "@/components/run-status";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import type { Run, TestDetail, TestStep } from "@/lib/api";
import { describeStep, describeTarget } from "@/lib/steps";
import { ago, cn, dateTime } from "@/lib/utils";

export default function Page() {
  const { id } = useParams<{ id: string }>();
  const { workspaceData } = useDemo();
  const test = workspaceData.tests.find((t) => t.id === id);
  return (
    <DemoRoleGate needs="developer" label="Tests">
      {test ? <Editor test={test} /> : <DemoNotFound title="Test not found" backHref="/demo/tests" backLabel="Back to tests" />}
    </DemoRoleGate>
  );
}

function Editor({ test }: { test: TestDetail }) {
  const { updateTestSteps, approveTest, runTest, deleteTest } = useDemo();
  const router = useRouter();
  const [edited, setEdited] = useState<TestStep[] | null>(null);
  const [deleting, setDeleting] = useState(false);
  const steps = edited ?? test.steps;
  const last = test.last_run;
  const problems = edited ? [] : test.problems;

  const change = (i: number, by: Partial<TestStep>) => setEdited(steps.map((s, n) => (n === i ? { ...s, ...by } : s)));

  return (
    <>
      <Link href="/demo/tests" className="text-muted-foreground hover:underline">
        Tests
      </Link>
      <PageHeader
        title={test.name}
        description={`Fictional target: ${test.host}. ${test.approved_at ? `Approved by ${test.approved_by ?? "demo user"} ${ago(test.approved_at)}.` : "Draft until approved (simulated)."}`}
      >
        <div className="flex gap-2">
          <Button variant="outline" size="icon" className="size-9" aria-label="Delete the test" title="Delete (simulated)" onClick={() => setDeleting(true)}>
            <Trash2 />
          </Button>
          {edited ? (
            <>
              <Button variant="outline" onClick={() => setEdited(null)}>
                Discard
              </Button>
              <Button
                onClick={() => {
                  updateTestSteps(test.id, edited);
                  setEdited(null);
                }}
              >
                Save steps (sim)
              </Button>
            </>
          ) : test.approved_at ? (
            <Button onClick={() => runTest(test.id)}>
              <Play /> Run test (sim)
            </Button>
          ) : (
            <Button disabled={test.problems.length > 0} onClick={() => approveTest(test.id)}>
              Approve (sim)
            </Button>
          )}
        </div>
      </PageHeader>
      <div className="grid gap-6 *:min-w-0">
        {last && <LastRun run={last} />}
        {(problems.some((p) => p.step === null) || test.notes.length > 0) && (
          <Card className="grid gap-1 p-4">
            {problems
              .filter((p) => p.step === null)
              .map((p) => (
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
            <p className="text-muted-foreground">Simulated only — use fictional values.</p>
          </div>
        </Card>
        <Card>
          <div className="flex items-center justify-between border-b py-2 pr-2 pl-4">
            <h2 className="font-medium">Generated Playwright test (preview)</h2>
            <CopyButton text={test.code} label="Copy the fictional test code" />
          </div>
          <pre className={cn("overflow-x-auto p-4 font-mono text-[13px]", edited && "opacity-50")}>{test.code}</pre>
        </Card>
        {test.runs.length > 1 && (
          <Card>
            <h2 className="border-b p-4 font-medium">Earlier simulated runs</h2>
            <ul className="divide-y">
              {test.runs.slice(1).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-2.5">
                  <RunStatus status={r.status} />
                  <span>{dateTime(r.created_at)}</span>
                  <span className="text-muted-foreground">{r.started_by}</span>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${test.name}? (simulated)`}
        description="Removes this fictional test from the current demo session only."
        action="Delete test"
        busy={false}
        onConfirm={() => {
          deleteTest(test.id);
          router.push("/demo/tests");
        }}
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
        {failed && <p className="font-medium text-destructive">The last simulated run failed here.</p>}
        {problem && <p className="text-warning">{problem}</p>}
      </div>
      <Button variant="ghost" size="icon" aria-label={`Remove step ${number}`} title="Remove" onClick={remove}>
        <Trash2 />
      </Button>
    </li>
  );
}

function LastRun({ run: r }: { run: Run }) {
  return (
    <Card className="grid gap-2 p-4" aria-live="polite">
      <h2 className="text-base font-medium">
        <RunStatus status={r.status} />
      </h2>
      <p className="text-muted-foreground">
        {dateTime(r.created_at)}, started by {r.started_by ?? "demo user"}
        {r.duration_ms !== null && `, took ${(r.duration_ms / 1000).toFixed(1)} s`} (simulated)
      </p>
      {r.message && <pre className="max-h-64 overflow-auto rounded-md bg-muted p-3 font-mono text-[13px] whitespace-pre-wrap">{r.message}</pre>}
      <p className="text-xs text-muted-foreground">Screenshots and Playwright trace downloads are disabled in sample-data mode.</p>
    </Card>
  );
}
