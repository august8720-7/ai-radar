import test from 'node:test';
import assert from 'node:assert/strict';
import {dateKey,elapsed,within,groupRows,compare,compiler,queryMatch,metrics,eventOf,safe,esc,selectRows,DAY} from '../ai_radar/finance/static/engine.mjs';
import {loadLibrary,loadPrefs,empty,defaults,modifyWatch,toggleSave,subscriptions,readItems,oldFavorites} from '../ai_radar/finance/static/library.mjs';
import {card,detail} from '../ai_radar/finance/static/views.mjs';
import {statusOf} from '../ai_radar/finance/static/panels.mjs';

const now=Date.parse('2026-12-31T00:15:03+08:00');
const make=(id,title,fields={})=>({id,title,url:'https://example.org/'+id,summary:'',date:dateKey(now),published:now-5000,kind:'news',
    precision:'second',source:'合成媒体',tags:[],markets:[],channel:'sample',seen:now,...fields});
const company={id:'company:z',kind:'company',name:'样例科技',aliases:['Demo AI','D.ai'],ticker:'1234.HK'};
const model={id:'model:z',kind:'model',name:'ABC',aliases:['SampleLM'],parent:company.id,patterns:['(?<![a-zA-Z0-9])ABC[- ]?\\d+(?:\\.\\d+)*(?![a-zA-Z0-9])']};
const person={id:'person:p',kind:'person',name:'林晓',aliases:['Lin Xiao'],needsContext:true,parent:company.id};
const direction={id:'theme:k',kind:'theme',name:'算力租赁',aliases:['算力出租'],context:['云','电力'],reject:['招聘']};
const watch=[company,model,person,direction];
const match=compiler(watch);
const names=row=>match(row).hits.map(h=>h.name);
const testNames=(title,fields)=>names(make('1',title,fields));
test('人员离职同时保留主体和人名，列出证据',()=>{
  const r=match(make('a','样例科技联合创始人林晓离职，将加入另一公司'));
  assert.deepEqual(r.hits.map(h=>h.name),['样例科技','林晓']);assert.equal(r.hits[1].where,'标题');
  assert.equal(r.event.label,'人事变动');assert.ok(r.event.reason);
});
test('同名不得凭人名推定公司，另一主体不满足限定',()=>{
  assert.deepEqual(testNames('林晓接受采访'),[]);
  assert.deepEqual(testNames('林晓加入无关公司'),[]);
  assert.deepEqual(testNames('Lin Xiao 加入 Demo AI'),['样例科技','林晓']);
  assert.equal(match(make('1','样例科技邀请林晓演讲')).event.label,'');
});
test('数字和证券代码匹配边界，保留港股前导零',()=>{
  assert.deepEqual(testNames('公告',{tags:['01234.HK']}),['样例科技']);
  assert.deepEqual(testNames('营业收入 1234.0 亿元'),[]);
  assert.deepEqual(testNames('101234.HK'),[]);
});
test('新模型版本关联公司，英文名称不能是别的单词一部分',()=>{
  assert.deepEqual(testNames('ABC-9.1 发布'),['ABC','样例科技']);
  assert.deepEqual(testNames('ABCDEF 发布'),[]);
  assert.deepEqual(testNames('ABC99发布'),['ABC','样例科技']);
  assert.deepEqual(testNames('Demo AIxy 发布'),[]);
  assert.deepEqual(testNames('D0ai 发布'),[]);
  assert.deepEqual(testNames('D.ai 发布'),['样例科技']);
});
test('公司与模型同名时需模型证据',()=>{
  const classify=compiler([{...company,name:'ExampleLab'},{...model,name:'ExampleLab',patterns:['ExampleLab[- ]M\\d+']}]);
  assert.equal(classify(make('a','ExampleLab 进行股份回购')).hits.length,1);
  assert.equal(classify(make('b','ExampleLab-M9 开放权重')).hits.length,2)
});
test('方向同时满足限定词，排除词优先',()=>{
  assert.deepEqual(testNames('算力出租',{summary:'电力需求'}),['算力租赁']);
  assert.deepEqual(testNames('算力出租'),[]);
  assert.deepEqual(testNames('云算力出租招聘'),[]);
  assert.deepEqual(testNames('云算力出租',{summary:'招聘'}),[]);
});
test('手动关注按字面匹配，支持中英文逗号和特殊符号',()=>{
  const prefs=defaults();
  modifyWatch(prefs,{id:'custom:99',name:'C++',kind:'theme',aliases:'(资金)，[净额],C#',patterns:['.*']});
  const test=compiler(prefs.custom);
  assert.equal(test(make('a','无匹配')).hits.length,0);
  assert.equal(test(make('b','C++ SDK')).hits.length,1);
  assert.equal(test(make('c','[净额]')).hits.length,1);
  assert.equal(test(make('d','资金')).hits.length,0);
});
test('字段不能跨标题摘要拼接，命中原因可查',()=>{
  const r=match(make('1','算力',{summary:'租赁',tags:['样例科技']}));
  assert.equal(queryMatch(r,'算力租赁'),false);assert.equal(r.hits[0].where,'来源标签');
  assert.equal(queryMatch(r,'样例科技'),true)
});
test('未启用的公司不作为关注命中，置顶模型仍可单看',()=>{
  const classify=compiler([{...company,disabled:true},{...model,pinned:true}]);
  const r=classify(make('a','ABC-5.2 发布'));
  assert.equal(r.hits.length,1);assert.ok(r.hits[0].pinned)
});
test('同题多路去重，保留每个原文和全部已读编号',()=>{
  const title='样例科技宣布下一代高性能大模型将在 7 月开源';
  const a=make('a',title),b=make('b','快讯：'+title),c=make('c',title,{url:a.url,featured:true});
  const list=groupRows([a,b,c].map(match));
  assert.equal(list.length,1);assert.equal(list[0].refs.length,2);assert.equal(list[0].ids.length,3);
  assert.equal(list[0].featured,true);
  const lib=empty();readItems(lib,list[0].ids);assert.deepEqual(lib.read,['a','b','c']);
});
test('同一链接隔日改标题、数字、符号、模型版本和否认不能合并',()=>{
  const texts=['样例科技大模型 ABC-4.5 价格调整 +9%','样例科技大模型 ABC-4.6 价格调整 +9%',
    '样例科技大模型 ABC-4.5 价格调整 -9%','样例科技大模型 ABC-4.5 价格调整 +8%','样例科技否认大模型 ABC-4.5 价格调整 +9%'];
  const rows=texts.map((t,n)=>match(make(String(n),t,{url:'https://example.org/static'})));
  rows.push({...rows[0],date:dateKey(now-DAY)});
  assert.equal(groupRows(rows).length,6);
  assert.equal(rows[4].event.label,'澄清回应');
});
test('北京零点、滚动时间窗、仅日期和未知时间',()=>{
  assert.equal(dateKey(now),'2026-12-31');assert.equal(dateKey(now-3600000),'2026-12-30');
  const r=make('1','过去',{date:'2026-12-30',published:now-3600000});
  assert.ok(within(r,'1h',now));assert.ok(!within(r,'today',now));
  assert.ok(!within({...r,published:null},'24h',now));assert.ok(within({...r,published:null},'7d',now));
  assert.ok(!within({...r,published:null,date:''},'7d',now));
  assert.ok(!within({...r,published:now+1000},'1h',now));assert.equal(elapsed(null),'未知');
});
test('不按接收时间把旧稿置顶，排除首次补录的假新增',()=>{
  const rows=[match(make('a','样例科技',{published:now-3*DAY,seen:now+9})),match(make('b','样例科技',{seen:now-2}))];
  assert.equal(rows.sort(compare)[0].id,'b');
  const f={section:'focus',fresh:now-60000,span:'7d'};
  assert.equal(selectRows(rows,f,now,new Set(),new Set()).length,1)
});
test('筛选先于分页，屏蔽只影响信息流，收藏仍能回看',()=>{
  const classify=compiler(watch,['屏蔽'],['招聘']);
  const list=[classify(make('1','样例科技回应')),...Array.from({length:200},(_,n)=>classify(make(String(n+10),'屏蔽 样例科技'))),
    classify(make('9','ABC9 正式发布'))];
  const f={section:'focus',type:'model',span:'7d',unread:true};
  assert.deepEqual(selectRows(list,f,now,new Set(),new Set()).map(v=>v.id),['9']);
  assert.equal(selectRows(list,{...f,section:'saved',type:''},now,new Set(),new Set(['10'])).length,1);
  assert.equal(selectRows(list,f,now,new Set(['9']),new Set()).length,0)
});
test('不把热度、过期或仅日期的记录计入小时分布',()=>{
  const base=match(make('a','样例科技'));
  const list=[base,{...base,published:null},{...base,published:now-DAY},{...base,kind:'topic'},{...base,muted:true}];
  const m=metrics(list,now);
  assert.equal(m.total,1);assert.equal(m.counts.get(company.id),1);assert.equal(m.hist[23],1);
});
test('来源更新中和限流有别，旧缓存不冒充正常',()=>{
  const s={error:'',busy:true,success:now-900000,due:now-800000,interval:60};
  assert.equal(statusOf(s,now)[1],'更新中');
  assert.equal(statusOf({...s,busy:false},now)[0],'warn');
  assert.equal(statusOf({...s,error:'限流'},now)[0],'bad')
});
test('恶意链接、标签和标题不会变成可执行标记',()=>{
  const v='<img src=x onerror=alert(1)>';
  for(const s of ['javascript:alert(1)','//example.org','https://user:pass@example.org','data:text/html,hello'])assert.equal(safe(s),'');
  const row=groupRows([match(make('a',v,{url:'javascript:alert(1)',reason:v,source:v}))])[0];
  const html=card(row,{read:new Set(),saved:new Set(),q:''},0)+detail(row,null,false,[]);
  assert.ok(!html.includes('<img'));assert.ok(!html.includes('javascript:'));assert.ok(html.includes('&lt;img'))
});
test('旧偏好只读，自定义关注可改名、暂停和恢复',()=>{
  const prefs=defaults(),old={topics:['算力'],companies:[]},profile={watch:[company]};
  const list=subscriptions(prefs,profile,old);assert.equal(list[0].disabled,true);assert.equal(list[1].name,'算力');
  modifyWatch(prefs,{...list[0],disabled:false,name:'新名称'});
  assert.equal(subscriptions(prefs,profile,old)[0].name,'新名称');assert.equal(company.name,'样例科技');
  assert.equal(loadPrefs({getItem:()=>JSON.stringify(prefs)}).overrides[company.id].disabled,false)
});
test('收藏保存可读快照，坏存储不得默认为空，旧收藏有出处',()=>{
  const lib=empty(),row=groupRows([match(make('a','材料'))])[0];
  assert.equal(toggleSave(lib,row),true);assert.equal(lib.saved[0].title,'材料');
  assert.equal(lib.saved[0].hits,undefined);assert.equal(toggleSave(lib,row),false);
  assert.throws(()=>loadLibrary({getItem:()=>'{'}));assert.throws(()=>loadPrefs({getItem:()=>'{}'}));
  const legacy=oldFavorites({getItem:()=>JSON.stringify({starred:[{title:'历史',key:'old',original_url:'https://example.org/'}]})});
  assert.equal(legacy[0].url,'https://example.org/');
});

