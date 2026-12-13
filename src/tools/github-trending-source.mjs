import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {validName} from './github-trending-store.mjs';

const execute = promisify(execFile);
export const languages = ['python','javascript','typescript'];
const command = {windowsHide:true,timeout:14_000,maxBuffer:2*1024*1024};
const board = 'https://github.com/trending';
const periods = ['daily','weekly','monthly'];

// The local language endpoints can return GitHub Search results when the
// Trending page is unavailable. Those rows have no observed daily star gain.
export async function readBoard(key) {
  if (languages.includes(key)) {
    const response=await fetch('http://127.0.0.1:3000/api/research/v1/list-trending-repos?language='+key+
      '&period=daily&page_size=50',{signal:AbortSignal.timeout(8500),redirect:'error'});
    if (!response.ok) throw Error('Language board unavailable');
    const {repos}=await response.json();
    return repos.filter(r=>r.starsToday>0);
  }
  if (!periods.includes(key)) throw Error('Unknown board');
  const {parseGitHubTrendingHtml}=await import('../../third_party/worldmonitor/scripts/seed-research.mjs');
  const {stdout}=await execute('curl.exe',['--disable','--fail','--silent','--show-error',
    '--max-time','12',board+'?since='+key],command);
  return parseGitHubTrendingHtml(stdout,'');
}

export async function collectBoards(store,now,day,read=readBoard) {
  // Wait for the :10 hourly research collector before rolling the language cache.
  const hour=Math.floor((now-15*60000)/3600000);
  await Promise.allSettled([...languages,...periods].map(async key=>{
    const slot=languages.includes(key) ? hour : day;
    const previous=store.get('board:'+key);
    if (previous?.slot===slot) return;
    const rows=(await read(key)).filter(r=>validName(r?.fullName)).slice(0,50)
      .map(({fullName,starsToday})=>({fullName,gain:Number(starsToday)||0}));
    if (!rows.length) return;
    const snapshot={slot,at:now,rows};
    if (languages.includes(key) && previous) {
      // Keep brief appearances between editions. Never nest older histories.
      snapshot.history=[{slot:previous.slot,rows:previous.rows},...(previous.history??[])]
        .filter(item=>item.slot>hour-24).slice(0,23);
    }
    store.set('board:'+key,snapshot);
  }));
  const index=new Map();
  for(const key of [...periods,...languages]) {
    const saved=store.get('board:'+key);
    const hourly=languages.includes(key);
    if (!saved || now-saved.at > (hourly ? 24 : 28)*3600000) continue;
    const best=new Map();
    for(const snapshot of [saved,...(saved.history??[])]) {
      const age=hourly ? hour-snapshot.slot : 0;
      if (age>=24) continue;
      // One contribution per language, no matter how often a project appeared.
      for(const [rank,{fullName,gain}] of snapshot.rows.entries()) {
        const name=fullName.toLowerCase();
        const score=(1-age/48)/(rank+3)+(key==='daily' ? 0.18 : 0);
        if (!best.has(name) || best.get(name).score<score) best.set(name,{fullName,gain,score});
      }
    }
    for(const [name,{fullName,gain,score}] of best) {
      const item=index.get(name)??{fullName,score:0,boards:[]};
      item.score+=score;
      item.boards.push(key);
      item.gain=Math.max(item.gain??0,gain);
      index.set(name,item);
    }
  }
  return [...index.values()].sort((a,b)=>b.score-a.score || b.gain-a.gain);
}

async function api(route) {
  const {stdout}=await execute('gh',['api','--hostname','github.com','--method','GET','repos/'+route],command);
  return JSON.parse(stdout);
}

// Only read public repository metadata, README and the latest stable release
// from GitHub itself. No cloning, arbitrary URL fetching or execution of examples.
export async function evidence(fullName,store,request=api) {
  if (!validName(fullName)) return;
  const info=await request(fullName);
  if (info.visibility!=='public' || info.archived || info.disabled || !validName(info.full_name) ||
      !Number.isSafeInteger(info.id) || info.id<=0) return;
  const name=info.full_name, prior=store.latest(info.id);
  const latest=await request(name+'/releases/latest').catch(()=>null);
  const release=latest && !latest.draft && !latest.prerelease && Number.isSafeInteger(latest.id)
    ? String(latest.id) : '';
  if (prior && (!release || release===prior.release || !latest.body?.trim() ||
    !(Date.parse(latest.published_at)>prior.publishedAt))) return;
  const readme=await request(name+'/readme');
  if(readme.encoding!=='base64' || typeof readme.content!=='string') return;
  const raw=Buffer.from(readme.content,'base64').toString('utf8').replace(/<!--[\s\S]*?-->/g,' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g,' ').replace(/<[^>]{1,500}>/g,' ').replace(/[ \t]+/g,' ').trim();
  if(raw.length<140) return;
  const url='https://github.com/'+name;
  const notes=release && latest.body?.trim().slice(0,1500);
  const sources=[url+'#readme'];
  if(notes && latest.html_url?.startsWith(url+'/releases/tag/')) sources.push(latest.html_url);
  return {repositoryId:info.id,fullName:name,release,sources,previouslyShown:Boolean(prior),
    description:info.description?.slice(0,300),language:info.language,
    readme:raw.length<=5300 ? raw : raw.slice(0,3850)+'\n[中段省略]\n'+raw.slice(-1400),
    notes:notes||undefined};
}
