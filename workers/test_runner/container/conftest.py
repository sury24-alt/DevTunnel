# ruff: noqa: S108
"""Prepares the browser and writes down how the test went."""

import json
import os
import re
from pathlib import Path

import pytest
from playwright.sync_api import expect

JOB = json.loads(os.environ["DEVTUNNEL_JOB"])
expect.set_options(timeout=10_000)


@pytest.fixture(scope="session")
def browser_type_launch_args(browser_type_launch_args):
    return {**browser_type_launch_args, "proxy": {"server": JOB["proxy"]}}


@pytest.fixture(scope="session")
def browser_context_args(browser_context_args):
    return {
        **browser_context_args,
        "base_url": JOB["base_url"],
        "viewport": JOB["viewport"],
        "ignore_https_errors": JOB["ignore_https_errors"],
        "storage_state": {"cookies": JOB["cookies"], "origins": []},
    }


@pytest.fixture(autouse=True)
def patience(context):
    context.set_default_timeout(15_000)
    context.set_default_navigation_timeout(30_000)


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    report = outcome.get_result()
    result = {"outcome": "passed"}
    if call.excinfo and report.when != "teardown":
        lines = [t.lineno + 1 for t in call.excinfo.traceback if Path(str(t.path)).name == "test_recording.py"]
        text = re.sub(r"\x1b\[[0-9;]*m", "", str(call.excinfo.value))
        # An error before the first step is ours, not the application's.
        result = {
            "outcome": "failed" if lines else "error",
            "line": lines[-1] if lines else None,
            "message": text[:6000],
        }
    elif report.when != "call":
        return
    Path("/tmp/result.json").write_text(json.dumps(result))
