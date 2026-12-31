import {TYPES,KINDS,clock,dateKey,esc as e,norm,words,safe,compare,compiler,groupRows,metrics,selectRows,within,latestByWatch,issuerCode,sessionArrivals} from './engine.mjs';
import {icon as i} from './icons.mjs';
import {btn,mini,pill,option,nav,topicMenu,detail,timeline,sideNews,pulse,NAV,SEARCH,digestTable} from './views.mjs';
import {manager,entries,editor,preferences,sources,statusOf,toggle} from './panels.mjs';
import {serialize,restore,indicator,alertPanel} from './background.mjs';
import {STORE,LIBRARY,POSITION,loadPrefs,loadLibrary,empty,defaults,modifyWatch,subscriptions,oldFavorites,readItems,toggleSave,exportResearch,compactRecord} from './library.mjs';

const $=id=>document.getElementById(id);
const page=document.documentElement;
const panel=$('panel');
const sectionKeys=Object.keys(NAV);
const freshFilter=(section='focus')=>({section,type:'',kind:'',market:'',source:'',query:'',focus:'',priority:false,digest:false,arrivals:false,
  curated:false,unread:false,followed:false,fresh:0,span:section==='saved'||section==='report'||section==='tech'?'all':section==='hot'?'all':'7d'});
