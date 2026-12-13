// A feed action names one original. A question groups the actions but never
// transfers an endorsement to another answer, its writer, or the question.
import {createHash} from 'node:crypto';

export const day = 86_400_000;
export const historyDays = 30;
const windowDays = 7;
const profile = /^\/(?:people|org)\/[\w%.~-]+$/;
const link = /^https:\/\/(?:www\.zhihu\.com\/(?:question\/\d+(?:\/answer\/\d+)?|(?:pin|zvideo)\/\d+)|zhuanlan\.zhihu\.com\/p\/\d+)$/;
const authored = /^(发布|回答|添加|发表|提出|写了)/;
const picked = /^(赞同|收藏)/;
const desc = (a,b) => b.score - a.score || b.at - a.at;
const short = value => value.replace(/\s*…?阅读全文\s*$/,'').trim();
const dateKey = t => Math.floor((t + 8*3600000) / day);
const weight = v => v === 'useful' ? 1 : v === 'less' ? -1 : 0;
export const versionOf = doc => createHash('sha256').update(JSON.stringify([doc.title,doc.scope,doc.text])).digest('hex');

function record(map, key, make) {
  if (!map.has(key)) map.set(key, make());
  return map.get(key);
}

function collect(rows, details, now) {
  const sources = new Map(), topics = new Map(), authors = new Map();
  for (const row of rows) {
    const {actorKey:key, actor:name, url, observed, kind} = row;
    const action = row.action?.replace(/^[、，,\s]+/,'');
    if (!profile.test(key) || !name?.trim() || !action || !link.test(url)) continue;
    const at = Math.min(now, row.actionAt ?? observed);
    if (at < now - historyDays*day) continue;
    const id = url.split('/answer/')[0];
    const person = record(sources,key,()=>({key,name,topics:new Map(),choices:new Map(),at}));
    if (at >= person.at) Object.assign(person,{name,at});
    person.topics.set(id, Math.min(person.topics.get(id) ?? at, at));
    const topic = record(topics,id,()=>({id,items:new Map(),actors:new Set(),first:at,at}));
    topic.first = Math.min(topic.first,at);
    topic.at = Math.max(topic.at,at);
    topic.actors.add(key);
    const item = record(topic.items,url,()=>({url,id,kind,title:row.title || kind,first:at,at,excerpt:'',
      actors:new Set(), actions:new Map(), picks:new Map(), author:'', authorKey:null}));
    item.actors.add(key);
    const token = key + '\n' + action;
    if (!item.actions.has(token) || item.actions.get(token).at > at) item.actions.set(token,{key,name,action,at});
    if (at >= item.at || !item.excerpt) {
      item.title = row.title || item.title;
      item.excerpt = short(row.excerpt || '') || item.excerpt;
    }
    item.at = Math.max(item.at,at);
    item.first = Math.min(item.first,at);
    if (picked.test(action)) {
      item.picks.set(key,Math.min(item.picks.get(key) ?? at, at));
      person.choices.set(url,item);
    }
    if (profile.test(row.authorKey)) {
      item.authorKey = row.authorKey;
      item.author = row.author || item.author;
      if (typeof row.authorFollowed === 'boolean') item.followed = row.authorFollowed;
    } else if (!item.authorKey && authored.test(action) && (!row.author || name === row.author)) {
      item.author = name;
      item.authorKey = key;
    } else if (!item.author && row.author) item.author = row.author;
  }
  for (const topic of topics.values()) for (const item of topic.items.values()) {
    const doc = details.get(item.url);
    if (profile.test(doc?.authorKey)) {
      item.authorKey = doc.authorKey;
      item.author = doc.author || item.author;
      if (typeof doc.authorFollowed === 'boolean') item.followed = doc.authorFollowed;
    }
    const body = doc?.body;
    item.scope = body ? 'body' : item.excerpt ? 'excerpt' : 'title';
    item.text = body || item.excerpt || item.title;
    item.version = versionOf(item);
    if (item.version === doc?.version) item.insight = doc.insight;
    if (doc?.changedAt > item.at) {
      item.at = doc.changedAt;
      topic.at = Math.max(topic.at,item.at);
    }
    if (item.author && item.authorKey) {
      const author = record(authors,item.authorKey,()=>({key:item.authorKey,name:item.author,works:[],seen:0,followed:null}));
      author.works.push(item);
      const seen = doc?.readAt || item.at;
      if (typeof item.followed === 'boolean' && seen >= author.seen)
        Object.assign(author,{followed:item.followed,seen,name:item.author});
    }
  }
  return {sources,topics,authors};
}

