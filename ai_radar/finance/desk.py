"""One local board for all tabs. Independent refresh, bounded replay and cold-start cache."""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import time
from math import ceil
from statistics import median
from collections import deque
from pathlib import Path

from .network import Gateway, Result, Source, milliseconds, tracked_source
from .records import SourceError, day, digest

SCHEMA = 1
MAX_HISTORY = 128
NETWORK_ERRORS = frozenset({"连接失败","请求超时"})


def retry_delay(source, failures, error):
    """A missing transport reply is not a quota decision. Always preserve explicit provider waits."""
    if error.category in NETWORK_ERRORS:
        normal = min(180, max(30, min(source.interval, 60)) * 2 ** (failures - 1))
    else:
        normal = min(3600, max(30, source.interval) * 2 ** (failures - 1))
    return max(error.delay, normal)


def blank():
    return dict(checked=0, success=0, due=0, error="", failures=0, duration=0,
                fetched=0, new=0, skipped=0, more=False, same=False, latest=0,
                requests=0, cached=0, samples=[], gap=False, backfilled=0, pace=0)


def polling_interval(source: Source, records, now: int):
    """Tighten only active, timestamped market feeds. Old backfills cannot trigger a burst."""
    faster = {"sina": 10, "wire": 15}.get(source.key)
    if not faster:
        return source.interval
    flashes = recent = 0
    for row in records:
        published = row.get("published") or 0
        if row.get("precision") == "second" and 0 <= now - published < 90_000:
            recent += 1
            flashes += row.get("kind") == "flash"
            if flashes >= 2 or recent >= 5:
                return min(faster, source.interval)
    return source.interval


def error_type(exc: Exception):
    if isinstance(exc, SourceError):
        return exc
    if isinstance(exc, (ValueError, TypeError, KeyError, AttributeError, IndexError, OverflowError)):
        return SourceError("格式异常")
    if isinstance(exc, TimeoutError):
        return SourceError("请求超时")
    return SourceError("读取失败")


def percentile(values, p):
    if not values:
        return None
    return median(values) if p == .5 else sorted(values)[ceil(len(values) * p) - 1]


def order(row):
    if row["kind"] == "report":
        return row["date"], row.get("catalogRank", 0), row["seen"]
    value = row["published"] or row["detected"] or row["seen"]
    return day(value), value, row["seen"]


