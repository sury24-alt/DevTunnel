"""What the browser recorder calls. The gateway forwards these requests from
the recorded page, with the token of the recording link."""

import gzip
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from backend import storage
from backend.api.deps import Bearer, Db
from backend.config import get_settings
from backend.models import Recording, RecordingChunk
from backend.schemas.debugging import ChunkIn, StartIn, StopIn, as_json
from backend.services import tokens

router = APIRouter(prefix="/recorder/v1/recording", include_in_schema=False)

# The recorder stops by itself after 30 minutes; this allows for late uploads.
MAX_DURATION = timedelta(minutes=35)


def _recording(token: Bearer, db: Db) -> Recording:
    ids = tokens.verify_record(token)
    if ids is None:
        raise HTTPException(401, "this recording link has expired")
    # Locked, so that chunks sent at the same moment count correctly.
    r = db.scalar(select(Recording).where(Recording.id == ids[1], Recording.workspace_id == ids[0]).with_for_update())
    if r is None:
        raise HTTPException(404, "this recording was deleted")
    if r.status == "complete":
        raise HTTPException(409, "this recording is finished")
    return r


Current = Annotated[Recording, Depends(_recording)]


def _running(r: Current) -> Recording:
    if r.status != "recording" or r.started_at is None:
        raise HTTPException(409, "this recording has not been started")
    if datetime.now(UTC) - r.started_at > MAX_DURATION:
        raise HTTPException(409, "this recording has reached its time limit")
    return r


Running = Annotated[Recording, Depends(_running)]


def chunk_key(r: Recording, seq: int) -> str:
    return f"{storage.recording_prefix(r.workspace_id, r.id)}{seq:06}.json.gz"


@router.get("")
def session(r: Current) -> dict[str, Any]:
    return {"title": r.title, "keep_inputs": r.keep_inputs, "status": r.status, "now": datetime.now(UTC)}


@router.post("/start")
def start(body: StartIn, r: Current, db: Db) -> dict[str, bool]:
    if r.status != "waiting":
        raise HTTPException(409, "this recording was already started")
    r.status, r.started_at = "recording", datetime.now(UTC)
    r.clock_offset_ms = body.clock_offset_ms
    r.start_url, r.user_agent = body.url, body.user_agent
    r.width, r.height = body.width, body.height
    r.app_version = r.app_version or body.app_version
    db.commit()
    return {"ok": True}


@router.post("/chunks")
def chunk(body: ChunkIn, r: Running, db: Db) -> dict[str, bool]:
    if db.get(RecordingChunk, (r.id, body.seq)):
        return {"ok": True}  # sent twice
    data = gzip.compress(json.dumps([e.model_dump() for e in body.events], separators=(",", ":")).encode(), 6)
    if r.size + len(data) > get_settings().max_recording_bytes:
        raise HTTPException(409, "this recording has reached its size limit")
    if body.events:
        storage.put(chunk_key(r, body.seq), data)
    db.execute(
        insert(RecordingChunk).values(
            recording_id=r.id, seq=body.seq, events=len(body.events), steps=as_json(body.steps),
            errors=as_json(body.errors),
        )
    )  # fmt: skip
    r.size += len(data)
    r.steps += len(body.steps)
    r.errors += len(body.errors)
    db.commit()
    return {"ok": True}


@router.post("/stop")
def stop(body: StopIn, r: Running, db: Db) -> dict[str, bool]:
    r.status, r.ended_at, r.note = "complete", datetime.now(UTC), body.note
    db.commit()
    return {"ok": True}


def read_events(r: Recording, seq: int) -> bytes | None:
    data = storage.get(chunk_key(r, seq))
    return gzip.decompress(data) if data else None


def remove_events(workspace_id: uuid.UUID, recording_id: uuid.UUID) -> None:
    storage.delete_prefix(storage.recording_prefix(workspace_id, recording_id))
