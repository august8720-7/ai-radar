"""Signed Feishu custom-bot delivery. The endpoint and signing material never leave the process."""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import re
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import httpx

from .network import retry_after
from .records import BJ, clean, link

URL = re.compile(r"https://open\.feishu\.cn/open-apis/bot/v2/hook/[A-Za-z0-9_-]{16,128}")
KEYS = ("FEISHU_WEBHOOK_URL", "FEISHU_SIGNING_SECRET")


def _credentials(root: Path, additional: str = ""):
    """Resolve both values from a single origin. Only these two project variables are read."""
    process = tuple(os.environ.get(name, "").strip() for name in KEYS)
    if any(process):
        return process
    candidates = [root / ".env", root / ".runtime" / ".env"]
    if additional and Path(additional).is_absolute():
        candidates.append(Path(additional))
    for path in candidates:
        try:
            if not path.is_file() or path.stat().st_size > 65536:
                continue
            values = {}
            with path.open(encoding="utf-8-sig") as src:
                for line in src:
                    key, _, value = line.strip().removeprefix("export ").partition("=")
                    if key.strip() in KEYS:
                        values[key.strip()] = value.split(" #",1)[0].strip().strip("'\"")
            if values:
                return tuple(values.get(name, "") for name in KEYS)
        except (OSError, UnicodeError):
            continue
    return ("","")


def signed_payload(text: str, secret: str, now: int):
    stamp = str(now)
    encoded = f"{stamp}\n{secret}".encode()
    signature = base64.b64encode(hmac.new(encoded, b"", hashlib.sha256).digest()).decode("ascii")
    return {"msg_type":"text", "content":{"text":text}, "timestamp":stamp, "sign":signature}


@dataclass(frozen=True)
class Result:
    state: str
    reason: str
    retry: int = 0


def verdict(response: httpx.Response):
    if response.status_code == 429:
        return Result("retry","飞书限流",max(60, retry_after(response.headers.get("retry-after",""))))
    if response.status_code >= 500 or response.status_code == 408:
        return Result("uncertain","飞书未明确返回结果，请到群内核对")
    try:
        body = response.json()
        if not isinstance(body,dict):
            raise ValueError
        code = body.get("code", body.get("StatusCode"))
        if isinstance(code,bool) or not isinstance(code,(int,str)) or not str(code).lstrip("-").isdigit():
            raise ValueError
        code = int(code)
    except (ValueError,TypeError,UnicodeError):
        return Result("uncertain","没有明确的飞书回执，请到群内核对")
    if code == 0 and 200 <= response.status_code < 300:
        return Result("sent","飞书已接收")
    if code in (11232,99991400):
        return Result("retry","飞书限流",max(60, retry_after(response.headers.get("retry-after",""))))
    reasons = {9499:"消息格式未被接受",19001:"机器人地址不可用",19007:"机器人已停用",
               19021:"签名或本机时间有误",19022:"当前网络不在机器人允许范围",19024:"机器人关键词未匹配"}
    return Result("failed",reasons.get(code,"飞书明确拒收，请检查机器人设置"))


def safe_text(value: str, size: int):
    text = clean(value,size)
    text = re.sub(r"(?:https?://|www\.)\S+", "", text, flags=re.I)
    return text.replace("@","＠").replace("<","＜").replace(">","＞").strip()


def format_message(entry: dict):
    row = entry["row"]
    origin = link(row["url"])
    if not origin or len(origin)>1800:
        raise ValueError("missing original")
    label = {"created":"仓库创建","display":"平台展示","minute":"来源发布"}.get(row["precision"],"来源发布")
    stamp = datetime.fromtimestamp(row["published"]/1000,BJ).strftime("%m-%d %H:%M" if row["precision"]=="minute" else "%m-%d %H:%M:%S")
    subjects = "、".join(safe_text(s,48) for s in entry["subject"][:4])
    lines = [f"【投研雷达 · {safe_text(entry['label'],28)}】", safe_text(row["title"],300),
             f"命中关注  {subjects}",f"{safe_text(row['source'],70)}  ·  {label} {stamp}（北京）",origin]
    if row.get("provider") and link(row["provider"],"aihot.news"):
        lines.append("AIHOT 收录  "+row["provider"])
    if row["precision"]=="created":
        lines.append("仅代表仓库创建，正式发布时间以官方公告为准。")
    return "\n".join(lines)


class Feishu:
    def __init__(self, root: Path, credential_file: str = "", *, transport=None):
        self.root = root
        self.location = credential_file
        self.transport = transport

    def status(self):
        address, secret = _credentials(self.root, self.location)
        if not address or not secret:
            return "缺少机器人地址或签名"
        if not URL.fullmatch(address):
            return "机器人地址格式错误"
        return ""

    async def send(self, entry: dict):
        try:
            address, secret = _credentials(self.root, self.location)
            if not URL.fullmatch(address) or not secret:
                return Result("failed","机器人地址或签名不可用")
            payload = signed_payload(format_message(entry), secret, int(time.time()))
        except (KeyError,ValueError,TypeError,OSError):
            return Result("failed","无法生成带原文的提醒")
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(10,connect=5),transport=self.transport,
                                         follow_redirects=False) as client:
                response = await client.post(address,json=payload)
            return verdict(response)
        except (httpx.ConnectTimeout, httpx.ConnectError, httpx.PoolTimeout):
            return Result("retry","未能连接飞书",30)
        except Exception:
            # Read/write timeouts may have happened after acceptance. Do not retry.
            return Result("uncertain","发送未获明确回执，请到群内核对")
