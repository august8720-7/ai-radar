"""Local outbox for time-sensitive alerts. Never relays history, research queries or unsigned messages."""
from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

from .attention import Attention, read_local, write_local
from .delivery import Feishu, Result
from .network import milliseconds
from .records import BJ, DAY, canonical, digest, link

MAX_AGE = 60 * 60_000
DEDUPE = 2 * DAY
MAX_BATCH = 100


class Judge:
    """Share the actual browser matching implementation in a local, credential-free child."""

    def __init__(self, node: str = ""):
        self.node = node or shutil.which("node") or ""
        self.proc = None

    def status(self):
        return "" if self.node and Path(self.node).is_file() else "本机未找到 Node.js，关注判断已暂停"

    async def evaluate(self, rules, rows):
        if not rows:
            return []
        async with asyncio.timeout(12):
            if self.proc is None or self.proc.returncode is not None:
                safe_env = {k:v for k,v in os.environ.items() if k.upper() in {"SYSTEMROOT","WINDIR","TEMP","TMP","LANG","TZ"}}
                flags = subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0
                self.proc = await asyncio.create_subprocess_exec(
                    self.node, str(Path(__file__).with_name("judge.mjs")),
                    env=safe_env, creationflags=flags, stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, limit=1_000_000)
            packet = json.dumps({"rules":rules,"rows":rows},ensure_ascii=False,separators=(",",":"))
            self.proc.stdin.write(packet.encode("utf8")+b"\n")
            await self.proc.stdin.drain()
            answer = json.loads(await self.proc.stdout.readline())
            if not answer.get("ok") or not isinstance(answer.get("decisions"),list):
                raise ValueError("matcher failed")
            return answer["decisions"]

    async def close(self):
        proc,self.proc = self.proc,None
        if proc is not None and proc.returncode is None:
            proc.stdin.close()
            try:
                await asyncio.wait_for(proc.wait(),2)
            except TimeoutError:
                if proc.returncode is None:
                    proc.kill()
                await proc.wait()


def daybreak(now):
    at=datetime.fromtimestamp(now/1000,BJ)
    if 8<=at.hour<23:
        return now
    if at.hour>=23:
        at+=timedelta(days=1)
    return int(at.replace(hour=8,minute=0,second=0,microsecond=0).timestamp()*1000)


def keys(row, decision):
    # Unchanged URL or an identical dated headline can arrive via multiple channels.
    # A correction, different amount or new version gets its own headline identity.
    headline=decision["key"]
    result=[digest("headline|"+headline),digest("url|"+canonical(row["url"])+"|"+headline)]
    if decision.get("releaseKey"):
        result.append(digest("release|"+decision["releaseKey"]))
    # Catch syndicated titles that merely swap clauses. Preserve amounts and actions.
    clauses=sorted(x.strip() for x in re.split(r"[，,、。；;\s]+",row["title"].casefold()) if x.strip())
    if len(clauses)>1 and len(row["title"])>=16:
        result.append(digest("|".join([headline.split("|")[0],decision["label"],*clauses])))
    return result


def empty_ledger(now, enabled, quiet):
    return {"schema":1,"since":now,"enabled":enabled,"quiet":quiet,"pending":{},"handled":{},
            "recent":[],"accepted":0,"uncertain":0,"failed":0,"lastAttempt":0,"lastSuccess":0,
            "evaluated":0,"lastCheck":0,"next":0}