let f=freshFilter(),pageSize=50,keyboard=-1,storageError='',old={},oldStars=[];
let prefs=defaults(), library=empty(), watches=[],active=[],read=new Set(),saved=new Set(),match;
let profile={watch:[],exclude:[]},stats={counts:new Map(),hist:Array(24).fill(0),total:0};
let online=false,connected=false,warning='',sourcesList=[],cursor='',lastPulse=0,previous=0;
let wire=null,fallback=null,paused=false,lastMessage=0,pending=new Set(),recentIds=new Set(),hydrated=false;
let timer,toastTimer,managerType='company',currentPanel='',opened=null,openedQueue=[];
let rows=new Map(),rendered=new Map(),grouped=[],visible=[],shown=[],extra=[],currentSearch=null;
let activeRequest=0,held=false,trackPlan='',trackProblem='',profileReady=false;
let service=null,revision=0,fetchingPlan=false;
const watchById=id=>watches.find(w=>w.id===id);
const findRow=id=>rendered.get(id)||rows.get(id)||extra.find(r=>r.id===id)||openedQueue.find(r=>r.id===id);
const now=()=>Date.now();
function toast(message,timeout=3000){
  clearTimeout(toastTimer);$('toast').hidden=true;
  panel.querySelector('.toast-inside')?.remove();
  let target=$('toast');
  if(panel.open){
    target=document.createElement('div');target.className='toast-inside';target.setAttribute('role','status');panel.append(target);
  }
  target.textContent=message;target.hidden=false;
  toastTimer=setTimeout(()=>{target.hidden=true},timeout);
}
async function request(url,options={},timeout=12000){
  const response=await fetch(url,{...options,cache:'no-store',signal:AbortSignal.timeout(timeout)});
  const data=await response.json();
  if(!response.ok)throw Error(typeof data.error==='string'?data.error:'请求没有成功');
  return data;
}
const post=(url,value={},timeout)=>request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)},timeout);
function disk(){
  storageError='';
  try{prefs=loadPrefs(localStorage)}catch{storageError='浏览器关注清单不可读，原记录保持不变。'}
  try{library=loadLibrary(localStorage)}catch{storageError='收藏或已读无法读取，原记录保持不变。'}
  try{old=JSON.parse(localStorage.getItem('ai-radar-preferences-v2')||'{}')||{};oldStars=oldFavorites(localStorage)}
  catch{old={};oldStars=[];storageError=storageError||'旧版浏览器资料暂时无法读取。'}
  read=new Set(library.read);saved=new Set([...library.saved,...oldStars].map(r=>r.id));
}
function updateDisk(key,change){
  try {
    const next=key===STORE?loadPrefs(localStorage):loadLibrary(localStorage);
    const result=change(next);
    localStorage.setItem(key,JSON.stringify(next));
    if(key===STORE)prefs=next;
    else {library=next;read=new Set(library.read);saved=new Set([...library.saved,...oldStars].map(r=>r.id))}
    return {ok:true,result};
  }catch(error){
    storageError='本次修改未保存，请检查浏览器存储空间或隐私设置。';toast(error.name==='Error'?error.message:storageError);
    renderHealth();return {ok:false}
  }
}
function applyTheme(){
  page.dataset.theme=prefs.theme;
  $('theme').innerHTML=i(prefs.theme==='dark'?'sun':'moon');
  document.body.classList.toggle('compact',prefs.compact);
}
function reindex(){
  watches=subscriptions(prefs,profile,old);
  active=watches.filter(w=>!w.disabled);
  match=compiler(watches,[...prefs.muted,...(prefs.ignoreLegacy?[]:words(old.muted))],prefs.ignoreExclude?[]:profile.exclude);
  rows=new Map([...rows].map(([k,r])=>[k,match(r)]));
  extra=extra.map(match);
  if(f.focus&&!active.some(w=>w.id===f.focus)){f.focus='';f.type=''}
  applyTheme();
}
function healthLed(){
  if(!connected&&cursor)return ['bad','连接中断'];
  if(!cursor)return ['idle','连接中'];
  if(!online)return ['idle','离线查看'];
  const counts=sourcesList.map(s=>statusOf(s,now())[0]);
  if(counts.length&&counts.every(t=>t!=='ok'))return ['idle',sourcesList.some(s=>s.busy)?'采集中':'待恢复'];
  const bad=counts.filter(c=>c==='bad'||c==='warn').length;
  return bad?['warn',bad+' 路异常']:['ok','实时更新'];
}
function renderHealth(){
  const [state,text]=healthLed();
  $('background').hidden=!service;
  if(service){
    const [level,label]=indicator(service,connected);
    $('background').dataset.state=level;
    $('background').title='后台与飞书 · '+label;
    $('background').querySelector('span').textContent=label;
  }
  $('state').textContent=text;
  $('health').dataset.state=state;
  $('health').title='查看各路上次成功时间、延迟和检查频率';
  $('clock').textContent=clock(now(),true);
  const issues=[storageError,profile.warning,warning,trackProblem,service?.error];
  if(!connected&&cursor)issues.push('更新连接中断，正在重连。下方保留上一次收到的记录。');
  if(cursor&&!online)issues.push('离线查看中，页面不会访问外部渠道。');
  if(sourcesList.length&&sourcesList.every(s=>s.error))issues.push('当前来源都不可用，仅显示本机已有内容。');
  $('warnings').innerHTML=issues.filter(Boolean).map(msg=>`<div>${i('info',15)}${e(msg)}</div>`).join('');
  const status=panel.querySelector('[data-status="live"]');
  if(status)status.textContent=text;
}
function renderHead(){
  const w=watchById(f.focus);
  let title=w?.name||NAV[f.section]||'投研检索';
  if(f.section==='find')title='搜索结果';
  $('title').textContent=title;
  $('count').textContent=f.digest?'':visible.length+' 条';
  document.title=(pending.size?'('+pending.size+') ':'')+title+' · 投研雷达';
  let actions='';
  if(w)actions=mini('unwatch','返回全部关注','left')+btn('lookup','查资料','search','outline',w.id)+mini('edit','编辑关注','edit',w.id);
  else if(f.section==='focus')actions=btn('digest',f.digest?'时间线':'每项最新',f.digest?'clock':'grid','outline')+btn('add','添加关注','plus','primary');
  else if(f.section==='saved')actions=btn('markdown','导出笔记','download','outline');
  else if(f.section==='research'||f.section==='find')actions=btn('add','添加关注','plus','outline','theme')+mini('clearSearch','退出搜索','close');
  else actions=btn('pause',paused?'恢复更新':'暂停滚动',paused?'play':'pause','plain');
  $('titleTools').innerHTML=actions;
  const tags=$('tabs');let tabs='';
  const kindPills=types=>types.map(([key,label])=>pill('setKind',key,label,f.kind===key)).join('');
  const markets=Object.entries({'':'全部','cn':'A 股','hk':'港股','global':'全球宏观'});
  if(f.section==='focus'&&!f.focus){
    tabs=pill('setType','','全部',!f.type)+Object.entries(TYPES).map(([k,name])=>pill('setType',k,name,k===f.type)).join('');
  }else if(f.section==='tech'){
    tabs=pill('tech','','全部',!f.curated&&!f.kind)+pill('tech','selected','AIHOT 精选',f.curated)+pill('tech','model','模型仓库',f.kind==='model')+pill('tech','tech','AI 新闻',f.kind==='tech');
  }else if(['flash','filing'].includes(f.section)){
    tabs=markets.slice(0,f.section==='filing'?3:4).map(([k,n])=>pill('market',k,n,f.market===k)).join('');
  }else if(f.section==='hot'){
    tabs=kindPills([['','AIHOT 热点']]);
  }else if(f.section==='macro'){
    tabs=kindPills([['','全部'],['flash','快讯'],['news','新闻'],['policy','政策原文']]);
  }else if(f.section==='report'){
    tabs=pill('report','','全部研报',!f.followed)+pill('report','watch','与我相关',f.followed);
  }else if(f.section==='research'){
    tabs=pill('searchTab','','全部',!currentSearch.tab)+currentSearch.kinds.map(k=>{
      const data=currentSearch.results[k];
      return pill('searchTab',k,SEARCH[k],currentSearch.tab===k,data?.error?'!':data?.rows?.length);
    }).join('');
  }else{
    tabs=kindPills([['','全部'],['flash','快讯'],['news','新闻'],['filing','公告'],['report','研报'],['tech','AI 动态']])
  }
  tags.innerHTML=tabs;
  let controls='';
  if(f.section!=='hot'&&f.section!=='research'){
    controls+=`<label class="select">${i('clock',15)}<select id="span" aria-label="时间范围">${Object.entries({'all':'不限时间','today':'今天','1h':'近 1 小时','6h':'近 6 小时','24h':'近 24 小时','7d':'近 7 天'}).map(([k,n])=>option(k,n,f.span)).join('')}</select>${i('down',12)}</label>`;
    if(f.section!=='report')controls+=`<span class="switch-label">${toggle('priority','只看重点',f.priority)}只看重点</span>`;
    controls+=`<span class="switch-label">${toggle('unread','只看未读',f.unread)}未读</span>`;
    if(previous&&f.section==='focus')controls+=btn('fresh',f.fresh?'退出离开后':'离开后','','plain catchup'+(f.fresh?' selected':''));
    if(!['focus','find','saved','report'].includes(f.section))controls+=btn('followed','只看关注','','plain catchup'+(f.followed?' selected':''));
    controls+=' <span class="grow"></span>';
    controls+=mini('markAll','将当前筛选结果标为已读','checks');
    controls+=mini('extra','更多筛选','filter','',f.source||f.market||f.kind?'lit':'');
  }
  $('filters').innerHTML=controls;$('filters').hidden=!controls;
  $('research').hidden=!['find','research'].includes(f.section)&&!w;
  if(f.section==='research'){
    const search=currentSearch;
    const channels=search.tab?[search.tab]:search.kinds;
    const labels=channels.map(k=>{
      const data=search.results[k];
      return `<span class="${data?.error?'attention':''}">${SEARCH[k]} · ${!data?'检索中':e(data.error||data.rows.length+' 条'+(data.cached?'（缓存）':''))}</span>`
    }).join('');
    $('research').innerHTML=`<div class="queryhint">“${e(search.query)}”${search.code?' · '+e(search.code):''} · AIHOT 近 7 天，公告原件近 45 天，其他查本机已收录资料</div><div class="resultstate">${labels}</div>
      ${search.tab==='latest'?'<p class="hint">按关键词查询 AIHOT，请回原文核对同名和语境。</p>':''}
      ${search.tab==='filing'&&search.code?btn('searchTab','核对这家公司的公告原件','filing','textbtn','issuer'):''}`
  }else if(f.section==='find'){
    $('research').innerHTML=`<div class="queryhint">本机结果 · “${e(f.query)}” ${btn('runQuery','查新闻、公告和研报','search','textbtn')}</div>`
  }else if(w){
    const tracking=sourcesList.find(s=>s.query===(w.term||w.name));
    const status=w.tracking?('主动追踪 · '+(tracking?.error|| (tracking?.success?clock(tracking.success,true)+' 已检查':'等待检查'))):'本机匹配';
    $('research').innerHTML=`<div class="queryhint">${e([TYPES[w.kind],w.ticker,status].filter(Boolean).join(' · '))} ${btn('edit','追踪设置','','textbtn',w.id)}</div>`;
  }
}
function indexRows(){
  const base=[...rows.values()].sort(compare);
  grouped=groupRows(base.filter(r=>!r.muted));
  stats=metrics(grouped,now());
  let pool=base;
  if(f.section==='saved')pool=[...library.saved,...oldStars].map(match).sort((a,b)=>(b.savedAt||0)-(a.savedAt||0));
  if(f.section==='research')pool=currentSearch.tab?extra.filter(r=>r.lookupKind===currentSearch.tab):extra;
  const selected=selectRows(pool,f,now(),read,saved);
  visible=groupRows(selected);
  const latest=!f.digest&&['focus','all','flash','macro'].includes(f.section)?sessionArrivals(visible,readyAt):[];
  $('arrivals').hidden=!latest.length&&!f.arrivals;
  $('arrivals').innerHTML=btn('arrivals',f.arrivals?'返回发布时间顺序':'本次新到 '+latest.length+' 条，按接收顺序看',f.arrivals?'left':'radio','textbtn');
  if(f.arrivals)visible=latest;
  if(f.section==='saved')visible.sort(compare);
  shown=visible.slice(0,pageSize);
  rendered=new Map([...grouped,...visible].map(r=>[r.id,r]));
}
function renderMenu(){
  const count=grouped.filter(r=>r.hits.length&&!read.has(r.id)&&within(r,'24h',now())&&!['topic','trend'].includes(r.kind)).length;
  $('sections').innerHTML=nav(f.section,count,saved.size);
  $('totalWatch').textContent=active.length;
  $('topics').innerHTML=topicMenu(watches,prefs.expanded,stats.counts,f);
}
function renderContext(){
  const flashes=grouped.filter(r=>r.kind==='flash').slice(0,5);
  const hot=grouped.filter(r=>r.kind==='topic').sort((a,b)=>a.position-b.position).slice(0,5);
  const reports=grouped.filter(r=>r.kind==='report').slice(0,4);
  $('context').innerHTML=pulse(stats,now(),active)+(f.section==='flash'?sideNews('最新研报',reports,'report',now()):sideNews('市场快讯',flashes,'flash',now()))+
    sideNews('热点追踪',hot,'hot',now());
}
function emptyState(){
  const searchBusy=f.section==='research'&&currentSearch.kinds.some(k=>!currentSearch.results[k]);
  const loading=searchBusy||f.section!=='saved'&&!cursor&&connected||(!rows.size&&sourcesList.some(s=>s.busy));
  let message=loading?'正在读取来源…':!connected&&!cursor&&f.section!=='saved'?'暂时连不上本机服务':
    f.section==='saved'?'还没有收藏':f.section==='research'?'当前渠道没有可展示的结果':
    f.section==='focus'&&!active.length?'还没有启用关注项':'当前条件下暂无匹配动态';
  const hint=loading?'先返回的来源会先显示。':f.section==='saved'?'点击标题旁的书签，稍后可以在这里阅读。':
    f.section==='find'?'按回车查 AIHOT 和本机新闻、公告与研报。':
    f.section==='research'?'查看上方各路状态，检索未命中不代表没有消息。':
    '可放宽筛选，或按名称补查其他来源。';
  return `<div class="empty">${i(loading?'radio':f.section==='saved'?'saved':'search',32)}<h3>${message}</h3><p>${hint}</p>
    <div class="inline">${loading?'':f.section==='saved'?btn('nav','浏览动态','right','outline','focus'):
      f.section==='find'?btn('runQuery','投研检索','search','primary'):
      f.section==='research'?btn('runQuery','重新检查','refresh','outline'):
      f.focus?btn('lookup','查资料','search','primary',f.focus):
      btn('reset','重置筛选','','outline')+btn('health','查看来源','radio','plain')}</div></div>`;
}
function renderFeed(){
  $('feed').setAttribute('aria-busy','false');
  if(f.section==='focus'&&f.digest&&!f.focus){
    const summary=latestByWatch(active,visible,f.type);
    const n=summary.filter(x=>x.row).length;
    $('feed').innerHTML=summary.length?`<div class="digesthead"><strong>${n} / ${summary.length} 项有动态</strong><span>每项展示当前范围内最新一条</span></div>`+digestTable(summary,now()):emptyState();
    $('more').innerHTML='';return;
  }
  $('feed').innerHTML=shown.length?timeline(shown,{read,saved,q:f.query,focus:f.focus,section:f.section,arrivals:f.arrivals},now()):emptyState();
  $('more').innerHTML=shown.length<visible.length?btn('more','再看 '+Math.min(50,visible.length-shown.length)+' 条','down','outline next'):
    shown.length?`<p class="hint">已显示当前范围内的 ${shown.length} 条动态</p>`:'';
}
function render(){
  indexRows();renderMenu();renderHead();renderFeed();renderContext();renderHealth();renderWaiting();
}
function renderWaiting(){
  $('notice').hidden=!pending.size&&!paused;
  $('notice').innerHTML=btn('release',pending.size?pending.size+' 条新动态，点击查看':'已暂停滚动，点击恢复','up','primary');
  if(pending.size)document.title='('+pending.size+') '+$('title').textContent+' · 投研雷达';
}
function schedule(){
  clearTimeout(timer);timer=setTimeout(render,85);
}
function changeView(top=true){
  keyboard=-1;pending.clear();pageSize=50;paused=false;
  if(top)window.scrollTo({top:0,behavior:'instant'});
  render();writeAddress();
}
function closePanel(){
  if(panel.open)panel.close();
  currentPanel='';opened=null;
}
function go(section){
  closePanel();stopSearch();
  f=freshFilter(section);$('query').value='';document.body.classList.remove('menu-open','search-open');
  $('veil').hidden=true;
  changeView();
}
function follow(id){
  if(!active.some(w=>w.id===id))return;
  go('focus');f.focus=id;changeView();
}
function writeAddress(){
  const u=new URL(location.href);u.search='';
  if(sectionKeys.includes(f.section)&&f.section!=='focus')u.searchParams.set('view',f.section);
  if(f.focus)u.searchParams.set('watch',f.focus);
  if(f.type)u.searchParams.set('group',f.type);
  if(f.digest)u.searchParams.set('mode','latest');
  if(u.href!==location.href)history.replaceState(null,'',u);
}
function openPanel(type,markup,style=''){
  currentPanel=type;
  panel.className=style;
  panel.innerHTML=markup;
  if(!panel.open)panel.showModal();
  panel.scrollTop=0;
  panel.querySelector('.panelbody')?.scrollTo(0,0);
}
function showDetail(id,keep=false){
  const row=findRow(id);
  if(!row)return;
  if(!keep)openedQueue=visible.some(r=>r.id===row.id)?visible:grouped;
  opened=row;
  const related=grouped.filter(x=>x.id!==id&&x.hits.some(h=>row.hits.some(v=>v.id===h.id))).slice(0,5);
  openPanel('detail',detail(row,sourcesList.find(s=>s.id===row.channel),saved.has(id),related),'drawer');
  updateDisk(LIBRARY,d=>readItems(d,row.ids||[row.id]));
  document.querySelector(`[data-row="${CSS.escape(id)}"]`)?.classList.add('read');
  const at=openedQueue.findIndex(r=>r.id===id);
  panel.querySelector('[data-act="prev"]').disabled=at<=0;
  panel.querySelector('[data-act="next"]').disabled=at<0||at>=openedQueue.length-1;
}
function moveDetail(step){
  if(!opened)return;
  const next=openedQueue[openedQueue.findIndex(r=>r.id===opened.id)+step];
  if(next)showDetail(next.id,true)
}
function manage(kind){
  managerType=Object.hasOwn(TYPES,kind)?kind:managerType;
  openPanel('manage',manager(watches,managerType,stats),'wide');
}
function editWatch(id='',kind='',name=''){
  const watch=watchById(id);
  openPanel('edit',editor(watch,watch?.kind||(Object.hasOwn(TYPES,kind)?kind:managerType),name));
  if(!watch)panel.querySelector('[name="name"]').focus();
}
async function showSources(){
  openPanel('health',sources(sourcesList,now()),'wide');
  try{const data=await request('/api/sources');if(currentPanel==='health')openPanel('health',sources(data.sources,now(),data),'wide')}catch{toast('暂时无法读取服务状态')}
}
function settings(){openPanel('settings',preferences(prefs,profile,'Notification' in window))}
async function openAlerts(){
  if(!service)return;
  try{
    const result=await request('/api/notifications');
    service={...service,...result};
    openPanel('background',alertPanel(result,connected,trackProblem),'wide')
  }catch{toast('暂时取不到后台状态，请检查本机服务')}
}
async function changeAlert(key,button){
  if(!service||!['enabled','quiet'].includes(key))return;
  button.disabled=true;
  try{
    const options={enabled:!!service.enabled,quiet:!!service.quiet};
    options[key]=!options[key];
    const result=await post('/api/notifications',options);
    service={...service,...result};
    if(currentPanel==='background')openPanel('background',alertPanel(result,connected,trackProblem),'wide');
    renderHealth();
    toast(result.enabled?(result.quiet?'夜间将暂存重要动态':'全天即时推送已开启'):'飞书已暂停，后台仍在采集')
  }catch(error){toast(error.message||'没有保存提醒设置')}finally{button.disabled=false}
}

