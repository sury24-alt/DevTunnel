import { CircleAlert, CircleCheck, CircleX, Clock, LoaderCircle } from "lucide-react";
import type { Run } from "@/lib/api";
import { cn } from "@/lib/utils";

const LOOK = {
  queued: { label: "Waiting for a worker", icon: Clock, color: "text-muted-foreground" },
  running: { label: "Running", icon: LoaderCircle, color: "text-muted-foreground [&_svg]:animate-spin" },
  passed: { label: "Passed", icon: CircleCheck, color: "text-live" },
  failed: { label: "Failed", icon: CircleX, color: "text-destructive" },
  error: { label: "Could not run", icon: CircleAlert, color: "text-warning" },
};

export function RunStatus({ status }: { status: Run["status"] }) {
  const { label, icon: Icon, color } = LOOK[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap [&_svg]:size-4", color)}>
      <Icon aria-hidden /> {label}
    </span>
  );
}
