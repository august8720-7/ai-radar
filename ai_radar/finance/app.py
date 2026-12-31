"""Loopback-only API for the resident desk. Explicitly injected test desks stay isolated."""
from __future__ import annotations

import asyncio
import json
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Query, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from .alerts import AlertCenter
from .attention import Attention, Subscriptions
from .resident import Lease
from .desk import Desk, error_type
from .network import Gateway, milliseconds, source_list
from .profile import profile
from .records import clean, date_only

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
POLICY = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
          "connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; "
          "form-action 'self'; frame-ancestors 'none'; font-src 'self'")


class Search(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["latest", "news", "filing", "report", "issuer"]
    query: str = Field(min_length=2, max_length=80)


class TrackedTerm(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=2, max_length=50)
    scope: Literal["title", "content"] = "title"


class Selections(BaseModel):
    model_config = ConfigDict(extra="forbid")
    terms: list[TrackedTerm] = Field(max_length=8)


class ReportLookup(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field("", max_length=400)
    date: str = Field("", max_length=10)


class NotificationOptions(BaseModel):
    model_config = ConfigDict(extra="forbid",strict=True)
    enabled: bool
    quiet: bool


def create_app(root: Path | None = None, *, desk: Desk | None = None, with_legacy: bool = True,
               resident: bool | None = None, alert_factory=AlertCenter.from_root):
    root = root or HERE.parents[1]
    settings = profile(root)
    resident = desk is None if resident is None else resident
    runtime = root / ".runtime" / "finance"
    book = Attention(settings,runtime) if resident else None
    lease = Lease(runtime) if resident else None
    if desk is None:
        from .network import tracked_source
        sources=source_list()
        if book:
            sources.extend(tracked_source(name,scope) for name,scope in book.tracked())
        desk = Desk(Gateway(), sources, runtime / "stream.json")
        desk.gateway.buckets = desk.buckets
    if book:
        desk.resident=True
        desk.alerts=alert_factory(root,book)
        desk.alerts.changed=desk.signal
        desk.personalize(book.tracked())

    @asynccontextmanager
    async def lifecycle(_app):
        if lease:
            lease.acquire()
        try:
            await desk.start()
            try:
                yield
            finally:
                await desk.stop()
        finally:
            if lease:
                lease.release()

    app = FastAPI(title="投研雷达", lifespan=lifecycle, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.desk = desk
    app.add_middleware(GZipMiddleware, minimum_size=3000, compresslevel=3)

    @app.middleware("http")
    async def protect(request: Request, call_next):
        host = request.headers.get("host", "")
        origin = request.headers.get("origin")
        site = request.headers.get("sec-fetch-site")
        if not re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::\d{1,5})?", host, re.I):
            return Response(status_code=403)
        if request.url.path.startswith("/api/") and site in ("cross-site", "same-site"):
            return Response(status_code=403)
        if request.method != "GET" and (origin != "http://" + host or
                                        not request.headers.get("content-type", "").startswith("application/json")):
            return Response(status_code=403)
        if request.method == "POST":
            size = request.headers.get("content-length", "")
            limit=512_000 if request.url.path=="/api/attention" else 4096
            if not size.isdecimal() or len(size)>6 or int(size)>limit or request.headers.get("transfer-encoding"):
                return Response(status_code=413)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
        response.headers["Content-Security-Policy"] = POLICY
        response.headers["Cache-Control"] = "no-cache" if request.url.path.startswith("/assets/") else "private, no-store"
        return response

    if not STATIC.exists():
        raise RuntimeError("缺少投研页面")
    app.mount("/assets", StaticFiles(directory=STATIC), name="assets")
    previous = None

    @app.get("/")
    async def page(request: Request):
        if previous and "tab" in request.query_params:
            return previous()
        return FileResponse(STATIC / "index.html", media_type="text/html")

    @app.get("/api/ready")
    async def ready():
        return {"service": "ai-radar-finance", "version": 2, "legacy": bool(previous), "resident": desk.resident}

    @app.get("/api/profile")
    async def preferences():
        return {**settings, "legacy": bool(previous), "attention":book.public() if book else None}

    @app.post("/api/attention")
    async def subscriptions(plan:Subscriptions):
        if not book:
            return Response(status_code=404)
        try:
            book.replace(plan)
        except RuntimeError:
            return JSONResponse({"error":"另一页已更新关注，请重新读取后再修改。"},409)
        except (ValueError,OSError):
            return JSONResponse({"error":"关注未保存，请检查本机设置。"},422)
        desk.personalize(book.tracked())
        desk.alerts.kick()
        return {"revision":book.current.revision}

    @app.get("/api/notifications")
    async def notifications():
        if not desk.alerts:
            return {"running":False,"enabled":False}
        desk.alerts.check_setup()
        return desk.alerts.status()

    @app.post("/api/notifications")
    async def notify_options(settings:NotificationOptions):
        if not desk.alerts:
            return Response(status_code=404)
        try:
            desk.alerts.configure(settings.enabled,settings.quiet)
        except ValueError as exc:
            return JSONResponse({"error":str(exc)},409)
        return desk.alerts.status()

    @app.get("/api/snapshot")
    async def snapshot(after: str = Query("", max_length=60)):
        desk.touch()
        return JSONResponse(desk.snapshot(after))

    @app.post("/api/check")
    async def check():
        return {"started": desk.touch(), "running": len(desk.running), "at": milliseconds()}

    @app.get("/api/sources")
    async def stats():
        return {"sources": desk.health(), "usage": desk.gateway.history, "queries": desk.search_stats}

    @app.post("/api/tracking")
    async def tracking(data: Selections):
        if book:
            return {"count":len(book.tracked()),"cursor":desk.cursor,"upgrade":True}
        terms = [(clean(t.name, 50), t.scope) for t in data.terms]
        if any(len(name) < 2 for name, _ in terms):
            return JSONResponse({"error": "追踪词至少需要两个字"}, 422)
        desk.personalize(terms)
        return {"count": len(terms), "cursor": desk.cursor}

    @app.get("/api/live")
    async def stream(request: Request, after: str = Query("", max_length=60)):
        cursor = request.headers.get("last-event-id", "")[:60] or after

        async def events():
            nonlocal cursor
            yield "retry: 2500\n\n"
            while not await request.is_disconnected():
                desk.touch()
                if cursor != desk.cursor:
                    # Batch near-simultaneous completions for one browser paint.
                    await asyncio.sleep(.055)
                    snapshot = desk.snapshot(cursor)
                    cursor = snapshot["cursor"]
                    body = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"))
                    yield f"id: {cursor}\nevent: board\ndata: {body}\n\n"
                else:
                    change = desk.changed
                    try:
                        await asyncio.wait_for(change.wait(), 12)
                    except asyncio.TimeoutError:
                        yield f"event: pulse\ndata: {milliseconds()}\n\n"
        return StreamingResponse(events(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})

    @app.post("/api/research")
    async def research(payload: Search):
        query = clean(payload.query, 80)
        if len(query) < 2:
            return JSONResponse({"error": "请至少输入两个字"}, 422)
        try:
            return await desk.investigate(payload.kind, query)
        except Exception as exc:
            return JSONResponse({"error": error_type(exc).category}, 503)

    @app.post("/api/report/{ident}")
    async def document(ident: str, lookup: ReportLookup):
        if not re.fullmatch("[a-f0-9]{28}", ident) or not desk.online:
            return Response(status_code=404)
        try:
            if lookup.title and lookup.date:
                data = await desk.gateway.pdf(ident, title=clean(lookup.title), date=date_only(lookup.date, milliseconds()))
            else:
                data = await desk.gateway.pdf(ident)
        except Exception as exc:
            return JSONResponse({"error": error_type(exc).category}, 502)
        return Response(data, media_type="application/pdf",
                        headers={"Content-Disposition": 'inline; filename="research.pdf"'})

    return app
