// Both inputs are saved reading results. Opening the drawer never starts a collection.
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
  return [...ordered].filter(url => byUrl.has(url)).map(url => {
    const {actors, ...item} = byUrl.get(url);
    return {...item, label:['知乎关注', ...[...actors].slice(0, 2)].join(' · ')};
  });
}

async function topicItems(feed) {
  const archive = await feed('', 0);
  const rules = archive.rules.filter(rule => rule.enabled);
  const enabled = new Set(rules.map(rule => rule.id));
  function collect(rows) {
    const items = new Map();
    for (const row of rows) {
      const matches = row.matches.filter(match => enabled.has(match.id));
      const url = originalUrl(row.url);
      if (!url || !row.title || !matches.length || items.has(url)) continue;
      items.set(url, {url, title:row.title, label:'主题匹配 · ' + matches.map(match => match.name).join('、'),
        note:matches.find(match => match.reason)?.reason || row.summary, at:Date.parse(row.capturedAt)});
    }
    return [...items.values()];
  }
  const selected = collect(archive.items);
  if (selected.length >= limit || !archive.more || !rules.length) return selected;
  // Disabled or legacy rules may occupy the whole first archive page.
  const pages = await Promise.all(rules.map(rule => feed(rule.id, 0)));
  return collect(pages.flatMap(page => page.items).sort((a,b) => b.cursor - a.cursor));
}

export async function readZhihuBrief(follow, feed) {
  const [world, topics] = await Promise.allSettled([follow?.(), topicItems(feed)]);
  const notices = [];
  let following = [];
  if (!follow) notices.push('此站点尚未启用知乎关注动态。');
  else if (world.status === 'fulfilled') {
    const snapshot = world.value;
    if (snapshot.state === 'accountChanged') notices.push('知乎账号已变更，请先核对关注来源。');
    else {
      following = followItems(snapshot);
      if (snapshot.state === 'login') notices.push('知乎关注需要重新登录。');
      else if (snapshot.state === 'unavailable') notices.push('知乎关注暂时无法更新。');
      else if (!snapshot.lastSuccess && !following.length) notices.push('知乎关注正在等待首次采集。');
      if (snapshot.state !== 'ready' && following.length) notices.push('关注条目来自上次成功采集。');
    }
  } else notices.push('知乎关注暂时无法读取。');
  if (topics.status === 'rejected') notices.push('主题匹配暂时无法读取。');
  const matched = topics.status === 'fulfilled' ? topics.value : [];
  const matchedByUrl = new Map(matched.map(item => [item.url, item]));
  const byUrl = new Map();
  for (const item of [following[0], matched[0], ...following, ...matched]) {
    if (!item || byUrl.has(item.url)) continue;
    const match = matchedByUrl.get(item.url);
    byUrl.set(item.url, match && match !== item ? {...item, label:item.label + ' · ' + match.label, reason:match.note} : item);
    if (byUrl.size === limit) break;
  }
  return {items:[...byUrl.values()], notices};
}
