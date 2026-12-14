// Only the browser's own chronological Following response is eligible.
// No request is replayed. Keep neither the URL/variables nor account metadata.
export function followingResponse(address) {
  try {
    const url = new URL(address);
    if (url.origin !== 'https://x.com' ||
        !/^\/i\/api\/graphql\/[\w-]+\/HomeLatestTimeline$/.test(url.pathname)) return;
    const {enableRanking, cursor} = JSON.parse(url.searchParams.get('variables'));
    if (typeof enableRanking === 'boolean') return {ranked: enableRanking, next: !!cursor};
  } catch { /* Not a recognised timeline. */ }
}

const clean = s => typeof s === 'string' ? s.replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,'').replace(/\s+/g,' ').trim() : '';
const unwrap = t => t?.__typename === 'TweetWithVisibilityResults' ? t.tweet : t;
const account = t => t?.core?.user_results?.result;
const handle = u => u?.core?.screen_name ?? u?.legacy?.screen_name;
const usable = u => u && !u.privacy?.protected && !u.legacy?.protected && /^\w{1,15}$/.test(handle(u) || '');
const validId = id => typeof id === 'string' && /^\d{5,22}$/.test(id);

function followingItem(item, now) {
  if (!item || item.promotedMetadata) return;
  const event=unwrap(item.tweet_results?.result);
  const user=account(event);
  if (!usable(user) || user.relationship_perspectives?.following === false || user.legacy?.following === false) return;
  const repost=event.legacy?.retweeted_status_result;
  const post=repost ? unwrap(repost.result) : event;
  const author=account(post);
  if (!usable(author) || !validId(post.rest_id) || !validId(event.rest_id)) return;
  const published=Date.parse(post.legacy?.created_at), eventAt=Date.parse(event.legacy?.created_at);
  if (!Number.isFinite(published) || !Number.isFinite(eventAt) || eventAt>now+300000) return;
  const body=clean(post.legacy.full_text);
  const repos=new Set();
  for (const url of post.legacy.entities?.urls ?? []) {
    const match=/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)(?:\/|[?#]|$)/i.exec(url.expanded_url || '');
    if (match && !match[1].includes('..')) repos.add(match[1]);
  }
  // Archive the public post even if it is short or contains only media. The
  // existing text rules for sending items to Jev and Luna are applied later.
  return {eventId:event.rest_id,eventAt,id:post.rest_id,author:handle(author),published,
    via:repost ? handle(user) : '',sources:['following'],repos:[...repos].slice(0,3),
    text:body.slice(0,1600),partial:!!(post.note_tweet || post.legacy.truncated || body.length>=1600)};
}

export function parseFollowing(json,now=Date.now()) {
  const instructions=json?.data?.home?.home_timeline_urt?.instructions;
  if (!Array.isArray(instructions)) throw Error('No Following entries');
  const rows=[], times=[];
  for (const instruction of instructions) {
    for (const entry of instruction.entries ?? []) {
      const {entryId,content}=entry;
      if (!content || content.promotedMetadata) continue;
      const items=/^tweet-\d+$/.test(entryId) ? [content.itemContent]
        : /^home-conversation-/.test(entryId) ? (content.items ?? []).map(i=>i.item?.itemContent) : [];
      let latest=0;
      for (const item of items) {
        const row=followingItem(item,now);
        if (!row) continue;
        rows.push(row);
        latest=Math.max(latest,row.eventAt);
      }
      // An old parent in a conversation and the original date of a repost
      // must not make us think the timeline has reached the boundary.
      if (latest) times.push(latest);
    }
  }
  return {rows,times};
}

export const hour=3600000;
export function followingPlan(checkpoint, started) {
  const since=checkpoint?.through || checkpoint?.start || started-72*hour;
  return {since,first:!checkpoint?.through,anchors:checkpoint?.anchors ?? [],started};
}

// Page order can drift. Read a little beyond the last check, and verify a run
// of older events rather than trusting the first old timestamp or known id.
export function accumulateFollowing(plan) {
  const rows=new Map(), anchors=new Set(plan.anchors);
  const floor=plan.since-(plan.first ? 0 : 15*60000);
  let overlap=false, older=0, oldest=null, pages=0, reached=false;
  return {
    append(page) {
      const before=rows.size, previousOldest=oldest;
      pages++;
      for (const row of page.rows) {
        if (anchors.has(row.eventId)) overlap=true;
        if (row.eventAt>=floor) rows.set(row.eventId,row);
      }
      for (const time of page.times) {
        oldest=Math.min(oldest ?? time,time);
        older=time<floor ? older+1 : 0;
      }
      // A deleted prior anchor should not force an endless rescan. In its
      // absence require an additional hour of evidence past the checkpoint.
      reached=older>=3 && (plan.first || overlap || !anchors.size || page.times.at(-1)<plan.since-hour);
      return {reached,progress:rows.size>before || oldest!==previousOldest};
    },
    result() {
      return {rows:[...rows.values()].sort((a,b)=>b.eventAt-a.eventAt),gap:!reached,pages,oldest};
    },
  };
}
