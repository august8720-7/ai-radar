// Runs in the resident matcher and the test suite. Inputs are inert source fields only.
import {compiler, norm, safe, dateKey} from './engine.mjs';

const deny=/辟谣|澄清|否认|否認|不实|撤回|更正|終止|终止|取消|refutes?|denies|withdrawn|cancel(?:led|s)/i;
const hearsay=/传闻|傳聞|网传|疑似|或将|拟于|未获证实|据传|rumou?rs?|reportedly|may launch/i;
const noise=/盘中速报|涨跌幅榜|今日行情|解盘|技术分析|资金流向|持股变动明细|早报|晚报|每日一图|深度解读|荐股|概念股一览|概念盘点|涨停分析|回顾|投资者问答|招募|优惠|教程|测评合集|月報表|月报表|翌日披露報表|回購股份之翌日/i;
const active=[
  ['人事变动',/离职|離職|辞职|辭任|卸任|换届|罢免|新任|聘任|接任|出任|加盟|离任|加入(?:了)?[\u4e00-\u9fffA-Za-z]{2,}|接掌|接替|辞去|\b(?:joins?|leaves?|departs?|resigns?|steps down|appointed)\b/i],
  ['监管与风险',/立案调查|被立案|停牌|复牌|復牌|退市|终止上市|終止上市|暂停上市|处罚|處罰|监管函|问询函|禁令|调查令|出口管制|制裁|反垄断|召回|破产|违约|泄露|泄漏|数据外泄|被入侵|重大事故|重大诉讼|重大仲裁|遭攻击|ban(?:ned)?|breach|sanctions?/i],
  ['业绩财报',/业绩预告|业绩快报|业绩修正|业绩指引|盈利警告|盈喜|盈警|盈利預告|中期業績|年度業績|季度業績|业务更新|扭亏|预亏|财报|年度报告|季度报告|年报披露|净利润.{0,10}(?:同比|下降|增长|亏损)|earnings results|financial results/i],
  ['资本与股权',/增持|减持|減持|回购(?:计划|方案|注销|股份)|回購計劃|并购|要约收购|收购|收購|定增|增发|配售|股权变更|控制权|重大资产重组|上市聆讯|招股书|股份激励|股份激勵|授予.{0,10}(?:股份|奖励|獎勵)|融资|新股发行|IPO\b|acquisition|funding round|raises?\s+\$/i],
  ['重要经营进展',/重大合同|重大订单|中标|量产|停产|复产|战略合作|达成合作|签署.{0,10}(?:合同|协议)|大规模裁员|裁员|停服|关停|业务剥离|重组|达成协议|strategic partnership|layoffs/i],
  ['模型与产品',/正式发布|宣布发布|上线|发布(?:了)?(?:新|首|模型|[ A-Z0-9])|面向.{0,10}开放|推出|发布会|开源|开放(?:权重|下载|测试)|开放公测|公测|开放申请|更新至|涨价|降价|提价|调价|下架|发布价格|停止服务|暂停服务|重大故障|introducing\b|launch(?:es|ed)?\b|releases?\b|now available|open[- ]weights?|outage/i],
  ['政策变化',/政策落地|实施细则|印发|出台|央行.{0,14}(?:降准|降息|加息)|利率决议|调降.{0,10}利率|加征关税|关税调整|FOMC statement|monetary policy statement/i],
];

