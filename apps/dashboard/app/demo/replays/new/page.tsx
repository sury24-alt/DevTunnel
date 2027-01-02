"use client";

import { Plus, Send, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { DemoRoleGate } from "@/components/demo-ui";
import { Card, Empty, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import type { RequestDetail } from "@/lib/api";
import { cn } from "@/lib/utils";

const HIDDEN = "[redacted]";
const AUTOMATIC = /^(accept-encoding|connection|content-encoding|content-length|expect|host|if-modified-since|if-none-match|keep-alive|proxy-connection|te|trailer|transfer-encoding|upgrade|x-real-ip|x-forwarded-.*|x-devtunnel-.*)$/i;
const HARMLESS = ["GET", "HEAD", "OPTIONS"];

export default function Page() {
  return (
    <DemoRoleGate needs="developer" label="Replays">
      <Suspense>
        <Load />
      </Suspense>
    </DemoRoleGate>
  );
}

function Load() {
  const { workspaceData } = useDemo();
  const id = Number(useSearchParams().get("request"));
  const request = workspaceData.requests.find((r) => r.id === id);

  return (
    <>
      <Link href="/demo/requests" className="text-muted-foreground hover:underline">
        Requests
      </Link>
      <PageHeader title="Send again (simulated)" description="Compares against a fictional response in memory. No HTTP request leaves your browser." />
      {request ? (
        <Form key={request.id} request={request} />
      ) : (
        <Card>
          <Empty title="No sample request chosen">
            <p className="text-muted-foreground">Open a fictional request from Requests and press Send again.</p>
            <Button variant="outline" asChild>
              <Link href="/demo/requests">Go to requests</Link>
            </Button>
          </Empty>
        </Card>
      )}
    </>
  );
}

function Form({ request: r }: { request: RequestDetail }) {
  const { workspace, workspaceData, createReplay } = useDemo();
  const router = useRouter();
  const [path, setPath] = useState(r.path);
  const [headers, setHeaders] = useState(() => r.request.headers.filter(([k]) => !AUTOMATIC.test(k)));
  const [body, setBody] = useState(r.request.body?.text ?? "");
  const writes = !HARMLESS.includes(r.method);
  const hidden = path.includes(HIDDEN) || body.includes(HIDDEN);
  const hosts = [...new Set([r.host, `${workspace.slug}.demo.example`, ...workspaceData.tunnels.map((t) => `${t.name}.demo.example`)])];

  const setHeader = (i: number, at: 0 | 1, v: string) =>
    setHeaders(headers.map((h, n): [string, string] => (n !== i ? h : at === 0 ? [v, h[1]] : [h[0], v])));

  return (
    <form
      className="grid max-w-3xl gap-6 *:min-w-0"
      onSubmit={(e) => {
        e.preventDefault();
        const host = String(new FormData(e.currentTarget).get("host") ?? r.host);
        const made = createReplay({
          request_id: r.id,
          host,
          path,
          headers: headers.filter(([k]) => k.trim()).map(([k, v]): [string, string] => [k.trim(), v]),
          body: body || null,
        });
        if (made) router.push(`/demo/replays/${made.id}`);
      }}
    >
      <Field label="Send to (fictional target)">
        {(ids) => (
          <Select {...ids} name="host" className="sm:max-w-80">
            {hosts.map((h) => (
              <option key={h} value={h}>
                {h}
                {h === r.host ? " (as before)" : ""}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Field label={`${r.method} address`}>
        {(ids) => <Input {...ids} className="font-mono text-[13px]" value={path} onChange={(e) => setPath(e.target.value)} maxLength={8000} required />}
      </Field>
      <fieldset className="grid gap-2">
        <legend className="mb-1.5 font-medium">Headers</legend>
        {headers.map(([k, v], i) => (
          <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-center gap-2">
            <Input aria-label={`Name of header ${i + 1}`} className="font-mono text-[13px]" value={k} onChange={(e) => setHeader(i, 0, e.target.value)} />
            <Input
              aria-label={`Value of header ${i + 1}`}
              className={cn("font-mono text-[13px]", v.includes(HIDDEN) && "border-warning")}
              value={v.includes(HIDDEN) ? "" : v}
              placeholder={v.includes(HIDDEN) ? "Redacted in sample data" : undefined}
              onChange={(e) => setHeader(i, 1, e.target.value)}
            />
            <Button variant="ghost" size="icon" aria-label={`Remove ${k || "this header"}`} title="Remove" onClick={() => setHeaders(headers.filter((_, n) => n !== i))}>
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" className="justify-self-start" onClick={() => setHeaders([...headers, ["", ""]])}>
          <Plus /> Add header
        </Button>
      </fieldset>
      {(writes || body) && (
        <Field label="Body (fictional)">
          {(ids) => (
            <textarea
              {...ids}
              className="min-h-40 w-full rounded-md border border-input bg-card p-3 font-mono text-[13px]"
              value={body}
              onChange={(e) => setBody(e.target.value)}
              spellCheck={false}
            />
          )}
        </Field>
      )}
      <div className="grid justify-items-start gap-3">
        {hidden && (
          <p className="text-warning">
            Replace every <code className="font-mono">{HIDDEN}</code> in the address and body with a fictional value.
          </p>
        )}
        {writes && (
          <label className="flex items-start gap-2.5">
            <input type="checkbox" name="sure" required className="mt-0.5 size-4 accent-primary" />
            <span>
              Acknowledge simulated write replay
              <span className="block text-muted-foreground">In the real product, a second {r.method} can change data. Here, nothing is actually sent.</span>
            </span>
          </label>
        )}
        <Button type="submit" disabled={hidden}>
          <Send /> Simulate send
        </Button>
      </div>
    </form>
  );
}