// Insufficient history is unknown. Two new accounts are not by themselves
// evidence of an unusual convergence. Ignore the discussion being scored.
function unusual(topic,sources) {
  if (topic.actors.size < 2) return false;
  const histories = [];
  for (const key of topic.actors) {
    const prior = new Set();
    for (const [id,at] of sources.get(key).topics) if (at < topic.first && id !== topic.id) prior.add(id);
    if (prior.size < 5) continue;
    const other = histories.find(entry => prior.isDisjointFrom(entry.prior));
    if (other) return [other.name,sources.get(key).name];
    histories.push({prior,name:sources.get(key).name});
  }
  return false;
}

function itemView(item) {
  const {url,kind,title,author,scope,insight,feedback} = item;
  const signals = [...item.actions.values()].sort((a,b)=>b.at-a.at)
    .slice(0,6).map(s=>s.name + s.action);
  return {url,kind,title,author,scope,signals,insight,feedback,text:item.text.slice(0,220),
    ...(item.authorKey && {authorId:'author:'+item.authorKey})};
}

// Only an explicit pick of this exact original belongs to its card. The
// question's participants and the six signal labels are not a relation index.
function discussionItem(item) {
  const picks = new Map();
  for (const {key,name,action} of item.actions.values()) {
    if (key === item.authorKey || !picked.test(action)) continue;
    const person = record(picks,key,()=>({id:'curator:'+key,name,actions:new Set()}));
    person.actions.add(action);
  }
  return {...itemView(item),pickers:[...picks.values()].map(({id,name,actions})=>
    ({id,name,action:[...actions].join('、')}))};
}

function recommend(topic, sources, feedback, now) {
  const feedbackFor = (target,id) => feedback.get(target+':'+id) ?? null;
  const items = [...topic.items.values()];
  for (const item of items) {
    item.feedback = feedbackFor('post',item.url);
    const people = new Set([...item.picks.keys()].map(key=>'curator:'+key));
    if (item.authorKey) people.add('author:'+item.authorKey);
    const personal = [...people].reduce((sum,id)=>sum+weight(feedbackFor('person',id)),0);
    const depth = (item.insight?.delta ? 3 : 0) + (item.insight?.evidence ? 1.5 : 0) + (item.insight?.news ? 1 : 0);
    item.score = Math.log2(item.actors.size)*2 + Math.min(item.text.length/100,1) + depth -
      (item.kind === '问题' && items.length > 1 ? 5 : 0) +
      Math.max(-3,Math.min(3,personal*2)) + weight(item.feedback)*7 - Math.log2(1+(now-item.at)/day*4);
  }
  items.sort(desc);
  const q = topic.id.includes('/question/');
  const n = topic.actors.size;
  const count = items.filter(i=>i.kind === '回答').length;
  const pair = unusual(topic,sources);
  topic.unusual = Boolean(pair);
  topic.feedback = feedbackFor('topic',topic.id);
  const picked = items[0];
  const paths = [];
  if (topic.feedback === 'useful') paths.push('你在追这个问题');
  if (pair) paths.push(pair.join('和')+' 此前各参与至少 5 个讨论，未见交集');
  if (n > 1 || count > 1) paths.push(n+' 人参与'+(count ? '，涉及 '+count+' 篇回答' : ''));
  if (picked.insight?.news) paths.push('有相关报道可对照');
  if (!paths.length) {
    const s = picked.actions.values().next().value;
    paths.push(s.name+s.action+(picked.author && picked.author !== s.name ? '，作者是'+picked.author : ''));
  }
  const score = Math.log2(n)*2 + Math.log2(Math.min(count,6)+1) + (topic.unusual ? 2 : 0) +
    weight(topic.feedback)*9 + picked.score - Math.log2(1+(now-topic.at)/day*6);
  const visible = items.slice(0,4);
  // Include the direct question-follow path even if there are many answers.
  const question = q && topic.items.get(topic.id);
  if (question && !visible.includes(question)) visible[3] = question;
  for (const item of items) if (item.feedback && !visible.includes(item)) visible.push(item);
  const view = {id:topic.id,url:topic.id,title:picked.title,kind:q ? '问题' : picked.kind,reason:paths.join(' · '),
    peopleCount:n,postCount:items.length,answerCount:count,updatedAt:topic.at,unusual:topic.unusual,
    ...(pair && {overlap:pair}),feedback:topic.feedback,items:visible.map(discussionItem)};
  return {score,at:topic.at,items,view};
}

