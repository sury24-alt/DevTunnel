"use client";

import { Plus, Send, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import useSWR from "swr";
import { Card, Empty, Loaded, PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { useList, useWorkspace } from "@/hooks/use-workspace";
import { call, get, type ReplayDetail, type RequestDetail, type Tunnel } from "@/lib/api";
import { cn } from "@/lib/utils";

const HIDDEN = "[redacted]";
// The backend leaves these out: the connection and the gateway set them.
const AUTOMATIC = /^(accept-encoding|connection|content-encoding|content-length|expect|host|if-modified-since|if-none-match|keep-alive|proxy-connection|te|trailer|transfer-encoding|upgrade|x-real-ip|x-forwarded-.*|x-devtunnel-.*)$/i;
const HARMLESS = ["GET", "HEAD", "OPTIONS"];

export default function Page() {
  return (
    <Suspense>
      <Load />
    </Suspense>
  );
}

function Load() {
  const w = useWorkspace();
  const id = Number(useSearchParams().get("request"));
  const { data, error, mutate } = useSWR<RequestDetail>(id ? `/requests/${id}` : null, get, { revalidateOnFocus: false, revalidateOnReconnect: false });
  return (
    <>
      <Link href={`/w/${w.slug}/requests`} className="text-muted-foreground hover:underline">
        Requests
      </Link>
      <PageHeader title="Send again" description="The new answer is compared with the one from before." />
      {id ? (
        <Loaded data={data} error={error} retry={() => mutate()}>
          {(r) => <Form key={r.id} request={r} />}
        </Loaded>
      ) : (
        <Card>
          <Empty title="No request chosen">
            <p className="text-muted-foreground">Open a request from the list and press Send again.</p>
          </Empty>
        </Card>
      )}
    </>
  );
}

function Form({ request: r }: { request: RequestDetail }) {
  const w = useWorkspace();
  const router = useRouter();
  const tunnels = useList<Tunnel>("tunnels");
  const { busy, run } = useAction();
  const [path, setPath] = useState(r.path);
  const [headers, setHeaders] = useState(() => r.request.headers.filter(([k]) => !AUTOMATIC.test(k)));
  const [body, setBody] = useState(r.request.body?.text ?? "");
  const lost = r.request.body?.omitted;
  const writes = !HARMLESS.includes(r.method);
  const hidden = path.includes(HIDDEN) || body.includes(HIDDEN);
  const hosts = [...new Set([r.host, w.slug, ...(tunnels.data ?? []).map((t) => t.name)])];

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const made = await run(() =>
      call<ReplayDetail>("POST", "/replay", {
        request_id: r.id,
        host: form.get("host"),
        path,
        headers: headers.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]),
        body: body || (lost ? "" : null),
        may_change_data: form.get("sure") === "on",
      }),
    );
    if (made) router.push(`/w/${w.slug}/replays/${made.id}`);
  }

  const setHeader = (i: number, at: 0 | 1, v: string) =>
    setHeaders(headers.map((h, n): [string, string] => (n !== i ? h : at === 0 ? [v, h[1]] : [h[0], v])));

  return (
    <form className="grid max-w-3xl gap-6 *:min-w-0" onSubmit={submit}>
      <Field label="Send to" hint="Choose another tunnel to compare two versions of your application.">
        {(ids) => (
          <Select {...ids} name="host" className="sm:max-w-80">
            {hosts.map((h) => (
              <option key={h} value={h}>
                {h}
                {h === r.host ? " (as before)" : h === w.slug ? " (shared address)" : ""}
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
              placeholder={v.includes(HIDDEN) ? "Not kept. Left out unless you enter it" : undefined}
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
        <Field label="Body" hint={lost && `The original was not kept: ${lost}. Enter one, or send none.`}>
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
            Passwords and tokens were not kept. Replace every <code className="font-mono">{HIDDEN}</code> in the address and body with a test value.
          </p>
        )}
        {writes && (
          <label className="flex items-start gap-2.5">
            <input type="checkbox" name="sure" required className="mt-0.5 size-4 accent-primary" />
            <span>
              This may change data in the application behind the address
              <span className="block text-muted-foreground">A second {r.method} can place an order or delete something again. Use a test environment.</span>
            </span>
          </label>
        )}
        <Button type="submit" disabled={busy || hidden}>
          <Send /> Send
        </Button>
        <p className="text-muted-foreground">What you enter here is encrypted until it is sent, then deleted.</p>
      </div>
    </form>
  );
}
