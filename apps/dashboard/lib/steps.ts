import type { RecordedStep, Target, TestStep } from "@/lib/api";

export function describeTarget(t: Target | undefined): string {
  if (!t) return "the page";
  const name = {
    testid: `test ID “${t.value}”`,
    role: `${t.role} “${t.value}”`,
    label: `field “${t.value}”`,
    placeholder: `field with hint “${t.value}”`,
    text: `text “${t.value}”`,
    css: `CSS ${t.value}`,
  }[t.by];
  return t.nth === null ? name : `${name}, match ${t.nth + 1}`;
}

const VERBS: Record<string, string> = {
  goto: "Open",
  navigate: "Page",
  click: "Click",
  fill: "Type into",
  select: "Choose in",
  check: "Tick",
  uncheck: "Untick",
  press: "Press",
  upload: "Choose a file in",
  expect_url: "Check the address",
  expect_text: "Check the text of",
  expect_gone: "Check there is no",
};

/** What a step does, without the value that goes with it. */
export function describeStep(s: RecordedStep | TestStep): string {
  const verb = VERBS[s.action] ?? s.action;
  if (["goto", "navigate", "expect_url"].includes(s.action)) return verb;
  const target = s.targets["target" in s ? s.target : 0];
  if (s.action === "press") return target ? `Press a key in ${describeTarget(target)}` : "Press a key";
  return `${verb} ${describeTarget(target)}`;
}

/** For a time inside a recording. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
