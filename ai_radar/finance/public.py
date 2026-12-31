"""Allowlisted public sources. Parsers are pure so the same evidence can be replayed offline."""
from __future__ import annotations

import calendar
import json
import re
from datetime import datetime

import feedparser

from .records import BJ, SourceError, batch, clean, instant, item, link

SINA = "https://zhibo.sina.com.cn/api/zhibo/feed"
EAST = "https://np-anotice-stock.eastmoney.com/api/security/ann"
CN_LOOKUP = "https://www.cninfo.com.cn/new/commonUrl?url=disclosure%2Flist%2Fsearch"
HKEX = "https://www.hkexnews.hk/ncms/json/eds/lcisehk7relsdc_1.json"
HK_LOOKUP = "https://www.hkexnews.hk/listedco/listconews/index/lci.html?lang=zh"
HK_STOCKS = "https://www.hkexnews.hk/ncms/script/eds/activestock_sehk_c.json"
HK_SEARCH = "https://www1.hkexnews.hk/search/titleSearchServlet.do"
AIHOT = "https://aihot.news/api/v1/"
HF = "https://huggingface.co/api/models"
FEEDS = {
    "fed": ("美联储", "https://www.federalreserve.gov/feeds/press_all.xml", "policy"),
    "openai": ("OpenAI", "https://openai.com/news/rss.xml", "tech"),
    "deepmind": ("Google DeepMind", "https://deepmind.google/blog/rss.xml", "tech"),
    "nvidia": ("NVIDIA", "https://blogs.nvidia.com/feed/", "tech"),
}
MODEL_ORGS = ("zai-org", "MiniMaxAI", "moonshotai", "deepseek-ai", "Qwen", "ByteDance-Seed",
              "tencent", "stepfun-ai", "meta-llama", "nvidia")
CATEGORY = {"ai-models": "模型", "ai-products": "产品", "industry": "产业", "paper": "论文",
            "tip": "技巧", "opinion": "观点"}


def flash(payload: dict, now: int):
    result = payload["result"]
    if str(result.get("status", {}).get("code", 0)) != "0":
        raise SourceError("服务异常")
    rows = result["data"]["feed"]["list"]

    def convert(x):
        if str(x.get("is_delete", 0)) != "0":
            return None
        text = clean(x["rich_text"], 1200)
        head = re.match(r"^【([^】]{4,130})】\s*(.*)$", text)
        if head:
            title, summary = head.groups()
        elif len(text) > 105:
            title, summary = re.split(r"[。！？]", text, 1)[0][:104], text
        else:
            title, summary = text, ""
        tags = [t.get("name") for t in x.get("tag") or []]
        address = link(x.get("docurl"))
        # Some very new messages have no standalone page until the next poll.
        ident = str(x.get("id") or "")
        if not ident.isdigit():
            return None
        focus = str(x.get("is_focus")) == "1"
        return item("sina", "flash", title, "新浪财经", address, now, ref=ident,
                    at=instant(x.get("create_time"), now, local=True), tags=tags, summary=summary,
                    featured=focus, reason="新浪财经标为重点" if focus else "",
                    lookup="" if address else "https://finance.sina.com.cn/7x24/")

    return batch(rows, convert)


def cn_disclosure(payload: dict, now: int, symbol: str = ""):
    if str(payload.get("success")) not in {"1", "True"}:
        raise SourceError("服务异常")

    def convert(x):
        doc = x["art_code"]
        if not re.fullmatch(r"AN\d{10,24}", doc):
            return None
        codes = [s for s in x["codes"] if re.fullmatch(r"[0369]\d{5}", s.get("stock_code", ""))]
        if not codes:
            return None
        issuer = next((s for s in codes if not symbol or s["stock_code"] == symbol), None)
        if not issuer:
            return None
        code = issuer["stock_code"]
        title = clean(x["title"])
        name = issuer["short_name"]
        tags = [s["stock_code"] for s in codes] + [s["short_name"] for s in codes]
        tags.extend(c["column_name"] for c in x.get("columns") or [])
        # The dissemination timestamp and the official notice date can differ.
        display = re.sub(r":(\d{3})$", r".\1", x["display_time"])
        return item("east", "filing", title if name in title else f"{name}：{title}", "东方财富公告",
                    f"https://data.eastmoney.com/notices/detail/{code}/{doc}.html", now, ref=doc,
                    at=instant(display, now, local=True), precision="display", tags=tags, markets=["cn"],
                    summary="公告日期 " + clean(x.get("notice_date"), 10))

    return batch(payload["data"]["list"], convert)


def hk_disclosure(payload: dict, now: int):
    def convert(x):
        path = x["webPath"]
        if not re.fullmatch(r"/listedco/listconews/sehk/\d{4}/\d{4}/[a-zA-Z0-9_-]+\.(?:pdf|htm|html)", path, re.I):
            return None
        stamp = datetime.strptime(x["relTime"], "%d/%m/%Y %H:%M").replace(tzinfo=BJ)
        names = [s["sn"] for s in x["stock"] if s.get("sn")]
        codes = [s["sc"].strip().zfill(5) + ".HK" for s in x["stock"] if s.get("sc")]
        title = "、".join(names[:3]) + "：" + x["title"] if names else x["title"]
        return item("hkex", "filing", title, "港交所披露易", "https://www.hkexnews.hk" + path, now,
                    at=int(stamp.timestamp() * 1000), precision="minute", ref=str(x["newsId"]),
                    summary=x.get("sTxt"), tags=names + codes, markets=["hk"])

    return batch(payload["newsInfoLst"], convert)


