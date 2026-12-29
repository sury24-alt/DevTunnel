import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

export function ago(iso: string): string {
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  if (Math.abs(s) < 60) return "just now";
  if (Math.abs(s) < 3600) return relative.format(Math.round(s / 60), "minute");
  if (Math.abs(s) < 86400) return relative.format(Math.round(s / 3600), "hour");
  return relative.format(Math.round(s / 86400), "day");
}

export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** Accepts only paths on this site, so a link cannot send people elsewhere after sign-in. */
export function safePath(next: string | null): string {
  try {
    const u = new URL(next ?? "/", "http://site.invalid");
    return u.origin === "http://site.invalid" ? u.pathname + u.search + u.hash : "/";
  } catch {
    return "/";
  }
}
