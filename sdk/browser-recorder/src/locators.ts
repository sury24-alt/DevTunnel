import { computeAccessibleName, getRole, isInaccessible } from "dom-accessibility-api";

/** One way to find an element again. Mirrors Target in backend/schemas/debugging.py. */
export type Target = {
  by: "testid" | "role" | "label" | "placeholder" | "text" | "css";
  value: string;
  role?: string;
  nth?: number;
};

const MAX_NAME = 120;
const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const usable = (s: string) => s.length > 0 && s.length <= MAX_NAME;

function labelsOf(el: Element): string[] {
  const own = squash(el.getAttribute("aria-label"));
  return own ? [own] : [...((el as HTMLInputElement).labels ?? [])].map((l) => squash(l.textContent));
}

/** The smallest elements with exactly this text, as Playwright's get_by_text finds them. */
function withText(all: Element[], text: string): Element[] {
  const found = all.filter((e) => !["SCRIPT", "STYLE", "NOSCRIPT"].includes(e.tagName) && squash(e.textContent) === text);
  return found.filter((e) => ![...e.children].some((c) => found.includes(c)));
}

/** Ids that frameworks generate change between builds and page loads. */
const stableId = (id: string) => /^[A-Za-z][\w-]*$/.test(id) && !/\d{3,}|^(radix|headlessui|react-aria|mui|ember|__)/i.test(id);

function cssPath(el: Element): string {
  const parts: string[] = [];
  for (let e: Element | null = el; e; e = e.parentElement) {
    if (stableId(e.id)) {
      parts.unshift(`#${CSS.escape(e.id)}`);
      break;
    }
    const tag = CSS.escape(e.localName);
    const twins = e.parentElement ? [...e.parentElement.children].filter((c) => c.localName === e.localName) : [];
    parts.unshift(twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(e) + 1})` : tag);
  }
  return parts.join(" > ");
}

/** Ways to find el, most reliable first. For a check, those that do not depend on its text come first. */
export function locate(el: Element, forCheck = false): Target[] {
  const root = el.getRootNode() as Document | ShadowRoot;
  const all = [...root.querySelectorAll("*")];
  const out: Target[] = [];
  const add = (t: Target, matches: Element[]) => {
    const nth = matches.indexOf(el);
    if (nth < 0) return; // our reading of the page differs from the locator's
    out.push(matches.length > 1 ? { ...t, nth } : t);
  };

  const testid = el.getAttribute("data-testid");
  if (testid) add({ by: "testid", value: testid }, all.filter((e) => e.getAttribute("data-testid") === testid));

  const role = getRole(el);
  const name = role ? squash(computeAccessibleName(el)) : "";
  if (role && usable(name)) {
    add(
      { by: "role", role, value: name },
      all.filter((e) => getRole(e) === role && squash(computeAccessibleName(e)) === name && !isInaccessible(e)),
    );
  }
  if (el.matches("input,textarea,select")) {
    const label = labelsOf(el)[0] ?? "";
    if (usable(label)) add({ by: "label", value: label }, all.filter((e) => labelsOf(e).includes(label)));
    const placeholder = squash(el.getAttribute("placeholder"));
    if (usable(placeholder)) {
      add({ by: "placeholder", value: placeholder }, all.filter((e) => squash(e.getAttribute("placeholder")) === placeholder));
    }
  } else {
    const text = squash(el.textContent);
    if (usable(text)) add({ by: "text", value: text }, withText(all, text));
  }
  const css = cssPath(el);
  if (css.length <= 300) add({ by: "css", value: css }, [...root.querySelectorAll(css)]);

  const rank = (t: Target) => (t.nth === undefined ? 0 : 10) + (forCheck && (t.by === "role" || t.by === "text") ? 5 : 0);
  return out.sort((a, b) => rank(a) - rank(b));
}
