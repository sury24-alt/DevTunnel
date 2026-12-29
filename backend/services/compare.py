"""Compares two answers to the same request, by fixed rules.

Both were redacted by the gateway, so two different secrets look the same."""

import json
import re
from collections.abc import Iterator
from typing import Any
from urllib.parse import parse_qsl

from backend.schemas.debugging import CapturedBody
from backend.schemas.network import Comparison, Difference, Exchange

LISTED = 200
MAX_TEXT = 500

# Differ between two answers even if nothing changed. Lengths and ETags follow
# from the body, which is compared itself.
NOISE = {
    "age", "alt-svc", "cf-ray", "connection", "content-encoding", "content-length", "date", "etag", "expires",
    "keep-alive", "last-modified", "nel", "report-to", "request-id", "server-timing", "set-cookie", "traceparent",
    "transfer-encoding", "x-amzn-requestid", "x-amzn-trace-id", "x-correlation-id", "x-process-time",
    "x-request-id", "x-response-time", "x-runtime", "x-trace-id",
}  # fmt: skip


def compare(before: Exchange, after: Exchange, ignore: list[str]) -> Comparison:
    found: list[Difference] = []
    notes: list[str] = []
    ignored = 0
    if before.status != after.status:
        found.append(_changed("status", "status", before.status, after.status))
    if after.fault:
        notes.append("The network lab disturbed the replay. Stop its faults for a fair comparison.")
    if before.fault:
        notes.append("The network lab disturbed the original request, so its answer may not be the application's.")
    complete = True
    if before.status and after.status:  # else there is no answer to compare
        rules = Ignore(ignore)
        for d in [*_headers(before, after), *_bodies(before.response.body, after.response.body, notes)]:
            if rules.covers(d):
                ignored += 1
            else:
                found.append(d)
        complete = _comparable(before.response.body) and _comparable(after.response.body)
    else:
        complete = False
    verdict = "different" if found else "same" if complete else "unknown"
    return Comparison(
        verdict=verdict, differences=found[:LISTED], more=max(0, len(found) - LISTED), ignored=ignored, notes=notes
    )


class Ignore:
    """A name such as updated_at matches that field at any depth. A path such
    as items[].id or meta.time matches from the top; [] stands for any index."""

    def __init__(self, rules: list[str]) -> None:
        self.names = {r.lower() for r in rules}
        self.paths = {r for r in rules}

    def covers(self, d: Difference) -> bool:
        if d.part == "header":
            return d.field.lower() in self.names
        if d.part != "body":
            return False
        steps = re.findall(r"\[\d+\]|[^.\[]+|\[", d.field)
        # What lies below an ignored field is ignored too.
        prefix = exact = ""
        for s in steps:
            index = re.fullmatch(r"\[\d+\]", s)
            join = "" if index or not prefix else "."
            prefix, exact = prefix + ("[]" if index else join + s), exact + join + s
            if prefix in self.paths or exact in self.paths or (not index and s in self.paths):
                return True
        return False


def _text(v: Any) -> str:
    s = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)
    return s if len(s) <= MAX_TEXT else s[:MAX_TEXT] + "…"


def _changed(part: Any, field: str, before: Any, after: Any) -> Difference:
    # Quotes tell "1" from 1.
    if type(before) is not type(after):
        before, after = json.dumps(before, ensure_ascii=False), json.dumps(after, ensure_ascii=False)
    return Difference(part=part, field=field, change="changed", before=_text(before), after=_text(after))


def _headers(a: Exchange, b: Exchange) -> Iterator[Difference]:
    def collect(e: Exchange) -> dict[str, str]:
        out: dict[str, str] = {}
        for k, v in e.response.headers:
            name = k.lower()
            if name not in NOISE:
                # The same page at another address refers to itself differently.
                v = re.sub(rf"(?<=//){re.escape(e.host)}(?=\.)", "{host}", v)
                out[name] = f"{out[name]}, {v}" if name in out else v
        return out

    yield from _objects("header", "", collect(a), collect(b))


def _comparable(b: CapturedBody | None) -> bool:
    return b is None or not b.omitted


def _describe(b: CapturedBody | None) -> str | None:
    return f"{b.size} bytes of {b.type or 'unknown type'}" if b else None


def _bodies(a: CapturedBody | None, b: CapturedBody | None, notes: list[str]) -> Iterator[Difference]:
    if a is None or b is None:
        if a is not b:
            change = "added" if a is None else "removed"
            yield Difference(part="body", field="", change=change, before=_describe(a), after=_describe(b))
        return
    if a.omitted or b.omitted:
        x = a if a.omitted else b
        notes.append(f"The bodies could not be compared, because one was not kept: {x.omitted}.")
        # The size of a compressed body says little, but of the same page it is equal.
        if a.size != b.size:
            notes.append(f"Their sizes differ: {a.size:,} and {b.size:,} bytes.")
        return
    if a.type == b.type == "application/x-www-form-urlencoded":
        yield from _objects("body", "", _form(a.text), _form(b.text))
        return
    try:
        old, new = json.loads(a.text), json.loads(b.text)
    except ValueError:
        if a.text != b.text:
            yield _changed("body", "", a.text, b.text)
        return
    yield from _values(old, new, "")


def _form(text: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in parse_qsl(text, keep_blank_values=True):
        out[k] = f"{out[k]}, {v}" if k in out else v
    return out


def _same(a: Any, b: Any) -> bool:
    """Like ==, but true is not 1, at any depth."""
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(v, b[k]) for k, v in a.items())
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b, strict=True))
    return bool(a == b) and isinstance(a, bool) == isinstance(b, bool)


def _values(a: Any, b: Any, path: str) -> Iterator[Difference]:
    if isinstance(a, dict) and isinstance(b, dict):
        yield from _objects("body", path, a, b)
    elif isinstance(a, list) and isinstance(b, list):
        yield from _lists(a, b, path)
    elif not _same(a, b):
        yield _changed("body", path, a, b)


def _objects(part: Any, path: str, a: dict[str, Any], b: dict[str, Any]) -> Iterator[Difference]:
    for k in [*a, *(k for k in b if k not in a)]:
        field = f"{path}.{k}" if path else k
        if k not in b:
            yield Difference(part=part, field=field, change="removed", before=_text(a[k]), after=None)
        elif k not in a:
            yield Difference(part=part, field=field, change="added", before=None, after=_text(b[k]))
        elif part == "body":
            yield from _values(a[k], b[k], field)
        elif a[k] != b[k]:
            yield _changed(part, field, a[k], b[k])


def _lists(a: list[Any], b: list[Any], path: str) -> Iterator[Difference]:
    """If the lengths differ, equal ends are matched first, so that one new
    element does not make everything after it look changed."""
    start = 0
    ends = 0
    if len(a) != len(b):
        shorter = min(len(a), len(b))
        while start < shorter and _same(a[start], b[start]):
            start += 1
        while ends < shorter - start and _same(a[-1 - ends], b[-1 - ends]):
            ends += 1
    old, new = a[start : len(a) - ends], b[start : len(b) - ends]
    for i in range(max(len(old), len(new))):
        field = f"{path}[{start + i}]"
        if i >= len(new):
            yield Difference(part="body", field=field, change="removed", before=_text(old[i]), after=None)
        elif i >= len(old):
            yield Difference(part="body", field=field, change="added", before=None, after=_text(new[i]))
        else:
            yield from _values(old[i], new[i], field)