function filters(){
  openPanel('filters',`<div class="panelhead"><h2 id="paneltitle">筛选动态</h2>${mini('close','关闭','close')}</div>
    <form class="panelbody" id="filterForm">
    <label class="field">来源<select name="source">${option('','全部来源',f.source)}${sourcesList.map(s=>option(s.id,s.name,f.source)).join('')}</select></label>
    <label class="field">市场<select name="market">${Object.entries({'':'全部市场',cn:'A 股',hk:'港股',global:'全球宏观'}).map(([k,v])=>option(k,v,f.market)).join('')}</select></label>
    <label class="field">只看某个关注项<select name="focus">${option('','全部',f.focus)}${active.map(w=>option(w.id,TYPES[w.kind]+' · '+w.name,f.focus)).join('')}</select></label>
    <p class="hint">时间按北京时间计算。近 1 小时、6 小时、24 小时只包括有明确时刻的记录。未标明时间的材料请看不限时间。</p>
    <div class="inline formbuttons">${btn('reset','重置筛选','','plain')}<button type="submit" class="primary">应用筛选</button></div></form>`)
}
function stopSearch(){currentSearch=null;activeRequest++;extra=[]}
function localSearch(){
  const q=$('query').value.trim();
  if(!q){if(['find','research'].includes(f.section))go('focus');return}
  stopSearch();f=freshFilter('find');f.span='all';f.query=q;changeView()
}
async function search(query){
  query=query.trim().slice(0,80);
  if(query.length<2){toast('至少输入两个字再查询');return}
  closePanel();stopSearch();
  const seq=activeRequest;
  const code=issuerCode(query,active);
  const kinds=Object.keys(SEARCH).filter(k=>k!=='issuer'||code);
  currentSearch={query,results:{},tab:'',kinds,code};
  $('query').value=query;f=freshFilter('research');f.span='all';changeView();
  document.body.classList.remove('menu-open','search-open');$('veil').hidden=true;$('query').blur();
  await Promise.all(kinds.map(async kind=>{
    let data;
    try{data=await post('/api/research',{kind,query:kind==='issuer'?code:query},56000);if(!Array.isArray(data.rows))throw Error('返回格式异常')}
    catch(error){data={rows:[],error:error.name==='TimeoutError'?'超时':'查询失败'}}
    if(seq!==activeRequest||!currentSearch)return;
    currentSearch.results[kind]=data;
    extra.push(...data.rows.map(r=>match({...r,lookupKind:kind})));extra.sort(compare);
    schedule()
  }))
}
function save(id){
  const row=findRow(id)||opened;
  if(!row||row.legacy)return;
  const result=updateDisk(LIBRARY,d=>toggleSave(d,row));
  if(!result.ok)return;
  toast(result.result?'已加入收藏':'已取消收藏');
  if(currentPanel==='detail')showDetail(id,true);
  render()
}
function exportFile(content,type,name){
  const blob=content instanceof Blob?content:new Blob([content],{type});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download=name.replace(/[\\/:*?"<>|]/g,'-');a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000)
}
function filename(name,ext){const at=now();return 'AI雷达_'+dateKey(at).replaceAll('-','')+'-'+clock(at).replace(':','')+'_'+name+'_v001.'+ext}
function exportData(notes){
  if(notes){
    const list=[...library.saved,...oldStars];
    if(!list.length){toast('还没有收藏');return}
    exportFile(exportResearch(list),'text/markdown;charset=utf-8',filename('收藏笔记','md'));
  }else{
    exportFile(JSON.stringify({format:'finance-radar/1',prefs,library},null,2),'application/json',filename('个人阅读备份','json'))
  }
}
async function mergeData(file){
  if(!file)return;
  try{
    if(file.size>4500000)throw Error('文件超过 4.5 MB，未导入');
    const obj=JSON.parse(await file.text());
    if(obj.format!=='finance-radar/1')throw Error('请选择投研雷达导出的备份');
    const imported=loadPrefs({getItem:()=>JSON.stringify(obj.prefs)});
    const books=loadLibrary({getItem:()=>JSON.stringify(obj.library)});
    if(books.saved.some(r=>typeof r.source!=='string'||typeof r.title!=='string'||typeof r.date!=='string'||!Array.isArray(r.tags)||!Array.isArray(r.markets)||!Object.hasOwn(KINDS,r.kind)||typeof r.id!=='string'||!Number.isSafeInteger(r.seen)))throw Error('备份条目格式异常');
    const next=loadPrefs(localStorage),lib=loadLibrary(localStorage);
    for(const w of imported.custom){
      if(!next.custom.some(x=>x.id===w.id||norm(x.name)===norm(w.name)&&x.kind===w.kind))modifyWatch(next,w)
    }
    for(const [k,v]of Object.entries(imported.overrides))if(!next.overrides[k]&&k===v.id)next.overrides[k]=v;
    next.muted=words([...next.muted,...imported.muted]);
    const seen=new Set(lib.saved.map(x=>x.id));
    for(const row of books.saved){
      if(seen.has(row.id))continue;
      seen.add(row.id);lib.saved.push({...compactRecord(row),url:safe(row.url),provider:safe(row.provider),lookup:safe(row.lookup)})
    }
    if(lib.saved.length>500)throw Error('合并会超过 500 条收藏，未导入');
    readItems(lib,books.read.filter(x=>typeof x==='string'));
    const before=localStorage.getItem(STORE);
    localStorage.setItem(STORE,JSON.stringify(next));
    try{localStorage.setItem(LIBRARY,JSON.stringify(lib))}catch(error){
      localStorage.setItem(STORE,before||JSON.stringify(prefs));throw error
    }
    disk();reindex();syncTracking();render();settings();toast('已合并关注、收藏和已读，保留本机同名设置')
  }catch(error){toast(error.name==='Error'?error.message:'备份不可读，或本机空间不足',4500)}
}
async function pdf(id,target){
  const row=findRow(id)||opened;
  if(!row||target.disabled)return;
  const label=target.innerHTML;target.disabled=true;target.textContent='读取中…';
  try{
    const response=await fetch('/api/report/'+encodeURIComponent(id),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:row.title,date:row.date}),signal:AbortSignal.timeout(65000)});
    if(!response.ok||response.headers.get('content-type')!=='application/pdf'){
      const data=await response.json().catch(()=>({}));throw Error(data.error||'未取得原件，请按标题补查')
    }
    const blob=await response.blob();
    if((await blob.slice(0,5).text())!=='%PDF-')throw Error('返回内容不是研报文件');
    exportFile(blob,'application/pdf',row.title.slice(0,105)+'.pdf');
    toast('研报原件已交给浏览器下载')
  }catch(error){toast(error.name==='Error'?error.message:'暂时取不到原件，请稍后重试',5200)}
  finally{target.disabled=false;target.innerHTML=label}
}
async function copy(id){
  const row=findRow(id);if(!row)return;
  try{await navigator.clipboard.writeText([row.title,row.source+' · '+(row.date||'发布时间未知'),safe(row.url),safe(row.provider)].filter(Boolean).join('\n'));toast('已复制标题和出处')}
  catch{toast('当前浏览器未允许复制，请手动选择标题和来源')}
}
async function setPreference(key){
  if(key==='notify'&&!prefs.notify){
    if(!('Notification'in window)||await Notification.requestPermission()!=='granted'){toast('没有取得浏览器通知权限');return}
  }
  if(!updateDisk(STORE,d=>{if(key==='theme')d.theme=d.theme==='dark'?'light':'dark';else d[key]=!d[key]}).ok)return;
  reindex();syncTracking();render();
  if(currentPanel==='settings')settings();
}
function toggleWatch(id,action){
  const w=watchById(id);if(!w)return;
  if(action==='disabled'&&w.disabled&&w.tracking&&active.filter(v=>v.tracking).length>=8){toast('最多同时主动追踪 8 项，请先编辑追踪设置');return}
  if(!updateDisk(STORE,d=>modifyWatch(d,{...w,[action]:!w[action]})).ok)return;
  const query=$('findWatch')?.value||'';
  reindex();syncTracking();render();
  if(currentPanel==='manage')$('entries').innerHTML=entries(watches,managerType,stats,query);
}
function submitWatch(form){
  const data=Object.fromEntries(new FormData(form)), id=form.dataset.id||'custom:'+crypto.randomUUID();
  const w={id,kind:data.kind,name:data.name.trim(),aliases:words(data.aliases),context:words(data.context),reject:words(data.reject),
    ticker:data.kind==='company'?data.ticker.trim().toUpperCase():'',pinned:!!data.pinned,disabled:false,
    tracking:!!data.tracking,term:data.term.trim(),scope:data.scope};
  let error='';
  if(!w.name||w.name.length>80)error='名称请填写 1 到 80 个字';
  if(w.tracking&&((w.term||w.name).length<2||(w.term||w.name).length>50))error='追踪词请填写 2 到 50 个字';
  if(w.tracking&&active.filter(x=>x.tracking&&x.id!==id).length>=8)error='最多主动追踪 8 项，可关闭其他项的主动追踪';
  if(watches.some(x=>x.id!==id&&x.kind===w.kind&&norm(x.name)===norm(w.name)))error='已存在同名关注项，请在列表中编辑或恢复';
  if(error){$('formError').textContent=error;return}
  if(!updateDisk(STORE,d=>modifyWatch(d,w)).ok)return;
  reindex();syncTracking();follow(id);toast('已保存'+TYPES[w.kind]+'关注，可点“查资料”补查');
}
function formSubmit(event){
  event.preventDefault();
  const form=event.target;
  if(form.id==='search'){search($('query').value);return}
  if(form.id==='watchForm'){submitWatch(form);return}
  const values=Object.fromEntries(new FormData(form));
  if(form.id==='filterForm'){
    f.market=values.market;f.source=values.source;f.focus=values.focus;closePanel();changeView()
  }
  if(form.id==='settingsForm'&&updateDisk(STORE,d=>d.muted=words(values.muted)).ok){
    reindex();syncTracking();render();closePanel();toast('屏蔽词已保存')
  }
}

