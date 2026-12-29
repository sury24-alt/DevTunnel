// The recorder's own controls. They live in a shadow root, so the page's
// styles do not reach them, and are left out of the recording.

export const TAG = "devtunnel-recorder";

const CSS = `
:host { all: initial; position: fixed; inset: auto 16px 16px auto; z-index: 2147483647; color-scheme: light dark;
  --bg: light-dark(#fff, #171b19); --fg: light-dark(#161a18, #e9edeb); --soft: light-dark(#5b6561, #98a39e);
  --line: light-dark(#c9cfcc, #3a423e); --accent: light-dark(#0b6b57, #4cc9a7); --on: light-dark(#fff, #06201a); }
* { box-sizing: border-box; font: 14px/1.45 system-ui, sans-serif; }
.panel { width: min(320px, calc(100vw - 32px)); display: grid; gap: 10px; padding: 14px; border-radius: 10px;
  color: var(--fg); background: var(--bg); border: 1px solid var(--line); box-shadow: 0 8px 28px rgb(0 0 0 / .22); }
.panel.bar { width: auto; display: flex; align-items: center; padding: 8px 8px 8px 14px; }
h2, p { margin: 0; } h2 { font-weight: 600; font-size: 15px; } p { color: var(--soft); }
.row { display: flex; gap: 8px; justify-content: flex-end; }
button { cursor: pointer; padding: 6px 12px; border-radius: 6px; border: 1px solid var(--line); color: var(--fg); background: transparent; white-space: nowrap; }
button.main { background: var(--accent); border-color: var(--accent); color: var(--on); font-weight: 500; }
button:focus-visible, textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
label { display: grid; gap: 4px; }
label.choice { display: flex; gap: 8px; align-items: center; }
textarea { width: 100%; min-height: 60px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--line); color: var(--fg); background: var(--bg); resize: vertical; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: #d3342c; }
.time { font-variant-numeric: tabular-nums; margin-right: 4px; }
.frame { position: fixed; pointer-events: none; border: 2px solid #257de0; background: rgb(37 125 224 / .15); border-radius: 3px; }
`;

type Child = Node | string;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: className, ...rest } = props;
  if (className) el.className = className;
  Object.assign(el, rest);
  el.append(...children);
  return el;
}

export type Check = { el: Element; text: string; gone: boolean };

export class Widget {
  private host = document.createElement(TAG);
  private root = this.host.attachShadow({ mode: "open" });
  private timer = 0;
  private cancelPick: (() => void) | null = null;

  constructor() {
    const sheet = new CSSStyleSheet(); // unlike <style>, allowed by a strict Content-Security-Policy
    sheet.replaceSync(CSS);
    this.root.adoptedStyleSheets = [sheet];
    const attach = () => document.documentElement.append(this.host);
    attach();
    // Frameworks that render the whole document may remove it.
    new MutationObserver(() => this.host.isConnected || attach()).observe(document, { childList: true, subtree: true });
  }

  owns = (e: Event) => e.composedPath().includes(this.host);

  private show(kind: string, label: string, ...children: Child[]) {
    clearInterval(this.timer);
    const panel = h("div", { class: `panel ${kind}` }, ...children);
    panel.setAttribute("role", "region");
    panel.setAttribute("aria-label", label);
    this.root.replaceChildren(panel);
  }

  private button(text: string, onclick: () => void, main = false) {
    return h("button", { type: "button", onclick, class: main ? "main" : "" }, text);
  }

  ready(title: string, keepInputs: boolean, start: () => void) {
    this.show(
      "",
      "DevTunnel recorder",
      h("h2", {}, "Record this bug?"),
      h("p", {}, title),
      h(
        "p",
        {},
        "Your team will see this page, your clicks and any errors in this tab. " +
          (keepInputs ? "Text you type is recorded too, except passwords and similar fields." : "Text you type is hidden."),
      ),
      h("div", { class: "row" }, this.button("Not now", () => this.host.remove()), this.button("Start recording", start, true)),
    );
  }

  recording(startedAt: number, addCheck: () => void, stop: () => void) {
    const time = h("span", { class: "time" });
    const tick = () => {
      const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      time.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    };
    this.show("bar", "DevTunnel is recording", h("span", { class: "dot" }), "Recording", time, this.button("Add check", addCheck), this.button("Stop", stop, true));
    tick();
    this.timer = setInterval(tick, 1000);
  }

  /** Lets the tester click an element and say what it should show. */
  pick(done: (c: Check | null) => void) {
    const frame = h("div", { class: "frame" });
    let current: Element | null = null;
    const move = (e: MouseEvent) => {
      if (this.owns(e)) return;
      current = e.composedPath()[0] as Element;
      const r = current.getBoundingClientRect();
      Object.assign(frame.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
    };
    const swallow = (e: Event) => {
      if (this.owns(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "click" && current) {
        finish();
        this.describe(current, done);
      }
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      cancel();
    };
    const blocked = ["pointerdown", "mousedown", "pointerup", "mouseup", "click"];
    const finish = () => {
      removeEventListener("mousemove", move, true);
      removeEventListener("keydown", escape, true);
      for (const t of blocked) removeEventListener(t, swallow, true);
      this.cancelPick = null;
      frame.remove();
    };
    const cancel = () => {
      finish();
      done(null);
    };
    this.cancelPick?.();
    this.cancelPick = cancel;
    // On window, so that this runs before the page and the step recorder.
    addEventListener("mousemove", move, true);
    addEventListener("keydown", escape, true);
    for (const t of blocked) addEventListener(t, swallow, true);
    this.show("bar", "Choose an element", "Click what should be different or should stay.", this.button("Cancel", cancel));
    this.root.append(frame);
  }

  private describe(el: Element, done: (c: Check | null) => void) {
    const text = h("textarea", { value: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 500) });
    const field = h("label", {}, "Expected text", text);
    const shows = h("input", { type: "radio", name: "kind", checked: true, onchange: () => (field.hidden = false) });
    const gone = h("input", { type: "radio", name: "kind", onchange: () => (field.hidden = true) });
    this.show(
      "",
      "Describe the check",
      h("h2", {}, "What should happen here?"),
      h("label", { class: "choice" }, shows, "It should show this text"),
      h("label", { class: "choice" }, gone, "It should not be here"),
      field,
      h(
        "div",
        { class: "row" },
        this.button("Cancel", () => done(null)),
        this.button("Add check", () => (gone.checked || text.value.trim() ? done({ el, text: text.value.trim(), gone: gone.checked }) : text.focus()), true),
      ),
    );
    text.focus();
  }

  finish(save: (note: string) => void, back: () => void) {
    const note = h("textarea", { placeholder: "The total does not change when I add a coupon", maxLength: 2000 });
    this.show(
      "",
      "Finish the recording",
      h("h2", {}, "What went wrong?"),
      h("label", {}, "Optional note for the developer", note),
      h("div", { class: "row" }, this.button("Keep recording", back), this.button("Save recording", () => save(note.value.trim()), true)),
    );
    note.focus();
  }

  message(title: string, text: string) {
    this.show("", title, h("h2", {}, title), h("p", {}, text), h("div", { class: "row" }, this.button("Close", () => this.host.remove(), true)));
  }
}
