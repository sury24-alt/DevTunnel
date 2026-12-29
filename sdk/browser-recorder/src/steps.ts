import { cleanURL, isSensitiveField } from "./redact";
import { locate, type Target } from "./locators";

/** What the tester did. Mirrors RecordedStep in backend/schemas/debugging.py. */
export type Step = {
  t: number;
  action: "navigate" | "click" | "fill" | "select" | "check" | "uncheck" | "press" | "upload" | "expect_text" | "expect_gone";
  targets: Target[];
  /** The address, text or key. Null when it was hidden. */
  value: string | null;
};

const NOT_TEXT = ["button", "submit", "reset", "image", "checkbox", "radio", "file", "hidden"];
const INTERACTIVE =
  "a[href],button,summary,input,select,textarea,[role=button],[role=link],[role=tab],[role^=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[role=treeitem],[onclick]";
const KEYS_ANYWHERE = ["Enter", "Escape"];
const KEYS_OUTSIDE_TEXT = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", " "];

const isText = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !NOT_TEXT.includes(el.type));

/** Turns browser events into steps that a test can repeat. Returns a function to finish typing in progress. */
export function watchSteps(emit: (s: Step) => void, keepInputs: boolean, isOurs: (e: Event) => boolean): () => void {
  let typing: { el: HTMLInputElement | HTMLTextAreaElement; step: Step } | null = null;
  let enterInField = 0;

  const flush = () => {
    if (!typing) return;
    const { el, step } = typing;
    typing = null;
    emit({ ...step, value: keepInputs && !isSensitiveField(el) ? el.value.slice(0, 2000) : null });
  };
  const add = (action: Step["action"], el: Element | null, value: string | null = null) => {
    flush();
    emit({ t: Date.now(), action, targets: el ? locate(el) : [], value });
  };
  const on = <K extends keyof DocumentEventMap>(type: K, handle: (e: DocumentEventMap[K], el: Element) => void) =>
    document.addEventListener(
      type,
      (e) => {
        const el = e.composedPath()[0];
        if (e.isTrusted && el instanceof Element && !isOurs(e)) handle(e, el);
      },
      { capture: true, passive: true },
    );

  on("input", (_, el) => {
    if (!isText(el)) return;
    if (typing?.el === el) return;
    flush();
    typing = { el, step: { t: Date.now(), action: "fill", targets: locate(el), value: null } };
  });
  on("change", (_, el) => {
    if (isText(el)) flush();
    else if (el instanceof HTMLSelectElement) {
      const chosen = el.selectedOptions[0]?.label ?? "";
      add("select", el, keepInputs && !isSensitiveField(el) ? chosen : null);
    } else if (el instanceof HTMLInputElement) {
      if (el.type === "file") add("upload", el);
      else if (el.type === "checkbox" || el.type === "radio") add(el.checked ? "check" : "uncheck", el);
    }
  });
  on("click", (e, el) => {
    // Enter in a field makes the browser click the form's button by itself.
    if (e.detail === 0 && Date.now() - enterInField < 100) return;
    const label = el.closest("label");
    if (label?.control && !el.closest("a[href],button")) return; // the control reports the change
    const target = el.closest(INTERACTIVE) ?? (getComputedStyle(el).cursor === "pointer" ? el : null);
    if (!target || target instanceof HTMLSelectElement || target instanceof HTMLOptionElement || isText(target)) return;
    if (target instanceof HTMLInputElement && ["checkbox", "radio", "file"].includes(target.type)) return;
    add("click", target);
  });
  on("keydown", (e, el) => {
    if (e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const text = isText(el);
    if (text && e.key === "Enter" && !(el instanceof HTMLTextAreaElement)) enterInField = Date.now();
    // On a button or link, Enter and Space arrive as a click.
    const clicks = !text && (e.key === "Enter" || e.key === " ") && !!el.closest("a[href],button,summary,input,select");
    if (clicks || (text && e.key === "Enter" && el instanceof HTMLTextAreaElement)) return;
    if (!KEYS_ANYWHERE.includes(e.key) && (text || el instanceof HTMLSelectElement || !KEYS_OUTSIDE_TEXT.includes(e.key))) return;
    add("press", el === document.body ? null : el, e.key === " " ? "Space" : e.key);
  });

  let here = "";
  const navigated = () => {
    const url = cleanURL(location.href);
    if (url === here) return;
    here = url;
    flush();
    emit({ t: Date.now(), action: "navigate", targets: [], value: url });
  };
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (...args) {
      original.apply(this, args);
      navigated();
    };
  }
  addEventListener("popstate", navigated);
  addEventListener("hashchange", navigated);
  addEventListener("pageshow", (e) => {
    if (e.persisted) {
      here = "";
      navigated();
    }
  });
  navigated();
  return flush;
}
