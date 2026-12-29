"""Turns a recording into a Playwright test, by fixed rules.

A test is a list of steps. People edit the steps, never the code, so the code
that runs is always generated here and can hold nothing but these steps.
"""

import json
import re

from backend.schemas.debugging import Problem, RecordedStep, Target, TestStep

# A page change this soon after another is a redirect, not a new visit.
REDIRECT_MS = 3000


def _arrived(url: str) -> TestStep:
    # The query often differs from visit to visit, so it is not checked.
    return TestStep(action="expect_url", value=re.split(r"[?#]", url)[0])


def draft(recorded: list[RecordedStep]) -> tuple[list[TestStep], list[str]]:
    """Returns the steps and notes on what could not be repeated."""
    steps: list[TestStep] = []
    notes: list[str] = []
    here = ""
    acted = False  # since the last page change
    last_navigation = 0
    for r in recorded:
        if r.action == "navigate":
            url = r.value or "/"
            if not url.startswith("/") or url.startswith("//"):
                continue  # another site; the recorder does not run there
            redirect = r.t - last_navigation < REDIRECT_MS and not acted
            last_navigation = r.t
            if acted and url == here:
                continue
            here = url
            if not steps or (not acted and not redirect):
                steps.append(TestStep(action="goto", value=url))
            elif redirect and steps[-1].action == "expect_url":
                steps[-1] = _arrived(url)
            else:
                steps.append(_arrived(url))
            acted = False
            continue
        if not steps:
            steps.append(TestStep(action="goto", value="/"))
        if r.action == "upload":
            notes.append("A file was chosen. Files are not recorded, so the test skips that.")
            continue
        if not r.targets and r.action != "press":
            notes.append(f"One element could not be identified, so a “{r.action}” step is missing.")
            continue
        if r.action not in ("expect_text", "expect_gone"):
            acted = True
        step = TestStep(action=r.action, targets=r.targets, value=r.value)
        last = steps[-1]
        if step.action == last.action == "fill" and step.targets == last.targets:
            steps[-1] = step
        else:
            steps.append(step)
    return steps, notes


def problems(steps: list[TestStep]) -> list[Problem]:
    """What a person must still decide before the test can be approved."""
    found = []
    for i, s in enumerate(steps):
        if s.action in ("fill", "select") and s.value is None:
            found.append(Problem(step=i, message="Enter a test value. What the tester typed was not recorded."))
        elif s.action == "expect_text" and not s.value:
            found.append(Problem(step=i, message="Enter the expected text."))
        elif "[redacted]" in (s.value or ""):
            found.append(Problem(step=i, message="Replace the part that was removed for security."))
        if not s.targets and s.action in ("click", "fill", "select", "check", "uncheck", "expect_gone"):
            found.append(Problem(step=i, message="This step has no element."))
    if not steps or steps[0].action != "goto":
        found.append(Problem(step=None, message="The first step must open a page."))
    if not any(s.action.startswith("expect_") for s in steps):
        found.append(Problem(step=None, message="Add at least one check, or the test cannot detect the bug."))
    return found


def _literal(s: str) -> str:
    # A JSON string of well-formed text is also a Python string literal.
    return json.dumps(s, ensure_ascii=False)


def locator(t: Target) -> str:
    v = _literal(t.value)
    code = {
        "testid": f"page.get_by_test_id({v})",
        "role": f"page.get_by_role({_literal(t.role or '')}, name={v}, exact=True)",
        "label": f"page.get_by_label({v}, exact=True)",
        "placeholder": f"page.get_by_placeholder({v}, exact=True)",
        "text": f"page.get_by_text({v}, exact=True)",
        "css": f"page.locator({_literal('css=' + t.value)})",
    }[t.by]
    return code if t.nth is None else f"{code}.nth({t.nth})"


def _line(s: TestStep) -> str:
    value = _literal(s.value or "")
    if s.action == "goto":
        return f"page.goto({value})"
    if s.action == "expect_url":
        path = re.split(r"[?#]", s.value or "/")[0]
        return f"expect(page).to_have_url(re.compile({_literal('^https?://[^/]+' + re.escape(path) + '([?#]|$)')}))"
    if s.action == "press" and not s.targets:
        return f"page.keyboard.press({value})"
    if s.action == "expect_text" and not s.targets:
        return f"expect(page.locator({_literal('body')})).to_contain_text({value})"
    target = s.targets[s.target] if s.targets else Target(by="css", value="body")
    at = locator(target)
    match s.action:
        case "click" | "check" | "uncheck":
            return f"{at}.{s.action}()"
        case "fill" | "press":
            return f"{at}.{s.action}({value})"
        case "select":
            return f"{at}.select_option(label={value})"
        case "expect_gone":
            return f"expect({at}).to_be_hidden()"
    if target.by in ("text", "role") and target.value == s.value:
        return f"expect({at}).to_be_visible()"
    return f"expect({at}).to_have_text({value})"


def render(name: str, steps: list[TestStep]) -> tuple[str, dict[int, int]]:
    """Returns the test's code and, for each line of a step, the step's index."""
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "recording"
    lines = ["import re", ""] if any(s.action == "expect_url" for s in steps) else []
    lines += ["from playwright.sync_api import Page, expect", "", "", f"def test_{slug}(page: Page) -> None:"]
    at: dict[int, int] = {}
    for i, s in enumerate(steps):
        lines.append("    " + _line(s))
        at[len(lines)] = i
    if not steps:
        lines.append("    pass")
    return "\n".join(lines) + "\n", at
