"""End-to-end and failure tests for the local outbox. No external send, real config or live data."""
import asyncio
import base64
import hashlib
import hmac
import json
import os
import time
from datetime import datetime, timedelta
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from ai_radar.finance.alerts import AlertCenter, Judge, daybreak, MAX_AGE
from ai_radar.finance.attention import Attention, Subscriptions, Topic, write_local
from ai_radar.finance.app import create_app
from ai_radar.finance.delivery import Feishu, Result, verdict, signed_payload, format_message
from ai_radar.finance.desk import Desk
from ai_radar.finance.network import Result as Batch, Source, milliseconds
from ai_radar.finance.records import BJ, item
from ai_radar.finance.resident import Lease

NOW = int(datetime(2026,12,31,11,0,tzinfo=BJ).timestamp()*1000)
ROOT = Path(__file__).resolve().parents[1]
BASE = {"watch":[{"id":"company:sample","kind":"company","name":"样本科技","aliases":["Sample Corp"]}],"exclude":["招聘"]}
HEADING = "样本科技确认联合创始人离职"


def article(n=1,title=HEADING,now=NOW,**overrides):
    return {**item("sample","flash",title,"合成来源","https://example.org/source/"+str(n),now+5000,at=now+1200),
            **overrides}


class Sender:
    def __init__(self,*answers):
        self.answers=list(answers)
        self.entries=[]
    def status(self):
        return ""
    async def send(self,entry):
        self.entries.append(entry)
        if self.answers:
            return self.answers.pop(0)
        return Result("sent","飞书已接收")


def center(folder,sender=None,*,now=None,quiet=False):
    at=now if now is not None else [NOW]
    ctrl=AlertCenter(folder,Attention(BASE,folder),sender or Sender(),Judge(),enabled=True,quiet=quiet,clock=lambda:at[0])
    return ctrl,at


@pytest.mark.parametrize("status,body,state",[
    (200,{"code":0},"sent"),(200,{"StatusCode":0},"sent"),(200,{"code":"0"},"sent"),
    (200,{"code":False},"uncertain"),(200,{"code":19021},"failed"),(400,{"code":19024},"failed"),
    (429,{},"retry"),(200,{"code":11232},"retry"),(200,{},"uncertain"),(500,{"code":0},"uncertain"),
    (408,{},"uncertain"),(401,{"code":19001},"failed")])
def test_response_contract(status,body,state):
    assert verdict(httpx.Response(status,json=body)).state==state


def test_signed_request_cannot_be_redirected_or_expose_secrets(monkeypatch,tmp_path):
    async def go():
        token="local-fixture-identifier"
        secret="synthetic-signature-only"
        monkeypatch.setenv("FEISHU_WEBHOOK_URL","https://open.feishu.cn/open-apis/bot/v2/hook/"+token)
        monkeypatch.setenv("FEISHU_SIGNING_SECRET",secret)
        sent=[]
        def capture(req):
            assert req.url.host=="open.feishu.cn"
            data=json.loads(req.content)
            assert str(data["timestamp"]).isdigit()
            expected=base64.b64encode(hmac.new((data["timestamp"]+"\n"+secret).encode(),b"",hashlib.sha256).digest()).decode()
            assert data["sign"]==expected and "example.org/source/" in data["content"]["text"]
            assert secret not in data["content"]["text"] and token not in data["content"]["text"]
            sent.append(1)
            return httpx.Response(302,headers={"Location":"https://example.org/redirect"})
        bot=Feishu(tmp_path,transport=httpx.MockTransport(capture))
        entry={"row":article(),"subject":["样本科技"],"label":"人事变动"}
        assert (await bot.send(entry)).state=="uncertain" and sent==[1]
        monkeypatch.setenv("FEISHU_WEBHOOK_URL","https://open.feishu.cn.example.org/anything")
        assert (await bot.send(entry)).state=="failed" and sent==[1]
        monkeypatch.setenv("FEISHU_SIGNING_SECRET","")
        assert bot.status()
    asyncio.run(go())


def test_plain_message_keeps_only_a_verified_excerpt_and_source():
    record=article(title="样本科技 @all 正式发布 https://example.org/fake")
    record["summary"]="this summary must not leave the reader"
    text=format_message({"row":record,"label":"公开发布","subject":["样本科技"]})
    assert "@all" not in text and "fake" not in text and record["summary"] not in text
    assert text.count("https://")==1 and "北京" in text
    with pytest.raises(ValueError):
        format_message({"row":{**record,"url":"file:///tmp"},"label":"新闻","subject":[]})


