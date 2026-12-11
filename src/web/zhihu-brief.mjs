// Opening the drawer reads World Monitor's saved Zhihu follow snapshot.
const limit = 3;

function originalUrl(value) {
  try {
    const url = new URL(value);
    const column = url.origin === 'https://zhuanlan.zhihu.com' && /^\/p\/\d+\/?$/.test(url.pathname);
    const post = url.origin === 'https://www.zhihu.com' && /^\/(?:question\/\d+(?:\/answer\/\d+)?|(?:pin|zvideo)\/\d+)\/?$/.test(url.pathname);
    if (column || post) {
      return url.origin + url.pathname.replace(/\/$/, '');
    }
  } catch { /* An item without an original cannot be opened. */ }
  return null;
}

export async function readFollow() {
  const response = await fetch('http://127.0.0.1:3000/api/loom-zhihu-follow', {
    headers:{'x-loom-follow':'1'}, redirect:'error', signal:AbortSignal.timeout(4500),
  });
  if (!response.ok) throw Error('Follow feed unavailable');
  return response.json();
}

function followItems(snapshot) {
  const rows = snapshot.activity;
  const notes = new Map(snapshot.brief?.items.map(item => [originalUrl(item.url), item.note]));
  const byUrl = new Map();
  for (const row of rows) {
    const url = originalUrl(row.url);
    if (!url || !row.title) continue;
    if (!byUrl.has(url)) byUrl.set(url, {url, title:row.title, note:notes.get(url) || row.excerpt,
      at:row.actionAt || row.observed, actors:new Set()});
    if (row.actor) byUrl.get(url).actors.add(row.actor + (row.action || ''));
  }
  const ordered = new Set([...notes.keys(), ...byUrl.keys()]);
  return [...ordered].filter(url => byUrl.has(url)).slice(0, limit).map(url => {
    const {actors, ...item} = byUrl.get(url);
    return {...item, label:['知乎关注', ...[...actors].slice(0, 2)].join(' · ')};
  });
}

export async function readZhihuBrief(follow) {
  if (!follow) return {items:[], notices:['此站点尚未启用知乎关注动态。']};
  let snapshot;
  try { snapshot = await follow(); }
  catch { return {items:[], notices:['知乎关注暂时无法读取。']}; }
  if (snapshot.state === 'accountChanged') return {items:[], notices:['知乎账号已变更，请先核对关注来源。']};
  const items = followItems(snapshot);
  const notices = [];
  if (snapshot.state === 'login') notices.push('知乎关注需要重新登录。');
  else if (snapshot.state === 'unavailable') notices.push('知乎关注暂时无法更新。');
  else if (!snapshot.lastSuccess && !items.length) notices.push('知乎关注正在等待首次采集。');
  if (snapshot.state !== 'ready' && items.length) notices.push('关注条目来自上次成功采集。');
  return {items, notices};
}