function material(row){
  const title=row.title;
  if(noise.test(title)||(!deny.test(title)&&hearsay.test(title)))return '';
  if(deny.test(title)&&/传闻|辟谣|澄清|否认|不实|撤回|更正|取消|denies|refutes?/i.test(title))return '澄清与更正';
  for(const [label,re] of active){
    if(!re.test(title))continue;
    if(label==='人事变动'&&/(?:参加|加入|加盟)(?:了)?(?:节目|播客|访谈|论坛|直播间|会议|协会|联盟)|joins? (?:our |the )?(?:podcast|panel|show|webinar)/i.test(title))continue;
    if(label==='人事变动'&&/加入|joins?/i.test(title)&&!row.hits.some(x=>x.kind==='person')&&
       !/离职|離職|首席|负责人|创始人|CEO|CTO|高管|总裁|董事|科学家|总监|工程师|研究员|founder|chief/i.test(title))continue;
    return label;
  }
  if(row.kind==='model'&&/^hf-/.test(row.channel)&&!/(?:gguf|bnb|awq|gptq|int[48]|fp[48]|[-_]bf16|quant|adapter|lora|demo|test)\b/i.test(title))return '公开模型仓库';
  if(row.hits.some(h=>h.kind==='model')&&/发布|迭代|重大更新|升级|正式开放|开放使用|开始推送|预览版|beta|preview/i.test(title))return '模型进展';
  if(row.featured&&!/观点|研报|教程|盘点|猜想|访谈|评论|问答|榜单|深度分析/.test(title))return row.provider?'AIHOT 精选':'来源标为重点';
  return '';
}

export function important(raw,match){
  if(!raw?.published || !safe(raw.url)||['topic','trend','report'].includes(raw.kind))return null;
  const row=match(raw);
  if(row.muted||!row.hits.length)return null;
  const title=norm(row.title);
  const lead=norm(row.summary).slice(0,95);
  const headline=row.hits.filter(h=>h.where==='标题'||(h.where==='关联模型'&&title.includes(norm(h.term)))||
    (h.where==='来源标签'&&['filing','model'].includes(row.kind))||
    (h.where==='来源'&&['openai','deepmind','nvidia','fed'].includes(row.channel)));
  const relevant=headline.length?headline:row.hits.filter(h=>h.where==='摘要'&&lead.includes(norm(h.term))&&
    /核心|离职|出任|CEO|重大|回购|监管|停牌|违约|制裁|立案|获批|首席|创始人/i.test(title)&&
    lead.indexOf(norm(h.term))<36);
  if(!relevant.length)return null;
  const label=material(row);
  if(!label)return null;
  const subject=[...new Set(relevant.map(h=>h.name))].slice(0,4);
  const headlineKey=title.replace(/^(?:【(?:快讯|公告|突发|独家)】|(?:快讯|消息)[:：]\s*)/,'')
    .replace(/[“”"‘’\s。！？,!，、:：]/g,'');
  const revision=deny.test(title)?'update':'main';
  let key=[dateKey(row.published),revision,headlineKey,headlineKey.length<10?subject.join('/'):'' ].join('|');
  const model=row.hits.find(h=>h.kind==='model'&&h.where==='标题');
  let releaseKey='';
  if(model&&['模型与产品','模型进展'].includes(label)&&/发布|上线|开放|推出|开源|launch|release/i.test(title)
      && !/价格|涨价|调价|降价|提价|下架|故障|停服|撤回|取消|停止|修复|收入|融资|限量|限流/.test(title)){
    const stage=/预告|预览|内测|公测|beta|preview/i.test(title)?'preview':
      /开源|开放权重/i.test(title)?'weights':'launch';
    const family=norm(model.name).replace(/[-\s]/g,'');
    const candidates=title.replace(/[‐‑‒–—]/g,'-').match(/\b[a-z][a-z0-9]*(?:[- ][a-z]+){0,3}[- ]?v?\d+(?:\.\d+)*(?:[- ](?:pro|max|lite|flash|preview|mini|turbo|plus|beta|tts|asr|ultra|vision|instruct|[0-9]+b))?\b/gi)||[];
    const versions=new Set();
    for(const value of candidates){
      const code=value.replace(/[- ]/g,'');
      const at=code.indexOf(family);
      if(at>=0&&!/(?:19|20)\d{2}$/.test(code))versions.add(code.slice(at));
    }
    if(versions.size===1){
      releaseKey=[revision,stage,model.id,[...versions][0]].join('|');
      key=dateKey(row.published)+'|'+releaseKey;
    }
  }
  return {id:row.id,subject,label,key,releaseKey};
}

export function judge(config,rows){
  const match=compiler(config.watch,config.muted||[],config.exclude||[]);
  return rows.map(row=>important(row,match)).filter(Boolean);
}
