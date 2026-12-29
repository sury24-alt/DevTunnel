from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send


class HardeningMiddleware:
    """Caps request bodies and marks every response as private data."""

    def __init__(self, app: ASGIApp, max_body: int = 64 * 1024, max_internal_body: int = 8 * 1024 * 1024) -> None:
        self.app, self.max_body, self.max_internal_body = app, max_body, max_internal_body
        self.max_test_body = 1024 * 1024  # up to 300 steps

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        if scope["path"].startswith(("/internal/", "/recorder/")):
            limit = self.max_internal_body
        elif scope["path"].startswith("/api/v1/tests/"):
            limit = self.max_test_body
        else:
            limit = self.max_body
        read = 0
        started = refused = False

        async def counted() -> Message:
            nonlocal read, refused
            message = await receive()
            read += len(message.get("body", b""))
            if read > limit and not refused:
                refused = True
                if not started:
                    body = b'{"error":"request body too large"}'
                    head = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
                    await reply({"type": "http.response.start", "status": 413, "headers": head})
                    await send({"type": "http.response.body", "body": body})
            # To the application, it looks as if the client gave up.
            return {"type": "http.disconnect"} if refused else message

        async def reply(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                headers = MutableHeaders(scope=message)
                headers["Cache-Control"] = "no-store"
                headers["X-Content-Type-Options"] = "nosniff"
            await send(message)

        async def unless_refused(message: Message) -> None:
            if not refused:
                await reply(message)

        await self.app(scope, counted, unless_refused)
