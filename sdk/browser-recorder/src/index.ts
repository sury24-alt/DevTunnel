// The gateway adds this script to pages of a visitor who opened a recording
// link. Nothing is recorded until they press "Start recording".

import { record } from "@rrweb/record";
import { cleanURL, isSensitiveField } from "./redact";
import { locate } from "./locators";
import { watchSteps, type Step } from "./steps";
import { call, Refused, Uploader } from "./upload";
import { TAG, Widget } from "./widget";

type Session = { title: string; keep_inputs: boolean; status: string; now: string };
type Clock = { offset: number; trip: number };
type Active = { keepInputs: boolean; startedAt: number };

const ACTIVE = "devtunnel:active";
const MAX_MINUTES = 30;
// Tells the gateway to attach this browser's requests to the recording.
const flag = (on: boolean) =>
  (document.cookie = `devtunnel_recording=${on ? 1 : ""}; Path=/; SameSite=Lax; Max-Age=${on ? 3600 : 0}${location.protocol === "https:" ? "; Secure" : ""}`);

const clip = (s: unknown, max: number) => String(s).slice(0, max);

/** Assumes that the request and its answer took equally long, so the quickest one is the most exact. */
async function ask(): Promise<Session & { clock: Clock }> {
  const asked = Date.now();
  const session = await call<Session>("GET", "");
  const now = Date.now();
  return { ...session, clock: { offset: Math.round((asked + now) / 2 - Date.parse(session.now)), trip: now - asked } };
}

async function offer() {
  let session: Session;
  let clock: Clock;
  try {
    ({ clock, ...session } = await ask());
    if (session.status !== "waiting") return; // running in another tab, or finished
    for (let i = 0; i < 3; i++) {
      const again = (await ask()).clock;
      if (again.trip < clock.trip) clock = again;
    }
  } catch (e) {
    if (e instanceof Refused) return; // finished, deleted or expired
    throw e;
  }
  const widget = new Widget();
  widget.ready(session.title, session.keep_inputs, async () => {
    const body = {
      clock_offset_ms: clock.offset,
      url: cleanURL(location.href),
      user_agent: clip(navigator.userAgent, 400),
      width: Math.round(innerWidth),
      height: Math.round(innerHeight),
      app_version: document.querySelector<HTMLMetaElement>('meta[name="app-version" i]')?.content.slice(0, 80) || null,
    };
    try {
      await call("POST", "/start", JSON.stringify(body));
    } catch (e) {
      widget.message("Could not start", (e as Error).message);
      return;
    }
    Uploader.reset();
    const active: Active = { keepInputs: session.keep_inputs, startedAt: Date.now() };
    sessionStorage.setItem(ACTIVE, JSON.stringify(active));
    flag(true);
    // So that the recording includes how this page loads.
    location.reload();
  });
}

function run(active: Active) {
  const widget = new Widget();
  const stops: (() => void)[] = [];
  // Again on leaving, because some applications clear the storage on sign-out.
  const remember = () => sessionStorage.setItem(ACTIVE, JSON.stringify(active));
  addEventListener("pagehide", remember);
  const end = () => {
    removeEventListener("pagehide", remember);
    stops.forEach((s) => s());
    uploader.stop();
    Uploader.reset();
    sessionStorage.removeItem(ACTIVE);
    flag(false);
  };
  const uploader = new Uploader((reason) => {
    end();
    widget.message("Recording stopped", `${reason[0].toUpperCase()}${reason.slice(1)}. What was sent until now is saved.`);
  });

  const step = (s: Step) => uploader.add("steps", s);
  const flushTyping = watchSteps(step, active.keepInputs, widget.owns);
  addEventListener("pagehide", flushTyping, { capture: true });

  let errors = 0;
  const error = (kind: "error" | "rejection" | "console", message: string, stack = "") => {
    if (errors++ < 200) uploader.add("errors", { t: Date.now(), kind, message: clip(message, 1000), stack: clip(stack, 4000) });
  };
  addEventListener("error", (e) => {
    if (e.message) error("error", e.message, e.error?.stack ?? `${e.filename}:${e.lineno}:${e.colno}`);
  });
  addEventListener("unhandledrejection", (e) => error("rejection", String(e.reason?.message ?? e.reason), e.reason?.stack));
  const original = console.error;
  console.error = (...args: unknown[]) => {
    original.apply(console, args);
    error("console", args.map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === "object" ? safeJSON(a) : String(a))).join(" "));
  };
  stops.push(() => (console.error = original));

  const stopDOM = record({
    emit: (e) => uploader.add("events", e),
    blockSelector: `${TAG},[data-devtunnel-block]`,
    maskTextSelector: "[data-devtunnel-mask]",
    maskInputOptions: { input: true, select: true, textarea: true } as object,
    maskInputFn: (text, el) => (active.keepInputs && !isSensitiveField(el) ? text : "*".repeat(Math.min(text.length, 12))),
    sampling: { mousemove: 50, scroll: 150, media: 800, input: "last" },
    slimDOMOptions: "all",
    recordAfter: "DOMContentLoaded",
  });
  if (stopDOM) stops.push(stopDOM);
  addEventListener("pageshow", (e) => e.persisted && record.takeFullSnapshot(true));

  const showBar = () => widget.recording(active.startedAt, addCheck, finish);
  const addCheck = () => {
    flushTyping();
    widget.pick((c) => {
      if (c) step({ t: Date.now(), action: c.gone ? "expect_gone" : "expect_text", targets: locate(c.el, true), value: c.gone ? null : c.text });
      showBar();
    });
  };
  const save = async (note: string) => {
    flushTyping();
    stops.forEach((s) => s());
    stops.length = 0;
    widget.message("Saving…", "Keep this tab open for a moment.");
    try {
      await uploader.flush();
      await call("POST", "/stop", JSON.stringify({ note }));
      end();
      widget.message("Recording saved", "Your team can play it back now. You can close this tab.");
    } catch (e) {
      end();
      widget.message("Could not finish", (e as Error).message);
    }
  };
  const finish = () => widget.finish(save, showBar);
  showBar();
  setTimeout(() => void save(""), Math.max(0, active.startedAt + MAX_MINUTES * 60_000 - Date.now()));
}

function safeJSON(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

// Frames are part of the page around them.
if (window === window.top && !(window as { __devtunnelRecorder?: boolean }).__devtunnelRecorder) {
  (window as { __devtunnelRecorder?: boolean }).__devtunnelRecorder = true;
  const saved = sessionStorage.getItem(ACTIVE);
  if (saved) run(JSON.parse(saved));
  else if (document.readyState === "loading") addEventListener("DOMContentLoaded", () => void offer());
  else void offer();
}