class AlertCenter:
    def __init__(self, directory:Path, focus:Attention, sender, judge, *, enabled=False, quiet=False, clock=milliseconds):
        self.file=directory/"delivery.json"
        self.focus,self.sender,self.judge=focus,sender,judge
        self.now=clock
        self.error=""
        self.broken=False
        self.changed=lambda:None
        self.signaled=asyncio.Event()
        self.buffer={}
        self.task=None
        self.retry_judge=0
        self.started=self.now()
        self.verified=0
        try:
            result=read_local(directory/"bot-check.json")
            if result.get("state")=="sent" and result.get("code")==0 and result.get("http")==200:
                self.verified=int(datetime.fromisoformat(result["time"]).timestamp()*1000)
        except (OSError,ValueError,TypeError,KeyError,OverflowError):
            pass
        self.state=empty_ledger(self.started,enabled,quiet)
        self.setup_error=""
        if self.file.is_file():
            try:
                raw=read_local(self.file)
                if (raw.get("schema")!=1 or not isinstance(raw.get("pending"),dict)
                        or not isinstance(raw.get("handled"),dict) or not isinstance(raw.get("since"),int)
                        or type(raw.get("enabled")) is not bool):
                    raise ValueError("bad ledger")
                self.state.update(raw)
                for k,entry in list(self.state["pending"].items()):
                    if entry.get("sending"):
                        self._finish(k,entry,Result("uncertain","上次发送中断，请到群内核对"))
            except (ValueError,OSError,TypeError,AttributeError,KeyError):
                self.state=empty_ledger(self.started,False,quiet)
                self.broken=True
                self.error="投递记录异常，为避免重发已暂停"

    @classmethod
    def from_root(cls,root,focus):
        directory=root/".runtime"/"finance"
        file=directory/"service.local.json"
        options={}
        invalid=False
        if file.is_file():
            try:
                options=read_local(file)
                if not all(isinstance(options.get(k,""),str) for k in ("credential_file","node")):
                    raise ValueError
            except (ValueError,OSError):
                invalid=True
                options={}
        center=cls(directory,focus,Feishu(root,options.get("credential_file","")), Judge(options.get("node","")),
                   enabled=options.get("enabled") is True,quiet=options.get("quiet") is True)
        if invalid:
            center.broken=True
            center.error="本机服务设置不可读，已暂停提醒"
        return center

    def check_setup(self):
        self.setup_error=self.focus.error or self.sender.status() or self.judge.status()
        return self.setup_error

    def _save(self):
        try:
            if self.broken:
                return False
            write_local(self.file,self.state)
            return True
        except (ValueError,OSError,TypeError):
            self.broken=True
            self.error="投递记录无法保存，已暂停发送以免重复"
            return False

    def status(self):
        state=self.state
        blocked=self.error or (self.setup_error if state["enabled"] else "")
        return {"enabled":state["enabled"],"quiet":state["quiet"],"running":bool(self.task and not self.task.done()),
                "verifiedAt":self.verified,
                "lastState":state["recent"][0]["state"] if state["recent"] else "",
                "configured":not self.setup_error,"error":blocked,"pending":len(state["pending"]),
                "accepted":state["accepted"],"failed":state["failed"],"uncertain":state["uncertain"],
                "lastSuccess":state["lastSuccess"],"lastAttempt":state["lastAttempt"],"lastCheck":state["lastCheck"],
                "evaluated":state["evaluated"],"started":self.started,"recent":state["recent"][:12],
                "watchCount":sum(not w.disabled for w in self.focus.current.items)}

    def configure(self,enabled,quiet):
        if self.broken or (enabled and self.check_setup()):
            raise ValueError(self.error or self.setup_error)
        if enabled!=self.state["enabled"]:
            self.state.update(enabled=enabled,since=self.now())
            self.buffer.clear()
            self.state["pending"]={k:v for k,v in self.state["pending"].items() if v.get("sending")}
        self.state["quiet"]=quiet
        if not quiet:
            for entry in self.state["pending"].values():
                if entry.get("deferred"):
                    entry["due"]=self.now()
        if not self._save():
            raise ValueError(self.error)
        self.kick()

    def kick(self):
        self.signaled.set()
        self.changed()

    def offer(self,rows):
        if self.broken or not self.state["enabled"]:
            return
        now=self.now()
        cutoff=max(self.state["since"],now-MAX_AGE)
        for row in rows:
            stamp=row.get("published")
            if (row.get("kind") in {"trend","topic","report"} or not isinstance(stamp,int)
                    or not cutoff<=stamp<=now or not link(row.get("url")) or not row.get("id")):
                continue
            self.buffer[row["id"]]=row
        if self.buffer:
            self.signaled.set()

    def _finish(self,key,entry,outcome):
        now=self.now()
        self.state["pending"].pop(key,None)
        if outcome.state=="sent":
            self.state["accepted"]+=1
            self.state["lastSuccess"]=now
        else:
            self.state[outcome.state]+=1
        for ident in entry["keys"]:
            self.state["handled"][ident]=now
        row=entry["row"]
        receipt={"at":now,"state":outcome.state,"reason":outcome.reason,
                 "title":row["title"][:160],"url":row["url"],"source":row["source"],
                 "label":entry["label"],"published":row["published"]}
        self.state["recent"]=[receipt,*self.state["recent"][:39]]

    async def classify(self):
        now=self.now()
        if not self.buffer or self.retry_judge>now:
            return
        rows=[self.buffer.pop(k) for k in list(self.buffer)[:MAX_BATCH]]
        revision=self.focus.current.revision
        try:
            decisions=await self.judge.evaluate(self.focus.matching(),rows)
        except Exception:
            await self.judge.close()
            self.retry_judge=self.now()+30_000
            self.error="本机判断暂不可用，稍后重试"
            self.buffer.update({r["id"]:r for r in rows if now-r["published"]<=MAX_AGE})
            self.changed()
            return
        if revision!=self.focus.current.revision:
            self.offer(rows)
            return
        if not self.state["enabled"] or self.broken:
            return
        self.error=""
        self.state["evaluated"]+=len(rows)
        self.state["lastCheck"]=self.now()
        handled={k:v for k,v in self.state["handled"].items() if now-v<=DEDUPE}
        self.state["handled"]=handled
        known=set(handled)
        for entry in self.state["pending"].values():
            known.update(entry["keys"])
        previous={row["id"]:row for row in rows}
        for decision in decisions:
            row=previous.get(decision.get("id"))
            if not row or row["published"]<max(self.state["since"],now-MAX_AGE):
                continue
            identity=keys(row,decision)
            if any(k in known for k in identity):
                continue
            known.update(identity)
            due=daybreak(now) if self.state["quiet"] else now
            record={k:row[k] for k in ("title","published","channel","id","source","url","kind","precision",
                                      "provider","tags","summary","featured") if k in row}
            self.state["pending"][identity[0]]={"row":record,"keys":identity,"subject":decision["subject"],
                "label":decision["label"],"attempts":0,"due":due,"deferred":due>now,"revision":revision,
                "sending":False}
        if decisions:
            self._save()
        self.changed()

    async def deliver(self):
        state=self.state
        now=self.now()
        if self.broken or not state["enabled"] or now<state["next"]:
            return
        if state["quiet"] and daybreak(now)>now:
            return
        for key,entry in list(state["pending"].items()):
            if entry.get("sending") or entry["due"]>now:
                continue
            row=entry["row"]
            if row["published"]<state["since"] or now-row["published"]>(10*3_600_000 if entry["deferred"] else MAX_AGE):
                self._finish(key,entry,Result("failed","超过时效，未补发"))
                self._save()
                continue
            if self.check_setup():
                state["next"]=now+60_000
                self.changed()
                return
            if entry["revision"]!=self.focus.current.revision:
                revision=self.focus.current.revision
                selected=await self.judge.evaluate(self.focus.matching(),[row])
                if revision!=self.focus.current.revision or not state["enabled"] or key not in state["pending"]:
                    return
                if not selected:
                    state["pending"].pop(key,None)
                    self._save()
                    continue
                entry.update(revision=revision,subject=selected[0]["subject"],label=selected[0]["label"])
            entry["sending"]=True
            entry["attempts"]+=1
            state["lastAttempt"]=now
            if not self._save():
                return
            try:
                reply=await self.sender.send(entry)
            except Exception:
                reply=Result("uncertain","飞书未明确回执，请人工核对")
            # Persist 'sending' before any bytes leave. A crash can never be retried as a clean failure.
            state["next"]=self.now()+1100
            if reply.state=="retry" and entry["attempts"]<3:
                wait=max(reply.retry,30*entry["attempts"])
                state["next"]=self.now()+wait*1000
                entry.update(sending=False,due=state["next"])
            else:
                if reply.state=="retry":
                    reply=Result("failed","已达明确失败重试上限")
                self._finish(key,entry,reply)
                if reply.state=="failed":
                    state["next"]=self.now()+300_000
            self._save()
            self.changed()
            return

    async def run(self):
        while True:
            self.signaled.clear()
            try:
                if self.state["enabled"] and not self.broken:
                    await self.classify()
                    await self.deliver()
            except Exception:
                self.error="提醒处理异常，采集继续"
                self.changed()
                await asyncio.sleep(3)
            if self.buffer and self.retry_judge<=self.now() and self.state["enabled"] and not self.broken:
                continue
            try:
                await asyncio.wait_for(self.signaled.wait(), 1.2 if self.state["pending"] else 12)
            except TimeoutError:
                pass

    async def start(self,retained):
        self.check_setup()
        if not self.broken and not self.setup_error and self.state["enabled"] and self.state["recent"]:
            # Reconcile the previous deduplication keys locally on upgrade. Never resend receipts.
            history=[{**r,"id":str(i),"kind":"news","summary":"","tags":[],"channel":"history"}
                     for i,r in enumerate(self.state["recent"]) if r.get("at",0)>=self.now()-DEDUPE]
            try:
                decisions=await self.judge.evaluate(self.focus.matching(),history)
                for d in decisions:
                    if d.get("releaseKey"):
                        stamp=self.state["recent"][int(d["id"])]["at"]
                        key=digest("release|"+d["releaseKey"])
                        self.state["handled"][key]=max(stamp,self.state["handled"].get(key,0))
            except Exception:
                await self.judge.close()
                self.error="历史回执核对失败，暂缓投递"
                self.broken=True
        if not self.broken:
            self._save()
        self.offer(retained)
        self.task=asyncio.create_task(self.run())

    async def stop(self):
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task,return_exceptions=True)
        self._save()
        await self.judge.close()
