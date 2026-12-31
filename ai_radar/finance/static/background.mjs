import {esc as e,words} from './engine.mjs';
import {watchFields} from './library.mjs';
import {panelHeader,external,timeFull,btn} from './views.mjs';
import {toggle} from './panels.mjs';

export function serialize(watch,prefs,old){
  const items=watch.map(w=>{
    const id=w.id.startsWith('legacy:')?'custom:'+w.id.slice(0,112).replace(/[^\w:-]/g,'_'):w.id;
    return watchFields({...w,id});
  });
  const muted=[...new Set([...prefs.muted,...(prefs.ignoreLegacy?[]:words(old.muted))])].slice(0,64);
  return {items,muted,ignoreExclude:prefs.ignoreExclude};
}
export function restore(plan,prefs){
  const next={...prefs,custom:[],overrides:{},ignoreLegacy:true,muted:plan.muted,ignoreExclude:plan.ignoreExclude};
  for(const item of plan.items){
    if(item.id.startsWith('custom:')||item.id.startsWith('legacy:'))next.custom.push(watchFields(item));
    else next.overrides[item.id]=watchFields(item)
  }
  return next;
}
export function indicator(status,connected){
  if(!connected)return ['idle','等待连接'];
  if(!status?.running)return ['idle','仅在网页更新'];
  if(status.error)return ['bad','提醒需检查'];
  if(!status.enabled)return ['idle','后台运行 · 飞书关'];
  if(status.pending)return ['ok','待发 '+status.pending+' 条'];
  if(status.recent?.[0]?.state==='uncertain'||status.lastState==='uncertain')return ['bad','回执待核对'];
  if(status.lastState==='failed')return ['bad','飞书未接收'];
  return ['ok','后台运行 · 飞书开'];
}
export function alertPanel(status,connected,problem){
  const [level,hint]=indicator(status,connected);
  const latest=status.recent||[];
  const descriptions={sent:'飞书已接收',failed:'未发送',uncertain:'需核对'};
  return panelHeader('后台与飞书',hint)+`<div class="panelbody background-panel">
    <div class="service-state ${level}"><span class="dot"></span><strong>${status.running?'后台持续采集':'后台未运行'}</strong>
    <span>${status.watchCount||0} 项关注</span></div>
    <p class="hint">关掉网页后仍会采集和判断。电脑关机、休眠或断网时会中断。重新连接会补查近期记录。</p>
    ${problem||status.error?`<p class="attention">${e(problem||status.error)}</p>`:''}
    <div class="setting"><span>重要消息推送到飞书<small>只发送命中关注的重要动态和出处。重新开启时从那一刻开始。</small></span>
    ${toggle('enabled','飞书推送',status.enabled,'alertOption')}</div>
    <div class="setting"><span>夜间暂存<small>${status.quiet?'北京时间 23:00 至 08:00 暂存，次日早晨按队列发送。':'当前全天即时发送。开启后，23:00 至 08:00 暂存。'}</small></span>
    ${toggle('quiet','夜间暂存',status.quiet,'alertOption')}</div>
    <div class="alert-counts">${[['飞书已接收',status.accepted],['待发送',status.pending],['需核对',status.uncertain],['未发送',status.failed]].map(([label,value])=>`<div><b>${value||0}</b><span>${label}</span></div>`).join('')}</div>
    <p class="hint">本轮启动于 ${timeFull(status.started)}。${status.lastCheck?'最近判断 '+timeFull(status.lastCheck)+'。':''}累计回执只代表机器人接收情况。</p>
    ${status.verifiedAt?`<p class="hint">后台接入验证 · ${timeFull(status.verifiedAt)} 飞书已接收，独立验证不计入动态条数。</p>`:''}
    <section><h3>哪些动态会提醒</h3>
      <p class="hint">公司、人物、模型或方向直接相关，并涉及重要人事、财报、资本变动、监管风险、产品发布、重大合作或来源精选。普通行情、无原文、单纯传闻和过期消息会被跳过。</p>
      <div class="inline">${btn('manage','管理关注','sliders','outline')}${btn('health','来源与时效','radio','outline')}</div>
    </section>
    <section><h3>最近投递 <small>最多 12 条</small></h3>
    ${latest.map(x=>`<div class="log-entry"><div class="inline"><strong class="${x.state==='sent'?'ok':'attention'}">${e(descriptions[x.state]||'未确认')}</strong><time>${timeFull(x.at)}</time></div>
    ${external(x.url,x.title)||e(x.title)}<p class="hint">${e(x.label)} · ${e(x.source)}${x.state!=='sent'?' · '+e(x.reason):''}</p></div>`).join('')||'<p class="hint">暂无投递。首次启动和重新开启推送都不会补发旧闻。</p>'}
    </section></div>`
}