def test_initial_collection_filters_stale_ordinary_and_duplicate(tmp_path):
    async def go():
        c,t=center(tmp_path)
        t[0]+=5000
        c.offer([article(1,now=NOW-60000),article(2,title="样本科技接受采访"),
                 article(3,url=""),article(4,published=None),article(5),article(6)])
        await c.classify()
        assert c.status()["pending"]==1
        await c.deliver()
        assert len(c.sender.entries)==1 and c.status()["accepted"]==1
        c.offer([article(7)])
        await c.classify()
        assert not c.state["pending"]
        await c.stop()
        again,t=center(tmp_path,now=t)
        again.offer([article(8)])
        await again.classify()
        assert not again.state["pending"] and again.status()["accepted"]==1
        await again.stop()
    asyncio.run(go())


def test_retry_then_success_survives_restart(tmp_path):
    async def go():
        c,t=center(tmp_path,Sender(Result("retry","限流",65)))
        t[0]+=5000
        c.offer([article()])
        await c.classify()
        await c.deliver()
        assert c.status()["pending"]==1 and len(c.sender.entries)==1
        await c.stop()
        again,_=center(tmp_path,now=t)
        t[0]+=64_000
        await again.deliver()
        assert len(again.sender.entries)==0
        t[0]+=1100
        await again.deliver()
        assert again.status()["accepted"]==1 and not again.state["pending"]
        await again.stop()
    asyncio.run(go())


def test_uncertain_or_crashed_delivery_never_repeats(tmp_path):
    async def go():
        c,t=center(tmp_path,Sender(Result("uncertain","待核对")))
        t[0]+=5000
        c.offer([article(),article(2,"样本科技发布年度财报")])
        await c.classify()
        await c.deliver()
        assert c.status()["uncertain"]==1
        next(iter(c.state["pending"].values()))["sending"]=True
        await c.stop()
        again,_=center(tmp_path,now=t)
        assert again.status()["uncertain"]==2 and again.status()["pending"]==0
        again.offer([article(),article(2,"样本科技发布年度财报")])
        await again.classify()
        await again.deliver()
        assert not again.sender.entries
        await again.stop()
    asyncio.run(go())


def test_disabled_or_revised_subscription_cancels_pending(tmp_path):
    async def go():
        c,t=center(tmp_path)
        t[0]+=5000
        c.offer([article()])
        await c.classify()
        c.focus.replace(Subscriptions(revision=0,items=[Topic(**BASE["watch"][0],disabled=True)]))
        await c.deliver()
        assert not c.sender.entries and not c.state["pending"]
        c.configure(False,False)
        t[0]+=2000
        c.configure(True,False)
        c.offer([article()])
        assert not c.buffer
        await c.stop()
    asyncio.run(go())


def test_night_is_optional_daybreak_not_a_permanent_delay(tmp_path):
    async def go():
        at=int(datetime(2026,12,31,23,30,tzinfo=BJ).timestamp()*1000)
        c,t=center(tmp_path,now=[at],quiet=True)
        t[0]+=5000
        c.offer([article(now=at)])
        await c.classify()
        await c.deliver()
        assert not c.sender.entries and c.status()["pending"]==1
        t[0]=daybreak(t[0])
        assert datetime.fromtimestamp(t[0]/1000,BJ).hour==8
        await c.deliver()
        assert c.status()["accepted"]==1
        await c.stop()
    asyncio.run(go())


def test_plan_revision_and_only_declared_fields(tmp_path):
    book=Attention(BASE,tmp_path)
    custom=Topic(id="custom:topic",name="行业新政",kind="theme",tracking=True)
    plan=Subscriptions(revision=0,items=[*book.current.items,custom],muted=["非目标"])
    book.replace(plan)
    assert book.current.revision==1 and book.tracked()==[("行业新政","title")]
    assert Attention(BASE,tmp_path).current==book.current
    with pytest.raises(RuntimeError):
        book.replace(plan)
    with pytest.raises(ValidationError):
        Topic(id="custom:bad",kind="person",name="同名",patterns=[".*"])
    with pytest.raises(ValueError):
        book.replace(Subscriptions(revision=1,items=[custom]))
    assert not (tmp_path/"attention.json.writing").exists()


def test_broken_ledger_stops_sends_without_overwriting(tmp_path):
    p=tmp_path/"delivery.json"
    p.write_text("bad",encoding="utf8")
    c,t=center(tmp_path)
    c.offer([article()])
    assert c.broken and not c.buffer and not c._save() and p.read_text()=="bad"


def test_single_writer_lease(tmp_path):
    a,b=Lease(tmp_path),Lease(tmp_path)
    a.acquire()
    with pytest.raises(RuntimeError):
        b.acquire()
    a.release()
    b.acquire()
    b.release()


