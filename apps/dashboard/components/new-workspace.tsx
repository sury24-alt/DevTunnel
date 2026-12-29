"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { mutate } from "swr";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { useAction } from "@/hooks/use-action";
import { call, type Workspace } from "@/lib/api";

const toSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

export function NewWorkspaceForm({ onDone }: { onDone?: () => void }) {
  const router = useRouter();
  const { busy, run } = useAction();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const w = await run(() => call<Workspace>("POST", "/workspaces", { name, slug: slug ?? toSlug(name) }));
    if (!w) return;
    await mutate("/workspaces");
    onDone?.();
    router.push(`/w/${w.slug}`);
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <Field label="Name">
        {(ids) => <Input {...ids} value={name} onChange={(e) => setName(e.target.value)} placeholder="TechResolve" maxLength={80} required autoFocus />}
      </Field>
      <Field label="Address" hint="The subdomain your team shares. It cannot be changed later.">
        {(ids) => (
          <Input {...ids} className="font-mono" value={slug ?? toSlug(name)} onChange={(e) => setSlug(e.target.value)} maxLength={50} required />
        )}
      </Field>
      <Button type="submit" disabled={busy}>
        Create workspace
      </Button>
    </form>
  );
}
