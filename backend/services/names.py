"""Subdomain names. The rules match gateway/routing/names.go."""

import base64
import re
import secrets

GENERATED_PREFIX = "t-"
RESERVED = frozenset({
    "www", "api", "app", "admin", "auth", "login", "connect", "dashboard", "status", "docs", "mail", "smtp",
    "ftp", "cdn", "static", "assets", "support", "billing", "security", "abuse", "gateway", "devtunnel",
})  # fmt: skip
_NAME = re.compile(r"[a-z0-9][a-z0-9-]{1,48}[a-z0-9]")
_GENERATED = re.compile(r"t-[a-z2-7]{16}")


def check(name: str) -> str:
    """Validates a name that a person chose."""
    if not _NAME.fullmatch(name) or "--" in name or name in RESERVED:
        raise ValueError("a name must be 3 to 50 lower-case letters, digits or single hyphens, and not a reserved word")
    if name.startswith(GENERATED_PREFIX):
        raise ValueError(f"names starting with {GENERATED_PREFIX!r} are reserved for generated names")
    return name


def is_generated(name: str) -> bool:
    return _GENERATED.fullmatch(name) is not None


def generate() -> str:
    """An unguessable name with 80 bits of randomness."""
    return GENERATED_PREFIX + base64.b32encode(secrets.token_bytes(10)).decode().lower()
