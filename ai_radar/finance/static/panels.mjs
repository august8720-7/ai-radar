import {TYPES,esc as e,elapsed,clock,dateKey,DAY,norm} from './engine.mjs';
import {panelHeader,btn,mini,pill,input,option,external,timeFull} from './views.mjs';
import {icon as i} from './icons.mjs';

export const toggle=(id,label,on,act='toggle')=>`<button class="switch" type="button" data-act="${act}" data-id="${e(id)}" role="switch" aria-checked="${!!on}" aria-label="${e(label)}"><span></span></button>`;
export function manager(watches,k,stats,query=''){
  return panelHeader('管理关注',watches.filter(w=>!w.disabled).length+' 项启用')+`<div class="panelbody">
    <div class="tabrow">${Object.entries(TYPES).map(([key,name])=>pill('manage',key,name,key===k,watches.filter(w=>w.kind===key&&!w.disabled).length)).join('')}</div>
    <div class="inline manage-search"><input id="findWatch" type="search" placeholder="查找名称、别名或证券代码" aria-label="查找关注" value="${e(query)}">${btn('add','添加'+TYPES[k],'plus','primary',k)}</div>
    <p class="hint">编辑可开启主动追踪。置顶会让命中项进入重点。条数统计近 24 小时，关闭关注保留原规则。</p>
    <div id="entries">${entries(watches,k,stats,query)}</div>
  </div>`;
}
export function entries(watches,k,stats,query=''){
  return watches.filter(w=>w.kind===k&&[w.name,w.ticker,...(w.aliases||[])].some(v=>norm(v).includes(norm(query))))
    .sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||Number(a.disabled)-Number(b.disabled))
    .map(w=>{
      const sub=[w.tracking&&!w.disabled?'主动追踪':'',w.ticker,...(w.aliases||[]),w.needsContext?'需同时匹配主体':'',...(w.context?.length?['需同时含 '+w.context.join('、')]:[])].filter(Boolean).join(' · ');
      return `<div class="entry ${w.disabled?'off':''}"><button data-act="${w.disabled?'edit':'watch'}" data-id="${e(w.id)}" class="name"><b>${e(w.name)}</b><small>${e(sub||TYPES[w.kind])}</small></button>
        <span class="entry-count" title="近 24 小时命中动态">${stats.counts.get(w.id)||0} 条</span>
        ${mini('pin',w.pinned?'取消置顶':'置顶','pin',w.id,w.pinned?'starred':'')}
        ${mini('edit','编辑'+w.name,'edit',w.id)}${toggle(w.id,(w.disabled?'恢复':'暂停')+w.name,!w.disabled,'enable')}</div>`
    }).join('')||'<p class="empty-note">未找到匹配的关注项</p>';
}
export function editor(w,k,name=''){
  const seed=w||{kind:k,name}, fixed=!!w;
  const hint={company:'例如，宁德时代',person:'例如，梁文锋',model:'例如，Claude',theme:'例如，算力租赁'};
  return panelHeader(fixed?'编辑关注':'添加关注')+`<form class="panelbody" id="watchForm" data-id="${e(w?.id||'')}">
    <div class="field"><span>关注类型</span><div class="choice">${Object.entries(TYPES).filter(([key])=>!fixed||key===k).map(([key,label])=>`<label><input type="radio" name="kind" value="${key}" ${key===k?'checked':''}><span>${i(key,16)}${label}</span></label>`).join('')}</div></div>
    ${input('name','名称',seed.name,hint[k],'required')}
    ${input('aliases','别名或同义词 · 任意一个命中',seed.aliases?.join('，'),'中英文、缩写或其他写法，用逗号分开')}
    <div id="codeField" ${k!=='company'?'hidden':''}>${input('ticker','证券代码',seed.ticker,'例如 300750 或 02513.HK')}</div>
    ${input('context','需同时包含 · 可选',seed.context?.join('，'),'同名人物可填写公司，多个词满足一个即可')}
    ${input('reject','排除包含以下词的动态 · 可选',seed.reject?.join('，'),'例如 招聘、促销')}
    ${seed.needsContext||seed.patterns?.length?'<p class="hint">原配置中的版本或主体匹配规则仍然生效。</p>':''}
    <label class="check"><input type="checkbox" name="pinned" ${seed.pinned?'checked':''}>置顶追踪，命中后标为重点</label>
    <label class="check"><input type="checkbox" name="tracking" ${seed.tracking?'checked':''}>主动追踪，每 3 分钟额外补查一次</label>
    <div id="trackingFields" ${seed.tracking?'':'hidden'}>
      ${input('term','追踪词 · 默认用名称，也会作为本机别名',seed.term,'例如 英伟达、梁文锋或大模型')}
      <label class="field">查询范围<select name="scope">${option('title','标题 · 更精确',seed.scope)}${option('content','摘要和标签',seed.scope|| (k==='person'?'content':'title'))}</select></label>
    </div>
    <p class="hint">普通关注在本机后台匹配。主动追踪会将追踪词发给 AIHOT，最多启用 8 项。仅保留能在标题、摘要或标签中找到追踪词的记录。</p>
    <div id="formError" role="alert"></div><div class="inline formbuttons">${btn('manage','返回列表','','plain',k)}
      <button class="primary" type="submit">${fixed?'保存修改':'添加关注'}</button></div>
  </form>`;
}
export function preferences(prefs,profile,notifications){
  return panelHeader('阅读设置')+`<form class="panelbody" id="settingsForm">
    <div class="setting"><span>紧凑列表<small>只显示标题、时间和来源</small></span>${toggle('compact','紧凑列表',prefs.compact,'preference')}</div>
    <div class="setting"><span>深色模式</span>${toggle('theme','深色模式',prefs.theme==='dark','preference')}</div>
    <div class="setting"><span>浏览器通知<small>页面打开时提醒新到的重点关注，遵守 23:00 至 08:00 静默时段。${notifications?'':'当前浏览器不支持。'}</small></span>${notifications?toggle('notify','浏览器通知',prefs.notify,'preference'):''}</div>
    <div class="setting"><span>沿用原版标题排除词<small>${e(profile.exclude.join('、')||'原配置未提供排除词')}</small></span>${toggle('ignoreExclude','原版排除词',!prefs.ignoreExclude,'preference')}</div>
    <div class="field"><span>额外屏蔽词</span><textarea name="muted" rows="3" maxlength="640" placeholder="用逗号分开，不影响已收藏内容">${e(prefs.muted.join('，'))}</textarea></div>
    <div class="inline"><button type="submit" class="primary">保存屏蔽词</button></div>
    <section><h3>本机资料</h3>
    <p class="hint">关注和屏蔽词保存在本机后台。收藏和已读保存在当前浏览器及地址。备份不含研报附件与访问凭据。</p>
    <div class="inline">${btn('export','导出备份','download','outline')}${btn('import','合并备份','plus','outline')}<input type="file" id="importFile" accept=".json" hidden>
    ${btn('markdown','导出收藏笔记','book','outline')}</div></section>
    ${profile.legacy?`<section><h3>旧版阅读器</h3><div class="inline"><a class="outline" href="/reader" target="_blank" rel="noopener">新闻阅读 ${i('external',14)}</a><a class="outline" href="/?tab=changes" target="_blank" rel="noopener">今日变化 ${i('external',14)}</a><a class="outline" href="/?tab=saved" target="_blank" rel="noopener">旧版收藏 ${i('external',14)}</a></div></section>`:''}
    <section><h3>快捷键</h3><p class="hint">/ 搜索，J 和 K 逐条阅读，回车打开，S 收藏，Esc 关闭。</p></section>
  </form>`
}
export function statusOf(s,now){
  if(s.error)return ['bad',s.error];
  if(!s.success)return ['idle',s.busy?'连接中':'等待检查'];
  if(s.busy&&s.gap)return ['idle','正在补查'];
  if(s.busy)return ['ok','更新中'];
  if(now>s.due+Math.max(s.interval*1000,45000))return ['warn','检查超时'];
  if(s.gap)return ['warn','可能有缺口'];
  if(!s.fetched)return ['idle','本次无结果'];
  return ['ok',s.same?'未变化':'正常'];
}
export function sources(list,now,usage){
  const good=list.filter(s=>statusOf(s,now)[0]==='ok').length;
  const sorted=[...list].sort((a,b)=>Number(!!b.error)-Number(!!a.error));
  const groupNames=[...new Set(sorted.map(s=>s.group))];
  return panelHeader('来源与时效',good+' / '+list.length+' 正常')+`<div class="panelbody healthbody">
    <p class="hint">各路独立更新，消息密集时会缩短快讯检查间隔。原站更新、限频和休眠会影响实际速度。点开行可查延迟和收录范围。</p>
    <div class="healthlegend"><span>来源</span><span>检查间隔</span><span>上次成功</span><span>状态</span></div>
    ${groupNames.map(group=>`<h3>${e(group)}</h3>${sorted.filter(s=>s.group===group).map(s=>{
      const [cls,state]=statusOf(s,now);
      return `<details class="source"><summary><span>${i('right',13)}${e(s.name)}</span>
        <span class="${s.interval<s.baseline?'ok':''}">${s.interval%60===0?s.interval/60+' 分钟':s.interval+' 秒'}${s.interval<s.baseline?' ↑':''}</span>
        <span>${s.success?(dateKey(s.success)===dateKey(now)?clock(s.success,true):dateKey(s.success).slice(5)):'—'}</span><b class="${cls}">${e(state)}</b></summary>
        <div><p>${e(s.detail)}</p><p>本机保留 ${s.count} 条 · 最近一批 ${s.fetched} 条 · 新增 ${s.new} 条 · 跳过 ${s.skipped} 条</p>
        ${s.interval<s.baseline?`<p>近期消息密集，已加快检查。恢复平静后回到每 ${s.baseline} 秒一次。</p>`:''}
        ${s.backfilled?`<p>其中补查前页 ${s.backfilled} 条，补查不计入时延。</p>`:''}
        <p>最新带时间的记录 ${s.latest?timeFull(s.latest):'未知'} · 本轮耗时 ${s.duration} 毫秒</p>
        <p>检查 ${s.requests} 次 · 复用缓存 ${s.cached} 次 · 连续失败 ${s.failures} 次 · 下次检查 ${s.due?timeFull(s.due):'待定'}</p>
        <p>${s.n?'连续采集 '+s.n+' 条，最近一条发布到接收用时 '+elapsed(s.lastLag)+(s.n>=10?'，中位数 '+elapsed(s.p50)+'，第 90 百分位 '+elapsed(s.p90)+'。':'。样本不足 10 条，暂不展示分位数。'):'暂无连续采集的秒级时间样本。'}</p>
        ${s.gap?'<p class="attention">本批与旧记录没有重叠，可能漏掉部分消息。可按关注项补查。</p>':''}
        ${s.more?'<p>来源按批次返回，当前范围不代表全量。</p>':''}</div></details>`
    }).join('')}`).join('')}
    <p class="hint">延迟仅统计最近 120 条连续更新的秒级发布时间样本，排除首次加载、长时间休眠、日期和展示时间。大部分渠道只取最近一批。</p>
    ${usage?.queries&&Object.keys(usage.queries).length?`<h3>主动检索 · 本次运行</h3>${Object.entries(usage.queries).map(([k,v])=>`<p>${e(SEARCH_NAMES[k])} · 查询 ${v.requests} 次 · 复用 ${v.cached} 次 ${e(v.error||'')}</p>`).join('')}`:''}
    <div class="inline">${btn('check','检查到期来源','refresh','outline')}${external('https://aihot.news/terms','AIHOT 使用规则','plain')}</div>
  </div>`
}
const SEARCH_NAMES={news:'本机新闻',filing:'本机公告',latest:'AIHOT 检索',report:'本机研报',issuer:'按证券代码查公告'};
