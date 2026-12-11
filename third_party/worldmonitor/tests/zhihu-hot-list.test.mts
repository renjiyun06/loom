import assert from 'node:assert/strict';
import { test } from 'node:test';
import { __testing__ } from '../server/worldmonitor/news/v1/list-feed-digest';
import { ZHIHU_HOT_URL, zhihuRank, zhihuSnapshotRss } from '../shared/zhihu-hot-list';

test('ranked questions keep exact links, upstream positions and short heat-only descriptions in the digest', () => {
  const firstId = 2114364810188084083n;
  const entries = Array.from({ length: 30 }, (_, index) => {
    const id = firstId + BigInt(index);
    return {
      target: { type: 'question', id: Number(id), url: 'https://api.zhihu.com/questions/' + id, title: 'A & B question ' + index },
      detail_text: '50 万热度',
    };
  });
  entries.splice(1, 0, entries[0]!);
  const date = new Date(Date.now() - 60_000).toUTCString();
  const xml = zhihuSnapshotRss(JSON.stringify({ data: entries }), date);
  const items = __testing__.parseRssXml(xml, { name: '知乎热榜', url: ZHIHU_HOT_URL, linkHosts: ['www.zhihu.com'], lang: 'zh' }, 'tech')!.items;
  assert.equal(items.length, 30);
  assert.equal(items[0]!.link, 'https://www.zhihu.com/question/' + firstId);
  assert.equal(items[0]!.title, 'A & B question 0');
  assert.equal(items[0]!.publishedAt, Date.parse(date));
  assert.equal(items[0]!.description, '热榜第 1 名 · 50 万热度');
  assert.equal(zhihuRank(items[1]!.description), 3);
  assert.equal(zhihuRank(items.at(-1)!.description), 31);
});

test('an error page, empty ranking or unexpected question host cannot become a fresh feed', () => {
  for (const body of ['<html>Login</html>', '{"data":[]}', JSON.stringify({ data: [
    { target: { type: 'question', url: 'https://example.org/questions/23', title: 'Wrong host' } },
  ] })]) assert.throws(() => zhihuSnapshotRss(body, null));
});
