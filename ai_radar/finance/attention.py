"""Local subscriptions shared by all tabs and the resident reader. No credentials here."""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Term = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]


class Topic(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    id: str = Field(pattern=r"^[a-zA-Z0-9_:-]{1,128}$")
    name: Term
    kind: Literal["person", "company", "model", "theme"]
    aliases: list[Term] = Field(default_factory=list, max_length=32)
    context: list[Term] = Field(default_factory=list, max_length=32)
    reject: list[Term] = Field(default_factory=list, max_length=32)
    ticker: str = Field("", max_length=32)
    term: str = Field("", max_length=50)
    scope: Literal["title", "content"] = "title"
    pinned: bool = False
    disabled: bool = False
    tracking: bool = False

    @field_validator("name","term","ticker")
    @classmethod
    def plain(cls, value):
        if any(ord(c)<32 for c in value) or re.search(r"<[^>]+>",value):
            raise ValueError("invalid watch text")
        return value

    @model_validator(mode="after")
    def valid_tracking(self):
        if self.tracking and not self.disabled and not 2 <= len(self.term or self.name) <= 50:
            raise ValueError("invalid tracking query")
        return self


class Subscriptions(BaseModel):
    model_config = ConfigDict(extra="forbid")
    revision: int = Field(ge=0)
    items: list[Topic] = Field(max_length=350)
    muted: list[Term] = Field(default_factory=list, max_length=64)
    ignoreExclude: bool = False

    @model_validator(mode="after")
    def bounded(self):
        if len({x.id for x in self.items}) != len(self.items):
            raise ValueError("duplicate subscription")
        if sum(x.tracking and not x.disabled for x in self.items) > 8:
            raise ValueError("too many direct lookups")
        return self


def write_local(file: Path, obj: dict):
    file.parent.mkdir(parents=True, exist_ok=True)
    temp = file.with_suffix(file.suffix + ".writing")
    block = json.dumps(obj, ensure_ascii=False, separators=(",",":"),allow_nan=False)
    with temp.open("w", encoding="utf8") as output:
        output.write(block)
        output.flush()
        os.fsync(output.fileno())
    os.replace(temp,file)


def read_local(file: Path):
    if file.stat().st_size > 3_000_000:
        raise ValueError("oversized local settings")
    obj = json.loads(file.read_text("utf-8-sig"))
    if not isinstance(obj,dict):
        raise ValueError("invalid local settings")
    return obj


class Attention:
    """A revision prevents a stale or newly opened browser from resetting the alert list."""

    def __init__(self, base: dict, directory: Path):
        self.file = directory / "attention.json"
        self.base = {item["id"]: item for item in base["watch"]}
        self.exclude = base["exclude"]
        self.error = ""
        defaults = []
        for w in self.base.values():
            fields = {k:v for k,v in w.items() if k in Topic.model_fields}
            fields.update(scope="content" if w["kind"]=="person" else "title",
                          tracking=bool(w.get("ticker")) and sum(e.tracking for e in defaults)<8)
            defaults.append(Topic.model_validate(fields))
        self.current = Subscriptions(revision=0,items=defaults)
        if self.file.exists():
            try:
                loaded = Subscriptions.model_validate(read_local(self.file))
                self.validate(loaded)
                self.current = loaded
            except (ValueError, OSError, TypeError):
                self.error = "后台关注文件无法读取，已暂停飞书。请核对本机关注设置。"

    def validate(self, plan: Subscriptions):
        for w in plan.items:
            if w.id in self.base and self.base[w.id]["kind"] == w.kind:
                continue
            if not w.id.startswith(("legacy:", "custom:")):
                raise ValueError("unexpected subscription identity")
        if self.base.keys() - {w.id for w in plan.items}:
            raise ValueError("missing configured subscriptions")

    def replace(self, plan: Subscriptions):
        if self.error:
            raise ValueError("invalid local file")
        if plan.revision != self.current.revision:
            raise RuntimeError("conflicting revision")
        self.validate(plan)
        if plan.model_dump()==self.current.model_dump():
            return
        updated = plan.model_copy(update={"revision":plan.revision + 1})
        write_local(self.file,updated.model_dump())
        self.current = updated

    def tracked(self):
        return [(w.term or w.name,w.scope) for w in self.current.items if w.tracking and not w.disabled]

    def matching(self):
        return {
            "watch":[{**self.base.get(w.id,{}),**w.model_dump()} for w in self.current.items],
            "muted": self.current.muted,
            "exclude": [] if self.current.ignoreExclude else self.exclude,
        }

    def public(self):
        return {**self.current.model_dump(),"error":self.error}
