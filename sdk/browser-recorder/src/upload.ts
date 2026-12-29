import { serialize } from "./redact";

const MAX_CHUNK = 4_000_000; // the gateway refuses more
const FLUSH_AT = 500_000;
const KEEPALIVE = 60_000; // browsers allow 64 KiB for requests that outlive the page
const SAVED = "devtunnel:unsent";
const SEQ = "devtunnel:seq";

export const API = "/__devtunnel/recording";

export class Refused extends Error {}

export async function call<T>(method: string, path: string, body?: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(API + path, { method, body, headers: { "Content-Type": "application/json" }, ...init });
  const data = await r.json().catch(() => ({}));
  if (r.ok) return data as T;
  const message = String(data.error ?? `HTTP ${r.status}`);
  throw r.status < 500 && r.status !== 429 ? new Refused(message) : new Error(message);
}

type Chunk = { seq: number; body: string };
type Kind = "events" | "steps" | "errors";

/** Sends the recording in numbered chunks, in order. The server ignores a chunk it already has. */
export class Uploader {
  private pending = { events: [] as string[], steps: [] as string[], errors: [] as string[] };
  private size = 0;
  private unsent: Chunk[] = [];
  private sending: Promise<void> | null = null;
  private stopped = false;

  constructor(private onRefused: (reason: string) => void) {
    // Left by the previous page, which was closed before it could send them.
    this.unsent = JSON.parse(sessionStorage.getItem(SAVED) ?? "[]");
    sessionStorage.removeItem(SAVED);
    setInterval(() => void this.flush(), 2000);
    addEventListener("pagehide", () => this.leave());
    if (this.unsent.length) void this.flush();
  }

  add(kind: Kind, item: unknown) {
    if (this.stopped) return;
    const text = serialize(item);
    this.pending[kind].push(text);
    this.size += text.length;
    if (this.size > FLUSH_AT) void this.flush();
  }

  private cut() {
    const { events, steps, errors } = this.pending;
    if (!events.length && !steps.length && !errors.length) return;
    const seq = Number(sessionStorage.getItem(SEQ) ?? 0) + 1;
    sessionStorage.setItem(SEQ, String(seq));
    this.unsent.push({ seq, body: `{"seq":${seq},"events":[${events}],"steps":[${steps}],"errors":[${errors}]}` });
    this.pending = { events: [], steps: [], errors: [] };
    this.size = 0;
  }

  /** Resolves when everything so far has arrived. Only a refusal makes it stop trying. */
  flush(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.cut();
    this.sending ??= this.drain().finally(() => (this.sending = null));
    return this.sending;
  }

  private async drain() {
    for (let failures = 0; this.unsent.length && !this.stopped; ) {
      const { body } = this.unsent[0];
      try {
        if (body.length > MAX_CHUNK) throw new Refused("this page is too large to record");
        await call("POST", "/chunks", body);
        this.unsent.shift();
        failures = 0;
      } catch (e) {
        if (e instanceof Refused) {
          this.stopped = true;
          this.onRefused(e.message);
          return;
        }
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** failures++, 15_000)));
      }
    }
  }

  private leave() {
    if (this.stopped) return;
    this.cut();
    const total = this.unsent.reduce((n, c) => n + c.body.length, 0);
    if (total < KEEPALIVE) {
      for (const c of this.unsent) void call("POST", "/chunks", c.body, { keepalive: true }).catch(() => {});
    }
    // Also kept for the next page in this tab, in case a request was lost.
    try {
      sessionStorage.setItem(SAVED, JSON.stringify(this.unsent));
    } catch {
      // Storage is full: the end of this page is missing from the recording.
    }
  }

  stop() {
    this.stopped = true;
  }
  static reset() {
    sessionStorage.removeItem(SAVED);
    sessionStorage.removeItem(SEQ);
  }
}