def symbol(value: str):
    value = value.strip().upper()
    if re.fullmatch(r"(?:\d{5}|\d{1,5}\.HK)", value):
        return "hk", value.split(".")[0].zfill(5)
    if re.fullmatch(r"[0369]\d{5}(?:\.(?:SH|SZ|BJ))?", value):
        return "cn", value[:6]
    raise SourceError("证券代码格式不支持")


def hk_stock_index(payload):
    if not isinstance(payload, list) or not payload:
        raise SourceError("证券名单格式异常")
    index = {}
    for company in payload:
        if isinstance(company, dict) and re.fullmatch(r"\d{5}", str(company.get("c", ""))) and str(company.get("i", "")).isdigit():
            index.setdefault(company["c"], set()).add(str(company["i"]))
    if not index:
        raise SourceError("证券名单格式异常")
    return index


def hk_history(payload, code: str, now: int):
    records = json.loads(payload["result"]) if isinstance(payload["result"], str) else payload["result"]
    if not isinstance(records, list):
        raise SourceError("公告格式异常")
    notices = []
    for r in records:
        if code not in re.findall(r"(?<!\d)\d{5}(?!\d)", str(r.get("STOCK_CODE", ""))):
            continue
        notices.append({"newsId": r["NEWS_ID"], "webPath": r["FILE_LINK"], "relTime": r["DATE_TIME"],
                        "title": r["TITLE"], "sTxt": r.get("SHORT_TEXT"),
                        "stock": [{"sc": code, "sn": clean(r.get("STOCK_NAME"))}]})
    if not notices and (records or int(payload.get("recordCnt", 0))):
        raise SourceError("公告与代码不一致")
    rows, bad = hk_disclosure({"newsInfoLst": notices}, now)
    return rows, bad + len(records) - len(notices)


def aihot(payload: dict, now: int, key: str):
    if payload.get("schemaVersion") != 1:
        raise SourceError("格式异常")

    def convert(x):
        links = x["links"]
        provider = link(links.get("aihot"), "aihot.news")
        original = link(links.get("original"))
        if not provider or not original:
            return None
        if key == "hot":
            story = link(links.get("story"), "aihot.news")
            if not story:
                return None
            row = item(key, "topic", x["title"], "AIHOT 热点", original, now,
                       at=instant(x.get("latestAt"), now), precision="update", provider=story,
                       source_count=int(x.get("sourceCount") or 0), ref=x["id"])
            if row:
                row["position"] = int(x.get("rank") or 0)
            return row
        selected = x.get("selected") is True
        if key == "selected" and not selected:
            return None
        stamp = instant(x.get("publishedAt"), now)
        if x.get("publishedAt") and not stamp:
            return None
        return item(key, "tech", x["title"], (x.get("source") or {}).get("name") or "AIHOT 收录",
                    original, now, at=stamp, detected=instant(x.get("discoveredAt"), now),
                    provider=provider, tags=[CATEGORY.get(x.get("category"))],
                    summary=x.get("summary"), reason=x.get("reason"), featured=selected, ref=x["id"])

    return batch(payload["items"], convert)


def rss(body: bytes, now: int, key: str):
    name, address, kind = FEEDS[key]
    document = feedparser.parse(body, resolve_relative_uris=False, sanitize_html=True)
    if not document.version or (document.bozo and not document.entries):
        raise SourceError("格式异常")

    def convert(x):
        published = x.get("published_parsed")
        if not published:
            return None
        original = link(x.get("link"))
        if not original:
            return None
        return item(key, kind, x["title"], name, original, now, at=calendar.timegm(published) * 1000,
                    summary=x.get("summary"), tags=[name], markets=["global"] if key == "fed" else [])

    return batch(document.entries[:35], convert)


def model_releases(payload: list, now: int, org: str):
    def convert(x):
        repo = x["id"]
        if (x.get("private") is not False or not re.fullmatch(r"[\w.-]+/[\w.-]+", repo)
                or repo.split("/")[0].casefold() != org.casefold()):
            return None
        return item("hf-" + org, "model", repo, "Hugging Face", "https://huggingface.co/" + repo,
                    now, at=instant(x.get("createdAt"), now), precision="created",
                    tags=[org, x.get("pipeline_tag")], ref=repo,
                    summary="该模型仓库的创建记录。公开时间、正式发布和商用许可请查看模型卡。")

    return batch(payload, convert)


def parse_public(key: str, body: bytes, now: int):
    if key in FEEDS:
        return rss(body, now, key)
    data = json.loads(body)
    if key == "sina":
        return flash(data, now)
    if key == "east":
        return cn_disclosure(data, now)
    if key == "hkex":
        return hk_disclosure(data, now)
    if key.startswith("hf-"):
        return model_releases(data, now, key[3:])
    if key in {"aihot", "selected", "hot"}:
        return aihot(data, now, key)
    raise SourceError("未知渠道")
