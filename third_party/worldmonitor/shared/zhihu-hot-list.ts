/** The question URL preserves IDs beyond JavaScript's safe integer precision. */
export const ZHIHU_HOT_URL = 'https://api.zhihu.com/topstory/hot-list?limit=50';
export const ZHIHU_HOT_LIMIT = 50;

interface HotListEntry {
  target?: { type?: string; url?: string; title?: string; excerpt?: string };
  detail_text?: string;
}

function plain(value: unknown, limit: number): string {
  return typeof value === 'string'
    ? value.replace(/<[^<>]*>/g, ' ').replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit)
    : '';
}

function xml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function zhihuRank(snippet?: string): number {
  return Number(/^热榜第 (\d+) 名/.exec(snippet ?? '')?.[1]) || Infinity;
}

export function zhihuSnapshotRss(body: string, responseDate: string | null): string {
  const entries = JSON.parse(body)?.data;
  if (!Array.isArray(entries)) throw new Error('Missing Zhihu hot list');
  const observed = responseDate ? Date.parse(responseDate) : NaN;
  const date = new Date(Number.isFinite(observed) ? observed : Date.now()).toUTCString();
  const seen = new Set<string>();
  const items: string[] = [];
  for (const [index, row] of (entries as HotListEntry[]).slice(0, ZHIHU_HOT_LIMIT).entries()) {
    const question = row?.target;
    const id = /^https:\/\/api\.zhihu\.com\/questions\/(\d+)\/?$/.exec(question?.url ?? '')?.[1];
    const title = plain(question?.title, 500);
    if (question?.type !== 'question' || !id || !title || seen.has(id)) continue;
    seen.add(id);
    const link = 'https://www.zhihu.com/question/' + id;
    const description = [`热榜第 ${index + 1} 名`, plain(row.detail_text, 32), plain(question.excerpt, 150)].filter(Boolean).join(' · ');
    // The entry dates this observation of the ranking. A question can be much older.
    items.push(`<item><title>${xml(title)}</title><link>${link}</link><guid>${link}</guid><pubDate>${date}</pubDate><description>${xml(description)}</description></item>`);
  }
  if (!items.length) throw new Error('Zhihu returned no valid ranked questions');
  return `<rss version="2.0"><channel><title>知乎热榜</title><link>https://www.zhihu.com/hot</link><description>知乎热榜快照</description>${items.join('')}</channel></rss>`;
}
