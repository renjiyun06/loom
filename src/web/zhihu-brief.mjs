// Opening the drawer reads World Monitor's saved Zhihu follow snapshot.
const limit = 3;
const endpoint = 'http://127.0.0.1:3000/api/loom-zhihu-follow';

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
  const response = await fetch(endpoint, {
    headers:{'x-loom-follow':'1'}, redirect:'error', signal:AbortSignal.timeout(4500),
  });
  if (!response.ok) throw Error('Follow feed unavailable');
  return response.json();
}

// Let the local follow service check membership against its current view.
// Do not proxy browser controls, cookies, login, refresh or arbitrary targets.
export async function saveFollowFeedback(input) {
  const {target,id,value}=input??{};
  if (typeof id!=='string' || !id || id.length>350 || !['useful','less',null].includes(value) ||
      !['post','topic','person'].includes(target) || Object.keys(input).length!==3) return 400;
  if (target==='person' ? !/^(author|curator):\/(?:people|org)\/[\w%.~-]+$/.test(id)
      : target==='topic' ? !/^https:\/\/www\.zhihu\.com\/question\/\d+$/.test(id)
      : originalUrl(id)!==id) return 400;
  try {
    const result=await fetch(endpoint+'/feedback',{
      method:'POST', headers:{'x-loom-follow':'1','content-type':'application/json'},
      body:JSON.stringify({target,id,value}), redirect:'error',signal:AbortSignal.timeout(8000),
    });
    await result.body?.cancel();
    if (result.status===400) return 409;
    return result.ok ? 200 : 503;
  } catch { return 503; }
}

// Expose only the bounded discussion/people view, not the activity archive,
// account key, prompt or article bodies from the browser worker.
function discoveryView({posts=[],people=[],related=[],analysisState,historyDays} = {}) {
  const items = list => list.map(({url,kind,title,author,authorId,scope,signals,text,insight,pickers}) => {
    const row={url,kind,title,author,authorId,scope,signals,text};
    if (pickers) row.pickers=pickers.map(({id,name,action})=>({id,name,action}));
    if (insight) {
      const {claim,worth,evidence,delta,comparedUrl,news}=insight;
      row.insight={claim,worth,evidence,delta,comparedUrl,
        ...(news && {news:{url:news.url,title:news.title,reason:news.reason}})};
    }
    return row;
  });
  // The mobile reader explains activity from the underlying counts. Desktop
  // ranking notes and vote state are not part of the reading copy.
  const person = ({id,role,name,url,followed,postCount,topicCount,days,track,items:list}) =>
    ({id,role,name,url,followed,postCount,topicCount,days,items:items(list),
      ...(track && {track:{kind:track.kind,count:track.count}})});
  return {analysisState,historyDays,
    posts:posts.map(({id,url,title,kind,peopleCount,answerCount,overlap,items:list})=>
      ({id,url,title,kind,peopleCount,answerCount,items:items(list),
        ...(Array.isArray(overlap) && overlap.length === 2 && overlap.every(n=>typeof n==='string') && {overlap})})),
    people:people.map(person),related:related.map(person),
  };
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
  if (snapshot.state === 'accountChanged') return {state:snapshot.state,items:[],
    notices:['知乎账号已变更。请在电脑上切回原账号，在 World Monitor 的「知乎关注」中刷新。']};
  const items = followItems(snapshot);
  const notices = [];
  if (snapshot.state === 'login') notices.push('知乎关注需要重新登录。');
  else if (snapshot.state === 'unavailable') notices.push('知乎关注暂时无法更新。');
  else if (!snapshot.lastSuccess && !items.length) notices.push('知乎关注正在等待首次采集。');
  if (snapshot.state !== 'ready' && (items.length || snapshot.discovery?.posts?.length || snapshot.discovery?.people?.length))
    notices.push('关注条目来自上次成功采集。');
  return {items, notices, state:snapshot.state, lastSuccess:snapshot.lastSuccess,
    ...(snapshot.discovery && {discovery:discoveryView(snapshot.discovery)})};
}
