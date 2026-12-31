// Pure helpers shared by the browser and the local regression suite.
export const DAY = 86400000;
export const TYPES = {company:'公司',person:'人物',model:'模型',theme:'方向'};
export const KINDS = {flash:'快讯',news:'新闻',tech:'AI 动态',filing:'公告',report:'研报',model:'模型仓库',policy:'政策',topic:'AI 热点',trend:'市场热点'};
export const PRECISION = {second:'来源发布',minute:'来源发布',created:'仓库创建',display:'平台展示',update:'最近进展',day:'仅有日期',unknown:'发布时间未知'};
export const norm = v => String(v ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
export const esc = v => String(v ?? '').replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
export const words = v => [...new Set((Array.isArray(v)?v:String(v || '').split(/[,，、;\n；]/))
  .filter(x=>typeof x==='string').map(x=>x.trim().slice(0,80)).filter(Boolean))].slice(0,32);
export function safe(v) {
  if (typeof v!=='string'||/[\s\\\x00-\x1f]/.test(v)) return '';
  try {const u=new URL(v);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password ? u.href : ''}catch{return ''}
}
export const beijing = ms => Number.isFinite(ms) && ms>0 ? new Date(ms+8*3600000).toISOString() : '';
export const dateKey = ms => beijing(ms).slice(0,10);
export const clock = (ms,sec=false) => beijing(ms).slice(11,sec?19:16);
export const rank = row => row.published || (row.date ? Date.parse(row.date+'T00:00:00+08:00') : row.detected||0);
export const compare = (a,b)=>rank(b)-rank(a) || (b.catalogRank||0)-(a.catalogRank||0) || (b.seen||0)-(a.seen||0);
export const dateText = (date,today=dateKey(Date.now())) => {
  if (!date) return '发布时间未知';
  if (date===today) return '今天';
  if (Date.parse(today)-Date.parse(date)===DAY) return '昨天';
  return (date.slice(0,4)===today.slice(0,4)?'':date.slice(0,4)+'年')+Number(date.slice(5,7))+'月'+Number(date.slice(8,10))+'日';
};
export function elapsed(ms){
  if (!Number.isFinite(ms)||ms<0) return '未知';
  if (ms<1000) return '不足 1 秒';
  if (ms<60000) return Math.floor(ms/1000)+' 秒';
  if (ms<3600000) return Math.floor(ms/60000)+' 分钟';
  if (ms<DAY) return Math.floor(ms/3600000)+' 小时';
  return Math.floor(ms/DAY)+' 天';
}
const escapeRx = text => text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function literal(term) {
  const text=norm(term);
  if (!text) return '(?!)';
  const left=/^[a-z0-9]/.test(text)?'(?<![a-z0-9])':'';
  const right=/[a-z0-9]$/.test(text)?'(?![a-z0-9])':'';
  return left+escapeRx(text).replace(/ /g,'\\s+')+right;
}
export function matcher(values) {
  const list=words(values).sort((a,b)=>b.length-a.length);
  return list.length ? new RegExp(list.map(literal).join('|'),'i') : null;
}
export function fields(r) {
  return [r.title,r.summary,...(r.tags||[]),r.source].map(norm).filter(Boolean);
}
function expression(w) {
  let list=[w.name,...(w.aliases||[]),...(w.tracking&&w.term?[w.term]:[])];
  if (w.ticker) {
    list.push(w.ticker);
    if (/^\d{1,5}\.hk$/i.test(w.ticker)) list.push(w.ticker.padStart(8,'0'));
  }
  const patterns=[];
  // A short Chinese model alias can also start the name of an unrelated company.
  // Keep literal, user-created and company subscriptions independent.
  if(w.kind==='model'&&w.parent){
    const short=list.filter(t=>t!==w.name&&/^[\u3400-\u9fff]{2}$/.test(t));
    list=list.filter(t=>!short.includes(t));
    const context='(?!(?:集团|集團|水泥|创投|资本|新材|环保|海创|创业|建材|科转))(?=\\s*(?:AI|[Vv]?\\d|视频|視頻|大模型|模型|文生|图生)|[^，。；,.]{0,14}(?:生成视频|视频生成|视频模型|文生视频|图生视频|生成式模型|大模型))';
    for(const alias of short)patterns.push(literal(alias)+context);
  }
  // Only the trusted local configuration can supply regexes. User entries are literals.
  for (const p of (w.patterns||[])) {
    try {new RegExp(p,'i');patterns.push('(?:'+p+')')} catch {}
  }
  const rx = new RegExp([...patterns,...words(list).sort((a,b)=>b.length-a.length).map(literal)].join('|') || '(?!)','i');
  return {w,rx,require:matcher(w.context),exclude:matcher(w.reject)};
}
export function compiler(watches,muted=[],exclusions=[]) {
  const byId=new Map(watches.map(w=>[w.id,w]));
  const patterns=watches.map(w=>{
    const ambiguous=w.kind==='model'&&w.parent&&norm(w.name)===norm(byId.get(w.parent)?.name);
    return {...expression(w),ambiguous};
  });
  const block=matcher(muted), skipTitle=matcher(exclusions);
  return row=>{
    const fields=[row.title,row.summary,...(row.tags||[]),row.source].map(v=>String(v||'').normalize('NFKC').replace(/\s+/g,' ').trim());
    const muted=Boolean(block&&fields.some(f=>block.test(f)))||Boolean(skipTitle&&skipTitle.test(fields[0]));
    const hits=new Map();
    for (const {w,rx,require,exclude,ambiguous} of patterns) {
      const index=fields.findIndex((f,index)=>{
        // A disclosure platform name is not evidence of a listing or regulatory event.
        if(w.kind==='theme'&&index===fields.length-1)return false;
        if(!f||!rx.test(f))return false;
        if(!ambiguous||row.kind==='model')return true;
        const hit=f.match(rx)[0];
        return norm(hit)!==norm(w.name)||/模型|推理|开源|权重|[Mm]odel|[Tt]okens?|参数|训练|(?:DeepSeek|MiniMax)[- ]?(?:[VMRH]\\d|[Cc]oder)/i.test(f);
      });
      if (index<0||require&&!fields.some(f=>require.test(f))||exclude&&fields.some(f=>exclude.test(f))) continue;
      const where=index===0?'标题':index===1?'摘要':index===fields.length-1?'来源':'来源标签';
      hits.set(w.id,{id:w.id,name:w.name,kind:w.kind,term:fields[index].match(rx)[0].slice(0,80),where,pinned:!!w.pinned});
    }
    // Context checks use direct matches only. A shared surname cannot prove its own employer.
    const context=new Set();
    for(const hit of hits.values()){
      const w=byId.get(hit.id);
      if(w.kind==='company')context.add(w.id);
      if(w.kind==='model'&&w.parent)context.add(w.parent);
    }
    for (const [id,hit] of [...hits]){
      const w=byId.get(id);
      if (w.needsContext && (w.parent ? !context.has(w.parent) : !context.size)) {hits.delete(id);continue}
      const parent=byId.get(w.parent);
      if (w.kind==='model'&&parent&&!hits.has(parent.id))
        hits.set(parent.id,{id:parent.id,name:parent.name,kind:'company',term:hit.term,where:'关联模型',pinned:!!parent.pinned});
    }
    const visible=[...hits.values()].filter(h=>!byId.get(h.id)?.disabled).sort((a,b)=>Number(b.pinned)-Number(a.pinned));
    return {...row,hits:visible,muted,fields:fields.map(norm),markets:markets(row),event:eventOf(row)};
  };
}

const RULES=[
  ['澄清回应',/辟谣|澄清|不实|否认|否認|回应|撤回|更正|denies|refutes/i,true],
  ['传闻待核',/傳聞|传闻|网传|傳出|传出|rumou?rs?/i,false],
  ['人事变动',/离职|辞职|卸任|換屆|换届|聘任|罢免|接任|出任|加盟|离任|leaves\b|resigns?\b|steps down|(?:ceo|创始人|首席|负责人).{0,24}加入/i,true],
  ['财报业绩',/业绩预告|业绩快报|利润预警|盈利警告|中期業績|年度業績|发布财报|公布财报|年报|季度报告|季度财报|扭亏|预亏|earnings results/i,true],
  ['资本动态',/回购|回購|配售|增持|减持|減持|融资|收购|出售股权|併購|资产重组|上市聆讯|\bipo\b|acquisition|funding round/i,true],
  ['监管政策',/立案|停牌|复牌|退市|终止上市|終止上市|行政处罚|问询函|制裁|监管函|出口管制|降准|降息|加息|利率决议|monetary policy|fomc/i,true],
  ['产品进展',/正式上线|正式发布|推出|开放权重|开源|公测|发布新|停止服务|下架|introducing|launches|\breleases?\b/i,true],
  ['经营动态',/中标|签约|合同|订单|量产|产能|战略合作|合作协议|重大诉讼|重大事項|重大事项/i,false],
];
export function eventOf(r) {
  const match = RULES.find(([name,regexp])=>regexp.test(r.title)&&
    !(name==='人事变动'&&/(?:加入|加盟)(?:了)?(?:节目|訪談|访谈|直播间|播客)/.test(r.title)&&!/辞职|离职|卸任|离任/.test(r.title)));
  const label = match?.[0] || '';
  const reason=r.featured ? (r.provider?'AIHOT 精选':'来源重点') :
    (match?.[2]&&r.kind!=='report' ? '标题涉及'+label : '');
  return {label,reason};
}
function markets(row){
  const result=new Set(row.markets||[]);
  // Filings use the disclosure venue. A HKEX notice may discuss A shares.
  if(row.kind==='filing'&&result.size)return [...result];
  const text=row.title+' '+(row.tags||[]).join(' ');
  if(/沪深|A股|上证|上交所|深交所|深证|深成指|科创板|沪指|北交所|创业板|沪股|主板上市|[036]\d{5}\.(SZ|SH)/i.test(text)) result.add('cn');
  if(/港股|港交所|港元|恒指|恒生|香港交易所|联交所|聯交所|\d{4,5}\.HK/i.test(text)) result.add('hk');
  if(/美联储|央行|降息|加息|利率|通胀|非农|美国|欧元|欧洲|原油|黄金|美元|日元|期货|国债|道指|纳指|美股|汇率|CPI|PPI|PMI|GDP|FOMC|Federal Reserve|Treasury/i.test(text)) result.add('global');
  return [...result];
}

export function queryMatch(row,query){
  const q=norm(query);
  if(!q)return true;
  return (row.fields||fields(row)).some(f=>f.includes(q)) || (row.hits||[]).some(h=>norm(h.name).includes(q));
}
function fingerprint(row){
  const title=norm(row.title).replace(/^(?:【快讯】|快讯[:：]\s*)/,'').replace(/[。!！]$/,'');
  const exact=row.date+'|'+title;
  if (row.kind==='report')return 'report|'+row.source+'|'+exact;
  if (row.kind==='filing')return 'filing|'+(row.url||row.source)+'|'+exact;
  if (row.kind==='topic'||row.kind==='trend')return row.kind+'|'+row.id;
  // A short shared title alone is not sufficient. Compare a substantive excerpt after
  // the dateline; keep corrections, reversals, quantities and different editions apart.
  const body=norm(row.summary).slice(0,420);
  const changes=(body.match(/澄清|否认|否認|不实|辟谣|误传|更正|取消|终止|撤回|延期|尚未|并未|denied|cancelled|withdrawn/g)||[]).join(',');
  if (row.kind==='model')return exact+'|'+row.url;
  if (title.length<16){
    const lead=body.split(/[,。！？;:]/).slice(0,6).find(s=>s.trim().length>=16&&s.trim()!==title);
    if(title.length>=9&&lead&&body.length>=32){
      const amounts=(body.match(/[+\-]?\d+(?:\.\d+)?(?:%|亿元|万元|元|亿美元|点|股|吨)/g)||[]).join(',');
      return [exact,lead.trim(),changes,amounts].join('|');
    }
    return [exact,row.url||row.id,changes].join('|');
  }
  return exact+'|'+changes;
}
export function groupRows(rows) {
  const groups=new Map();
  for (const r of rows) {
    const key=fingerprint(r);
    const list=groups.get(key);
    if (list) list.push(r); else groups.set(key,[r]);
  }
  return [...groups.values()].map(list=>{
    const chosen=list[0];
    if(list.length===1) return {...chosen,refs:list,ids:[chosen.id]};
    const hits=new Map(),refs=new Map();
    for(const r of list){
      for(const h of r.hits||[]) if(!hits.has(h.id))hits.set(h.id,h);
      const key=r.url||r.id;
      if(!refs.has(key)||r.featured)refs.set(key,r);
    }
    const selected=list.find(r=>r.featured);
    const earliest=list.reduce((a,b)=>a.seen<=b.seen?a:b);
    return {...chosen,hits:[...hits.values()],refs:[...refs.values()],ids:list.map(r=>r.id),featured:!!selected,
      firstReceipt:earliest.seen,firstLive:!!earliest.live,
      provider:selected?.provider||chosen.provider,reason:selected?.reason||chosen.reason,event:selected?.event||chosen.event};
  });
}

export function sessionArrivals(rows,started) {
  const arrival = r=>r.firstReceipt??r.seen;
  return rows.filter(r=>r.published&&arrival(r)>=started&&((r.firstLive??r.live)||r.published>=started))
    .sort((a,b)=>arrival(b)-arrival(a)||compare(a,b));
}

export function within(row,span,now) {
  if (span==='all')return true;
  if (span==='today') return Boolean(row.date)&&row.date===dateKey(now);
  if (!row.published) return span==='7d' && !!row.date && row.date>=dateKey(now-6*DAY);
  return row.published<=now && now-row.published<=({'1h':3600000,'6h':21600000,'24h':DAY,'7d':7*DAY}[span]||DAY);
}
export function selectRows(rows,f,now,read,saved){
  return rows.filter(r=>{
    if(f.section!=='saved' && r.muted)return false;
    if (f.section==='saved'&&!saved.has(r.id))return false;
    if (f.section==='focus'&&!r.hits.length)return false;
    if (f.section==='flash'&&r.kind!=='flash')return false;
    if (f.section==='filing'&&r.kind!=='filing')return false;
    if (f.section==='report'&&r.kind!=='report')return false;
    if (f.section==='tech'&&!['tech','model'].includes(r.kind))return false;
    if (f.section==='macro'&&!r.markets.includes('global'))return false;
    if (f.section==='hot'&&!['topic','trend'].includes(r.kind))return false;
    if (f.section!=='hot'&&f.section!=='saved'&&['topic','trend'].includes(r.kind))return false;
    if (f.focus&&!r.hits.some(h=>h.id===f.focus))return false;
    if (f.type&&!r.hits.some(h=>h.kind===f.type))return false;
    if(f.market&&!r.markets.includes(f.market))return false;
    if(f.kind&&r.kind!==f.kind)return false;
    if(f.source&&r.channel!==f.source)return false;
    if(f.curated&&!r.featured)return false;
    if(f.priority&&!r.event.reason&&!r.hits.some(h=>h.pinned))return false;
    if(f.unread&&read.has(r.id))return false;
    if(f.fresh && (!r.published||r.published<=f.fresh||r.published>now))return false;
    if(f.followed&&!r.hits.length)return false;
    return within(r,f.span,now) && queryMatch(r,f.query);
  })
}
export function metrics(groups,now){
  const counts=new Map(),hist=Array(24).fill(0);
  let total=0;
  for(const r of groups){
    if(!r.hits.length||!r.published||r.published>now||now-r.published>=DAY||r.muted||['topic','trend'].includes(r.kind))continue;
    hist[23-Math.floor((now-r.published)/3600000)]++;
    total++;
    for(const h of r.hits)counts.set(h.id,(counts.get(h.id)||0)+1)
  }
  return {counts,hist,total}
}

// One latest record per subject, including subjects with no visible evidence.
export function latestByWatch(watches,rows,type=''){
  const active=watches.filter(w=>!w.disabled&&(!type||w.kind===type));
  const map=new Map(active.map(w=>[w.id,{w,row:null,count:0}]));
  for(const r of rows){
    for(const hit of r.hits){
      const cell=map.get(hit.id);
      if(!cell)continue;
      cell.count++;
      if(!cell.row||compare(r,cell.row)<0)cell.row=r;
    }
  }
  return [...map.values()].sort((a,b)=>Number(!!b.w.pinned)-Number(!!a.w.pinned)||
    Number(!!b.row)-Number(!!a.row)||(a.row&&b.row?compare(a.row,b.row):0))
}

export function issuerCode(query,watches){
  const q=norm(query);
  if(/^(?:\d{5}|\d{1,5}\.hk|[0369]\d{5}(?:\.(?:sz|sh|bj))?)$/i.test(q))return q.toUpperCase();
  if(!watches)return '';
  const matches=watches.filter(w=>w.kind==='company'&&w.ticker&&!w.disabled&&[w.name,...(w.aliases||[])].some(t=>norm(t)===q));
  return matches.length===1?issuerCode(matches[0].ticker,null):'';
}
