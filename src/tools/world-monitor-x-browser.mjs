import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {parentPort, workerData} from 'node:worker_threads';
import {readInWorker, withReadingPage} from './world-monitor-follow-browser.mjs';
import {followingResponse, parseFollowing, accumulateFollowing} from './world-monitor-x-following.mjs';

// Only operate the Following selector, after checking the account. The
// timeline itself comes from the pages loaded by this tab, not the five or
// so posts currently mounted in X's virtualised DOM.
export function readXHome(action) {
  if (location.origin !== 'https://x.com') return {state:'waiting'};
  if (/^\/(?:login|i\/flow\/login|account\/access)/.test(location.pathname) ||
      document.querySelector('[data-testid="loginButton"],[data-testid="login"]')) return {state:'login'};
  if (location.pathname !== '/home') return {state:'waiting'};
  const profile=document.querySelector('a[data-testid="AppTabBar_Profile_Link"]')?.getAttribute('href');
  if (!/^\/\w{1,15}$/.test(profile || '')) return {state:'waiting'};
  const label=node=>(node.innerText || node.textContent || '').trim();
  const tab=[...document.querySelectorAll('main [role="tab"]')].find(t=>
    /^(Following|正在关注|正在關注|正在跟隨|已关注|跟隨中|关注)$/i.test(label(t)));
  const active=tab?.getAttribute('aria-selected')==='true';
  const result={state:'ready',profile:profile.toLowerCase(),active};
  if (action?.profile!==result.profile) return result;
  if (!active) {
    if (action.name==='select') tab?.click();
    return result;
  }
  if (action.name==='scroll') {
    window.scrollTo(0,document.documentElement.scrollHeight);
    window.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('scroll'));
  } else if (action.name==='menu') {
    if (tab.getAttribute('aria-haspopup')==='menu' && !document.querySelector('[role=menu]')) tab.click();
  } else if (action.name==='recent' || action.name==='popular') {
    const pattern=action.name==='recent' ? /^(Recent|Latest|最近|最新|按时间顺序|最新发布|最新發佈)$/i : /^(Popular|热门|熱門|最热门|最熱門)$/i;
    const option=[...document.querySelectorAll('[role=menu] [role^=menuitem]')].find(t=>pattern.test(label(t)));
    if (option) {option.click(); result.selected=true;}
  }
  return result;
}

const fingerprint=value=>createHash('sha256').update(value).digest('hex');

// Chrome's offscreen targets have no animation clock or intersection
// notifications. Enable the page's scroll fallback just in this target.
const offscreen='if(self===top && location.href==="https://x.com/home"){'+
  'delete window.IntersectionObserver;delete window.IntersectionObserverEntry;'+
  'window.requestAnimationFrame=cb=>setTimeout(()=>cb(performance.now()),35);'+
  'window.cancelAnimationFrame=id=>clearTimeout(id);}';

export async function sampleX({page,evaluate,observe,signal},bound,plan,pause=delay) {
  const batch=accumulateFollowing(plan);
  const awaiting=new Map(), ready=[];
  let profile,raw,ranked=false,recent=false,switched=false,failed=false;
  let lastPage=Date.now(),stale=0,started=false,attempted=false;
  const read=async name=>{
    const arg=name ? {name,profile:raw} : null;
    const status=await evaluate('('+readXHome.toString()+')('+JSON.stringify(arg)+')');
    if (status.state!=='ready') return status;
    const id=fingerprint(status.profile);
    if ((bound && bound!==id) || (profile && profile!==id)) return {state:'accountChanged'};
    profile=id;
    raw=status.profile;
    return status;
  };
  const wait=ms=>pause(ms,undefined,{signal});
  const blocked=s=>s.state==='login' || s.state==='accountChanged';
  async function sort(name) {
    const menu=await read('menu');
    if (!menu.active) return false;
    for(let i=0;i<8;i++) {
      await wait(160);
      const option=await read(name);
      if (option.selected) return true;
      if (!option.active) return false;
    }
    return false;
  }
  observe((method,event)=>{
    if (method==='Network.responseReceived') {
      const source=followingResponse(event.response.url);
      if (!source) return;
      if (source.ranked) {ranked=true;return;}
      if (event.response.status!==200) {failed=true;return;}
      recent=true;
      awaiting.set(event.requestId,source);
    } else if (method==='Network.loadingFinished' && awaiting.has(event.requestId)) {
      ready.push({id:event.requestId,next:awaiting.get(event.requestId).next});
      awaiting.delete(event.requestId);
    } else if (method==='Network.loadingFailed' && awaiting.delete(event.requestId)) failed=true;
  });
  await page('Page.enable');
  await page('Network.enable',{maxResourceBufferSize:12000000,maxTotalBufferSize:36000000});
  await page('Page.addScriptToEvaluateOnNewDocument',{source:offscreen});
  await page('Emulation.setFocusEmulationEnabled',{enabled:true});
  await page('Page.navigate',{url:'https://x.com/home'});
  const deadline=Date.now()+135000;
  try {
    reading: while (Date.now()<deadline && Date.now()-lastPage<16000 && !failed) {
      const status=await read();
      if (blocked(status)) return status;
      if (status.state!=='ready') {await wait(400);continue;}
      if (!status.active) {
        if (started) return {state:'unavailable'};
        if (!attempted) {await read('select');attempted=true;}
        await wait(500);continue;
      }
      if (ranked && !recent && !switched) {
        switched=await sort('recent');
        if (!switched) break;
        lastPage=Date.now();
      }
      while (ready.length) {
        const request=ready.shift();
        if (!started && request.next) continue;
        const response=await page('Network.getResponseBody',{requestId:request.id});
        const body=response.base64Encoded ? Buffer.from(response.body,'base64').toString() : response.body;
        const parsed=parseFollowing(JSON.parse(body),plan.started);
        const {reached,progress}=batch.append(parsed);
        started=true;
        lastPage=Date.now();
        stale=progress ? 0 : stale+1;
        if (reached || stale>=2 || !parsed.times.length) break reading;
      }
      if (started) await read('scroll');
      await wait(500);
    }
  } catch {
    signal.throwIfAborted();
    // Only a confirmed boundary advances the checkpoint. Keep valid partial
    // pages for the next attempt, subject to the final account check below.
  } finally {
    if (switched && !signal.aborted) {
      const restored=await sort('popular').catch(()=>false);
      if (restored) await wait(450).catch(()=>{});
    }
  }
  const check=await read();
  if (blocked(check)) return check;
  if (!started || !check.active) return {state:'unavailable'};
  return {state:'ready',profile,sources:['following'],...batch.result()};
}

export async function collectX(signal,bound,plan) {
  try {
    return await readInWorker({task:'x-watch',bound,plan},AbortSignal.any([signal,AbortSignal.timeout(165000)]),import.meta.url);
  } catch {
    signal.throwIfAborted();
    return {state:'unavailable'};
  }
}

if (parentPort && workerData?.task==='x-watch') {
  const result=await withReadingPage(AbortSignal.timeout(155000),
    ctx=>sampleX(ctx,workerData.bound,workerData.plan),155000);
  parentPort.postMessage(result);
}