// Count a repeated signal once per discussion. Several answers in one thread
// or one day's burst are not a track record. Tied sightings establish no lead.
function trackRecord(person, writer, items) {
  const groups = new Map();
  function add(kind, item, at) {
    const group = record(groups,kind,()=>({topics:new Set(),days:new Set()}));
    group.topics.add(item.id);
    group.days.add(dateKey(at));
  }
  for (const item of items) {
    if (item.feedback === 'less' || item.scope === 'title') continue;
    const at = writer ? item.first : item.picks.get(person.key);
    if (item.feedback === 'useful') add('useful',item,at);
    if (item.insight?.delta && item.insight.evidence) add('comparison',item,at);
    const others = [...item.picks].filter(([key])=>key !== item.authorKey && key !== person.key);
    if (writer && others.length >= 2) add('multiple',item,at);
    if (!writer && others.length && others.every(([,time])=>time > at)) add('early',item,at);
  }
  for (const kind of ['useful','comparison','early','multiple']) {
    const group = groups.get(kind);
    if (group?.topics.size >= 2 && group.days.size >= 2) return {kind,count:group.topics.size};
  }
}

function peopleFor({authors,sources},feedback,now,owner,posts) {
  function candidate(person,role,items) {
    const writer = role === 'author';
    const id = role + ':' + person.key;
    const vote = feedback.get('person:'+id) ?? null;
    const signals = new Set(), days = new Set();
    let at = 0, wins = 0, misses = 0, first = 0;
    for (const item of items) {
      const t = writer ? item.first : item.picks.get(person.key);
      at = Math.max(t,at);
      days.add(dateKey(t));
      for (const key of item.picks.keys()) if (key !== person.key) signals.add(key);
      if (item.feedback === 'useful') {
        wins++;
        if (!writer && t === Math.min(...item.picks.values())) first++;
      }
      if (item.feedback === 'less') misses++;
    }
    const ordered = items.slice().sort((a,b) => weight(b.feedback)-weight(a.feedback) || desc(a,b));
    const unique = new Set(ordered.map(i=>i.id)).size;
    const coverage = writer ? signals.size+' 人赞同或收藏过 '+items.length+' 篇作品' :
      '赞同或收藏了 '+items.length+' 篇帖子';
    const reason = [coverage, '涉及 '+unique+' 个讨论，分布在 '+days.size+' 天'];
    if (wins) reason.push(wins+' 篇被你标为有用');
    if (first) reason.push('其中 '+first+' 篇由此人最早或并列最早选出');
    if (misses) reason.push(misses+' 篇被你标为没帮助');
    if (writer && (unique < 2 || days.size < 2)) reason.push('先看作品，持续性待观察');
    if (!writer && !wins) reason.push('还没有你的有用反馈');
    // Count distinct topics and days. A high volume of selections in one
    // thread should not beat a track record of surfacing helpful material.
    const score = Math.log2(1+unique) + Math.log2(days.size) + (writer ? Math.log2(1+signals.size) : 0) +
      6*(wins-misses)/(items.length+2) + Math.min(3,first) + 2*Math.min(3,wins) - 2*Math.min(3,misses) +
      weight(vote)*15 - Math.log2(1+(now-at)/day);
    return {score,at,view:{id,role,name:person.name,url:'https://www.zhihu.com'+person.key,
      followed:writer ? person.followed : true,reason:reason.join(' · '),days:days.size,postCount:items.length,topicCount:unique,
      track:vote !== 'less' && wins >= misses ? trackRecord(person,writer,items) : undefined,
      peopleCount:signals.size,items:ordered.filter((item,i)=>i<3 || item.feedback).map(itemView),feedback:vote}};
  }
  const writers = [], curators = [];
  for (const author of authors.values()) {
    if (author.key === owner || author.followed === true || (author.followed === null && sources.has(author.key))) continue;
    const works = author.works.filter(i=>i.picks.size);
    if (works.length) writers.push(candidate(author,'author',works));
  }
  for (const person of sources.values()) {
    if (person.key === owner || authors.get(person.key)?.followed === false) continue;
    const choices = [...person.choices.values()].filter(i=>i.authorKey !== person.key);
    if (choices.length >= 2 || choices.some(i=>i.feedback === 'useful')) curators.push(candidate(person,'curator',choices));
  }
  const groups = [writers,curators].map(list=>limited(list.sort(desc),8));
  const result = [];
  for (let i=0; i<Math.max(...groups.map(group=>group.length)); i++)
    for (const group of groups) if (group[i]) result.push(group[i].view);
  // Keep the desktop lists ranked independently. A person on a specific
  // post can still have useful history outside the top eight in their role.
  const wanted = new Set();
  for (const post of posts) for (const item of post.items) {
    if (item.authorId) wanted.add(item.authorId);
    for (const picker of item.pickers) wanted.add(picker.id);
  }
  for (const person of result) wanted.delete(person.id);
  const related = [];
  for (const {view} of [...writers,...curators]) {
    if (wanted.delete(view.id)) related.push(view);
  }
  // Already-followed authors still belong on their own post. Single picks
  // describe one action, not an established record of finding useful posts.
  for (const id of wanted) {
    const [role,key] = id.split(':');
    if (key===owner) continue;
    const author=role==='author';
    const person=(author ? authors : sources).get(key);
    if (!person) continue;
    const items=author ? person.works : [...person.choices.values()].filter(i=>i.authorKey!==key);
    if (!items.length) continue;
    const {view}=candidate(person,role,items);
    if (author) view.reason='近 30 天的关注动态中收录了这位作者的 '+items.length+' 篇内容。';
    else {
      view.followed=authors.get(key)?.followed ?? true;
      if (items.length===1) view.reason='近 30 天只记录到这一次选帖。';
    }
    related.push(view);
  }
  return {people:result,related};
}

