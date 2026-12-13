// Use runtime/node/node.exe. Intercept every request; never open a real account or send a vote.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';

const puppeteer = createRequire(join(root, 'runtime/mermaid/package.json'))('puppeteer-core');
const api = {
  '/api/state': {messages:[], nextBefore:null, busy:false},
  '/api/toolbar': {current:{model:'fixture', effort:'medium'}, modelLabel:'测试模型'},
  '/api/chat-entries': {sessions:['main']},
  '/api/chat-activity': {items:[], context:[], turns:[], cursor:'0-0', nextBefore:null},
  '/api/mode': {modes:[], selectedIds:[], conflicts:[]},
  '/api/business/recent-chats': {sessions:['main'], limit:6},
};
const question = 'https://www.zhihu.com/question/100';
const report = {url:'https://example.org/test', title:'测评结果发布', reason:'两边提到了同一场测评。'};
const first = {kind:'回答', url:question+'/answer/21', title:'这次压缩快了多少？', author:'小白', scope:'body',
  signals:['小林赞同了回答'], feedback:null, text:'实测新版少用了十秒。', insight:{
    claim:'速度提升，代价是文件增大。', evidence:'实测新版少用了十秒。', delta:'补充了实测数据。',
    comparedUrl:question+'/answer/11', news:report}};
const other = {kind:'回答', url:first.insight.comparedUrl, title:first.title, author:'小黄', scope:'excerpt',
  signals:['小李收藏了回答'], feedback:null, text:'这是一组官方测试结果。'};
const next = {kind:'文章', url:'https://zhuanlan.zhihu.com/p/200', title:'怎样理解相似三角形？', author:'小林',
  scope:'excerpt', signals:['小林发表了文章'], text:'用几何作图解释相似比。', feedback:null};
const author = {id:'author:/people/writer', role:'author', url:'https://www.zhihu.com/people/writer',
  name:first.author, followed:false, reason:'1 人赞同或收藏过 1 篇作品', days:1, postCount:1, peopleCount:1,
  items:[first], feedback:null};
const curator = {id:'curator:/people/reader', role:'curator', url:'https://www.zhihu.com/people/reader',
  name:'小林', followed:true, reason:'赞同或收藏了 2 篇帖子', days:2, postCount:2, peopleCount:1,
  items:[first,other], feedback:null};

