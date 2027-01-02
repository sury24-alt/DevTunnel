"use client";

import { RotateCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Empty, Snippet } from "@/components/page";
import { HttpStatus, Message } from "@/components/request-dialog";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, type AccessLink, type RequestDetail, type Role } from "@/lib/api";
import { DEMO_GATEWAY_URL } from "@/lib/demo-data";
import { FAULTS } from "@/lib/faults";
import { dateTime } from "@/lib/utils";

const HOUR = 3600;

export function DemoConnectHelp({ name = "web" }: { name?: string }) {
  return (
    <ol className="grid w-full list-decimal grid-cols-1 gap-4 pl-5 marker:text-muted-foreground">
      <li>
        <p className="mb-1.5">
          Sign the CLI in with a key from{" "}
          <Link href="/demo/keys" className="font-medium text-primary underline underline-offset-4">
            API keys
          </Link>{" "}
          <span className="text-muted-foreground">(fictional example command only)</span>.
        </p>
        <Snippet text={`devtunnel login --server ${DEMO_GATEWAY_URL}`} label="Copy the fictional login command" />
      </li>
      <li>
        <p className="mb-1.5">With your application running, for example on port 3000:</p>
        <Snippet text={`devtunnel expose --port 3000 --name ${name}`} label="Copy the fictional expose command" />
      </li>
    </ol>
  );
}

export function DemoShareDialog({ address, onClose }: { address: string; onClose: () => void }) {
  const { workspace, createDemoAccessLink } = useDemo();
  const developer = atLeast(workspace.role, "developer");
  const [ttl, setTtl] = useState(developer ? 8 * HOUR : HOUR);
  const [link, setLink] = useState<AccessLink | null>(null);

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title="Share access (simulated)"
      description={`Sample-data demo only. No real access link is issued for ${address}.`}
    >
      {link ? (
        <div className="grid gap-3">
          <Snippet text={link.url} label="Copy the fictional link" />
          <p className="text-muted-foreground">
            Placeholder only — not valid on any real tunnel. Simulated expiry: {dateTime(link.expires_at)}.
          </p>
        </div>
      ) : (
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setLink(createDemoAccessLink(address, ttl));
          }}
        >
          <Field label="Valid for">
            {(ids) => (
              <Select {...ids} value={ttl} onChange={(e) => setTtl(Number(e.target.value))}>
                <option value={HOUR}>1 hour</option>
                {developer && (
                  <>
                    <option value={8 * HOUR}>8 hours</option>
                    <option value={24 * HOUR}>1 day</option>
                    <option value={168 * HOUR}>7 days</option>
                  </>
                )}
              </Select>
            )}
          </Field>
          <Button type="submit">Create simulated link</Button>
        </form>
      )}
    </Dialog>
  );
}

export function DemoRequestDialog({ request, onClose }: { request: RequestDetail; onClose: () => void }) {
  const { workspace } = useDemo();
  return (
    <Dialog
      open
      wide
      onOpenChange={onClose}
      title={`${request.method} ${request.path.split("?")[0]}`}
      description={
        <>
          <HttpStatus status={request.status} /> in {Math.round(request.duration_ms).toLocaleString("en")} ms, {dateTime(request.at)}, at {request.host} (sample data)
        </>
      }
    >
      <div className="grid min-w-0 gap-6">
        {request.fault && <p className="text-warning">Sample fault tag: {FAULTS[request.fault].label.toLowerCase()}.</p>}
        {request.status !== 101 && atLeast(workspace.role, "developer") && (
          <Button asChild variant="outline" className="justify-self-start">
            <Link href={`/demo/replays/new?request=${request.id}`}>
              <RotateCw /> Send again (simulated)
            </Link>
          </Button>
        )}
        {request.path.includes("?") && (
          <section className="grid min-w-0 gap-2">
            <h3 className="font-medium">Query</h3>
            <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-mono text-[13px] break-words whitespace-pre-wrap">
              {request.path.slice(request.path.indexOf("?") + 1).replaceAll("&", "\n")}
            </pre>
          </section>
        )}
        <Message title="Request (fictional)" message={request.request} />
        <Message title="Response (fictional)" message={request.response} />
      </div>
    </Dialog>
  );
}

const toSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

export function DemoNewWorkspaceForm({ onDone }: { onDone?: () => void }) {
  const { createWorkspace } = useDemo();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        createWorkspace(name, slug ?? toSlug(name));
        onDone?.();
      }}
    >
      <Field label="Name">
        {(ids) => <Input {...ids} value={name} onChange={(e) => setName(e.target.value)} placeholder="Harbor Labs" maxLength={80} required autoFocus />}
      </Field>
      <Field label="Address (fictional)" hint="Creates a temporary demo workspace in memory only.">
        {(ids) => (
          <Input {...ids} className="font-mono" value={slug ?? toSlug(name)} onChange={(e) => setSlug(e.target.value)} maxLength={50} required />
        )}
      </Field>
      <Button type="submit">Create simulated workspace</Button>
    </form>
  );
}

export function DemoRoleGate({ needs, label, children }: { needs: Role; label: string; children: React.ReactNode }) {
  const { workspace, setPreviewRole } = useDemo();
  if (atLeast(workspace.role, needs)) return children;
  return (
    <div className="rounded-lg border bg-card">
      <Empty title={`${label} requires ${needs} access`}>
        <p className="max-w-prose text-muted-foreground">
          You are previewing this sample workspace as <strong className="font-medium">{workspace.role}</strong>. Real authorization rules hide this page for lower roles.
        </p>
        <Button variant="outline" onClick={() => setPreviewRole(needs)}>
          Preview as {needs}
        </Button>
      </Empty>
    </div>
  );
}

export function DemoNotFound({ title, backHref, backLabel }: { title: string; backHref: string; backLabel: string }) {
  return (
    <div className="rounded-lg border bg-card">
      <Empty title={title}>
        <p className="text-muted-foreground">This item is not present in the current sample-data workspace.</p>
        <Button variant="outline" asChild>
          <Link href={backHref}>{backLabel}</Link>
        </Button>
      </Empty>
    </div>
  );
}
