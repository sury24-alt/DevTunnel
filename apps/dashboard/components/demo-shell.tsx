"use client";

import {
  Activity,
  ArrowLeftRight,
  Cable,
  ChevronsUpDown,
  Clapperboard,
  FlaskConical,
  KeyRound,
  LogIn,
  Plus,
  RotateCcw,
  RotateCw,
  ScrollText,
  Settings,
  Split,
  Unplug,
  Users,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { DemoNewWorkspaceForm } from "@/components/demo-ui";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Select } from "@/components/ui/form";
import { useDemo } from "@/hooks/use-demo";
import { atLeast, ROLES, type Role } from "@/lib/api";
import { DEMO_USER } from "@/lib/demo-data";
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

export function DemoShell({ children }: { children: React.ReactNode }) {
  const { state, workspace, workspaceData, selectWorkspace, previewRole, setPreviewRole, resetDemo } = useDemo();
  const pathname = usePathname();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const activeFaults = workspaceData.faults.filter((f) => f.active).length;
  const item = "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 outline-none data-[highlighted]:bg-muted [&_svg]:size-4";

  function switchWorkspace(id: string) {
    selectWorkspace(id);
    if (pathname.startsWith("/demo/recordings/") || pathname.startsWith("/demo/tests/") || pathname.startsWith("/demo/replays/")) {
      router.push("/demo");
    }
  }

  return (
    <div className="md:grid md:min-h-dvh md:grid-cols-[14rem_1fr]">
      <div className="flex flex-col gap-4 border-b bg-card p-3 md:sticky md:top-0 md:h-dvh md:border-r md:border-b-0">
        <div className="flex items-center justify-between gap-3 md:grid md:justify-stretch">
          <Link href="/demo" className="flex items-center gap-2 px-2 md:py-2">
            <Logo />
            <span className="rounded bg-accent px-1.5 py-0.5 text-[11px] font-medium text-primary">Demo</span>
          </Link>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button variant="outline" className="min-w-0 justify-between px-3">
                <span className="truncate">{workspace.name}</span>
                <ChevronsUpDown className="text-muted-foreground" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="start" sideOffset={4} className="z-30 min-w-52 rounded-md border bg-card p-1 shadow-lg">
                {state.workspaces.map((w) => (
                  <DropdownMenu.Item
                    key={w.id}
                    className={cn(item, w.id === workspace.id && "font-medium")}
                    onSelect={() => switchWorkspace(w.id)}
                  >
                    <span className="truncate">{w.name}</span>
                    <span className="ml-auto text-muted-foreground">{w.role}</span>
                  </DropdownMenu.Item>
                ))}
                <DropdownMenu.Separator className="my-1 h-px bg-border" />
                <DropdownMenu.Item className={item} onSelect={() => setCreating(true)}>
                  <Plus /> New workspace (sim)
                </DropdownMenu.Item>
                <DropdownMenu.Item className={item} onSelect={resetDemo}>
                  <RotateCcw /> Reset sample data
                </DropdownMenu.Item>
                <DropdownMenu.Item className={item} asChild>
                  <Link href="/login">
                    <LogIn /> Back to real sign in
                  </Link>
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        </div>
        <nav aria-label="Demo workspace" className="-mx-1 flex gap-1 overflow-x-auto px-1 md:mx-0 md:grid md:px-0">
          {PAGES.filter((p) => !p.needs || atLeast(workspace.role, p.needs)).map(({ path, label, icon: Icon }) => {
            const href = `/demo${path}`;
            const active = pathname === href || (path !== "" && pathname.startsWith(`${href}/`));
            return (
              <Link
                key={path}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex items-center gap-2.5 rounded-md px-2.5 py-2 whitespace-nowrap [&_svg]:size-4",
                  active ? "bg-accent font-medium" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Icon aria-hidden /> {label}
                {path === "/lab" && activeFaults > 0 && (
                  <span className="ml-auto rounded-full bg-warning px-1.5 text-xs font-medium text-background tabular-nums">
                    {activeFaults} <span className="sr-only">active</span>
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        <p className="mt-auto hidden truncate px-2.5 text-muted-foreground md:block" title={`${DEMO_USER.email} (fictional demo account)`}>
          {DEMO_USER.email}
        </p>
        <Dialog open={creating} onOpenChange={setCreating} title="New workspace (simulated)">
          <DemoNewWorkspaceForm
            onDone={() => {
              setCreating(false);
              router.push("/demo");
            }}
          />
        </Dialog>
      </div>
      <div className="flex min-w-0 flex-col">
        <div
          role="region"
          aria-label="Sample-data demo notice"
          className="flex flex-wrap items-center justify-between gap-3 border-b bg-accent/60 px-4 py-2.5 text-[13px] md:px-8"
        >
          <p className="min-w-0">
            <strong className="font-semibold text-primary">Sample-data demo</strong>
            <span className="mx-1.5 text-muted-foreground">·</span>
            Fictional data only. No real API calls, credentials, tunnels, or side effects. Actions are simulated in this tab.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-muted-foreground">
              <span>Role</span>
              <Select
                aria-label="Preview role in sample-data demo"
                className="h-8 w-28 text-[13px]"
                value={previewRole}
                onChange={(e) => setPreviewRole(e.target.value as Role)}
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            </label>
            <Button variant="outline" size="sm" onClick={resetDemo}>
              <RotateCcw /> Reset demo
            </Button>
            <Button variant="ghost" size="sm" asChild>
              <Link href="/login">Real sign in</Link>
            </Button>
          </div>
        </div>
        <main className="mx-auto w-full max-w-5xl min-w-0 px-4 py-6 md:px-8 md:py-10">{children}</main>
      </div>
    </div>
  );
}