async function check(browser, width) {
  const now = Date.now();
  const posts = [{id:question, url:question, kind:'问题', title:first.title, reason:'2 人参与，涉及 2 篇回答',
    peopleCount:2, postCount:2, updatedAt:now, unusual:false, feedback:null, items:[first,other]},
    {id:next.url, url:next.url, kind:next.kind, title:next.title, reason:next.signals[0],
      peopleCount:1, postCount:1, updatedAt:now, unusual:false, feedback:null, items:[next]}];
  const note = '一句话简报。';
  const ready = {state:'ready', notices:[], lastSuccess:now,
    items:[{url:first.url, title:first.title, note, at:now, label:'知乎关注 · 小林赞同了回答'}],
    discovery:{analysisState:'ready', posts, people:[author,curator], windowDays:7, historyDays:30}};
  const changed = {state:'accountChanged', items:[], notices:['知乎账号已变更，请先核对关注来源。']};
  const page = await browser.newPage(), errors = [], votes = [];
  let reads = 0, data = ready;
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.setViewport({width, height:width===320?740:844, isMobile:true, hasTouch:true});
  await page.setRequestInterception(true);
  page.on('request', request => {
    const {origin,pathname} = new URL(request.url());
    if (origin !== 'https://loom.invalid') return request.abort();
    const json = (data,status=200) => request.respond({status,contentType:'application/json',body:JSON.stringify(data)});
    if (pathname === '/') return request.respond({contentType:'text/html; charset=utf-8',
      body:readFileSync(join(root,'src/web/index.html'),'utf8').replace('<html ', '<html data-world-monitor ')});
    if (/^\/(vendor\/)?[\w.-]+\.(m?js|css)$/.test(pathname)) {
      const file = pathname === '/vendor/katex.min.js' ? 'node_modules/katex/dist/katex.min.js' : pathname;
      return request.respond({contentType:pathname.endsWith('.css')?'text/css':'application/javascript',
        body:readFileSync(join(root,'src/web',file))});
    }
    if (api[pathname]) return json(api[pathname]);
    if (pathname === '/api/zhihu/brief') {
      assert.equal(request.method(),'GET');
      reads++;
      return json(data);
    }
    if (pathname === '/api/zhihu/brief/feedback') {
      assert.equal(request.method(),'POST');
      votes.push(JSON.parse(request.postData()));
      return votes.length===1 ? json({error:'保存失败'},503) : json({ok:true});
    }
    if (request.method() === 'POST' && /^\/api\/(zhihu|github)\//.test(pathname)) errors.push('Unexpected POST '+pathname);
    return request.respond({status:404});
  });
  const panel = '#phoneBriefPanel', rail = panel+' .recommend-articles';
  const active = rail+' li:not([inert]) article.recommend-card';
  async function drawerTab(selector) {
    await page.click(selector);
    await page.waitForSelector(selector+'[aria-pressed=true]');
  }
  const view = name => page.tap(panel+' [data-view="'+name+'"]');
  const at = async value => {
    await page.waitForFunction((sel,value) => {
      const card = document.querySelector(sel);
      return card?.innerText.includes(value) &&
        Math.abs(card.parentElement.getBoundingClientRect().left-card.closest('.recommend-articles').getBoundingClientRect().left)<1;
    },{},active,value);
    assert.equal((await page.$$(active)).length,1);
  };
  async function swipe(selector,dx,dy=0) {
    const {x,y,width,height}=await (await page.waitForSelector(selector,{visible:true})).boundingBox();
    const sx=x+width/2-dx/2, sy=y+height/2;
    const finger=await page.touchscreen.touchStart(sx,sy);
    for(let i=1;i<=6;i++) await finger.move(sx+dx*i/6,sy+dy*i/6);
    await finger.end();
  }
  async function layout(name) {
    assert.deepEqual(await page.$$eval('html, #phoneActivityDrawer, '+panel+', '+active, nodes=>
      nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[]);
    if (process.env.LOOM_PHONE_SCREENSHOTS) await page.screenshot({
      path:join(process.env.LOOM_PHONE_SCREENSHOTS,'phone-follow-'+width+'-'+name+'.png')});
  }
  async function vote(target,id,value,fail=false) {
    const selector = active+' .recommend-feedback[data-target="'+target+'"] button[data-action="useful"]';
    const response = page.waitForResponse(r=>r.url().endsWith('/api/zhihu/brief/feedback'));
    await page.tap(selector);
    assert.equal((await response).status(), fail ? 503 : 200);
    assert.deepEqual(votes.at(-1), {target,id,value});
    await page.waitForSelector(selector+'[aria-pressed="'+(!fail && value==='useful')+'"]:enabled');
    if (fail) await page.waitForFunction(sel=>/未保存|失败|重试|未确认/.test(document.querySelector(sel).innerText),{},panel);
  }
  await page.goto('https://loom.invalid/#chat');
  await swipe('#phoneActivityToggle',0,-155);
  await page.waitForSelector('#phoneActivityDrawer[data-panel-open]');
  assert.equal(reads,0,'Load the follow stream on demand');
  assert.equal(await page.$eval('#phoneBriefTab',el=>el.textContent.trim()),'知乎关注');
  await drawerTab('#phoneBriefTab');
  await at(first.title);
  const text = await page.$eval(active,el=>el.innerText);
  assert.ok(text.includes(first.insight.claim));
  assert.ok(text.includes(first.insight.delta));
  await layout('posts');
  await swipe(rail,-190);
  await at(next.title);
  assert.match(await page.$eval(active,el=>el.innerText),/节选/);
  await swipe(rail,190);
  await at(first.title);
  assert.deepEqual(votes,[],'Swiping is not feedback');
  await vote('topic',question,'useful',true);
  await vote('topic',question,'useful');
  await vote('topic',question,null);
  await page.tap(active+' details summary');
  await page.waitForSelector(active+' details[open]');
  assert.ok(await page.$eval(active,(el,s)=>el.innerText.includes(s),first.insight.evidence));
  const links=await page.$$eval(active+' a',nodes=>nodes.map(n=>n.href));
  for(const url of [first.url,other.url,report.url]) assert.ok(links.includes(url),url);
  await layout('evidence');
  await vote('post',first.url,'useful');
  await page.tap(active+' [data-action=author]');
  await at(author.reason);
  await layout('author');
  await vote('person',author.id,'useful');
  await page.tap(active+' [data-action=back]');
  await at(first.title);
  await view('curator');
  await at(curator.reason);
  await vote('person',curator.id,'useful');
  await view('author');
  await at(author.reason);
  await view('brief');
  await page.waitForSelector(panel+' .follow-brief > li',{visible:true});
  assert.ok(await page.$eval(panel,(el,s)=>el.innerText.includes(s),note));
  await view('posts');
  await at(first.title);
  data=changed;
  await drawerTab('#phoneActivityTab');
  await page.waitForSelector(panel+'[hidden]');
  await drawerTab('#phoneBriefTab');
  await page.waitForFunction(sel=>document.querySelector(sel).innerText.includes('账号'),{},panel);
  const locked=await page.$eval(panel,el=>el.textContent);
  for(const privateText of [first.title,author.reason,curator.reason,note]) assert.ok(!locked.includes(privateText));
  assert.equal(await page.$(panel+' a'),null);
  assert.deepEqual(errors,[]);
  await page.close();
}

const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
try {
  for (const width of [320,390]) await check(browser,width);
  console.log('Zhihu follow phone cards, evidence, feedback, navigation and account isolation passed.');
} finally { await browser.close(); }
