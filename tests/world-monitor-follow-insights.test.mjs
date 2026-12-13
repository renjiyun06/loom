import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {analyzeInsights, makeInsightBatch, recentNews} from '../src/tools/world-monitor-follow-insights.mjs';

const doc = {url:'https://www.zhihu.com/question/42/answer/2', title:'南园大桥通车对公交意味着什么？',
  kind:'回答',scope:'body',text:'南园大桥周一正式通车。三条公交线路改经新桥。见 https://example.org/secret',
  previous:{url:'https://www.zhihu.com/question/42/answer/1',title:'南园大桥通车',text:'新桥将缩短通行时间。'}};
const report = {url:'https://daily.example.org/bridge', title:'南园大桥周一正式通车',
  snippet:'南园大桥周一上午开放。',source:'本地新闻',published:Date.now()};
const item = {i:0,claim:'作者指出新桥通车改变了公交路线。',evidence:'三条公交线路改经新桥',delta:'补充了改道的线路数量。',
  news:{i:0,postQuote:'南园大桥周一正式通车',newsQuote:'南园大桥周一上午开放',reason:'两者均提及南园大桥周一通车。'}};
const answer = (...items) => JSON.stringify({items});
const respond = (...items) => async () => ({content:answer(...items)});

test('reader shortlist ignores Zhihu copies, bad links, stale reports, and unavailable inputs', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'follow-insights-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'reader.json');
  assert.deepEqual(recentNews(file), []);
  writeFileSync(file, '{');
  assert.deepEqual(recentNews(file), []);
  const items = [report,{...report,url:'javascript:alert(1)'},{...report,url:doc.url},
    {...report,url:'https://example.org/copy',source:'知乎热榜'},
    {...report,url:'https://example.org/stale',published:report.published-8*86400000}];
  writeFileSync(file, JSON.stringify({channels:{digest:{items},chinese:{items:[report]}}}));
  assert.deepEqual(recentNews(file,report.published),[report]);
});

test('the Chinese brief can surface an English story, but cannot stand in for its original reporting', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'follow-news-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const file = path.join(dir, 'reader.json');
  const wire = {...report,title:'South Park bridge now open',snippet:'Traffic started on Monday.'};
  const story = {title:'南园大桥周一正式通车',summary:'周一顺利开通，供车辆通行。',sources:[wire]};
  writeFileSync(file, JSON.stringify({channels:{digest:{items:[wire]}},brief:[story]}));
  assert.equal(makeInsightBatch([doc],[wire]).news.length,0);
  const job = makeInsightBatch([doc],recentNews(file,wire.published));
  assert.equal(job.news.length,1);
  assert.ok(!JSON.stringify(job).includes(story.summary));
  const withQuote = quote => analyzeInsights(respond({...item,news:{...item.news,newsQuote:quote}}),job);
  assert.equal((await withQuote(wire.snippet))[0].news.title,wire.title);
  assert.equal((await withQuote(story.summary))[0].news,undefined);
});

test('a shared topic with unrelated passages does not produce a news link', async () => {
  const other = {...report,snippet:'清洁人员即将开展例行作业。'};
  const [row] = await analyzeInsights(respond({...item,news:{...item.news,newsQuote:other.snippet}}),
    makeInsightBatch([doc],[other]));
  assert.equal(row.news,undefined);
  assert.equal(row.claim,item.claim);
});

test('a persisted batch keeps identity and URLs local, requires valid indexes, and binds evidence to the source', async () => {
  const docs = [{...doc,actorKey:'/people/private',feedback:'useful',author:'private author'},
    {url:'https://zhuanlan.zhihu.com/p/43',title:'怎么养花？',scope:'title',kind:'文章',text:'没有正文'}];
  const job = JSON.parse(JSON.stringify(makeInsightBatch(docs,[report,{...report,url:doc.url}])));
  assert.deepEqual(job.docs.map(d => d.candidates),[[0],[]]);
  const other = {...item,i:1,claim:'提出如何养花的问题',news:null};
  const results = await analyzeInsights(async (operation,prompt,wait) => {
    assert.equal(operation,'synthesize');
    assert.equal(wait,12000);
    const serialized = JSON.stringify(prompt.messages);
    assert.doesNotMatch(serialized,/https:|private|feedback|useful|没有正文/);
    assert.equal(prompt.validate('invalid'),false);
    assert.equal(prompt.validate(answer(other)),false);
    assert.equal(prompt.validate(answer(other,other)),false);
    assert.equal(prompt.validate(answer({...item,i:'0'},other)),false);
    assert.equal(prompt.validate(answer({...item,news:{...item.news,i:4}},other)),false);
    assert.equal(prompt.validate(answer(item,{...other,news:item.news})),false);
    const content = answer(other,{...item,url:'https://forged.example/',news:{...item.news,url:'https://forged.example/'}});
    assert.equal(prompt.validate(content),true);
    return {content};
  },job);
  assert.deepEqual(results,[{url:doc.url,claim:item.claim,evidence:item.evidence,delta:item.delta,
    comparedUrl:doc.previous.url,news:{url:report.url,title:report.title,reason:item.news.reason}},
  {url:docs[1].url,claim:other.claim,evidence:'',delta:''}]);
});

test('replays, old evidence and unsupported quotes do not establish a new insight or a news link', async () => {
  const prior = {...doc.previous,text:'三条公交线路改经新桥，便于游客直达。'};
  for (const previous of [undefined,{...doc,text:'南园大桥周一正式通车 三条公交线路改经新桥'},prior]) {
    const job = makeInsightBatch([{...doc,previous}],[report]);
    const [row] = await analyzeInsights(respond({...item,news:{...item.news,newsQuote:'报道内容与实际不符'}}),job);
    assert.equal(row.delta,'');
    assert.ok(!row.comparedUrl && !row.news);
  }
  const [missing] = await analyzeInsights(respond({...item,evidence:'全文没有提到的句子',news:null}),makeInsightBatch([doc]));
  assert.equal(missing.evidence,'');
  assert.equal(missing.delta,'');
});

test('worth requires a matching quote and must add something to the summary', async () => {
  const value = {...item,news:null,worth:'指出具体有几条公交需要改道。'};
  const analyze = async changes => (await analyzeInsights(respond({...value,...changes}),makeInsightBatch([doc])))[0].worth;
  assert.equal(await analyze({}),value.worth);
  assert.equal(await analyze({evidence:'虚构的引文没有出现过'}),undefined);
  assert.equal(await analyze({worth:item.claim}),undefined);
  assert.equal(await analyze({worth:'长'.repeat(65)}),undefined);
});

test('only four posts reach the bridge, pending work resumes unchanged and terminal errors are not cached as insights', async () => {
  const docs = Array.from({length:7},(_,i) => ({...doc,url:'https://www.zhihu.com/pin/'+i}));
  const batch = makeInsightBatch(docs);
  assert.equal(batch.docs.length,4);
  const pending = Error('Pending');
  const serialized = JSON.stringify(batch);
  await assert.rejects(analyzeInsights(async () => { throw pending; },batch), e => e === pending);
  assert.equal(JSON.stringify(batch),serialized);
  await assert.rejects(analyzeInsights(respond(),batch),/Invalid Zhihu/);
  assert.deepEqual(await analyzeInsights(null,makeInsightBatch([])),[]);
});
