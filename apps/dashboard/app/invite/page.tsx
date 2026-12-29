"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSyncExternalStore } from "react";
import useSWR, { mutate } from "swr";
import { Standalone } from "@/components/logo";
import { Loaded } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useAction } from "@/hooks/use-action";
import { call, type InvitePreview } from "@/lib/api";
import { signOut } from "@/lib/sign-out";

const noChange = () => () => {};

export default function Page() {
  // The token is in the fragment, which only the browser knows.
  const token = useSyncExternalStore(noChange, () => location.hash.slice(1), () => "");
  const router = useRouter();
  const { busy, run } = useAction();
  const invite = useSWR(token && ["invite", token], () => call<InvitePreview>("POST", "/invites/preview", { token }), {
    shouldRetryOnError: false,
    revalidateOnFocus: false,
  });

  async function accept() {
    const joined = await run(() => call<InvitePreview>("POST", "/invites/accept", { token }));
    if (!joined) return;
    await mutate("/workspaces");
    router.push(`/w/${joined.workspace_slug}`);
  }

  return (
    <Standalone>
      <Loaded data={invite.data} error={invite.error} retry={() => invite.mutate()}>
        {(i) => (
          <div className="grid gap-4">
            <h1 className="text-2xl font-semibold tracking-tight">Join {i.workspace_name}</h1>
            <p>
              You were invited as <strong className="font-medium">{i.role}</strong>, using {i.email}.
            </p>
            <Button disabled={busy} onClick={accept}>
              Join workspace
            </Button>
          </div>
        )}
      </Loaded>
      {invite.error && (
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => signOut(location.pathname + location.hash)}>
            Use another account
          </Button>
          <Button variant="ghost" asChild>
            <Link href="/">Go to your workspaces</Link>
          </Button>
        </div>
      )}
    </Standalone>
  );
}
