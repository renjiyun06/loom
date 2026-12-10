import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {readerView, refreshReader} from '../src/tools/world-monitor-reader.mjs';

test('the mobile reader shares snapshots, preserves last good feeds and only synthesizes changed evidence', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-wm-reader-'));
  const file = path.join(directory, 'reader.json');
  t.after(() => fs.rm(directory, {recursive:true, force:true}));
  let now = Date.now(), calls = 0, outage = false, failBrief = false;
  const article = {title:'Harbour opens',link:'https://example.org/story?utm_medium=feed',source:'Wire',publishedAt:now,importanceScore:80};
  const cn = {title:'港口开放',link:'https://example.cn/harbour',source:'通讯社',publishedAt:now-1000};
  const fetchData = async url => {
    const generatedAt = new Date(now).toISOString();
    if (url.includes('list-feed-digest')) return Response.json({generatedAt,coverage:{state:'partial'},categories:{asia:{items:[
      article, {...article, link:'https://example.org/story'}, {...article, link:'javascript:alert(1)'}]}}});
    if (outage) throw Error('offline');
    return Response.json({generatedAt,state:'complete',items:[{item:cn,category:'china'}]});
  };
  const makeBrief = async candidates => {
    calls++;
    if (failBrief) throw Error('still running');
    return {stories:[{title:'港口开放',summary:'港口公告已发布。',sources:candidates}]};
  };
  const refresh = () => refreshReader(file,{fetchData,makeBrief,now:() => now});
  const read = async () => readerView(JSON.parse(await fs.readFile(file,'utf8')));
  await refresh();
  const first = await read();
  assert.equal(first.items.length,2);
  assert.equal(first.items[0].url,'https://example.org/story');
  assert.equal(first.brief.length,1);
  assert.equal(first.sources.digest.state,'partial');
  now += 300000; outage = true; article.importanceScore++;
  await refresh();
  assert.equal(calls,1);
  let next = await read();
  assert.deepEqual(next.sources.chinese,{at:first.sources.chinese.at,state:'stale'});
  assert.equal(next.items.length,2);
  assert.equal(next.briefAt,first.briefAt);
  article.title = 'Harbour reopens for passenger traffic';
  failBrief = true;
  await assert.rejects(refresh(),/still running/);
  next = await read();
  assert.equal(next.items[0].title,article.title);
  assert.deepEqual(next.brief,first.brief);
  assert.equal(next.updating,true);
  failBrief = false;
  await refresh();
  assert.equal((await read()).updating,false);
  assert.equal((await read()).briefAt,now);
  const lastBriefAt = now;
  now += 300000;
  cn.title += '（转载）';
  outage = false;
  await refreshReader(file,{fetchData,makeBrief:async () => ({unchanged:true}),now:() => now});
  assert.equal((await read()).briefAt,lastBriefAt);
});