function limited(list,n) {
  // Keep recently rated entries accessible to undo accidental feedback.
  return list.slice(0,n).concat(list.slice(n).filter(row=>row.view.feedback || row.view.items.some(i=>i.feedback)).slice(-6));
}

// Score a question once, then rotate across discussions before taking a
// second answer. The highest-volume discussion cannot take the whole batch.
function readingPlan(ranked,details,now,posts) {
  const read = [], analyze = [];
  const leads = new Set(posts.map(post => post.items[0].kind === '问题'
    ? (post.items.find(item=>item.kind==='回答') ?? post.items[0]).url : post.items[0].url));
  const candidates = ranked.filter(row => row.view.feedback !== 'less').slice(0,45).map(row=>{
    const items = row.items.filter(i=>i.feedback !== 'less' && i.kind !== '视频');
    // A previously analyzed, highly ranked answer must not block new
    // material in the same discussion behind every other topic.
    const toRead = items.filter(item=>{
      const doc = details.get(item.url);
      const retry = !doc?.body ? day/2 : row.view.feedback === 'useful' ? day : 3*day;
      return !doc?.readAt || now - doc.readAt >= retry;
    });
    const toAnalyze = items.filter(i=>i.scope !== 'title' && (!i.insight ||
      (leads.has(i.url) && !i.insight.worth && !i.insight.delta && !i.insight.news &&
        !details.get(i.url)?.worthReviewed)));
    toAnalyze.sort((a,b)=>Number(leads.has(b.url))-Number(leads.has(a.url)));
    return {items,toRead,toAnalyze};
  });
  const textOrder = candidates.slice().sort((a,b)=>
    Number(leads.has(b.toAnalyze[0]?.url))-Number(leads.has(a.toAnalyze[0]?.url)));
  for (let round = 0; round < 4; round++) {
    for (const row of candidates)
      if (row.toRead[round] && read.length < 3) read.push(row.toRead[round].url);
    for (const row of textOrder) {
      const item = row.toAnalyze[round];
      if (!item || analyze.length === 4) continue;
      const doc = details.get(item.url);
      let previous;
      if (doc?.oldBody && doc.body) previous = {url:item.url,title:item.title,text:doc.oldBody};
      else if (item.kind === '回答') {
        const other = row.items.filter(i=>i.kind === '回答' && i.first < item.first && i.scope !== 'title')
          .sort((a,b)=>weight(b.feedback)-weight(a.feedback) || b.first-a.first)[0];
        if (other) previous = {url:other.url,title:other.title,text:other.text};
      }
      const {url,title,kind,text,scope,version} = item;
      analyze.push({url,title,kind,text,scope,version,previous});
    }
  }
  return {read,analyze,front:analyze.filter(item=>leads.has(item.url))};
}

export function discover(rows,details,feedback,now,owner) {
  const graph = collect(rows,details,now);
  const ranked = [];
  let activityCount = 0, postCount = 0, since = now;
  for (const topic of graph.topics.values()) {
    const row = recommend(topic,graph.sources,feedback,now);
    if (topic.at < now-windowDays*day && row.view.feedback !== 'useful') continue;
    ranked.push(row);
    for (const item of row.items) {
      activityCount += item.actions.size;
      postCount++;
      since = Math.min(since,item.first);
    }
  }
  ranked.sort(desc);
  const posts = limited(ranked,18).map(r=>r.view);
  return {view:{windowDays,historyDays,since,activityCount,postCount,posts,
    ...peopleFor(graph,feedback,now,owner,posts)},...readingPlan(ranked,details,now,posts)};
}
