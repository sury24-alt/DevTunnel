"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Standalone } from "@/components/logo";
import { NewWorkspaceForm } from "@/components/new-workspace";
import { Loaded } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useWorkspaces } from "@/hooks/use-workspace";
import { signOut } from "@/lib/sign-out";

export default function Page() {
  const { data, error, mutate } = useWorkspaces();
  const router = useRouter();
  const first = data?.[0]?.slug;
  useEffect(() => {
    if (first) router.replace(`/w/${first}`);
  }, [first, router]);

  return (
    <Standalone>
      <Loaded data={first ? undefined : data} error={error} retry={() => mutate()}>
        {() => (
          <>
            <div>
              <h1 className="text-2xl font-semibold tracking-tight">Create a workspace</h1>
              <p className="mt-1 text-muted-foreground">
                One address for your whole team. To join an existing workspace, ask an admin for an invitation link.
              </p>
            </div>
            <NewWorkspaceForm />
            <Button variant="ghost" onClick={() => signOut()}>
              Sign out
            </Button>
          </>
        )}
      </Loaded>
    </Standalone>
  );
}
