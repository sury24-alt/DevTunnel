"use client";

import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Card, Empty, Loaded, PageHeader, Table } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import { atLeast, call, type Fault, type FaultKind, type Tunnel } from "@/lib/api";
import { describeFault, FAULTS, STATUSES } from "@/lib/faults";
import { ago } from "@/lib/utils";

export default function Page() {
  const w = useWorkspace();
  const developer = atLeast(w.role, "developer");
  const { data, error, mutate } = useList<Fault>("faults", 2000);
  const [adding, setAdding] = useState(false);
  const { busy, run } = useAction();

  async function stop(f: Fault) {
    await run(() => call("DELETE", `/faults/${f.id}`), "Stopped. Everything is back to normal within 2 seconds.");
    await mutate();
  }

  return (
    <>
      <PageHeader
        title="Network lab"
        description="Break the connection on purpose, and see whether your application shows an error, tries again or hangs. Every failure ends by itself."
      >
        {developer && (
          <Button onClick={() => setAdding(true)}>
            <Plus /> Simulate a failure
          </Button>
        )}
      </PageHeader>
      <Loaded data={data} error={error} retry={() => mutate()}>
        {(list) => {
          const active = list.filter((f) => f.active);
          const ended = list.filter((f) => !f.active);
          return (
            <div className="grid gap-6 *:min-w-0">
              <Card>
                {active.length === 0 ? (
                  <Empty title="Nothing is being simulated">
                    <p className="max-w-prose text-muted-foreground">
                      Try slow answers on /api first: does your page show that it is loading, and does a second click send the order twice?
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
                          <Remaining until={f.expires_at} />
                        </td>
                        <td className="text-right">
                          {developer && (
                            <Button variant="outline" size="sm" disabled={busy} aria-label={`Stop ${FAULTS[f.kind].label.toLowerCase()}`} onClick={() => stop(f)}>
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
                  <h2 className="border-b p-4 font-medium">Ended in the last week</h2>
                  <Table headers={["Failure", "Where", "Requests hit", "Started"]}>
                    {ended.map((f) => (
                      <tr key={f.id}>
                        <td>{describeFault(f)}</td>
                        <Where fault={f} />
                        <td className="tabular-nums">{f.hits.toLocaleString("en")}</td>
                        <td className="text-muted-foreground">
                          {ago(f.created_at)}, {f.created_by ?? "a former member"}
                        </td>
                      </tr>
                    ))}
                  </Table>
                </Card>
              )}
            </div>
          );
        }}
      </Loaded>
      {adding && <FaultDialog onClose={() => setAdding(false)} onDone={() => mutate()} />}
    </>
  );
}

function Where({ fault: f }: { fault: Fault }) {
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

function Remaining({ until }: { until: string }) {
  const left = () => Math.max(0, Math.round((new Date(until).getTime() - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(left);
  useEffect(() => {
    const t = setInterval(() => setSeconds(left()), 1000);
    return () => clearInterval(t);
  });
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function FaultDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const w = useWorkspace();
  const tunnels = useList<Tunnel>("tunnels");
  const { busy, run } = useAction();
  const [kind, setKind] = useState<FaultKind>("latency");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const fault: Record<string, unknown> = { kind };
    for (const s of FAULTS[kind].settings) fault[s.name] = Math.round(Number(form.get(s.name)) * (s.scale ?? 1));
    if (kind === "http_error") fault.status = Number(form.get("status"));
    const made = await run(
      () =>
        call<Fault>("POST", "/faults", {
          workspace_id: w.id,
          tunnel_id: form.get("tunnel") || null,
          path_prefix: form.get("path"),
          percent: Number(form.get("percent")),
          minutes: Number(form.get("minutes")),
          fault,
        }),
      "Started. It takes effect within 2 seconds.",
    );
    if (!made) return;
    onDone();
    onClose();
  }

  return (
    <Dialog open onOpenChange={onClose} title="Simulate a failure" description="It affects everyone who opens the address, not only you.">
      <form className="grid gap-4" onSubmit={submit}>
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
              {(ids) => (
                <Input {...ids} name={s.name} type="number" min={s.min} max={s.max} step={s.scale ? 0.1 : 1} defaultValue={s.initial} required />
              )}
            </Field>
          ))}
        </div>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          <Field label="Address">
            {(ids) => (
              <Select {...ids} name="tunnel">
                <option value="">{w.slug} (shared address)</option>
                {tunnels.data?.map((t) => (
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
        <Button type="submit" disabled={busy}>
          Start
        </Button>
      </form>
    </Dialog>
  );
}
