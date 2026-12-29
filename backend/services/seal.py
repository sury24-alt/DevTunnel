"""Encrypts what must wait in the database for a moment but may hold secrets."""

import base64
import hashlib
import hmac

from cryptography.fernet import Fernet

from backend.config import get_settings


def _box() -> Fernet:
    secret = get_settings().signing_secret.get_secret_value().encode()
    return Fernet(base64.urlsafe_b64encode(hmac.digest(secret, b"devtunnel-seal", hashlib.sha256)))


def seal(data: bytes) -> bytes:
    return _box().encrypt(data)


def unseal(data: bytes) -> bytes:
    return _box().decrypt(data)