def archive_write(file: Path, data: dict):
    file.parent.mkdir(parents=True, exist_ok=True)
    temp = file.with_suffix(".writing")
    with temp.open("w", encoding="utf-8") as output:
        json.dump(data, output, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        output.flush()
    os.replace(temp, file)


class Desk:
    def __init__(self, gateway: Gateway, sources: list[Source], cache: Path | None = None, *, online=True):
        self.gateway = gateway
        self.sources = {s.key: s for s in sources}
        self.state = {k: blank() for k in self.sources}
        self.buckets = {k: {} for k in self.sources}
        self.cache, self.online = cache, online
        self.resident = False
        self.alerts = None
        self.cache_problem = ""
        self.instance = secrets.token_hex(8)
        self.version = 0
        self.journal = deque(maxlen=MAX_HISTORY)
        self.changed = asyncio.Event()
        self.running = {}
        self.last_reader = 0.0
        self.pump = self.saver = None
        self.dirty = self.saving_content = False
        self.last_flush = 0.0
        self.research: dict[str, tuple[int, dict]] = {}
        self.search_jobs = {}
        self.search_stats = {}
        self._restore()

    def _restore(self):
        if not self.cache or not self.cache.is_file():
            return
        try:
            if self.cache.stat().st_size > 42_000_000:
                raise ValueError
            data = json.loads(self.cache.read_text("utf-8"))
            if data["schema"] != SCHEMA:
                raise ValueError
            now = milliseconds()
            for key in self.sources:
                group = data["groups"].get(key)
                if not group:
                    continue
                base = blank()
                base.update(group["state"])
                if not isinstance(base["due"], (int, float)) or not isinstance(base["samples"], list):
                    raise ValueError
                if base["error"] in NETWORK_ERRORS and not base.get("providerWait"):
                    delay = retry_delay(self.sources[key],max(1,base["failures"]),SourceError(base["error"]))
                    base["due"] = min(base["due"],base["checked"]+delay*1000)
                if key == "reports" and not base["error"]:
                    # Download identifiers live only in RAM and must be obtained again.
                    base["due"] = 0
                current = {}
                for row in group["rows"]:
                    if row.get("channel") != key or not row.get("title") or not row.get("id"):
                        raise ValueError
                    if (row["published"] or row["seen"]) > now or row["date"] > day(now):
                        continue
                    current[row["id"]] = row
                self.buckets[key] = current
                self.state[key] = base
            self.gateway.paused.update({k: t for k, t in data.get("paused", {}).items() if t > now})
        except (ValueError, KeyError, TypeError, OSError, AttributeError):
            self.cache_problem = "本机缓存异常，正在重新取数。"
            for key in self.sources:
                self.state[key], self.buckets[key] = blank(), {}

    def packed(self):
        return {"schema": SCHEMA, "paused": dict(self.gateway.paused),
                "groups": {key: {"state": state.copy(), "rows": list(self.buckets[key].values())}
                           for key, state in self.state.items()}}

    async def flush(self):
        if not self.cache or not self.dirty:
            return
        self.dirty = self.saving_content = False
        try:
            await asyncio.to_thread(archive_write, self.cache, self.packed())
            self.last_flush = time.monotonic()
            if self.cache_problem:
                self.cache_problem = ""
                self.signal()
        except (OSError, ValueError, TypeError):
            self.cache_problem = "缓存未能保存，关闭服务前请保留需要的原文。"
            self.dirty = True
            self.signal()

    async def save_loop(self):
        while True:
            await asyncio.sleep(3)
            if self.saving_content or time.monotonic()-self.last_flush >= 120:
                await self.flush()

    async def start(self):
        if self.alerts:
            await self.alerts.start([row for group in self.buckets.values() for row in group.values()])
        if self.online:
            self.pump = asyncio.create_task(self.poll())
        if self.cache:
            self.saver = asyncio.create_task(self.save_loop())

    async def stop(self):
        tasks = [self.pump, self.saver, *self.running.values(), *self.search_jobs.values()]
        tasks = [t for t in tasks if t]
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self.alerts:
            await self.alerts.stop()
        await self.flush()
        await self.gateway.close()

    def touch(self):
        self.last_reader = time.monotonic()
        return self.check_due()

    def personalize(self, selections):
        """The browser sends only the explicitly enabled search terms, not its reading history."""
        wanted = {spec.key: spec for name, scope in selections if name
                  for spec in (tracked_source(name, scope),)}
        current = {k for k, source in self.sources.items() if source.query}
        if wanted.keys() == current:
            return
        removed = []
        for key in current - wanted.keys():
            if key in self.running:
                self.running[key].cancel()
            removed.extend(self.buckets.pop(key))
            self.sources.pop(key)
            self.state.pop(key)
        for key, spec in wanted.items():
            if key not in current:
                self.sources[key] = spec
                self.buckets[key] = {}
                self.state[key] = blank()
        self.dirty = True
        self.signal(removed=removed)

    async def poll(self):
        while True:
            if self.resident or (self.last_reader and time.monotonic() - self.last_reader < 32):
                self.check_due()
            await asyncio.sleep(.5)

    def check_due(self):
        if not self.online:
            return 0
        count, now = 0, milliseconds()
        for key, source in self.sources.items():
            if key in self.running or now < self.state[key]["due"]:
                continue
            self.running[key] = asyncio.create_task(self.update(source))
            count += 1
        return count

    def merge(self, source: Source, result: Result, now: int, *, backfill=False):
        key = source.key
        state = self.state[key]
        old = self.buckets[key]
        replace = key in ("hot", "trend")
        current = {} if replace else old.copy()
        new = []
        added, matched = 0, 0
        ages = list(state["samples"])
        # Do not measure startup/backfill, date-only records or a wake-up after a long sleep.
        last_interval = state.get("pace") or source.interval
        continuous = state["success"] and now - state["success"] <= last_interval * 1500 + 10_000
        for row in result.rows:
            ident = row["id"]
            if ident in old:
                first = old[ident]
                row = {**row, "seen": first["seen"]}
                if first.get("live"):
                    row["live"] = True
                if key == "trend":
                    row["detected"] = first["detected"]
                if first["url"] and not row["url"]:
                    row.update(url=first["url"], lookup="")
                matched += 1
            else:
                added += 1
                if continuous and not backfill and row["published"]:
                    row = {**row, "live": True}
                    if row["precision"] == "second":
                        ages.append(max(0, now - row["published"]))
            current[ident] = row
            if old.get(ident) != row:
                new.append(row)

        if len(current) > source.limit:
            current = {r["id"]: r for r in sorted(current.values(), key=order, reverse=True)[:source.limit]}
        new = [r for r in new if r["id"] in current]
        removed = list(old.keys() - current.keys())
        self.buckets[key] = current
        state.update(fetched=(state["fetched"] if backfill else 0) + len(result.rows),
                     skipped=(state["skipped"] if backfill else 0) + result.skipped, more=result.more,
                     latest=max((r["published"] or 0 for r in current.values()), default=0),
                     samples=ages[-120:], new=added + (state["new"] if backfill else 0),
                     backfilled=(state["backfilled"] + added) if backfill else 0,
                     gap=bool(result.more and not replace and (state["gap"] if backfill else old and not matched)))
        state.update(result.headers)
        return new, removed

    async def update(self, source: Source):
        key = source.key
        state = self.state[key]
        start = milliseconds()
        new, removed = [], []
        # Preserve the old edition as an anchor. A duplicate of the *new* first
        # page caused by a shifting catalogue is not evidence of continuity.
        anchors = set(self.buckets[key])
        previous_gap = state["gap"]
        plans = ()
        state["requests"] += 1
        try:
            async with asyncio.timeout(75):
                result = await self.gateway.fetch(source, state.copy())
            now = milliseconds()
            if not result.same:
                new, removed = self.merge(source, result, now)
                if result.remaining:
                    if key not in {"sina", "east", "hkex", "reports"}:
                        plans = result.remaining
                    elif result.more and anchors and (state["gap"] or previous_gap):
                        anchors.difference_update(r["id"] for r in result.rows)
                        if anchors:
                            plans = result.remaining
                            state["gap"] = True
            elif not state["success"]:
                raise SourceError("缓存未就绪")
            else:
                state["cached"] += 1
                state["new"] = 0
            pace = polling_interval(source, self.buckets[key].values(), now)
            state.update(success=now, error="", same=result.same, failures=0, pace=pace,providerWait=False,
                         due=max(now + 1000, start + pace * 1000, now + result.max_age * 1000))
        except Exception as exc:
            err = error_type(exc)
            now = milliseconds()
            failures = min(9, state["failures"] + 1)
            delay = retry_delay(source,failures,err)
            state.update(error=err.category, failures=failures, due=now + 1000 * delay, new=0, same=False,
                         pace=0,providerWait=bool(err.delay))
        finally:
            self.running.pop(key, None)
        state.update(checked=now, duration=now - start)
        self.dirty = True
        self.signal(new, removed)
        if new and self.alerts:
            self.alerts.offer(new)
        if not state["error"] and plans:
            self.running[key] = asyncio.create_task(self.fill_gap(source, plans, anchors))

    async def fill_gap(self, source: Source, remaining, anchors):
        key = source.key
        state = self.state[key]
        try:
            for params in remaining:
                state["requests"] += 1
                async with asyncio.timeout(38):
                    page = await self.gateway.backfill(params)
                joined = any(r["id"] in anchors for r in page.rows)
                delta = self.merge(source, page, milliseconds(), backfill=True)
                if joined:
                    state["gap"] = False
                self.signal(*delta)
                if self.alerts and delta[0]:
                    self.alerts.offer(delta[0])
                if joined or not page.more:
                    break
        except Exception as exc:
            err = error_type(exc)
            state.update(error="补查" + err.category, gap=True,
                         due=max(state["due"], milliseconds() + 1000 * max(60, err.delay)))
        finally:
            self.running.pop(key, None)
            self.dirty = True
            self.signal()

    def signal(self, rows=(), removed=()):
        if rows or removed or self.gateway.paused:
            self.saving_content = True
        self.version += 1
        self.journal.append((self.version, [r["id"] for r in rows], list(removed)))
        self.changed.set()
        self.changed = asyncio.Event()

    def health(self):
        result = []
        for key, spec in self.sources.items():
            state = self.state[key]
            samples = state["samples"]
            info = {k: state[k] for k in blank() if k != "samples"}
            result.append({**info, "id": key, "name": spec.title, "interval": state["pace"] or spec.interval,
                           "baseline": spec.interval,
                           "group": spec.group, "detail": spec.detail,
                           "query": spec.query, "scope": spec.scope,
                           "busy": key in self.running, "count": len(self.buckets[key]),
                           "p50": percentile(samples, .5), "p90": percentile(samples, .9) if len(samples) >= 10 else None,
                           "lastLag": samples[-1] if samples else None, "n": len(samples)})
        return result

    @property
    def cursor(self):
        return f"{self.instance}.{self.version}"

    def snapshot(self, after: str = ""):
        full = True
        changed, dropped = set(), set()
        if after.startswith(self.instance + ".") and after[len(self.instance) + 1:].isdigit():
            pos = int(after[len(self.instance) + 1:])
            if self.version - len(self.journal) <= pos <= self.version:
                full = False
                for v, additions, removals in self.journal:
                    if v > pos:
                        changed.difference_update(removals)
                        dropped.update(removals)
                        changed.update(additions)
                        dropped.difference_update(additions)
        rows = [r for bucket in self.buckets.values() for ident, r in bucket.items() if full or ident in changed]
        service = None
        if self.alerts:
            status = self.alerts.status()
            service = {k:v for k,v in status.items() if k != "recent"}
            service["revision"] = self.alerts.focus.current.revision
        return {"cursor": self.cursor, "full": full, "rows": rows, "removed": sorted(dropped),
                "resident":self.resident,"service":service,
                "sources": self.health(), "at": milliseconds(), "warning": self.cache_problem,
                "online": self.online}

    async def investigate(self, kind, query):
        if not self.online:
            raise SourceError("离线模式")
        key = digest(kind + "|" + query.casefold())
        old = self.research.get(key)
        if old and milliseconds() < old[0]:
            self.search_stats.setdefault(kind, {"requests": 0, "cached": 0})["cached"] += 1
            return {**old[1], "cached": True}
        if key not in self.search_jobs:
            if len(self.search_jobs) >= 10:
                raise SourceError("查询繁忙", 5)
            task = asyncio.create_task(self._lookup(key, kind, query))
            self.search_jobs[key] = task
            task.add_done_callback(lambda _: self.search_jobs.pop(key, None))
        return await asyncio.shield(self.search_jobs[key])

    async def _lookup(self, key, kind, query):
        stat = self.search_stats.setdefault(kind, {"requests": 0, "cached": 0})
        stat["requests"] += 1
        try:
            async with asyncio.timeout(50):
                result = await self.gateway.research(kind, query)
            data = {"rows": result.rows, "skipped": result.skipped, "error": "", "at": milliseconds(),
                    "more": result.more}
            lifetime = 90
        except Exception as exc:
            err = error_type(exc)
            data = {"rows": [], "skipped": 0, "error": err.category, "at": milliseconds()}
            lifetime = max(20, err.delay)
        stat.update(at=data["at"], error=data["error"])
        self.research[key] = (milliseconds() + 1000 * lifetime, data)
        if len(self.research) > 80:
            self.research.pop(next(iter(self.research)))
        return data
