import {esc as e,safe,clock,dateKey,dateText,elapsed,beijing,TYPES,KINDS,PRECISION,rank,queryMatch,DAY} from './engine.mjs';
import {icon as i} from './icons.mjs';

export const NAV={focus:'关注动态',all:'全部资讯',flash:'市场快讯',filing:'公司公告',report:'机构研报',tech:'AI 动态',macro:'全球宏观',hot:'热点追踪',saved:'我的收藏'};
export const SEARCH={latest:'AIHOT',issuer:'公告原件',news:'本机新闻',filing:'本机公告',report:'本机研报'};
export const btn=(act,label,ico='',cls='',id='')=>`<button type="button" class="${cls}" data-act="${act}" data-id="${e(id)}">${ico?i(ico,16):''}${e(label)}</button>`;
export const mini=(act,label,ico,id='',cls='')=>`<button type="button" class="iconbtn ${cls}" data-act="${act}" data-id="${e(id)}" title="${e(label)}" aria-label="${e(label)}">${i(ico,17)}</button>`;
export const external=(href,label,cls='')=>safe(href)?`<a class="${cls}" href="${e(safe(href))}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${e(label)}${i('external',13)}</a>`:'';
export const pill=(act,id,label,selected,amount)=>`<button data-act="${act}" data-id="${e(id)}" aria-pressed="${Boolean(selected)}" class="pill${selected?' active':''}">${e(label)}${amount!=null?`<small>${amount}</small>`:''}</button>`;
export const timeFull=ms=>ms?dateKey(ms)+' '+clock(ms,true):'未记录';
export const option=(v,k,cur)=>`<option value="${e(v)}"${v===cur?' selected':''}>${e(k)}</option>`;
export const input=(name,label,value='',placeholder='',extra='')=>`<label class="field">${e(label)}<input autocomplete="off" maxlength="260" name="${name}" value="${e(value)}" placeholder="${e(placeholder)}" ${extra}></label>`;
export function nav(section,unread,saved) {
  return Object.entries(NAV).map(([k,title])=>`${k==='saved'?'<hr>':''}<button data-act="nav" data-id="${k}" class="navitem ${section===k?'chosen':''}" ${section===k?'aria-current="page"':''}>
    ${i(k==='all'?'grid':k,19)}<span>${title}</span>${k==='focus'&&unread?`<b>${unread>999?'999+':unread}</b>`:k==='saved'&&saved?`<small>${saved}</small>`:''}</button>`).join('');
}
export function topicMenu(watches,expanded,counts,filter){
  return Object.entries(TYPES).map(([k,name])=>{
    const list=watches.filter(w=>w.kind===k&&!w.disabled).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||Number(!!b.tracking)-Number(!!a.tracking)||(counts.get(b.id)||0)-(counts.get(a.id)||0));
    const open=expanded.includes(k);
    return `<button data-act="expand" data-id="${k}" class="folder ${filter.type===k?'sel':''}" aria-expanded="${open}">${i(k,17)}${name}<span>${list.length}</span>${i(open?'down':'right',14)}</button>
    ${open?`<div class="sublinks">${list.slice(0,4).map(w=>`<button data-act="watch" data-id="${e(w.id)}" class="${filter.focus===w.id?'sel':''}" title="${e(w.name)}"><span>${w.pinned?i('pin',12):''}${e(w.name)}</span><small>${counts.get(w.id)||''}</small></button>`).join('')}
    <button data-act="manage" data-id="${k}" class="all-link">${list.length>4?'查看全部 '+list.length+' 项':'管理'+name}${i('right',12)}</button></div>`:''}`
  }).join('')
}
function showText(text,q){
  if (!q) return e(text);
  const index=text.toLowerCase().indexOf(q.toLowerCase());
  return index===-1?e(text):e(text.slice(0,index))+'<mark>'+e(text.slice(index,index+q.length))+'</mark>'+e(text.slice(index+q.length));
}
const stamp=r=>r.published?clock(r.published,r.precision!=='minute'):r.date?r.date.slice(5):r.detected&&r.kind!=='trend'?clock(r.detected):'—';
const dateLabel=r=>r.precision==='day'?'仅日期':r.precision==='created'?'创建':r.precision==='display'?'展示':r.precision==='update'?'更新':!r.published?(r.kind==='trend'?'无时间':'收录'):'';
function badges(row,limit=3){
  const hits=row.hits.filter((h,i,all)=>all.findIndex(x=>x.name===h.name)===i);
  const tags=hits.slice(0,limit).map(h=>`<button data-act="watch" data-id="${e(h.id)}" class="chip ${h.kind}" title="${e(h.where+'命中 '+h.term)}">${h.pinned?i('pin',12):''}${e(h.name)}</button>`);
  if(hits.length>limit)tags.push(`<span class="extra">+${hits.length-limit}</span>`);
  return tags.join('');
}
export function card(r,{read,saved,q,focus,section,arrivals},index){
  const wasRead=read.has(r.id),star=saved.has(r.id);
  const emphasis=r.featured||r.event.reason||r.hits.some(h=>h.pinned);
  const date=section==='saved'?dateKey(r.savedAt):r.date;
  let flag=r.event.label;
  if (r.kind==='report'||r.kind==='filing'||r.kind==='policy'||r.kind==='model')flag=KINDS[r.kind];
  else if(r.featured)flag=r.provider?'精选':'重点';
  if (r.kind==='topic')flag='热点';
  const sub=r.summary && r.summary!==r.title && !(r.title.length>58 && r.summary.startsWith(r.title))?r.summary:'';
  return `<article class="story ${wasRead?'read':''} ${emphasis?'signal':''}" data-row="${e(r.id)}" data-index="${index}" data-published="${Number(r.published)||0}" data-first="${Number(r.seen)||0}" data-channel="${e(r.channel)}">
    <div class="stamp"><time title="${e(date||'')} ${e(PRECISION[r.precision])}">${e(stamp(r))}</time>${arrivals&&date?`<small>${e(date.slice(5))}</small>`:''}${dateLabel(r)?`<small>${dateLabel(r)}</small>`:''}</div>
    <div class="line"><span></span></div>
    <div class="copy">
      <div class="headline"><button class="open-row" data-act="detail" data-id="${e(r.id)}">${flag?`<span class="flag ${r.kind} ${r.featured?'featured':''}">${e(flag)}</span>`:''}${showText(r.title,q)}</button>
      ${r.legacy?`<span class="legacy">旧版</span>`:mini('save',star?'取消收藏':'收藏','saved',r.id,star?'starred':'row-action')}</div>
      ${sub?`<p class="syn" data-act="detail" data-id="${e(r.id)}">${showText(sub,q)}</p>`:''}
      <div class="byline">
        ${arrivals?`<span class="receipt">本机收到 ${timeFull(r.firstReceipt??r.seen).slice(5)}</span>`:''}
        ${r.url?external(r.url,r.source,'publisher'):`<span>${e(r.source)}</span>`}
        ${r.pdf?btn('pdf','原件','download','textbtn',r.id):''}
        ${!r.url&&!r.pdf?`<span class="soft">${r.kind==='filing'?'仅片段':'直播页'}</span>`:''}
        ${r.provider&&r.kind!=='topic'?external(r.provider,'AIHOT','credit'):''}
        ${r.hits.length?`<b class="sep">·</b>${badges(r,3)}`:''}
        ${r.refs.length>1?btn('detail',r.refs.length+' 篇同题','theme','textbtn',r.id):''}
        ${Number(r.sourceCount)>0?`<span>${Number(r.sourceCount)} 个出处</span>`:''}
        ${r.event.label&&r.event.label!==flag?`<span class="cue">${e(r.event.label)}</span>`:''}
      </div>
    </div>
  </article>`;
}
export function timeline(rows,s,now){
  let previous='';
  const today=dateKey(now);
  const parts=[];
  rows.forEach((r,j)=>{
    const key=s.arrivals?'arrival':r.date||(r.detected&&r.kind!=='trend'?'unknown':'hot');
    if(key!==previous){
      previous=key;
      if(s.arrivals)parts.push('<div class="day"><strong>本次新到</strong><span>按接收时间排序，时间轴保留来源时间</span></div>');
      else parts.push(`<div class="day"><strong>${key==='hot'?'未标注发布时间':key==='unknown'?'仅有收录时间':dateText(key,today)}</strong>
      ${r.date?`<span>${r.date.replaceAll('-','.')}</span>`:''}</div>`)
    }
    parts.push(card(r,s,j));
  });
  return parts.join('');
}
export function pulse(stats,now,watches) {
  const max=Math.max(1,...stats.hist);
  const bars=stats.hist.map((v,j)=>{
    const height=Math.max(1,Math.round(v/max*42)),x=j*10+1;
    return `<rect x="${x}" y="${44-height}" width="7" height="${height}" rx="1.7" class="${v?(j===23?'latestbar':'bar'):'emptybar'}"><title>${clock(now-(24-j)*3600000)} – ${clock(now-(23-j)*3600000)} · ${v} 条</title></rect>`
  }).join('');
  const popular=watches.filter(w=>stats.counts.has(w.id)).sort((a,b)=>stats.counts.get(b.id)-stats.counts.get(a.id)).slice(0,3);
  return `<section class="sidebox activity"><div class="sideheading"><h2>关注热度</h2><span>近 24 小时</span></div>
    <div class="measure"><b>${stats.total}</b> 条动态<span>涉及 ${stats.counts.size} 个关注项</span></div>
    <svg class="hist" viewBox="0 0 240 46" preserveAspectRatio="none" role="img" aria-label="近24小时每小时的关注动态数量">${bars}</svg>
    <div class="axis"><span>${clock(now-DAY)}</span><span>${clock(now-DAY/2)}</span><span>现在</span></div>
    ${popular.length?`<div class="popular">${popular.map(w=>`<button data-act="watch" data-id="${e(w.id)}"><span>${e(w.name)}</span><b>${stats.counts.get(w.id)}</b></button>`).join('')}</div>`:''}
  </section>`
}
export function sideNews(title,list,section,now){
  const hot=section==='hot';
  return `<section class="sidebox ${hot?'ranking':'ticker'}"><div class="sideheading">
    <h2>${hot?'':`<span class="dot"></span>`}${title}</h2>${btn('nav','全部','right','plain next',section)}</div>
    ${list.map((r,j)=>`<button class="sideitem" data-act="detail" data-id="${e(r.id)}">
      ${hot?`<em>${String(r.position||j+1).padStart(2,'0')}</em>`:`<time>${dateKey(now)===r.date?clock(r.published):e(r.date.slice(5))}</time>`}
      <span>${e(r.title)}</span></button>`).join('')||'<p class="hint">暂无可核对的动态</p>'}
    ${hot?`<div class="sidecredit">${external('https://aihot.news/hot','AIHOT 热点榜')}</div>`:''}
  </section>`;
}
export function panelHeader(title,sub=''){
  return `<div class="panelhead"><h2 id="paneltitle">${e(title)}</h2>${sub?`<span>${e(sub)}</span>`:''}${mini('close','关闭','close')}</div>`;
}
export function detail(r,source,saved,related) {
  const date=r.date||'未知';
  const published=r.published?date+' '+clock(r.published,r.precision!=='minute'):date;
  const delay=r.published&&r.precision==='second'&&r.seen>=r.published&&!r.legacy;
  const receipt=delay&&r.detected>=r.published&&r.detected<=r.seen;
  const notes=[];
  if(r.provider)notes.push('AIHOT 转述或整理，重要事实请核对原文。');
  if(r.kind==='report')notes.push('研报为机构观点。日期按来源标注，请到原站查看公开详情和全文权限。');
  if(r.kind==='filing'&&!r.url)notes.push('当前只有片段。查原件时请按公司和标题核对。');
  if(!r.url&&!r.pdf&&r.kind==='flash')notes.push('暂无单条链接，可按所示时间回直播页核对。');
  if(r.kind==='trend')notes.push('来源收录在近六小时热点中，未给出原文发布时间。');
  return panelHeader(KINDS[r.kind]||'资讯',r.source)+`<div class="panelbody detail">
    <div class="small caps">${e(published)} · ${e(PRECISION[r.precision])}</div>
    <h2>${e(r.title)}</h2>
    <div class="inline">${badges(r,8)}</div>
    ${r.summary?`<p class="bodytext">${e(r.summary)}</p>`:'<p class="hint">来源仅提供标题，更多细节请核对原文。</p>'}
    ${r.reason?`<blockquote><strong>${r.provider?'AIHOT 推荐理由':'来源标记'}</strong>${e(r.reason)}</blockquote>`:''}
    ${notes.map(n=>`<p class="hint">${e(n)}</p>`).join('')}
    <div class="inline actions">
      ${r.pdf?btn('pdf','阅读研报原件','book','primary',r.id):external(r.url,r.kind==='filing'?'查看公告':'查看原文','primary')}
      ${r.lookup?external(r.lookup,r.kind==='flash'?'打开直播页':'公告查询入口','outline'):''}
      ${r.provider?external(r.provider,r.kind==='topic'?'查看事件进展':'AIHOT 站内页','outline'):''}
      ${r.legacy?'':btn('save',saved?'已收藏':'收藏','saved',saved?'outline starred':'outline',r.id)}
      ${btn('copy','复制出处','copy','outline',r.id)}
    </div>
    ${r.hits.length||r.event.reason?`<section class="explain"><h3>为什么出现</h3>
      ${r.hits.map(h=>`<div class="why">${i(h.kind,16)}<b>${e(h.name)}</b><span>${e(h.where)} · ${e(h.term)}</span>${btn('lookup','补查','','textbtn',h.id)}</div>`).join('')}
      ${r.event.reason?`<p>${e(r.event.reason)}。重点标记用于筛选，消息仍需核实。</p>`:''}
    </section>`:''}
    ${r.refs.length>1?`<section><h3>同题报道 <small>仅按标题归组，转载不等于独立证实</small></h3>${r.refs.map(x=>`<div class="evidence">${external(x.url,x.source)||e(x.source)}<span>${e(x.published?timeFull(x.published):x.date)}</span></div>`).join('')}</section>`:''}
    <section><h3>来源与时间 <small>北京时间</small></h3><dl>
      <dt>取自</dt><dd>${e(source?.name||r.source)}</dd>
      <dt>${e(PRECISION[r.precision])}</dt><dd>${e(published)}</dd>
      ${r.detected&&r.kind!=='trend'?`<dt>上游收录</dt><dd>${timeFull(r.detected)}</dd>`:''}
      <dt>${r.legacy?'原收藏时间':'本机首次收到'}</dt><dd>${timeFull(r.seen)}</dd>
      ${delay?`<dt>发布至本机</dt><dd>${elapsed(r.seen-r.published)}${r.live?'':'（含首次补录等待）'}</dd>`:''}
      ${receipt?`<dt>发布至上游收录</dt><dd>${elapsed(r.detected-r.published)}</dd>
      <dt>收录至本机</dt><dd>${elapsed(r.seen-r.detected)}</dd>`:''}
    </dl></section>
    ${related.length?`<section><h3>相关动态 <small>命中相同关注项</small></h3>${related.map(x=>`<button class="relation" data-act="detail" data-id="${e(x.id)}"><time>${e(x.date.slice(5))}</time><span>${e(x.title)}</span></button>`).join('')}</section>`:''}
    <div class="inline footerbuttons">${btn('prev','上一条','left','outline')}${btn('next','下一条','right','outline next')}</div>
  </div>`;
}

export function digestTable(latest,now){
  return `<div class="digestlist">${latest.map(({w,row,count})=>{
    const date=row?.date;
    const time=row?.published&&row?.precision!=='day'?clock(row.published):'';
    const when=row?(date?dateText(date,dateKey(now))+' '+time:'收录 '+clock(row.detected)):'';
    return `<div class="digestrow ${row?'':'silent'}">
      <button class="identity" data-act="watch" data-id="${e(w.id)}">
        <span>${i(w.kind,15)}${TYPES[w.kind]}${w.pinned?i('pin',12):''}</span>
        <strong>${e(w.name)}</strong>
      </button>
      <div class="latestcopy">
        ${row?`<button class="digestlink" data-act="detail" data-id="${e(row.id)}">${e(row.title)}</button>
          <div class="latestmeta"><time>${e(when.trim())}</time><span>${e(row.source)}</span>
          ${btn('watch','共 '+count+' 条','right','textbtn next',w.id)}</div>`:
          `<span class="small">当前筛选范围内未命中</span>`}
      </div>
      <div class="latestaction">${btn('lookup','补查','search','plain',w.id)}
        ${mini('edit','编辑'+w.name,'edit',w.id)}</div>
    </div>`
  }).join('')}</div>`
}