async function check(){
  const target=document.querySelector('.tools [data-act="check"]');
  if(target.disabled)return;target.disabled=true;target.classList.add('spinning');
  try{
    if(!connected)await resync();
    const data=await post('/api/check');
    toast(data.started?'已检查到期来源，新消息会自动出现':data.running?'正在检查来源':'当前没有到期来源，已保持自动更新');
    if(currentPanel==='health')showSources();
  }catch{toast('暂时无法检查更新，继续保留已有内容')}
  finally{setTimeout(()=>{target.disabled=false;target.classList.remove('spinning')},650)}
}
function menu(){
  const state=document.body.classList.toggle('menu-open');$('veil').hidden=!state;
}
function dispatch(event){
  const button=event.target.closest('[data-act]');
  if(!button||button.disabled)return;
  const {act,id=''}=button.dataset;
  switch(act){
    case 'menu':menu();return;
    case 'nav':go(id);return;
    case 'health':showSources();return;
    case 'background':openAlerts();return;
    case 'alertOption':changeAlert(id,button);return;
    case 'settings':settings();return;
    case 'check':check();return;
    case 'theme':setPreference('theme');return;
    case 'preference':setPreference(id);return;
    case 'close':closePanel();return;
    case 'watch':follow(id);return;
    case 'unwatch':go('focus');return;
    case 'add':editWatch('',id||f.type||'company',currentSearch?.query||f.query);return;
    case 'edit':editWatch(id);return;
    case 'manage':manage(id);return;
    case 'enable':toggleWatch(id,'disabled');return;
    case 'pin':toggleWatch(id,'pinned');return;
    case 'detail':showDetail(id);return;
    case 'next':moveDetail(1);return;
    case 'prev':moveDetail(-1);return;
    case 'pdf':pdf(id,button);return;
    case 'copy':copy(id);return;
    case 'save':save(id);return;
    case 'extra':filters();return;
    case 'reset':go(sectionKeys.includes(f.section)?f.section:'focus');return;
    case 'searchTab':currentSearch.tab=id;break;
    case 'tech':f.curated=id==='selected';f.kind=f.curated?'':id;break;
    case 'setType':f.type=id;break;
    case 'setKind':f.kind=id;break;
    case 'market':f.market=id;break;
    case 'report':f.followed=!!id;break;
    case 'followed':f.followed=!f.followed;break;
    case 'toggle':f[id]=!f[id];break;
    case 'fresh':f.fresh=f.fresh?0:previous;f.arrivals=false;break;
    case 'arrivals':f.arrivals=!f.arrivals;f.fresh=0;break;
    case 'lookup':{const w=watchById(id);search(w?.term||w?.name||'');return}
    case 'digest':f.digest=!f.digest;f.arrivals=false;break;
    case 'runQuery':search($('query').value);return;
    case 'clearSearch':go('focus');return;
    case 'expand':
      if(updateDisk(STORE,d=>d.expanded=d.expanded.includes(id)?d.expanded.filter(k=>k!==id):[...d.expanded,id]).ok)renderMenu();return;
    case 'markAll':
      if(!visible.length){toast('没有可标记的动态');return}
      if(updateDisk(LIBRARY,d=>readItems(d,visible.flatMap(r=>r.ids))).ok){toast('已将当前 '+visible.length+' 条动态标为已读');render()}return;
    case 'more':pageSize+=50;shown=visible.slice(0,pageSize);renderFeed();return;
    case 'pause':paused=!paused;if(paused){renderHead();renderWaiting();return}break;
    case 'top':case 'release':paused=false;break;
    case 'markdown':exportData(true);return;
    case 'export':exportData(false);return;
    case 'import':$('importFile').click();return;
    default:return;
  }
  changeView()
}
const readyAt=now();
function notifyNew(list){
  if(!prefs.notify||!('Notification'in window)||Notification.permission!=='granted')return;
  const hour=Number(clock(now()).slice(0,2));
  if(hour<8||hour>=23||now()-lastMessage<45000)return;
  const recent=list.filter(r=>r.hits.length&&!r.muted&&r.url&&r.published>readyAt&&r.precision==='second'
    &&(r.event.reason||r.hits.some(h=>h.pinned))&&!read.has(r.id)&&!recentIds.has(r.url));
  if(!recent.length)return;
  const first=recent[0];
  try{
    const notice=new Notification('投研雷达 · '+first.hits[0].name,{body:first.title+(recent.length>1?' 等 '+recent.length+' 条':'')+'\n'+first.url,tag:'radar-'+first.id,silent:true});
    notice.onclick=()=>{window.focus();showDetail(first.id)};
    lastMessage=now();recent.forEach(r=>recentIds.add(r.url));
    if(recentIds.size>600)recentIds=new Set([...recentIds].slice(-300))
  }catch{toast('浏览器没有发出通知，仍可在页面内查看。')}
}
function ingest(data){
  if(!data||typeof data.cursor!=='string'||!Array.isArray(data.rows)||!Array.isArray(data.removed)||!Array.isArray(data.sources))throw Error('格式异常');
  const oldIds=new Set(rows.keys());
  const incoming=data.rows.map(match);
  const added=incoming.filter(r=>!oldIds.has(r.id));
  sourcesList=data.sources;cursor=data.cursor;lastPulse=now();connected=true;online=data.online;warning=data.warning||'';
  service=data.service||null;
  if(service&&service.revision>revision&&!trackingJob&&!fetchingPlan)refreshPlan();
  if(data.full)rows.clear();
  data.removed.forEach(id=>{rows.delete(id);pending.delete(id)});
  incoming.forEach(row=>rows.set(row.id,row));
  renderHealth();
  if(hydrated&&!data.full)notifyNew(added);
  const freeze=hydrated&&(paused||panel.open||window.scrollY>120||!!pending.size);
  if(!data.full&&!incoming.length&&!data.removed.length&&shown.length)return;
  if(freeze&&f.section!=='research'&&f.section!=='saved'){
    const matches=selectRows(added,f,now(),read,saved);
    for(const row of groupRows(matches))pending.add(row.id);
    renderWaiting();
    held=true;
  }else schedule();
  hydrated=true
}
function live(){
  wire?.close();
  if(!('EventSource'in window)){fallbackPoll();return}
  const stream=new EventSource('/api/live?after='+encodeURIComponent(cursor));
  wire=stream;
  stream.addEventListener('board',event=>{
    if(wire!==stream)return;
    try{ingest(JSON.parse(event.data))}catch{wire.close();connected=false;renderHealth();fallbackPoll()}
  });
  stream.addEventListener('pulse',()=>{
    if(wire===stream){connected=true;lastPulse=now();renderHealth()}
  });
  stream.onopen=()=>{if(wire===stream){connected=true;lastPulse=now();renderHealth()}};
  stream.onerror=()=>{
    if(wire!==stream)return;
    stream.close();connected=false;trackPlan='';renderHealth();fallbackPoll()
  }
}
function fallbackPoll(){
  if(fallback)return;
  fallback=setTimeout(()=>{fallback=null;resync()},4000)
}
let syncing=false,trackingJob=null;
function syncTracking(){
  if(!profileReady||storageError||trackingJob)return trackingJob;
  if(profile.attention)return syncBackground();
  const terms=active.filter(w=>w.tracking).map(w=>({name:w.term||w.name,scope:w.scope||'title'}));
  const json=JSON.stringify(terms);
  if(json===trackPlan)return;
  trackingJob=post('/api/tracking',{terms}).then(()=>{
    trackPlan=json;trackProblem='';
  }).catch(()=>{trackProblem='主动追踪暂未同步，当前仍按本机关注规则筛选。'}).finally(()=>{
    trackingJob=null;renderHealth();
    if(!trackProblem)syncTracking()
  });
  return trackingJob;
}
async function refreshPlan(){
  if(fetchingPlan)return;
  fetchingPlan=true;
  try{await loadProfile();reindex();render()}finally{fetchingPlan=false}
}
function syncBackground(){
  if(fetchingPlan||profile.attention?.error)return;
  let input;
  try{input=serialize(watches,prefs,old)}catch{trackProblem='关注配置不完整，尚未同步到后台。';return}
  const json=JSON.stringify(input);
  if(json===trackPlan)return;
  const payload=JSON.stringify({revision,...input});
  trackingJob=fetch('/api/attention',{method:'POST',body:payload,headers:{'Content-Type':'application/json'},
    keepalive:new TextEncoder().encode(payload).length<=60000,signal:AbortSignal.timeout(8000)}).then(async response=>{
      if(response.status===409){
        await refreshPlan();toast('另一页已修改关注，已取回最新清单。请核对后再编辑。');
        return;
      }
      if(!response.ok)throw Error('未同步');
      const result=await response.json();
      revision=result.revision;trackPlan=json;trackProblem='';
    }).catch(()=>{trackProblem='关注未能保存到后台，将自动重试。'}).finally(()=>{
      trackingJob=null;renderHealth();
      if(!trackProblem&&profileReady)syncTracking()
    });
  return trackingJob;
}
async function loadProfile(){
  try{
    profile=await request('/api/profile',{},6000);profileReady=true;
    const plan=profile.attention;
    if(plan){
      revision=plan.revision;
      if(plan.error)trackProblem=plan.error;
      if(revision>0&&!plan.error){
        const next=restore(plan,prefs);
        if(JSON.stringify(next)!==JSON.stringify(prefs)){
          prefs=next;
          try{localStorage.setItem(STORE,JSON.stringify(prefs))}catch{storageError='无法保留浏览器副本，当前读取后台清单。'}
        }
        trackProblem='';
      }
    }
  }
  catch{profile.warning='暂时读不到关注配置，正在重试。';profileReady=false}
}
async function resync(){
  if(syncing)return;
  syncing=true;wire?.close();wire=null;clearTimeout(fallback);fallback=null;
  try{
    if(!profileReady){await loadProfile();reindex()}
    await syncTracking();
    const data=await request('/api/snapshot?after='+encodeURIComponent(cursor));
    ingest(data);live()
  }catch{connected=false;renderHealth();if(!cursor)render();fallbackPoll()}
  finally{syncing=false}
}
function position(){
  if(connected&&document.visibilityState==='visible'){
    try{localStorage.setItem(POSITION,String(now()))}catch{}
  }
}
function shortcuts(event){
  if(event.ctrlKey||event.altKey||event.metaKey||event.isComposing)return;
  const k=event.key.toLowerCase();
  if(event.target.matches('input,select,textarea,[contenteditable]')){
    if(k==='escape'&&event.target===$('query')){go('focus');$('query').blur()}
    return;
  }
  if(panel.open){
    if(currentPanel!=='detail')return;
    if(k==='j'||k==='arrowright')moveDetail(1);
    if(k==='k'||k==='arrowleft')moveDetail(-1);
    if(k==='s'&&opened)save(opened.id);
    return;
  }
  if(k==='/'){event.preventDefault();$('query').focus();return}
  if(k==='escape'){if(document.body.classList.contains('menu-open'))menu();else go('focus');return}
  if(!shown.length||f.digest)return;
  if(k==='j'||k==='k'){
    event.preventDefault();keyboard=Math.min(shown.length-1,Math.max(0,keyboard+(k==='j'?1:-1)));
    document.querySelectorAll('[data-index]').forEach(el=>el.classList.toggle('cursor',Number(el.dataset.index)===keyboard));
    document.querySelector(`[data-index="${keyboard}"]`)?.scrollIntoView({block:'nearest'});
  }
  if(keyboard>=0&&shown[keyboard]){
    if(k==='s')save(shown[keyboard].id);
    if(k==='enter'&&!event.target.closest('button,a'))showDetail(shown[keyboard].id)
  }
}
async function boot(){
  document.querySelectorAll('[data-icon]').forEach(el=>el.innerHTML=i(el.dataset.icon));
  disk();
  try{const n=Number(localStorage.getItem(POSITION));if(n>0&&n<now())previous=n}catch{}
  const params=new URLSearchParams(location.search);
  if(sectionKeys.includes(params.get('view')))f=freshFilter(params.get('view'));
  if(params.has('watch'))f.focus=params.get('watch');
  if(Object.hasOwn(TYPES,params.get('group')))f.type=params.get('group');
  if(f.section==='focus'&&!f.focus)f.digest=params.get('mode')==='latest';
  await loadProfile();
  reindex();
  if(profile.legacy)$('navfoot').insertAdjacentHTML('beforeend',`<a href="/reader" target="_blank" rel="noopener">${i('book',17)}旧版阅读器${i('external',12)}</a>`);
  renderMenu();renderHead();
  document.addEventListener('submit',formSubmit);
  document.addEventListener('click',dispatch);
  document.addEventListener('input',event=>{
    if(event.target.id==='query'&&!event.isComposing)localSearch();
    if(event.target.id==='findWatch')$('entries').innerHTML=entries(watches,managerType,stats,event.target.value);
  });
  document.addEventListener('change',event=>{
    if(event.target.name==='kind'&&$('codeField')){
      $('codeField').hidden=event.target.value!=='company';
      panel.querySelector('[name="scope"]').value=event.target.value==='person'?'content':'title';
    }
    if(event.target.name==='tracking'&&$('trackingFields'))$('trackingFields').hidden=!event.target.checked;
    if(event.target.id==='span'){f.span=event.target.value;changeView()}
    if(event.target.id==='importFile')mergeData(event.target.files[0])
  });
  $('query').addEventListener('focus',()=>document.body.classList.add('search-open'));
  $('query').addEventListener('blur',()=>setTimeout(()=>document.body.classList.remove('search-open'),180));
  panel.addEventListener('click',event=>{if(event.target===panel){
    const r=panel.getBoundingClientRect();
    if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)closePanel()
  }});
  panel.addEventListener('close',()=>{
    currentPanel='';opened=null;
    if(!pending.size&&!paused)render();
    else renderMenu()
  });
  document.addEventListener('keydown',shortcuts);
  window.addEventListener('storage',evt=>{
    if([LIBRARY,STORE,'ai-radar-reader-v1','ai-radar-preferences-v2',null].includes(evt.key)){disk();reindex();syncTracking();schedule()}
  });
  window.addEventListener('scroll',()=>{
    $('toTop').hidden=scrollY<700;
    if(held&&scrollY<80&&!paused&&!panel.open&&!pending.size){held=false;schedule()}
  },{passive:true});
  window.addEventListener('pagehide',()=>{position();wire?.close()});
  window.addEventListener('pageshow',e=>{if(e.persisted)resync()});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&now()-lastPulse>30000)resync()});
  window.addEventListener('online',resync);
  setInterval(()=>{
    $('clock').textContent=clock(now(),true);
    if(connected&&now()-lastPulse>35000)resync()
  },1000);
  setInterval(()=>{
    position();renderHealth();
    if(!profileReady)loadProfile().then(()=>{reindex();syncTracking();schedule()});
    else if(trackProblem)syncTracking();
    if(!paused&&!panel.open&&window.scrollY<100&&!pending.size)render();
  },30000);
  await resync();position()
}
boot().catch(()=>{$('warnings').textContent='初始化失败，请重新打开投研雷达。'})
