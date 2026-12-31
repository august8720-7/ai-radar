"""Synthetic source checks for the public edition."""
from datetime import datetime
import asyncio

from ai_radar.finance.network import Gateway,news,reports
from ai_radar.finance.public import hk_history,flash
from ai_radar.finance.records import BJ

NOW=int(datetime(2026,9,1,12,tzinfo=BJ).timestamp()*1000)


def test_roll():
    payload={"result":{"data":[{"title":"样本","url":"https://example.org/a","ctime":NOW//1000,
                                  "keywords":"储能,示例","docid":"a"}]}}
    rows,_=news(payload,NOW)
    assert rows[0]["precision"]=="display" and "储能" in rows[0]["tags"]


def test_report_has_no_synthetic_time_or_attachment():
    raw={"infoCode":"AP1234567890123","title":"产业样本","publishDate":"2026-09-01 00:00:00.000","orgName":"示例证券"}
    rows,bad=reports({"data":[raw,{**raw,"infoCode":"../invalid"},{**raw,"publishDate":"2028-01-01"}]},NOW)
    assert bad==2 and len(rows)==1
    assert rows[0]["date"]=="2026-09-01" and not rows[0]["published"] and not rows[0]["pdf"]
    assert rows[0]["url"].endswith("AP1234567890123.html")


def test_news_research_stays_local():
    async def go():
        gw=Gateway()
        sample={"rich_text":"产能提升","id":"123","create_time":"2026-09-01 10:00:00","docurl":"https://example.org/a"}
        rows,_=flash({"result":{"data":{"feed":{"list":[sample]}}}},NOW)
        gw.buckets={"sina":{r["id"]:r for r in rows}}
        assert len((await gw.research("news","产能")).rows)==1
        assert not (await gw.research("filing","产能")).rows
        await gw.close()
    asyncio.run(go())
