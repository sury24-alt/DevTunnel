import type { Fault, FaultKind } from "@/lib/api";

type Setting = { name: string; label: string; unit?: string; min: number; max: number; initial: number; scale?: number };

/** Settings are entered in the unit shown, and sent multiplied by scale. */
export const FAULTS: Record<FaultKind, { label: string; help: string; settings: Setting[] }> = {
  latency: {
    label: "Slow answers",
    help: "Every answer arrives late.",
    settings: [
      { name: "delay_ms", label: "Delay", unit: "seconds", min: 0.1, max: 30, initial: 3, scale: 1000 },
      { name: "jitter_ms", label: "Varies by up to", unit: "seconds", min: 0, max: 10, initial: 0, scale: 1000 },
    ],
  },
  bandwidth: {
    label: "Slow connection",
    help: "Answers trickle in, as on a bad mobile network.",
    settings: [{ name: "kb_per_second", label: "Speed", unit: "KB per second", min: 1, max: 100000, initial: 20 }],
  },
  timeout: {
    label: "Timeout",
    help: "Your application gets the request and may act on it, but the answer never arrives.",
    settings: [{ name: "after_ms", label: "Connection closes after", unit: "seconds", min: 0.1, max: 60, initial: 10, scale: 1000 }],
  },
  reset: {
    label: "Connection lost",
    help: "The connection breaks before your application gets the request.",
    settings: [{ name: "after_ms", label: "Breaks after", unit: "seconds", min: 0, max: 30, initial: 0, scale: 1000 }],
  },
  cut: {
    label: "Interrupted answer",
    help: "The answer starts, then the connection breaks. Headers count towards the size.",
    settings: [{ name: "after_bytes", label: "Breaks after", unit: "bytes", min: 0, max: 100000000, initial: 1000 }],
  },
  http_error: {
    label: "HTTP error",
    help: "Visitors get an error instead of your application's answer. Your application is not asked.",
    settings: [{ name: "retry_after", label: "Retry-After header", unit: "seconds, 0 for none", min: 0, max: 3600, initial: 0 }],
  },
};

export const STATUSES: Record<number, string> = {
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

const seconds = (ms: number) => `${(ms / 1000).toLocaleString("en")} s`;

export function describeFault({ kind, settings: s }: Pick<Fault, "kind" | "settings">): string {
  switch (kind) {
    case "latency":
      return `Answers ${seconds(s.delay_ms)} late${s.jitter_ms ? `, give or take ${seconds(s.jitter_ms)}` : ""}`;
    case "bandwidth":
      return `${s.kb_per_second.toLocaleString("en")} KB per second`;
    case "timeout":
      return `No answer, closed after ${seconds(s.after_ms)}`;
    case "reset":
      return s.after_ms ? `Connection lost after ${seconds(s.after_ms)}` : "Connection lost at once";
    case "cut":
      return `Answer breaks off after ${s.after_bytes.toLocaleString("en")} bytes`;
    case "http_error":
      return `${s.status} ${STATUSES[s.status] ?? ""}${s.retry_after ? `, retry after ${s.retry_after} s` : ""}`;
  }
}
