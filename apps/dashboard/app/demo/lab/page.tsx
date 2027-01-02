"use client";

import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, Empty, PageHeader, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, type FaultKind } from "@/lib/api";
import type { DemoFault } from "@/lib/demo-data";
import { describeFault, FAULTS, STATUSES } from "@/lib/faults";
import { ago } from "@/lib/utils";

export default function Page() {
  const { workspace, workspaceData, stopFault } = useDemo();
  const developer = atLeast(workspace.role, "developer");
  const [adding, setAdding] = useState(false);
  const active = workspaceData.faults.filter((f) => f.active);
  const ended = workspaceData.faults.filter((f) => !f.active);

  return (
    <>
      <PageHeader
        title="Network lab"
        description="Preview simulated fault injection rules. These entries are fictional and affect no real traffic."
      >
        {developer && (
          <Button onClick={() => setAdding(true)}>
            <Plus /> Simulate a failure
          </Button>
        )}
      </PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <Card>
          {active.length === 0 ? (
            <Empty title="Nothing is being simulated">
              <p className="max-w-prose text-muted-foreground">
                Add a fictional fault rule to preview how active rules and the sidebar badge appear.
              </p>
            </Empty>
          ) : (
            <Table headers={["Failure", "Where", "Requests hit", "Ends in", ""]}>
              {active.map((f) => (
                <tr key={f.id}>
                  <td>
                    <span className="font-medium">{FAULTS[f.kind].label}</span>
                    <span className="block text-muted-foreground">{describeFault(f)}</span>
                  </td>
                  <Where fault={f} />
                  <td className="tabular-nums">{f.hits.toLocaleString("en")}</td>
                  <td className="whitespace-nowrap tabular-nums">
                    <DemoRemaining initialSeconds={f.initial_remaining_seconds ?? 600} />
                  </td>
                  <td className="text-right">
                    {developer && (
                      <Button variant="outline" size="sm" aria-label={`Stop ${FAULTS[f.kind].label.toLowerCase()}`} onClick={() => stopFault(f.id)}>
                        Stop
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        {ended.length > 0 && (
          <Card>
            <h2 className="border-b p-4 font-medium">Ended in the last week (sample data)</h2>
            <Table headers={["Failure", "Where", "Requests hit", "Started"]}>
              {ended.map((f) => (
                <tr key={f.id}>
                  <td>{describeFault(f)}</td>
                  <Where fault={f} />
                  <td className="tabular-nums">{f.hits.toLocaleString("en")}</td>
                  <td className="text-muted-foreground">
                    {ago(f.created_at)}, {f.created_by ?? "demo user"}
                  </td>
                </tr>
              ))}
            </Table>
          </Card>
        )}
      </div>
      {adding && <FaultDialog onClose={() => setAdding(false)} />}
    </>
  );
}

function Where({ fault: f }: { fault: DemoFault }) {
  return (
    <td>
      {f.host}
      <span className="block text-muted-foreground">
        {f.path_prefix === "/" ? "All paths" : <span className="font-mono text-[13px]">{f.path_prefix}</span>}
        {f.percent < 100 && `, ${f.percent}% of requests`}
      </span>
    </td>
  );
}

function DemoRemaining({ initialSeconds }: { initialSeconds: number }) {
  const [seconds, setSeconds] = useState(initialSeconds);
  useEffect(() => {
    const t = setInterval(() => setSeconds((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, []);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function FaultDialog({ onClose }: { onClose: () => void }) {
  const { workspace, workspaceData, startFault } = useDemo();
  const [kind, setKind] = useState<FaultKind>("latency");

  return (
    <Dialog open onOpenChange={onClose} title="Simulate a failure (demo only)" description="Adds a fictional rule in memory only. No real requests are affected.">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const settings: Record<string, number> = {};
          for (const s of FAULTS[kind].settings) settings[s.name] = Math.round(Number(form.get(s.name)) * (s.scale ?? 1));
          if (kind === "http_error") settings.status = Number(form.get("status"));
          startFault({
            tunnel_id: String(form.get("tunnel") ?? "") || null,
            path_prefix: String(form.get("path") ?? "/"),
            percent: Number(form.get("percent")),
            minutes: Number(form.get("minutes")),
            kind,
            settings,
          });
          onClose();
        }}
      >
        <Field label="Failure" hint={FAULTS[kind].help}>
          {(ids) => (
            <Select {...ids} value={kind} onChange={(e) => setKind(e.target.value as FaultKind)}>
              {Object.entries(FAULTS).map(([k, f]) => (
                <option key={k} value={k}>
                  {f.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <div key={kind} className="grid items-start gap-4 sm:grid-cols-2">
          {kind === "http_error" && (
            <Field label="Status">
              {(ids) => (
                <Select {...ids} name="status" defaultValue={503}>
                  {Object.entries(STATUSES).map(([code, text]) => (
                    <option key={code} value={code}>
                      {code} {text}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          {FAULTS[kind].settings.map((s) => (
            <Field key={s.name} label={s.label} hint={s.unit}>
              {(ids) => <Input {...ids} name={s.name} type="number" min={s.min} max={s.max} step={s.scale ? 0.1 : 1} defaultValue={s.initial} required />}
            </Field>
          ))}
        </div>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field label="Address">
            {(ids) => (
              <Select {...ids} name="tunnel">
                <option value="">{workspace.slug} (shared address)</option>
                {workspaceData.tunnels.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Path" hint="And everything below it.">
            {(ids) => <Input {...ids} name="path" className="font-mono" defaultValue="/" maxLength={200} required />}
          </Field>
          <Field label="Share of requests" hint="Percent">
            {(ids) => <Input {...ids} name="percent" type="number" min={1} max={100} defaultValue={100} required />}
          </Field>
          <Field label="Ends after">
            {(ids) => (
              <Select {...ids} name="minutes" defaultValue={10}>
                {[1, 5, 10, 30, 60].map((m) => (
                  <option key={m} value={m}>
                    {m} {m === 1 ? "minute" : "minutes"}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Button type="submit">Start simulated fault</Button>
      </form>
    </Dialog>
  );
}
