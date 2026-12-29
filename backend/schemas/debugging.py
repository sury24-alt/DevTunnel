"""Bodies for recordings, inspected requests and tests."""

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import AwareDatetime, BaseModel, Field, StringConstraints, model_validator

from backend.schemas import In, Label, Out

Short = Annotated[str, StringConstraints(max_length=300)]
Text = Annotated[str, StringConstraints(max_length=2000)]
Millis = Annotated[int, Field(ge=0, le=2**53)]
Pixels = Annotated[int, Field(ge=100, le=10000)]


class Target(BaseModel):
    """One way to find an element, as a Playwright locator."""

    by: Literal["testid", "role", "label", "placeholder", "text", "css"]
    value: Short
    role: Annotated[str, StringConstraints(pattern=r"^[a-z]{1,30}$")] | None = None
    nth: Annotated[int, Field(ge=0, le=10000)] | None = None

    @model_validator(mode="after")
    def check(self) -> "Target":
        if (self.by == "role") != (self.role is not None):
            raise ValueError("a role locator needs a role")
        return self


Targets = Annotated[list[Target], Field(max_length=6)]


class RecordedStep(BaseModel):
    """What the browser SDK noticed (sdk/browser-recorder/src/steps.ts)."""

    t: Millis
    action: Literal[
        "navigate", "click", "fill", "select", "check", "uncheck", "press", "upload", "expect_text", "expect_gone"
    ]
    targets: Targets
    value: Text | None  # None: hidden from us, or not applicable


class RecordedError(BaseModel):
    t: Millis
    kind: Literal["error", "rejection", "console"]
    message: Annotated[str, StringConstraints(max_length=1000)]
    stack: Annotated[str, StringConstraints(max_length=4000)]


class BrowserEvent(BaseModel, extra="allow"):
    type: Annotated[int, Field(ge=0, le=10)]
    timestamp: Millis


class ChunkIn(BaseModel):
    seq: Annotated[int, Field(ge=1, le=100_000)]
    events: list[BrowserEvent]
    steps: list[RecordedStep]
    errors: list[RecordedError]


class StartIn(BaseModel):
    clock_offset_ms: Annotated[int, Field(ge=-(10**14), le=10**14)]
    url: Text
    user_agent: Annotated[str, StringConstraints(max_length=400)]
    width: int
    height: int
    app_version: Annotated[str, StringConstraints(max_length=80)] | None


class StopIn(BaseModel):
    note: Text


class RecordingIn(In):
    workspace_id: uuid.UUID
    # None records at the workspace's shared address.
    tunnel_id: uuid.UUID | None = None
    title: Label
    app_version: Label | None = None
    keep_inputs: bool = False


class RecordingOut(Out):
    id: uuid.UUID
    title: str
    host: str
    note: str
    status: Literal["waiting", "recording", "complete"]
    app_version: str | None
    keep_inputs: bool
    created_by: str | None
    created_at: datetime
    started_at: datetime | None
    ended_at: datetime | None
    steps: int
    errors: int


class RecordingCreated(RecordingOut):
    url: str
    expires_at: datetime


class RecordingDetail(RecordingOut):
    start_url: str | None
    user_agent: str | None
    width: int | None
    height: int | None
    clock_offset_ms: int
    chunks: list[int]
    recorded_steps: list[RecordedStep]
    recorded_errors: list[RecordedError]


# --- Request inspection


class CapturedBody(BaseModel):
    type: Short
    size: int
    text: str = ""
    omitted: str = ""


class CapturedMessage(BaseModel):
    headers: list[tuple[str, str]]
    body: CapturedBody | None


class CapturedRequest(BaseModel):
    workspace_id: uuid.UUID
    tunnel_id: uuid.UUID
    recording_id: uuid.UUID | None = None
    replay_id: uuid.UUID | None = None
    fault: Annotated[str, StringConstraints(max_length=16)] | None = None
    host: Annotated[str, StringConstraints(max_length=50)]
    at: AwareDatetime
    method: str
    path: str
    status: Annotated[int, Field(ge=0, le=999)]
    duration_ms: float
    request: CapturedMessage
    response: CapturedMessage


class CapturedRequests(BaseModel):
    # Checked one by one, so that one team's odd request cannot cost the others
    # in the same report theirs.
    requests: list[Any]


class RequestOut(Out):
    id: int
    host: str
    at: datetime
    method: str
    path: str
    status: int
    duration_ms: float
    recording_id: uuid.UUID | None
    fault: str | None


class RequestDetail(RequestOut):
    request: CapturedMessage
    response: CapturedMessage


# --- Tests


class TestStep(In):
    __test__ = False

    action: Literal[
        "goto", "click", "fill", "select", "check", "uncheck", "press", "expect_text", "expect_gone", "expect_url"
    ]
    targets: Targets = []
    target: Annotated[int, Field(ge=0, le=5)] = 0  # the one in use
    # An address, text, option or key. None where the tester must add it.
    value: Text | None = None

    @model_validator(mode="after")
    def check(self) -> "TestStep":
        if self.targets and self.target >= len(self.targets):
            raise ValueError("there is no such locator")
        if self.action in ("goto", "expect_url") and not re.fullmatch(r"/(?![/\\])\S*", self.value or ""):
            raise ValueError("an address must start with / and stay on this site")
        if self.action == "press" and not re.fullmatch(r"[A-Za-z0-9+]{1,30}", self.value or ""):
            raise ValueError("this is not a key")
        return self


class Problem(Out):
    step: int | None
    message: str


class GenerateIn(In):
    recording_id: uuid.UUID


class TestPatch(In):
    __test__ = False

    name: Label | None = None
    steps: Annotated[list[TestStep], Field(max_length=300)] | None = None


class RunIn(In):
    test_id: uuid.UUID


class RunOut(Out):
    id: uuid.UUID
    status: Literal["queued", "running", "passed", "failed", "error"]
    started_by: str | None
    failed_step: int | None
    message: str
    duration_ms: int | None
    artifacts: list[str]
    created_at: datetime
    finished_at: datetime | None


class TestOut(Out):
    __test__ = False

    id: uuid.UUID
    name: str
    host: str
    recording_id: uuid.UUID | None
    created_by: str | None
    created_at: datetime
    approved_at: datetime | None
    approved_by: str | None
    last_run: RunOut | None


class TestDetail(TestOut):
    steps: list[TestStep]
    notes: list[str]
    problems: list[Problem]
    code: str
    runs: list[RunOut]


class JobResult(BaseModel):
    """What the test container reports. Not trusted: a page may have taken over the browser."""

    outcome: Literal["passed", "failed", "error"]
    line: int | None = None
    message: Annotated[str, StringConstraints(max_length=8000)] = ""


def as_json(models: list[Any]) -> list[dict[str, Any]]:
    return [m.model_dump(mode="json", exclude_none=False) for m in models]
