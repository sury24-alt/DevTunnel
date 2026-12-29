"""Recordings and test artifacts, in any S3-compatible object storage."""

import uuid
from functools import lru_cache
from typing import Any

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from backend.config import get_settings


class Unavailable(Exception):
    pass


@lru_cache
def _client() -> Any:
    s = get_settings()
    return boto3.client(
        "s3",
        endpoint_url=s.s3_endpoint,
        aws_access_key_id=s.s3_access_key,
        aws_secret_access_key=s.s3_secret_key.get_secret_value(),
        region_name="us-east-1",
        config=Config(
            connect_timeout=3, read_timeout=15, retries={"max_attempts": 2}, s3={"addressing_style": "path"},
            max_pool_connections=40, proxies={},
        ),
    )  # fmt: skip


def workspace_prefix(workspace_id: uuid.UUID) -> str:
    return f"workspaces/{workspace_id}/"


def recording_prefix(workspace_id: uuid.UUID, recording_id: uuid.UUID) -> str:
    return f"{workspace_prefix(workspace_id)}recordings/{recording_id}/"


def run_prefix(workspace_id: uuid.UUID, run_id: uuid.UUID) -> str:
    return f"{workspace_prefix(workspace_id)}runs/{run_id}/"


def put(key: str, data: bytes) -> None:
    try:
        _client().put_object(Bucket=get_settings().s3_bucket, Key=key, Body=data)
    except (BotoCoreError, ClientError) as e:
        raise Unavailable from e


def get(key: str) -> bytes | None:
    try:
        return bytes(_client().get_object(Bucket=get_settings().s3_bucket, Key=key)["Body"].read())
    except ClientError as e:
        if e.response["Error"]["Code"] in ("NoSuchKey", "404"):
            return None
        raise Unavailable from e
    except BotoCoreError as e:
        raise Unavailable from e


def delete_prefix(prefix: str) -> None:
    bucket = get_settings().s3_bucket
    try:
        for page in _client().get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=prefix):
            if found := [{"Key": o["Key"]} for o in page.get("Contents", [])]:
                _client().delete_objects(Bucket=bucket, Delete={"Objects": found, "Quiet": True})
    except (BotoCoreError, ClientError) as e:
        raise Unavailable from e
