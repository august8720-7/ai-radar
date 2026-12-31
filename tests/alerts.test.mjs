import {test} from 'node:test';
import assert from 'node:assert/strict';
import {judge} from '../ai_radar/finance/static/alerts.mjs';
const co={id:'company:star',kind:'company',name:'示例科技',ticker:'2513.HK',aliases:['StarLabs']};
const lead={id:'person:lin',kind:'person',name:'林晓',parent:co.id,needsContext:true,aliases:['Lynn Example']};
const model={id:'model:sky',kind:'model',name:'SkyLM',parent:co.id,aliases:['星湖模型']};
const theme={id:'custom:t',kind:'theme',name:'存储芯片',aliases:['内存市场']};
const cfg={watch:[co,lead,model,theme],muted:['营销'],exclude:['招聘']};
const event=(title,fields={})=>({id:'a',title,published:Date.parse('2026-12-31T15:00:00+08:00'),url:'https://example.org/a',
      channel:'sina',kind:'flash',source:'合成媒体',summary:'',tags:[],...fields});
function look(title,fields={},settings=cfg){
  return judge(settings,[event(title,fields)])[0]
}
test('四类直接证据都能触发',()=>{
  assert.equal(look('示例科技发布年度业绩预告').label,'业绩财报');
  assert.deepEqual(look('林晓辞职',{summary:'示例科技确认。'}).subject,['林晓']);
  assert.ok(look('星湖模型正式上线').subject.includes('SkyLM'));
  assert.deepEqual(look('存储芯片出口管制落地').subject,['存储芯片']);
});
test('证券代码可核对港股披露主体',()=>{
  assert.ok(look('暂停交易及復牌公告',{kind:'filing',tags:['02513.HK']}));
  assert.equal(look('暂停交易及復牌公告',{kind:'filing',tags:['02514.HK']}),undefined)
});
test('同名、未关注、普通报道和非重要经营评论不推',()=>{
  for(const title of ['另一家公司的林晓离职','普通企业增持股份','示例科技召开技术分享会','示例科技 CEO 加入播客','示例科技招聘研究员','示例科技推出营销课程','示例科技股价上涨2%','示例科技股东出席论坛']){
    assert.equal(look(title),undefined,title)
  }
  assert.equal(look('另一家公司发布新产品',{summary:'该公司提到与示例科技产品类似。'}),undefined);
});
test('来源不明、已屏蔽、无时间、危害链接、研报与热点不推',()=>{
  const title='示例科技宣布回购计划';
  for(const fields of [{url:''},{url:'javascript:alert(1)'},{url:'https://example:pw@site.test'},{published:null},{kind:'report'},{kind:'topic'},{kind:'trend'}]){
    assert.equal(look(title,fields),undefined)
  }
  assert.equal(look(title,{}, {watch:[{...co,disabled:true}]}),undefined)
});
test('同版本不同标题合并，版本、阶段与澄清单独保留',()=>{
  const original=look('SkyLM-Image-3.5 正式发布，新版本可以生成图片');
  assert.equal(original.key,look('示例科技发布 SkyLM Image 3.5，图像编辑功能升级').key);
  assert.notEqual(original.key,look('SkyLM-Image-3.6 正式发布').key);
  assert.notEqual(original.key,look('SkyLM-Image-3.5 开源权重').key);
  assert.notEqual(original.key,look('SkyLM-Image-3.5 公测预览版').key);
  assert.notEqual(original.key,look('示例科技否认 SkyLM-Image-3.5 已发布').key);
  assert.equal(look('网传示例科技宣布收购'),undefined);
});
test('公开模型仓库必须能命中关注，衍生量化仓库不算重要更新',()=>{
  const raw={channel:'hf-sample',kind:'model'};
  assert.equal(look('StarLabs/SkyLM-6.1',raw).label,'公开模型仓库');
  assert.equal(look('StarLabs/SkyLM-6.1-GGUF',raw),undefined);
});
test('修改自定义方向的别名、限定和排除立即生效',()=>{
  const custom={watch:[{...theme,context:['境内'],reject:['玩具']}]};
  assert.ok(look('境内内存市场出台新规',{},custom));
  assert.equal(look('内存市场出台新规',{},custom),undefined);
  assert.equal(look('境内内存市场出台玩具新规',{},custom),undefined);
});

test('整数版本、空格、连字符与隔夜转载保留同一发布身份，不吞掉子型号与更正',()=>{
  const a=look('SkyLM-Audio-4 系列模型正式发布');
  const b=look('SkyLM 发布 SkyLM Audio 4 系列三款语音模型',{published:Date.parse('2027-01-01T01:00:00+08:00')});
  assert.ok(a.releaseKey);
  assert.equal(a.releaseKey,b.releaseKey);
  for(const title of ['SkyLM-Audio-4-TTS 正式发布','SkyLM-Audio-5 系列模型正式发布',
    'SkyLM-Audio-4 发布预览版','SkyLM-Audio-4 开源权重','SkyLM-Audio-4 发布新价格','SkyLM-Audio-4 正式发布消息被否认']){
    assert.notEqual(a.releaseKey,look(title).releaseKey,title)
  }
});
