import { Check, Copy, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: React.ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-1 max-w-prose text-muted-foreground">{description}</p>}
      </div>
      {children}
    </header>
  );
}

export function Card({ className, ...props }: React.ComponentProps<"section">) {
  return <section className={cn("min-w-0 rounded-lg border bg-card", className)} {...props} />;
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="grid justify-items-start gap-3 p-6">
      <h2 className="font-medium">{title}</h2>
      {children}
    </div>
  );
}

/** Shows loading and failure the same way everywhere. Data already shown stays when a refresh fails. */
export function Loaded<T>({
  data,
  error,
  retry,
  children,
}: {
  data: T | undefined;
  error: Error | undefined;
  retry: () => void;
  children: (data: T) => React.ReactNode;
}) {
  if (data !== undefined) return children(data);
  if (error)
    return (
      <div role="alert" className="grid justify-items-start gap-3 p-6">
        <p>{error.message}</p>
        <Button variant="outline" size="sm" onClick={retry}>
          <RefreshCw /> Try again
        </Button>
      </div>
    );
  return (
    <p role="status" className="p-6 text-muted-foreground">
      Loading…
    </p>
  );
}

export function Status({ connected }: { connected: boolean }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span aria-hidden className={cn("size-2 rounded-full", connected ? "bg-live" : "border border-input")} />
      {connected ? "Connected" : "Offline"}
    </span>
  );
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error("The browser did not allow copying. Select the text instead.");
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}

/** Text to copy: a command, a link or a key. */
export function Snippet({ text, label }: { text: string; label: string }) {
  return (
    <div className="flex w-full min-w-0 items-center gap-2 rounded-md bg-muted py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 overflow-x-auto py-1 font-mono text-[13px] whitespace-nowrap">{text}</code>
      <CopyButton text={text} label={label} />
    </div>
  );
}

export function Table({ headers, children }: { headers: string[]; children: React.ReactNode }) {
  return (
    // relative, or the hidden labels inside would widen the page
    <div className="relative overflow-x-auto">
      <table className="w-full text-left [&_td]:px-4 [&_td]:py-3 [&_th]:px-4 [&_th]:py-2.5 [&_tr]:border-b [&_tbody_tr:last-child]:border-0">
        <thead>
          <tr className="text-muted-foreground">
            {headers.map((h, i) => (
              <th key={h || i} scope="col" className="font-medium">
                {h || <span className="sr-only">Actions</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
