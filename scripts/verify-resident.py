"""Offline Edge acceptance of the resident app. No credential access or outgoing notifications."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import sys
import threading
import time
from datetime import datetime

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
sys.path.insert(1,str(ROOT/".venv"/"Lib"/"site-packages"))
OUT=ROOT/".runtime"/"verification"/"resident-1231"/datetime.now().strftime("offline-%Y%m%d-%H%M%S-%f")
OUT.mkdir(parents=True,exist_ok=False)
for key in ("TEMP","TMP","TMPDIR"):
    os.environ[key]=str(OUT)
print(OUT,flush=True)
import uvicorn
from playwright.sync_api import sync_playwright
from ai_radar.finance.app import create_app
from ai_radar.finance.alerts import AlertCenter,Judge
from ai_radar.finance.desk import Desk
from ai_radar.finance.delivery import Result as Outcome,format_message
from ai_radar.finance.network import Result,Source,milliseconds
from ai_radar.finance.records import item

(OUT/'config.local.yaml').write_text("""
watch:
  companies:
    - {id: sample, name: 岚川科技, aliases: [ExampleLab]}
  people:
    - {id: founder, name: 林明远, company: sample, requires_subject: true}
  models:
    - {id: cloud, name: CloudLine, company: sample}
  keywords:
    - {id: energy, pattern: 储能, name: 新型储能}
  exclude: [招聘]
