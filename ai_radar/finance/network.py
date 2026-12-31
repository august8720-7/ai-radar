"""Public edition. Only public endpoints; search within the local catalogue by default."""
from __future__ import annotations

import asyncio
import json
import re
from datetime import datetime, timedelta

from . import public
from .transport import (BaseGateway, Result, Source, age, milliseconds, public_request,
                        retry_after, source_list, tracked_source)
from .records import BJ, SourceError, batch, clean, date_only, instant, item

ROLL_URL = "https://feed.mix.sina.com.cn/api/roll/get"
REPORT_URL = "https://reportapi.eastmoney.com/report/list"


def news(payload: dict, now: int):
    def convert(x):
        return item("wire","news",x["title"],x.get("media_name") or "新浪财经",x["url"],now,
                    at=instant(int(x["ctime"])*1000,now),precision="display",
                    summary=x.get("summary") or x.get("intro"),ref=str(x.get("docid") or ""),
                    tags=clean(x.get("keywords"),240).split(","))
    return batch(payload["result"]["data"],convert)


def reports(payload: dict, now: int):
    def convert(x):
        ident=x["infoCode"]
        report_day=date_only(str(x.get("publishDate") or "")[:10],now)
        if not re.fullmatch(r"AP\d{10,24}",ident) or not report_day:
            return None
        return item("reports","report",x["title"],x.get("orgSName") or x.get("orgName"),
                    f"https://data.eastmoney.com/report/info/{ident}.html",now,
                    date=report_day,ref=ident,tags=[x.get("stockCode"),x.get("stockName"),x.get("industryName")])
    return batch(payload["data"],convert)


def report_query(now):
    today=datetime.fromtimestamp(now/1000,BJ).date()
    return {"industryCode":"*","industry":"*","rating":"*","ratingChange":"*","qType":0,
            "beginTime":(today-timedelta(days=7)).isoformat(),"endTime":today.isoformat(),
            "pageSize":50,"pageNo":1,"fields":"","initcodes":"","rcode":"","bigIndCode":"*","indvIsNew":"*"}


class Gateway(BaseGateway):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs)
        self.buckets={}

    async def research(self, kind, query):
        if kind=="issuer":
            return await self.issuer(query,milliseconds())
        if kind=="latest":
            return await self.topic(query)
        accepted={"news":{"news","flash","policy","tech","model"},"report":{"report"},"filing":{"filing"}}.get(kind)
        if not accepted:
            raise SourceError("该栏目不支持查询")
        word=query.casefold()
        rows=[row for bucket in self.buckets.values() for row in bucket.values()
              if row["kind"] in accepted and any(word in value.casefold() for value in
                (row["title"],row["summary"],row["source"],*row.get("tags",[])))]
        return Result(sorted(rows,key=lambda v:(v['date'],v['published'] or 0),reverse=True)[:150],
                      more=len(rows)>150)

    async def topic(self, query, source=None, state=None):
        url,params=public_request("aihot")
        params.update(q=query,window="7d")
        bucket=source.key if source else "topic-search"
        body,meta,same=await self.request(url,params=params,headers=conditions(state or {}),tool=bucket)
        if same:
            return Result(same=True,max_age=age(meta))
        rows,skipped=public.aihot(json.loads(body),milliseconds(),"aihot")
        if source:
            selected=[]
            for r in rows:
                fields=[r["title"]] if source.scope=="title" else [r["title"],r["summary"],*r["tags"]]
                if any(query.casefold() in v.casefold() for v in fields):
                    from .records import digest
                    selected.append({**r,"channel":bucket,"id":digest(bucket+"|"+r["id"])})
            skipped+=len(rows)-len(selected)
            rows=selected
        return Result(rows,skipped,max_age=age(meta),headers=validators(meta))

    async def fetch(self,source,state):
        key=source.key
        if source.query:
            return await self.topic(source.query,source,state)
        if key=="wire":
            url,params=ROLL_URL,{"pageid":153,"lid":2509,"num":50,"page":1}
        elif key=="reports":
            url,params=REPORT_URL,report_query(milliseconds())
        else:
            url,params=public_request(key)
        body,meta,same=await self.request(url,params=params,headers=conditions(state),tool=key)
        if same:
            return Result(same=True,max_age=age(meta))
        now=milliseconds()
        plans=()
        if key=="wire":
            rows,skipped=news(json.loads(body),now)
        elif key=="reports":
            result=json.loads(body)
            rows,skipped=reports(result,now)
            plans=tuple({"feed":"reports","args":{**params,"pageNo":n}}
                        for n in range(2,min(5,int(result.get("TotalPage",1)))+1))
        else:
            rows,skipped=await asyncio.to_thread(public.parse_public,key,body,now)
            if key in {"sina","east","hkex"}:
                plans=tuple({"feed":key,"page":n} for n in range(2,4))
        size={"wire":50,"reports":50,"sina":50,"east":100,"hkex":500,"aihot":100,"selected":100}.get(key,9000)
        return Result(rows,skipped,more=len(rows)+skipped>=size,remaining=plans,max_age=age(meta),headers=validators(meta))

    async def backfill(self, params):
        key=params.get("feed")
        if key=="reports":
            body,_,_=await self.request(REPORT_URL,params=params["args"],tool="reports/history")
            result=json.loads(body)
            return Result(*reports(result,milliseconds()),more=int(result.get("TotalPage",1))>params["args"]["pageNo"])
        if key not in ("sina","east","hkex"):
            raise SourceError("不支持此来源的补查")
        page=params["page"]
        url,query=public_request(key)
        if key=="hkex":
            url=url.replace("_1.json", f"_{page}.json")
        else:
            query["page" if key=="sina" else "page_index"]=page
        body,_,_=await self.request(url,params=query,tool=key+"/history")
        rows,bad=public.parse_public(key,body,milliseconds())
        return Result(rows,bad,more=len(rows)+bad>={"sina":50,"east":100,"hkex":500}[key])

    async def pdf(self, ident, **unused):
        raise SourceError("请从机构研报的来源链接查看公开详情")


def conditions(state):
    headers={}
    if state.get("etag"):
        headers["If-None-Match"]=state["etag"]
    if state.get("modified"):
        headers["If-Modified-Since"]=state["modified"]
    return headers


def validators(meta):
    return {"etag":meta.get("etag"),"modified":meta.get("last-modified")}
