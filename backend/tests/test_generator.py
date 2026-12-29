"""The rules that turn a recording into a test, and the container's network policy."""

import ast
import asyncio

import pytest

from backend.schemas.debugging import RecordedStep, Target, TestStep
from backend.tests.test_debugging import LOGIN, T0, step
from workers.test_generator import draft, problems, render
from workers.test_runner import allowed, is_public

EMAIL = {"by": "label", "value": "Email"}


def drafted(*steps):
    return draft([RecordedStep.model_validate(s) for s in steps])


def test_login():
    steps, notes = drafted(
        step("navigate", "/"),
        step("navigate", "/login", t=T0 + 200),  # redirect
        step("fill", None, EMAIL, t=T0 + 5000),
        step("fill", "a@b.c", EMAIL, t=T0 + 6000),
        step("upload", None, EMAIL, t=T0 + 6500),
        step("click", None, LOGIN, t=T0 + 7000),
        step("navigate", "/session", t=T0 + 7100),
        step("navigate", "/home?tab=1", t=T0 + 7300),  # redirect
        step("expect_text", 'Hi "Ann"\n', {"by": "css", "value": "h1", "nth": 1}, t=T0 + 9000),
        step("navigate", "/help", t=T0 + 20000),  # typed in the address bar
        step("expect_gone", None, {"by": "testid", "value": "spinner"}, t=T0 + 21000),
    )
    assert len(notes) == 1
    assert problems(steps) == []
    code, lines = render("Login fails!", steps)
    ast.parse(code)
    assert (
        code
        == """import re

from playwright.sync_api import Page, expect


def test_login_fails(page: Page) -> None:
    page.goto("/")
    expect(page).to_have_url(re.compile("^https?://[^/]+/login([?#]|$)"))
    page.get_by_label("Email", exact=True).fill("a@b.c")
    page.get_by_role("button", name="Log in", exact=True).click()
    expect(page).to_have_url(re.compile("^https?://[^/]+/home([?#]|$)"))
    expect(page.locator("css=h1").nth(1)).to_have_text("Hi \\"Ann\\"\\n")
    page.goto("/help")
    expect(page.get_by_test_id("spinner")).to_be_hidden()
"""
    )
    assert lines[7] == 0
    assert lines[14] == 7


def test_what_a_person_must_still_decide():
    steps, _ = drafted(step("navigate", "/x?token=[redacted]"), step("fill", None, EMAIL))
    found = {(p.step, p.message.split()[0]) for p in problems(steps)}
    assert found == {(0, "Replace"), (1, "Enter"), (None, "Add")}
    assert problems([])


@pytest.mark.parametrize("text", ['"); exit(1) #', "\\", "'''", '"""', "a\nb\r\u2028\x0c\x85", "{x}", "${x}", "é😀"])
def test_text_cannot_become_code(text):
    t = Target(by="text", value=text)
    steps = [TestStep(action=a, targets=[t], value=text) for a in ("fill", "select", "expect_text", "click")]
    code, _ = render(text, steps)
    calls = [n for n in ast.walk(ast.parse(code)) if isinstance(n, ast.Constant) and n.value == text]
    assert len(calls) == 6  # four locators and two values
    assert "exit" not in {n.id for n in ast.walk(ast.parse(code)) if isinstance(n, ast.Name)}


@pytest.mark.parametrize(
    ("address", "public"),
    [
        ("1.1.1.1", True), ("2606:4700::1111", True), ("127.0.0.1", False), ("10.1.2.3", False), ("172.17.0.1", False),
        ("169.254.169.254", False), ("100.64.0.1", False), ("0.0.0.0", False), ("::1", False), ("fd00::1", False),
        ("::ffff:10.0.0.1", False), ("64:ff9b::a00:1", False), ("2002:a00:1::", False), ("224.0.0.1", False),
    ],
)  # fmt: skip
def test_public_addresses(address, public):
    assert is_public(address) is public


def test_where_a_test_may_connect():
    ask = lambda host, port: asyncio.run(allowed(host, port, "web.devtunnel.localhost", 8080))  # noqa: E731
    assert ask("web.devtunnel.localhost", 8080) == "127.0.0.1"
    assert ask("WEB.devtunnel.localhost.", 8080) == "127.0.0.1"
    for host, port in [
        ("web.devtunnel.localhost", 5432), ("other.devtunnel.localhost", 8080), ("localhost", 8080),
        ("localhost", 80), ("127.0.0.1", 80), ("::1", 443), ("169.254.169.254", 80), ("2130706433", 80),
        ("1.1.1.1", 22),
    ]:  # fmt: skip
        assert ask(host, port) is None, (host, port)
    assert ask("1.1.1.1", 443) == "1.1.1.1"
