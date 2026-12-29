"""Bodies for the network lab and for replayed requests."""

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, Field, StringConstraints

from backend.schemas import In, Out, PathPrefix
from backend.schemas.debugging import CapturedMessage

REDACTED = "[redacted]"  # gateway/inspect/redact.go

# --- Faults. The kinds and settings match gateway/lab/lab.go.


class Latency(In):
    kind: Literal["latency"]
    delay_ms: Annotated[int, Field(ge=1, le=30_000)]
    jitter_ms: Annotated[int, Field(ge=0, le=10_000)] = 0


class Bandwidth(In):
    kind: Literal["bandwidth"]
    kb_per_second: Annotated[int, Field(ge=1, le=100_000)]


class Timeout(In):
    kind: Literal["timeout"]
    after_ms: Annotated[int, Field(ge=1, le=60_000)]


class Reset(In):
    kind: Literal["reset"]
    after_ms: Annotated[int, Field(ge=0, le=30_000)] = 0


class Cut(In):
    kind: Literal["cut"]
    after_bytes: Annotated[int, Field(ge=0, le=100_000_000)]


class HttpError(In):
    kind: Literal["http_error"]
    status: Literal[429, 500, 502, 503, 504]
    retry_after: Annotated[int, Field(ge=0, le=3600)] = 0


Simulated = Annotated[Latency | Bandwidth | Timeout | Reset | Cut | HttpError, Field(discriminator="kind")]


class FaultIn(In):
    workspace_id: uuid.UUID
    # None affects the workspace's shared address.
    tunnel_id: uuid.UUID | None = None
    path_prefix: PathPrefix = "/"
    percent: Annotated[int, Field(ge=1, le=100)] = 100
    minutes: Annotated[int, Field(ge=1, le=60)] = 10
    fault: Simulated


class FaultOut(Out):
    id: uuid.UUID
    host: str
    path_prefix: str
    percent: int
    kind: str
    settings: dict[str, Any]
    hits: int
    created_by: str | None
    created_at: datetime
    expires_at: datetime
    active: bool


# --- Replay


class Exchange(BaseModel):
    """One request and its answer, as the gateway captured them."""

    host: str
    at: datetime
    method: str
    path: str
    status: int
    duration_ms: float
    fault: str | None
    request: CapturedMessage
    response: CapturedMessage


def _path(v: str) -> str:
    if not re.fullmatch(r"/[\x21-\x7e]*", v):
        raise ValueError("a path starts with / and has no spaces or special characters; percent-encode them")
    return v


def _header(v: tuple[str, str]) -> tuple[str, str]:
    name, value = v
    if not re.fullmatch(r"[A-Za-z0-9!#$%&'*+.^_`|~-]{1,200}", name):
        raise ValueError("this is not a header name")
    if re.search(r"[\x00-\x08\x0a-\x1f\x7f]", value):
        raise ValueError("a header value may not contain line breaks or control characters")
    return name, value.strip()


Header = Annotated[tuple[str, Annotated[str, StringConstraints(max_length=8000)]], AfterValidator(_header)]
IgnoredField = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300, pattern=r"^[^\x00-\x1f]+$")
]
IgnoredFields = Annotated[list[IgnoredField], Field(max_length=100)]


class ReplayIn(In):
    request_id: int
    # A tunnel or the workspace's address. None: where it went at first.
    host: Annotated[str, StringConstraints(max_length=50)] | None = None
    # None: as captured. Headers that are still redacted are left out.
    path: Annotated[str, StringConstraints(max_length=8000), AfterValidator(_path)] | None = None
    headers: Annotated[list[Header], Field(max_length=100)] | None = None
    body: Annotated[str, StringConstraints(max_length=256 * 1024)] | None = None
    # Needed for methods other than GET, HEAD and OPTIONS.
    may_change_data: bool = False


class ReplayPatch(In):
    ignore: IgnoredFields


class Difference(BaseModel):
    part: Literal["status", "header", "body"]
    field: str  # a header name, or a path such as items[0].price
    change: Literal["changed", "added", "removed"]
    before: str | None
    after: str | None


class Comparison(BaseModel):
    # "unknown": nothing differs, but not everything could be compared.
    verdict: Literal["same", "different", "unknown"]
    differences: list[Difference]
    more: int  # differences that are not listed
    ignored: int
    notes: list[str]


class ReplayOut(Out):
    id: uuid.UUID
    host: str
    method: str
    path: str
    status: Literal["queued", "running", "done", "error"]
    message: str
    created_by: str | None
    created_at: datetime
    verdict: Literal["same", "different", "unknown"] | None


class ReplayDetail(ReplayOut):
    original: Exchange
    result: Exchange | None
    ignore: list[str]
    comparison: Comparison | None
