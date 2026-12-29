"use client";

import { Activity, ArrowLeftRight, Cable, ChevronsUpDown, Clapperboard, FlaskConical, KeyRound, LogOut, Plus, RotateCw, ScrollText, Settings, Split, Unplug, Users } from "lucide-react";
import Link from "next/link";
import { useParams, usePathname } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import useSWR from "swr";
import { Logo } from "@/components/logo";
import { NewWorkspaceForm } from "@/components/new-workspace";
import { Empty, Loaded } from "@/components/page";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useList, useWorkspaces, WorkspaceContext } from "@/hooks/use-workspace";
import { atLeast, get, type Fault, type Role, type User, type Workspace } from "@/lib/api";
import { signOut } from "@/lib/sign-out";
import { cn } from "@/lib/utils";

const PAGES: { path: string; label: string; icon: typeof Activity; needs?: Role }[] = [
  { path: "", label: "Overview", icon: Activity },
  { path: "/tunnels", label: "Tunnels", icon: Cable },
  { path: "/routing", label: "Routing", icon: Split },
  { path: "/recordings", label: "Bug recordings", icon: Clapperboard },
  { path: "/tests", label: "Tests", icon: FlaskConical, needs: "developer" },
  { path: "/requests", label: "Requests", icon: ArrowLeftRight, needs: "developer" },
  { path: "/replays", label: "Replays", icon: RotateCw, needs: "developer" },
  { path: "/lab", label: "Network lab", icon: Unplug },
  { path: "/team", label: "Team", icon: Users },
  { path: "/keys", label: "API keys", icon: KeyRound, needs: "developer" },
  { path: "/audit", label: "Audit log", icon: ScrollText, needs: "admin" },
  { path: "/settings", label: "Settings", icon: Settings },
];

export default function Layout({ children }: { children: React.ReactNode }) {
  const { slug } = useParams<{ slug: string }>();
  const { data, error, mutate } = useWorkspaces();
  return (
    <Loaded data={data} error={error} retry={() => mutate()}>
      {(all) => {
        const current = all.find((w) => w.slug === slug);
        if (!current)
          return (
            <main className="mx-auto max-w-lg py-20">
              <Empty title="You are not in this workspace">
                <p className="text-muted-foreground">It may have been deleted, or you may have been removed from it.</p>
                <Button asChild>
                  <Link href="/">Go to your workspaces</Link>
                </Button>
              </Empty>
            </main>
          );
        return (
          // The key drops all state of the previous workspace on a switch.
          <WorkspaceContext key={current.id} value={current}>
            <div className="md:grid md:min-h-dvh md:grid-cols-[14rem_1fr]">
              <Sidebar all={all} current={current} />
              <main className="mx-auto w-full max-w-5xl min-w-0 px-4 py-6 md:px-8 md:py-10">{children}</main>
            </div>
          </WorkspaceContext>
        );
      }}
    </Loaded>
  );
}

function Sidebar({ all, current }: { all: Workspace[]; current: Workspace }) {
  const pathname = usePathname();
  const base = `/w/${current.slug}`;
  const { data: me } = useSWR<User>("/me", get);
  // Shown on every page: a forgotten fault looks like a real one.
  const faults = useList<Fault>("faults", 5000).data?.filter((f) => f.active).length ?? 0;
  const [creating, setCreating] = useState(false);
  const item = "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 outline-none data-[highlighted]:bg-muted [&_svg]:size-4";
  return (
    <div className="flex flex-col gap-4 border-b bg-card p-3 md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
      <div className="flex items-center justify-between gap-3 md:grid md:justify-stretch">
        <span className="px-2 md:py-2">
          <Logo />
        </span>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button variant="outline" className="min-w-0 justify-between px-3">
              <span className="truncate">{current.name}</span>
              <ChevronsUpDown className="text-muted-foreground" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="start" sideOffset={4} className="z-30 min-w-52 rounded-md border bg-card p-1 shadow-lg">
              {all.map((w) => (
                <DropdownMenu.Item key={w.id} asChild>
                  <Link href={`/w/${w.slug}`} className={cn(item, w.id === current.id && "font-medium")} aria-current={w.id === current.id || undefined}>
                    <span className="truncate">{w.name}</span>
                    <span className="ml-auto text-muted-foreground">{w.role}</span>
                  </Link>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator className="my-1 h-px bg-border" />
              <DropdownMenu.Item className={item} onSelect={() => setCreating(true)}>
                <Plus /> New workspace
              </DropdownMenu.Item>
              <DropdownMenu.Item className={item} onSelect={() => signOut()}>
                <LogOut /> Sign out
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
      <nav aria-label="Workspace" className="-mx-1 flex gap-1 overflow-x-auto px-1 md:mx-0 md:grid md:px-0">
        {PAGES.filter((p) => !p.needs || atLeast(current.role, p.needs)).map(({ path, label, icon: Icon }) => {
          const active = pathname === base + path || (path !== "" && pathname.startsWith(`${base + path}/`));
          return (
            <Link
              key={path}
              href={base + path}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-2.5 rounded-md px-2.5 py-2 whitespace-nowrap [&_svg]:size-4",
                active ? "bg-accent font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon aria-hidden /> {label}
              {path === "/lab" && faults > 0 && (
                <span className="ml-auto rounded-full bg-warning px-1.5 text-xs font-medium text-background tabular-nums">
                  {faults} <span className="sr-only">active</span>
                </span>
              )}
            </Link>
          );
        })}
      </nav>
      <p className="mt-auto hidden truncate px-2.5 text-muted-foreground md:block" title={me?.email}>
        {me?.email}
      </p>
      <Dialog open={creating} onOpenChange={setCreating} title="New workspace">
        <NewWorkspaceForm onDone={() => setCreating(false)} />
      </Dialog>
    </div>
  );
}
