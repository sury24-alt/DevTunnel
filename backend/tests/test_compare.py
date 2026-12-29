import json
from datetime import UTC, datetime
from typing import Any

import pytest

from backend.schemas.network import Exchange
from backend.services.compare import compare


def answer(body: Any = None, status: int = 200, headers: Any = (), **over: Any) -> Exchange:
    kept = None if body is None else {"type": "application/json", "size": 9, "text": json.dumps(body)}
    empty = {"headers": [], "body": None}
    return Exchange.model_validate(
        {
            "host": "web", "at": datetime.now(UTC), "method": "GET", "path": "/", "status": status, "duration_ms": 1,
            "fault": None, "request": empty, "response": {"headers": list(headers), "body": kept}, **over,
        }
    )  # fmt: skip


def differences(a: Any, b: Any, ignore: Any = ()) -> list[tuple[str, str, str | None, str | None]]:
    return [(d.change, d.field, d.before, d.after) for d in compare(answer(a), answer(b), list(ignore)).differences]


@pytest.mark.parametrize(
    ("a", "b", "want"),
    [
        ({"a": 1, "b": [1, 2]}, {"b": [1, 2], "a": 1.0}, []),
        ({"a": {"b": [{"c": 1}]}}, {"a": {"b": [{"c": 2}]}}, [("changed", "a.b[0].c", "1", "2")]),
        ({"a": 1}, {"a": "1"}, [("changed", "a", "1", '"1"')]),
        ({"a": 1}, {"a": True}, [("changed", "a", "1", "true")]),
        ({"a": None}, {}, [("removed", "a", "null", None)]),
        ([1, 2, 3], [0, 1, 2, 3], [("added", "[0]", None, "0")]),
        ([{"id": 1}, {"id": 2}, {"id": 3}], [{"id": 1}, {"id": 3}], [("removed", "[1]", '{"id": 2}', None)]),
        ([1, 2, 3], [1, 9, 3], [("changed", "[1]", "2", "9")]),
        ([1, 1], [1], [("removed", "[1]", "1", None)]),
        ({"a": []}, {"a": {}}, [("changed", "a", "[]", "{}")]),
        (None, {"a": 1}, [("added", "", None, "9 bytes of application/json")]),
    ],
)
def test_bodies(a, b, want):
    assert differences(a, b) == want


def test_ignored_fields():
    a = {"at": 1, "meta": {"at": 1, "v": 1}, "items": [{"id": 1, "n": 1}, {"id": 2, "n": 1}]}
    b = {"at": 2, "meta": {"at": 2, "v": 2}, "items": [{"id": 3, "n": 1}, {"id": 4, "n": 5}]}
    fields = lambda *ignore: [d[1] for d in differences(a, b, ignore)]  # noqa: E731
    assert fields() == ["at", "meta.at", "meta.v", "items[0].id", "items[1].id", "items[1].n"]
    assert fields("at", "items[].id") == ["meta.v", "items[1].n"]
    assert fields("meta") == ["at", "items[0].id", "items[1].id", "items[1].n"]
    assert fields("items[1].id", "meta.at") == ["at", "meta.v", "items[0].id", "items[1].n"]
    c = compare(answer(a), answer(b), ["at", "meta", "items"])
    assert (c.verdict, c.ignored) == ("same", 6)


def test_status_and_headers():
    old = answer({}, headers=[["Date", "1"], ["X-Version", "1"], ["Location", "https://web.x.test/a"], ["Etag", "a"]])
    new = answer(
        {}, 500, [["date", "2"], ["x-version", "2"], ["location", "https://web-2.x.test/a"], ["Set-Cookie", "z"]],
        host="web-2",
    )  # fmt: skip
    c = compare(old, new, [])
    assert [(d.part, d.field, d.after) for d in c.differences] == [
        ("status", "status", "500"),
        ("header", "x-version", "2"),
    ]
    assert compare(old, new, ["X-Version", "status"]).differences[0].part == "status", "a status is never ignored"


def test_what_cannot_be_compared_is_not_called_the_same():
    kept = lambda size: {"headers": [], "body": {"type": "text/html", "size": size, "omitted": "only JSON"}}  # noqa: E731
    c = compare(answer(response=kept(5)), answer(response=kept(7)), [])
    assert c.verdict == "unknown"
    assert "5 and 7 bytes" in " ".join(c.notes)
    assert compare(answer(status=0), answer(status=0), []).verdict == "unknown"
    broken = compare(answer({}), answer(status=0, fault="reset"), [])
    assert broken.verdict == "different"
    assert "network lab" in broken.notes[0]


def test_long_lists_are_cut():
    c = compare(answer(list(range(1000))), answer([-1] * 1000), [])
    assert (len(c.differences), c.more) == (200, 800)
