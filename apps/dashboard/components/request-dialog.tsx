"use client";

import { RotateCw } from "lucide-react";
import Link from "next/link";
import useSWR from "swr";
import { Loaded } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useWorkspace } from "@/hooks/use-workspace";
import { get, type HttpMessage, type RequestDetail, type RequestSummary } from "@/lib/api";
import { FAULTS } from "@/lib/faults";
import { cn, dateTime } from "@/lib/utils";

export function HttpStatus({ status }: { status: number }) {
  return (
    <span className={cn("tabular-nums", (status >= 500 || status === 0) && "font-medium text-destructive", status >= 400 && status < 500 && "text-warning")}>
      {status || "No answer"}
    </span>
  );
}

/** One captured request, with what the gateway kept of it. */
export function RequestDialog({ request, onClose }: { request: RequestSummary; onClose: () => void }) {
  const w = useWorkspace();
  const { data, error, mutate } = useSWR<RequestDetail>(`/requests/${request.id}`, get, { revalidateOnFocus: false });
  return (
    <Dialog
      open
      wide
      onOpenChange={onClose}
      title={`${request.method} ${request.path.split("?")[0]}`}
      description={
        <>
          <HttpStatus status={request.status} /> in {Math.round(request.duration_ms).toLocaleString("en")} ms, {dateTime(request.at)}, at {request.host}
        </>
      }
    >
      <Loaded data={data} error={error} retry={() => mutate()}>
        {(r) => (
          <div className="grid min-w-0 gap-6">
            {r.fault && <p className="text-warning">The network lab disturbed this request: {FAULTS[r.fault].label.toLowerCase()}.</p>}
            {r.status !== 101 && (
              <Button asChild variant="outline" className="justify-self-start">
                <Link href={`/w/${w.slug}/replays/new?request=${r.id}`}>
                  <RotateCw /> Send again
                </Link>
              </Button>
            )}
            {r.path.includes("?") && (
              <Section title="Query">
                <Code text={r.path.slice(r.path.indexOf("?") + 1).replaceAll("&", "\n")} />
              </Section>
            )}
            <Message title="Request" message={r.request} />
            <Message title="Response" message={r.response} />
          </div>
        )}
      </Loaded>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid min-w-0 gap-2">
      <h3 className="font-medium">{title}</h3>
      {children}
    </section>
  );
}

const Code = ({ text }: { text: string }) => (
  <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-[13px] break-words whitespace-pre-wrap">{text}</pre>
);

export function Message({ title, message: { headers, body } }: { title: string; message: HttpMessage }) {
  return (
    <Section title={title}>
      {body?.text && <Code text={body.text} />}
      {body && !body.text && (
        <p className="text-muted-foreground">
          {body.type || "Unknown type"}, {body.size.toLocaleString("en")} bytes. Not kept: {body.omitted || "empty"}.
        </p>
      )}
      {!body && <p className="text-muted-foreground">No body.</p>}
      <details>
        <summary className="cursor-pointer text-muted-foreground">{headers.length} headers</summary>
        <dl className="mt-2 grid grid-cols-[minmax(8rem,auto)_1fr] gap-x-4 gap-y-1 font-mono text-[13px]">
          {headers.map(([k, v], i) => (
            <div key={i} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="min-w-0 break-all">{v}</dd>
            </div>
          ))}
        </dl>
      </details>
    </Section>
  );
}