test('按关注项速览只取最新一条，未命中和关闭的对象有区别',async()=>{
  const {latestByWatch}=await import('../ai_radar/finance/static/engine.mjs');
  const rows=[match(make('a','样例科技旧消息',{published:now-60000})),match(make('b','样例科技新消息'))];
  const list=latestByWatch([...watch,{...direction,disabled:true,id:'off'}],rows);
  assert.equal(list.length,4);
  assert.equal(list[0].count,2);
  assert.equal(list[0].row.id,'b');
  assert.equal(list.filter(x=>x.row===null).length,3);
  assert.equal(latestByWatch(watch,rows,'person').length,1)
})

test('可以按公司、别名和明确证券代码补查，歧义与普通年份不触发',async()=>{
  const {issuerCode}=await import('../ai_radar/finance/static/engine.mjs');
  assert.equal(issuerCode('样例科技',watch),'1234.HK');
  assert.equal(issuerCode('D.ai',watch),'1234.HK');
  assert.equal(issuerCode('600001',watch),'600001');
  assert.equal(issuerCode('01111',watch),'01111');
  assert.equal(issuerCode('2026',watch),'');
  assert.equal(issuerCode('样例科技',[...watch,{...company,ticker:'600001'}]),'')
})

test('披露易站名不构成上市证据，传闻与澄清有别',()=>{
  const hk={id:'theme:ipo',kind:'theme',needsContext:true,name:'新股上市',patterns:['港交所|招股书']};
  const classify=compiler([company,hk]);
  assert.equal(classify(make('f','示例公告',{tags:['01234.HK'],source:'港交所披露易'})).hits.length,1);
  assert.equal(classify(make('f','样例科技披露招股书',{source:'港交所披露易'})).hits.length,2);
  assert.equal(eventOf({title:'公司收购传闻'}).label,'传闻待核');
  assert.equal(eventOf({title:'公司否认收购传闻'}).label,'澄清回应');
  assert.equal(eventOf({title:'公司 CEO 加入节目'}).label,'');
})
test('公告按披露市场归类，跨市场内容保留在标题和搜索中',()=>{
  const r=match(make('hk','某公司 A 股配售结果',{kind:'filing',markets:['hk']}));
  assert.deepEqual(r.markets,['hk']);
  assert.ok(queryMatch(r,'A 股'));
  const mixed=match(make('news','港股与A股行情'));
  assert.deepEqual(mixed.markets,['cn','hk']);
  assert.deepEqual(match(make('hk','某公司A股配售结果',{kind:'filing',markets:['hk']})).markets,['hk']);
})

