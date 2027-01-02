"use client";

import Link from "next/link";
import { Snippet } from "@/components/page";
import { useWorkspace } from "@/hooks/use-workspace";

/** The gateway's address is the workspace's address without its own name. */
export function useGatewayUrl(): string {
  const w = useWorkspace();
  return w.url.replace(`://${w.slug}.`, "://");
}

export function ConnectHelp({ name = "web" }: { name?: string }) {
  const w = useWorkspace();
  return (
    <ol className="grid w-full list-decimal gap-4 pl-5 marker:text-muted-foreground grid-cols-1">
      <li>
        <p className="mb-1.5">
          Sign the CLI in with a key from{" "}
          <Link href={`/w/${w.slug}/keys`} className="font-medium text-primary underline underline-offset-4">
            API keys
          </Link>
          .
        </p>
        <Snippet text={`devtunnel login --server ${useGatewayUrl()}`} label="Copy the login command" />
      </li>
      <li>
        <p className="mb-1.5">With your application running, for example on port 3000:</p>
        <Snippet text={`devtunnel expose --port 3000 --name ${name}`} label="Copy the expose command" />
      </li>
    </ol>
  );
}
