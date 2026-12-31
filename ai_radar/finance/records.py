"""Untrusted source material becomes dated, attributable, plain-text records."""
from __future__ import annotations

import hashlib
import html
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

BJ = timezone(timedelta(hours=8))
DAY = 86_400_000
TAG = re.compile(r"<(?:/?[a-zA-Z][a-zA-Z0-9:-]*)(?:\s[^>]*)?/?>")
UNSAFE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]")
TRACKING = re.compile(r"^(?:utm_.+|from_source|spm|fbclid|gclid|s_cid)$", re.I)
SECRET = re.compile(r"^(?:access_token|auth_token|authorization|api[_-]?key|token|cookie|password|x-amz-signature)$", re.I)


def clean(value: Any, size: int = 400) -> str:
    if not isinstance(value, str):
        return ""
    text = TAG.sub(" ", html.unescape(value[:16_000]))
    return " ".join(UNSAFE.sub("", text).split())[:size].strip()


def link(value: Any, host: str = "") -> str:
    if not isinstance(value, str) or len(value) > 3000 or re.search(r"[\s\\\x00-\x1f]", value):
        return ""
    try:
        parts = urlsplit(value)
        if (parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None
                or parts.password is not None or parts.port not in (None, 80, 443)
                or (host and (parts.hostname != host or parts.scheme != "https"))
                or any(SECRET.match(k) for k, _ in parse_qsl(parts.query, keep_blank_values=True))):
            return ""
    except (ValueError, UnicodeError):
        return ""
    return value


def canonical(url: str) -> str:
    parsed = urlsplit(url)
    params = [(k, v) for k, v in parse_qsl(parsed.query, keep_blank_values=True) if not TRACKING.match(k)]
    return urlunsplit((parsed.scheme, parsed.netloc.lower(), parsed.path, urlencode(params), parsed.fragment))


def digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:28]


def day(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, BJ).date().isoformat()


def instant(value: Any, now: int, *, local: bool = False) -> int | None:
    """Only explicit instants. A source date alone is not midnight."""
    try:
        if isinstance(value, int) and not isinstance(value, bool):
            result = value
        elif isinstance(value, str) and len(value.strip()) > 10:
            stamp = datetime.fromisoformat(value.strip())
            if not stamp.tzinfo:
                if not local:
                    return None
                stamp = stamp.replace(tzinfo=BJ)
            result = int(stamp.timestamp() * 1000)
        else:
            return None
        return result if 946_684_800_000 <= result <= now else None
    except (ValueError, OSError, OverflowError, TypeError):
        return None


def date_only(value: Any, now: int) -> str:
    if isinstance(value, str) and re.fullmatch(r"\d{4}-\d\d-\d\d", value):
        try:
            if "2000-01-01" <= value <= day(now) and datetime.fromisoformat(value):
                return value
        except ValueError:
            pass
    return ""


def item(channel: str, kind: str, title: str, publisher: str, url: str, now: int,
         *, at: int | None = None, date: str = "", detected: int | None = None,
         summary: str = "", tags: list | tuple = (), markets: list | tuple = (),
         ref: str = "", precision: str = "second", provider: str = "", featured: bool = False,
         reason: str = "", lookup: str = "", attachment: bool = False, source_count: int = 0) -> dict | None:
    title, publisher, url = clean(title), clean(publisher, 120), link(url)
    at, date, detected = instant(at, now), date_only(date, now), instant(detected, now)
    if not title or not publisher or not (at or date or detected) or not (url or ref):
        return None
    if not url and not lookup and not attachment:
        return None
    if at:
        date = day(at)
    # Keep corrections with changed headlines. Never strip digits, +/- or denial words.
    topic = unicodedata.normalize("NFKC", title).casefold().strip()
    uid = digest("|".join((channel, ref or canonical(url), date, topic)))
    summary = clean(summary, 1050)
    markers = list(dict.fromkeys(clean(s, 50) for s in tags if clean(s, 50)))[:24]
    return {
        "id": uid, "channel": channel, "kind": kind, "title": title, "source": publisher, "url": url,
        "summary": summary if summary != title else "", "tags": markers, "markets": list(dict.fromkeys(markets)),
        "published": at, "date": date, "precision": precision if at else ("day" if date else "unknown"),
        "detected": detected, "seen": now, "provider": link(provider, "aihot.news"),
        "featured": bool(featured), "reason": clean(reason, 360), "lookup": link(lookup),
        "pdf": bool(attachment), "sourceCount": source_count,
    }


class SourceError(Exception):
    """Messages are compiled locally. Never forward upstream errors, headers or response bodies."""

    def __init__(self, category: str, delay: int = 0):
        self.category = category
        self.delay = delay
        super().__init__(category)


def batch(rows: list, convert, *, strict: bool = True) -> tuple[list[dict], int]:
    if not isinstance(rows, list):
        raise SourceError("格式异常")
    found: dict[str, dict] = {}
    skipped = 0
    for raw in rows:
        try:
            story = convert(raw) if isinstance(raw, dict) else None
        except (TypeError, AttributeError, IndexError, ValueError, KeyError, OverflowError):
            story = None
        if story:
            found.setdefault(story["id"], story)
        else:
            skipped += 1
    if rows and not found and strict:
        raise SourceError("没有可核对的条目")
    return list(found.values()), skipped
