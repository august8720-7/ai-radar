"""Transport shared by the desk and on-demand research, with isolated provider budgets."""
from __future__ import annotations

import asyncio
import json
import re
import time
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timezone, timedelta
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

import httpx

from . import public
from .records import BJ, DAY, SourceError, digest


def milliseconds():
    return time.time_ns() // 1_000_000


def retry_after(value: str):
    if value.isascii() and value.isdecimal() and len(value) < 10:
        return int(value)
    try:
        return max(0, int((parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds()) + 1)
    except (ValueError, TypeError, OverflowError):
        return 0


def age(headers):
    numbers = re.findall(r'(?:^|,)\s*(?:s-)?max-age\s*=\s*"?(\d{1,8})', headers.get("cache-control", ""), re.I)
    return max(map(int, numbers), default=0)


@dataclass(frozen=True)
class Source:
    key: str
    title: str
    group: str
    interval: int
    limit: int
    detail: str
    query: str = ""
    scope: str = "title"


def tracked_source(name: str, scope: str = "title"):
    title = scope == "title"
    info = "标题" if title else "摘要和标签"
    return Source("focus-" + digest(scope + ":" + name.casefold()), name + " · 主动追踪", "自选",
                  180, 90, f"按{info}补查 AIHOT 近七天动态，保留标题、摘要或标签可核对的条目", name, scope)


def source_list(focus=()):
    sources = [
        Source("sina", "新浪财经 · 7×24", "快讯", 20, 800, "最近 50 条，按创建时间，断档时最多补两页"),
        Source("wire", "新浪财经 · 滚动新闻", "快讯", 45, 1800, "最近 50 条滚动新闻，按来源创建时间"),
        Source("aihot", "AIHOT · 全部动态", "科技", 60, 800, "按最新收录追踪，展示原文时间"),
        Source("east", "东方财富 · A 股", "公告", 90, 700, "最近 100 项中的上市公司公告，按平台展示时间，断档时最多补两页"),
        Source("hkex", "披露易 · 港股主板", "公告", 90, 1500, "港交所主板最新一页，断档时最多补两页，直接链接原件"),
        Source("reports", "东方财富 · 机构研报", "研报", 300, 300, "近七天的公开个股报告目录，仅链接到原站"),
        Source("selected", "AIHOT · 精选", "科技", 300, 140, "近七天最新一页，附推荐理由"),
        Source("hot", "AIHOT · 热点", "科技", 300, 15, "按上游热点榜排序，最新进展时间不作首发时间"),
    ]
    for name in dict.fromkeys(focus):
        if 2 <= len(name) <= 50:
            sources.append(tracked_source(name))
    for key, (name, _, _) in public.FEEDS.items():
        sources.append(Source(key, name, "政策" if key == "fed" else "科技",
                              600 if key == "fed" else 900, 35, "官方订阅，最近 35 条"))
    for org in public.MODEL_ORGS:
        sources.append(Source("hf-" + org, org + " · 模型仓库", "模型", 900, 20,
                              "Hugging Face 公开模型仓库，按创建时间"))
    return sources


@dataclass
class Result:
    rows: list[dict] = field(default_factory=list)
    skipped: int = 0
    more: bool = False
    same: bool = False
    max_age: int = 0
    headers: dict = field(default_factory=dict)
    remaining: tuple[dict, ...] = ()


class BaseGateway:
    """Fixed endpoints only. A request never inherits another provider's headers or cookies."""

    def __init__(self, client: httpx.AsyncClient | None = None, spacing: float = 3.0):
        self.client = client or httpx.AsyncClient(
            follow_redirects=False, timeout=httpx.Timeout(12.0, connect=6.0),
            limits=httpx.Limits(max_connections=16, max_keepalive_connections=12, keepalive_expiry=45),
        )
        self.spacing = spacing
        self.locks = defaultdict(asyncio.Lock)
        self.next_start = defaultdict(float)
        self.paused = {}
        self.refs: dict[str, tuple[str, str]] = {}
        self.calls = defaultdict(int)
        self.history = {}
        self.hk_codes = {}
        self.hk_until = 0

    async def close(self):
        await self.client.aclose()

    def defer(self, service: str, error: SourceError):
        if error.category in {"限流", "权限不足"}:
            self.paused[service] = milliseconds() + max(120, error.delay) * 1000

    async def request(self, url: str, *, method="GET", params=None, headers=None, data=None,
                      service="", tool="", ceiling=5_500_000):
        service = service or urlsplit(url).hostname
        # Cooldowns apply to requests waiting in the same host queue.
        async with self.locks[service]:
            now = milliseconds()
            if self.paused.get(service, 0) > now:
                raise SourceError("等待来源恢复", (self.paused[service] - now) // 1000 + 1)
            wait = self.next_start[service] - time.monotonic()
            if wait > 0:
                await asyncio.sleep(wait)
            self.next_start[service] = time.monotonic() + self.spacing
            request = self.client.build_request(
                method, url, params=params, json=data,
                headers={"User-Agent": "ai-radar/1.0 (+https://github.com/august8720-7/ai-radar)",
                         "Accept-Encoding": "gzip, deflate", **(headers or {})},
            )
            request.headers.pop("cookie", None)
            channel = tool or service
            self.calls[channel] += 1
            status = "连接失败"
            try:
                async with asyncio.timeout(36 if ceiling > 6_000_000 else 16):
                    response = await self.client.send(request, stream=True, follow_redirects=False)
                    try:
                        code = response.status_code
                        status = str(code)
                        if code == 304:
                            return b"", response.headers, True
                        if code in (429, 503, 401, 403, 555):
                            delay = max(retry_after(response.headers.get("retry-after", "")),
                                        1800 if code in (401, 403, 555) else 120)
                            self.paused[service] = milliseconds() + delay * 1000
                            msg = {429: "限流", 503: "服务繁忙"}.get(code, "权限不足")
                            raise SourceError(msg, delay)
                        if code != 200:
                            raise SourceError("服务异常" if code >= 500 else "访问失败")
                        body = bytearray()
                        async for chunk in response.aiter_bytes(chunk_size=64 * 1024):
                            if len(body) + len(chunk) > ceiling:
                                raise SourceError("内容超出限制")
                            body.extend(chunk)
                        return bytes(body), response.headers, False
                    finally:
                        await response.aclose()
            except (httpx.TimeoutException, TimeoutError):
                status = "请求超时"
                raise SourceError(status) from None
            except httpx.HTTPError:
                raise SourceError("连接失败") from None
            finally:
                self.history[channel] = {"at": milliseconds(), "status": status, "requests": self.calls[channel]}

    async def issuer(self, query: str, now: int):
        """Supplement search fragments with the issuer's own list. Never guess a PDF name."""
        market, code = public.symbol(query)
        if market == "hk":
            async with self.locks["hk-code-index"]:
                if now >= self.hk_until:
                    body, _, _ = await self.request(public.HK_STOCKS, tool="hk-stocks")
                    self.hk_codes = public.hk_stock_index(json.loads(body))
                    self.hk_until = now + DAY
            candidates = self.hk_codes.get(code, set())
            if len(candidates) != 1:
                raise SourceError("未唯一匹配港股代码")
            end = datetime.fromtimestamp(now / 1000, BJ).date()
            params = {"sortDir": 0, "sortByOptions": "DateTime", "category": 0, "market": "SEHK",
                      "stockId": next(iter(candidates)), "documentType": -1, "fromDate": (end-timedelta(days=45)).strftime("%Y%m%d"),
                      "toDate": end.strftime("%Y%m%d"), "title": "", "searchType": 1, "t1code": -2,
                      "t2Gcode": -2, "t2code": -2, "rowRange": 100, "lang": "zh"}
            body, _, _ = await self.request(public.HK_SEARCH, params=params, tool="hk-disclosures")
            data = json.loads(body)
            return Result(*public.hk_history(data, code, milliseconds()), more=bool(data.get("hasNextRow")))
        url, params = public_request("east")
        body, _, _ = await self.request(url, params={**params, "stock_list": code}, tool="cn-disclosures")
        rows, skipped = public.cn_disclosure(json.loads(body), milliseconds(), code)
        return Result([r for r in rows if r["published"] >= now - 45 * DAY], skipped, more=len(rows) == 100)

def public_request(key: str):
    if key == "sina":
        return public.SINA, {"zhibo_id": 152, "page": 1, "page_size": 50}
    if key == "east":
        return public.EAST, {"client_source": "web", "sr": -1, "page_size": 100, "page_index": 1, "ann_type": "A"}
    if key == "hkex":
        return public.HKEX, {}
    if key in {"aihot", "selected"}:
        return public.AIHOT + "items", {"mode": "all" if key == "aihot" else "selected",
                                        "window": "24h" if key == "aihot" else "7d",
                                        "limit": 100, "by": "timeline"}
    if key == "hot":
        return public.AIHOT + "hot-topics", {}
    if key in public.FEEDS:
        return public.FEEDS[key][1], {}
    if key.startswith("hf-") and key[3:] in public.MODEL_ORGS:
        return public.HF, {"author": key[3:], "sort": "createdAt", "direction": -1, "limit": 20}
    raise SourceError("未知渠道")
