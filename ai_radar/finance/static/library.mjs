import {TYPES,words,norm,safe} from './engine.mjs';
export const STORE='finance-radar.v1';
export const LIBRARY='finance-radar.library.v1';
export const POSITION='finance-radar.last.v1';
export const defaults = ()=>({version:1,custom:[],overrides:{},muted:[],theme:'light',compact:false,
  expanded:['company'],ignoreLegacy:false,notify:false,ignoreExclude:false});
export const empty=()=>({version:1,read:[],saved:[]});
const txt=(s,max=80)=>typeof s==='string'?s.trim().slice(0,max):'';
const validId=id=>typeof id==='string'&&/^[\w:-]{1,120}$/.test(id);
export function watchFields(x) {
  if(!x||!Object.hasOwn(TYPES,x.kind)||!txt(x.name)||!validId(x.id)) throw Error('关注项格式不正确');
  return {name:txt(x.name),kind:x.kind,id:x.id,aliases:words(x.aliases),ticker:txt(x.ticker,32),
    context:words(x.context),reject:words(x.reject),disabled:x.disabled===true,pinned:x.pinned===true,
    tracking:x.tracking===true,term:txt(x.term,50),scope:x.scope==='content'?'content':'title'};
}
export function subscriptions(settings,profile,old={}) {
  const list=[];
  for(const base of profile.watch||[]){
    const disabled=base.kind==='company'&&Array.isArray(old.companies)&&!old.companies.includes(base.id.slice(8));
    const override=settings.overrides[base.id];
    const w={...base,disabled,tracking:!!base.ticker,term:'',scope:base.kind==='person'?'content':'title',
      ...(override||{}),kind:base.kind,id:base.id,patterns:base.patterns};
    list.push(w);
  }
  if(!settings.ignoreLegacy)for (const [i,name] of words(old.topics).entries()){
    if (list.some(w=>norm(w.name)===norm(name)))continue;
    const id='legacy:'+encodeURIComponent(name).replaceAll('%','').slice(0,96);
    list.push({id,kind:'theme',name,aliases:[],...settings.overrides[id]});
  }
  return [...list,...settings.custom];
}
export function loadPrefs(storage){
  const raw=storage.getItem(STORE);
  if(!raw)return defaults();
  const obj=JSON.parse(raw);
  if(obj?.version!==1||!Array.isArray(obj.custom)||!obj.overrides||typeof obj.overrides!=='object')throw Error('关注清单格式异常，保留原记录');
  const prefs=defaults();
  prefs.custom=obj.custom.map(watchFields);
  for(const [id,value] of Object.entries(obj.overrides)){
    if(validId(id)&&id.includes(':'))prefs.overrides[id]=watchFields(value);
  }
  prefs.expanded=Array.isArray(obj.expanded)?obj.expanded.filter(k=>Object.hasOwn(TYPES,k)):['company'];
  for(const k of ['compact','ignoreLegacy','notify','ignoreExclude'])prefs[k]=obj[k]===true;
  prefs.theme=obj.theme==='dark'?'dark':'light';
  prefs.muted=words(obj.muted);
  return prefs;
}
export function loadLibrary(storage){
  const raw=storage.getItem(LIBRARY);
  if(!raw)return empty();
  const obj=JSON.parse(raw);
  if(obj?.version!==1||!Array.isArray(obj.saved)||!Array.isArray(obj.read)||obj.saved.some(r=>!r?.title||!validId(r.id)))
    throw Error('收藏格式异常，保留原记录');
  return obj;
}
export function modifyWatch(prefs,watch) {
  const w=watchFields(watch);
  if (w.id.startsWith('custom:')){
    const idx=prefs.custom.findIndex(x=>x.id===w.id);
    if(idx===-1){
      if(prefs.custom.length>=180)throw Error('已达 180 个自定义关注项');
      prefs.custom.unshift(w);
    }else prefs.custom[idx]=w;
  }else prefs.overrides[w.id]=w;
}
export function oldFavorites(storage){
  const old=JSON.parse(storage.getItem('ai-radar-reader-v1')||'null');
  if(!old)return [];
  if(!Array.isArray(old.starred))throw Error('旧版收藏读取失败');
  return old.starred.filter(r=>r?.title&&validId(r.key)).map(r=>{
    const pub=Date.parse(r.published_at);
    const seen=Date.parse(r.saved_at)||0;
    return {id:r.key,title:txt(r.title,400),summary:txt(r.summary||r.description,1050),kind:'news',channel:'legacy',
      source:txt(r.source_name||r.sources?.[0]?.source_name)||'旧版收藏',provider:safe(r.provider_url),
      url:safe(r.original_url||r.url||r.sources?.[0]?.original_url),published:pub||null,date:pub?new Date(pub+8*3600000).toISOString().slice(0,10):'',
      seen,savedAt:seen,precision:pub?'second':'unknown',tags:[],markets:[],legacy:true}
  });
}
export function compactRecord(row){
  const {fields,hits,refs,ids,muted,event,...snap}=row;
  return snap;
}
export function toggleSave(lib,row,at=Date.now()){
  const i=lib.saved.findIndex(x=>x.id===row.id);
  if(i!==-1){lib.saved.splice(i,1);return false}
  if(lib.saved.length>=500)throw Error('收藏已达 500 条，请先导出再整理');
  lib.saved.unshift({...compactRecord(row),savedAt:at});
  return true;
}
export function readItems(lib,ids){
  lib.read=[...new Set([...ids,...lib.read])].slice(0,6000);
}
export function exportResearch(rows){
  return rows.map(r=>{
    const url=safe(r.url);
    return ['## '+r.title.replace(/[\r\n]/g,' '),[r.date||'发布时间未知',r.source].join(' · '),
      r.summary||'',url?'原文 '+url:(r.pdf?'请到原站查看全文':'未提供直链'),
      r.provider?'AIHOT '+safe(r.provider):''].filter(Boolean).join('\n\n')
  }).join('\n\n---\n\n')
}
