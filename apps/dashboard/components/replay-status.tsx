import { CircleAlert, CircleCheck, CircleHelp, Clock, GitCompare, LoaderCircle } from "lucide-react";
import type { Replay } from "@/lib/api";
import { cn } from "@/lib/utils";

const LOOK = {
  queued: { label: "Waiting for a worker", icon: Clock, color: "text-muted-foreground" },
  running: { label: "Waiting for the answer", icon: LoaderCircle, color: "text-muted-foreground [&_svg]:animate-spin" },
  error: { label: "Could not send", icon: CircleAlert, color: "text-warning" },
  same: { label: "Same answer", icon: CircleCheck, color: "text-live" },
  different: { label: "Different answer", icon: GitCompare, color: "text-destructive" },
  unknown: { label: "Not fully comparable", icon: CircleHelp, color: "text-warning" },
};

export function ReplayStatus({ replay: r }: { replay: Replay }) {
  const { label, icon: Icon, color } = LOOK[r.status === "done" ? (r.verdict ?? "unknown") : r.status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap [&_svg]:size-4", color)}>
      <Icon aria-hidden /> {label}
    </span>
  );
}