""","utf8")

def story(i,title,at,kind,summary=""):
    return item("demo",kind,title,"合成样本","https://example.org/"+str(i),at+1000,
                at=at,summary=summary,ref=str(i))

start=milliseconds()
samples=[story(i,title,start-i*1260000,kind,desc) for i,(title,kind,desc) in enumerate([
    ("岚川科技宣布新一代 CloudLine 模型正式发布","tech","新版模型面向开发者开放，新增多模态理解和批量推理支持。"),
    ("新型储能行业出台并网测试细则","news","规则对测试条件和运行记录提出新要求，试点项目将陆续进入验收阶段。"),
    ("岚川科技披露年度业绩预告","filing","公司披露了年度经营情况以及主要业务进展，可前往公告核对原文。"),
    ("林明远出任岚川科技首席科学家","news","岚川科技公告称，新任负责人将继续负责模型训练与应用研究。"),
    ("储能电站启动联合调试","flash",""),
    ("海外市场主要指数开盘涨跌互现","flash",""),
    ("产业研究团队发布周度观察","flash",""),
    ("交易所发布节假日交易安排","flash",""),
    ("CloudLine 开放首批测试名额","tech","新一轮测试重点收集开发者在真实场景中的反馈。"),
    ("储能标准试点启动","topic",""),
    ("CloudLine 新版本面向开发者开放","topic",""),
    ("岚川科技发布年度报告","topic",""),
],1)]
ready=threading.Event()
class LocalFeeds:
    def __init__(self):
        self.history={}
        self.paused={}
        self.calls=0
        self.at=None
    async def close(self):pass
    async def fetch(self,spec,state):
        self.calls+=1
        if not ready.is_set():
            return Result(samples)
        self.at=self.at or milliseconds()
        return Result([story(99,'电网设备行业出台新规',self.at,'flash'),
                       story(100,'电网设备行业出台新规',self.at,'flash')]+samples)
class RecordingSink:
    def __init__(self):
        self.sent=[]
        self.done=threading.Event()
    def status(self):return ""
    async def send(self,entry):
        self.sent.append((time.monotonic(),format_message(entry)))
        self.done.set()
        return Outcome("sent","本地模拟接收")
sink=RecordingSink()
feeds=LocalFeeds()
desk=Desk(feeds,[Source('demo','模拟来源','快讯',1,100,'合成样本')])
app=create_app(OUT,desk=desk,with_legacy=False,resident=True,
        alert_factory=lambda _,plan:AlertCenter(OUT,plan,sink,Judge(),enabled=True))
server=uvicorn.Server(uvicorn.Config(app,host='127.0.0.1',port=0,log_level='warning',access_log=False))
worker=threading.Thread(target=server.run,daemon=True)
worker.start()
for _ in range(120):
    if server.started:break
    time.sleep(.05)
assert server.started
base='http://127.0.0.1:'+str(server.servers[0].sockets[0].getsockname()[1])
data={"checks":[],"errors":[]}
def check(name,success):
    if not success:raise AssertionError(name)
    data["checks"].append(name)
def opened(b):
    ctx=b.new_context(locale='zh-CN',viewport={"width":1440,"height":940},timezone_id="Asia/Shanghai",reduced_motion='reduce')
    ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(base+'/') else r.abort())
    tab=ctx.new_page()
    tab.on("pageerror",lambda exc:data["errors"].append(str(exc)[:160]))
    tab.set_default_timeout(6000)
    tab.goto(base,wait_until="domcontentloaded")
    tab.wait_for_selector(".open-row")
    return ctx,tab
try:
    with sync_playwright() as p:
        b=p.chromium.launch(channel='msedge',headless=True)
        ctx,tab=opened(b)
        check('首次运行未推旧闻',not sink.sent)
        check('后台状态可见',tab.locator('#background').is_visible() and '飞书开' in tab.locator('#background').inner_text())
        tab.screenshot(path=OUT/'home.png')
        tab.locator('#titleTools [data-act=add]').click()
        tab.locator('#watchForm input[value=theme]+span').click()
        tab.locator('#watchForm [name=name]').fill('电网设备')
        tab.locator('#watchForm button[type=submit]').click()
        tab.wait_for_timeout(450)
        check("修改已落盘",any(x.name=='电网设备' for x in desk.alerts.focus.current.items))
        check("匹配规则数量",desk.alerts.status()['watchCount']==5)
        ctx.close()
        calls=feeds.calls
        closed=time.monotonic()
        time.sleep(36)
        check("无网页超过原来的停采时间",time.monotonic()-desk.last_reader>32)
        check("关页后持续检查",feeds.calls-calls>20)
        ready.set()
        check("关页时命中并投递",sink.done.wait(8))
        time.sleep(2)
        check("不同原文同题只发一次",len(sink.sent)==1)
        check("原文和关注依据齐全",'电网设备' in sink.sent[0][1] and "https://example.org/" in sink.sent[0][1])
        data["closedSecondsWhenSent"]=round(sink.sent[0][0]-closed,2)
        data["callsWhileClosed"]=feeds.calls-calls
        ctx,tab=opened(b)
        tab.wait_for_selector('#background')
        check('全新浏览器能读回后台关注',tab.locator('#totalWatch').inner_text()=='5')
        tab.locator('#background').click()
        tab.wait_for_selector('.log-entry')
        check("回执可见",'电网设备' in tab.locator('#panel').inner_text())
        tab.screenshot(path=OUT/'desk.png')
        tab.locator('[data-act=alertOption][data-id=quiet]').click()
        tab.locator('[data-act=alertOption][data-id=quiet][aria-checked=true]').wait_for(state='visible')
        check("夜间开关生效",desk.alerts.state['quiet'])
        tab.locator('[data-act=alertOption][data-id=enabled]').click()
        tab.locator('[data-act=alertOption][data-id=enabled][aria-checked=false]').wait_for(state='visible')
        check("推送可暂停",not desk.alerts.state['enabled'])
        tab.set_viewport_size({"width":390,"height":844})
        check("窄屏可用",tab.evaluate('document.documentElement.scrollWidth<=innerWidth'))
        tab.screenshot(path=OUT/'phone.png')
        check("页面无脚本错误",not data['errors'])
        b.close()
finally:
    server.should_exit=True
    worker.join(timeout=8)
    (OUT/'result.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf8')
    print(data,flush=True)