test('迟到动态可按接收时间看，整批历史和稍后到达的同题副本不算新到',async()=>{
  const {sessionArrivals}=await import('../ai_radar/finance/static/engine.mjs');
  const a=make('a','较早发布稍晚收到',{published:now-130000,seen:now+5000,live:true});
  const b=make('b','刚刚发布',{published:now+200,seen:now+3000});
  const c=make('c','历史补录',{published:now-200000,seen:now+6000});
  const d=make('d','首份报告在打开页面之前已经显示的长标题',{published:now-120000,seen:now-5000});
  const rows=groupRows([a,b,c,d,{...d,id:'e',seen:now+6000,live:true}].map(match).sort(compare));
  assert.deepEqual(sessionArrivals(rows,now).map(x=>x.id),['a','b']);
  assert.equal(rows[0].id,'b');
  assert.equal(sessionArrivals(rows,now+9000).length,0)
})

test('海螺模型与同名工业企业分开，保留独立公司订阅',()=>{
  const companies=[{id:'company:minimax',kind:'company',name:'ExampleLab'},
    {id:'model:minimax-m',kind:'model',name:'ExampleLab',aliases:['Hailuo','海螺'],parent:'company:minimax'},
    {id:'custom:industrial',kind:'company',name:'海螺集团'}];
  const apply=compiler(companies);
  const ids=t=>apply(make('a',t)).hits.map(h=>h.id);
  assert.deepEqual(ids('海螺集团设立产业基金'),['custom:industrial']);
  assert.deepEqual(ids('海螺水泥携手视频生成公司开展合作'),[]);
  assert.deepEqual(ids('安徽海螺科转创业投资公司成立'),[]);
  for(const title of ['海螺AI 发布更新','海螺 2.3 推出','海螺推出新一代视频生成模型','Hailuo 3.0 发布'])
    assert.deepEqual(ids(title),['model:minimax-m','company:minimax']);
  const generic=compiler([{id:'model:fictional',kind:'model',name:'ExampleLM',aliases:['星云'],parent:'company:fictional'}]);
  assert.equal(generic(make('a','星云集团投资新项目')).hits.length,0);
  assert.equal(generic(make('a','星云 V2.4 模型')).hits.length,1);
});
test('短标题需要一致的实质摘要，不合并否认或不同金额',()=>{
  const title='示例科技成立产业投资基金';
  const excerpt='示例科技产业投资合伙企业（有限合伙）正式成立，注册资本为10亿元，业务涵盖先进制造。';
  const raw=[make('a',title,{summary:'甲社电，近日，'+excerpt}),
    make('b',title,{summary:'乙报12月1日电，'+excerpt.replace('（','(').replace('）',')')}),
    make('c',title,{summary:excerpt.replace('10亿元','15亿元')}),
    make('d',title,{summary:excerpt+'公司否认。'}),make('e',title)];
  const groups=groupRows(raw.map(match));
  assert.equal(groups.length,4);assert.equal(groups[0].refs.length,2);
})

test('上游收录与本机接收分开，同日补查旧研报不挤到第一位',()=>{
  const r=groupRows([match(make('feed','资讯',{published:now-720000, detected:now-59000, seen:now, live:true}))])[0];
  const html=detail(r,null,false,[]);
  assert.ok(html.includes('发布至上游收录')&&html.includes('收录至本机')&&html.includes('11 分钟')&&html.includes('59 秒'));
  assert.ok(!detail({...r,detected:now+10},null,false,[]).includes('收录至本机'));
  const a=make('1','目录新报告',{kind:'report',published:null,catalogRank:200,seen:now-60000});
  const b=make('2','刚刚补回的旧报告',{kind:'report',published:null,catalogRank:120,seen:now});
  assert.equal([b,a].sort(compare)[0].id,'1');
})