class LiveFake:
    def __init__(self):
        self.history={}
        self.paused={}
        self.calls=0
    async def close(self):pass
    async def fetch(self,spec,state):
        self.calls+=1
        if self.calls==1:
            return Batch([article(published=milliseconds()-3000)])
        return Batch([article(self.calls,published=milliseconds())])


def test_without_any_client_or_page_new_event_is_matched_and_sent(tmp_path):
    async def go():
        gw=LiveFake()
        desk=Desk(gw,[Source("sample","模拟","离线",1,10,"")])
        desk.alerts=AlertCenter(tmp_path,Attention(BASE,tmp_path),Sender(),Judge(),enabled=True)
        desk.resident=True
        await desk.start()
        try:
            async with asyncio.timeout(9):
                while not desk.alerts.sender.entries:
                    await asyncio.sleep(.05)
            assert desk.last_reader==0 and gw.calls>=2 and len(desk.alerts.sender.entries)==1
            assert desk.alerts.status()["accepted"]==1
        finally:await desk.stop()
    asyncio.run(go())


def test_api_isolation_and_restart_with_no_open_page(tmp_path):
    (tmp_path/"config.local.yaml").write_text("watch:\n  companies:\n    - {id: sample, name: 样本科技}\n","utf8")
    base="http://127.0.0.1:8011"
    def build():
        demo=Desk(LiveFake(),[],online=False)
        return create_app(tmp_path,desk=demo,resident=True,with_legacy=False,
                          alert_factory=lambda _,book:AlertCenter(tmp_path,book,Sender(),Judge()))
    with TestClient(build(),base_url=base) as client:
        assert client.get("/api/ready").json()["resident"] is True
        plan=client.get("/api/profile").json()["attention"]
        plan.pop("error")
        plan["items"].append({"id":"custom:p","name":"张三","kind":"person","context":["样本科技"]})
        assert client.post("/api/attention",json=plan).status_code==403
        headers={"Origin":base}
        assert client.post("/api/attention",json=plan,headers=headers).json()["revision"]==1
        assert client.post("/api/attention",json=plan,headers=headers).status_code==409
        assert client.post("/api/notifications",json={"enabled":True,"quiet":False,"url":"https://example.org"},headers=headers).status_code==422
        assert client.post("/api/notifications",json={"enabled":True,"quiet":False},headers=headers).json()["enabled"]
    with TestClient(build(),base_url=base) as client:
        assert client.get("/api/profile").json()["attention"]["items"][-1]["name"]=="张三"
        status=client.get("/api/notifications").json()
        assert status["enabled"] and not status["quiet"]
        assert not any(k in str(status) for k in ("FEISHU_", "credential_file", "secret"))


def test_connection_backoff_recovers_without_touching_provider_limits():
    from ai_radar.finance.desk import retry_delay
    from ai_radar.finance.records import SourceError
    spec=Source("sample","示例","测试",900,10,"")
    assert [retry_delay(spec,n,SourceError("请求超时")) for n in (1,2,3,7)]==[60,120,180,180]
    assert retry_delay(spec,1,SourceError("限流",1800))>=1800
    assert retry_delay(spec,2,SourceError("请求超时",900))==900
    assert retry_delay(spec,3,SourceError("权限不足",1800))==3600


def test_replay_old_receipt_suppresses_second_integer_version_notification(tmp_path):
    async def go():
        sample={"watch":[{"id":"model:sky","name":"SkyLM","kind":"model","aliases":["SkyLM-Audio"]}],"exclude":[]}
        focus=Attention(sample,tmp_path)
        current=[NOW+6000]
        c=AlertCenter(tmp_path,focus,Sender(),Judge(),enabled=True,clock=lambda:current[0])
        c.state["since"]=NOW
        c.state["recent"]=[{"title":"SkyLM 发布 SkyLM-Audio-4 系列三款语音模型","url":"https://example.org/old",
                  "source":"合成媒体甲","at":NOW+5000,"published":NOW+1200,"label":"模型与产品","state":"sent"}]
        c._save()
        next_center=AlertCenter(tmp_path,focus,Sender(),Judge(),enabled=True,clock=lambda:current[0])
        await next_center.start([])
        try:
            assert not next_center.broken
            next_center.offer([article(2,"SkyLM-Audio-4 系列模型正式发布")])
            async with asyncio.timeout(5):
                while not next_center.status()["evaluated"]:await asyncio.sleep(.03)
            assert not next_center.sender.entries and not next_center.state["pending"]
            next_center.offer([article(3,"SkyLM-Audio-5 系列模型正式发布")])
            async with asyncio.timeout(5):
                while not next_center.sender.entries:await asyncio.sleep(.03)
            assert len(next_center.sender.entries)==1 and '5 ' in next_center.sender.entries[0]["row"]["title"]
        finally:await next_center.stop()
    asyncio.run(go())
