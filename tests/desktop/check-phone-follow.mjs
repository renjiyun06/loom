// Use runtime/node/node.exe. Intercept every request; never open a real account.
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
  authorId:'author:/people/writer', pickers:[{id:'curator:/people/reader',name:'小林',action:'赞同了回答'}],
  signals:['小林赞同了回答'], text:'实测新版少用了十秒。', insight:{
    claim:'速度提升，代价是文件增大。',worth:'用实测时间说明速度和体积的取舍。', evidence:'实测新版少用了十秒。', delta:'补充了实测数据。',
    comparedUrl:question+'/answer/11', news:report}};
const other = {kind:'回答', url:first.insight.comparedUrl, title:first.title, author:'小白', scope:'excerpt',
  authorId:'author:/people/another', pickers:[{id:'curator:/people/different',name:'小林',action:'收藏了回答'}],
  signals:['小林收藏了回答'], text:'这是一组官方测试结果。'};
const next = {kind:'文章', url:'https://zhuanlan.zhihu.com/p/200', title:'怎样理解相似三角形？', author:'小林',
  scope:'excerpt', authorId:'author:/people/reader', pickers:[], signals:['小林发表了文章'], text:'用几何作图解释相似比。'};
const author = {id:'author:/people/writer', role:'author', url:'https://www.zhihu.com/people/writer',
  name:first.author, followed:false, reason:'1 人赞同或收藏过 1 篇作品', days:1, postCount:1, peopleCount:1,
  items:[first]};
const curator = {id:'curator:/people/reader', role:'curator', url:'https://www.zhihu.com/people/reader',
  name:'小林', followed:true, reason:'赞同或收藏了 2 篇帖子', track:{kind:'early',count:2}, days:2, postCount:2, peopleCount:1,
  items:[first,next]};
// Other participants in this question have identical display names.
const another = {...author,id:other.authorId,url:'https://www.zhihu.com/people/another',
  items:[other],reason:'另一位同名作者的记录'};
const different = {...curator,id:other.pickers[0].id,url:'https://www.zhihu.com/people/different',
  items:[other],reason:'另一位同名筛选者的记录'};

async function check(browser, width) {
  const now = Date.now();
  const posts = [{id:question, url:question, kind:'问题', title:first.title, reason:'2 人参与，涉及 2 篇回答',
    peopleCount:2, answerCount:2, postCount:2, updatedAt:now, unusual:false, items:[first,other]},
    {id:next.url, url:next.url, kind:next.kind, title:next.title, reason:next.signals[0],
      peopleCount:1, answerCount:0, postCount:1, updatedAt:now, unusual:false, items:[next]}];
  const note = '一句话简报。';
  const ready = {state:'ready', notices:[], lastSuccess:now,
    items:[{url:first.url, title:first.title, note, at:now, label:'知乎关注 · 小林赞同了回答'}],
    discovery:{analysisState:'ready', posts, people:[another,different,author], related:[curator], windowDays:7, historyDays:30}};
  const changed = {state:'accountChanged', items:[], notices:['知乎账号已变更，请先核对关注来源。']};
  const page = await browser.newPage(), errors = [], writes = [];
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
    if (/^\/api\/(zhihu|github)\//.test(pathname) && request.method() !== 'GET') {
      writes.push(request.method()+' '+pathname);
      return json({error:'Unexpected write'},405);
    }
    if (api[pathname]) return json(api[pathname]);
    if (pathname === '/api/zhihu/recommend' && request.method()==='GET')
      return json({state:'ready',rules:[{name:'数学'}],unreadIds:[2],items:[
        {id:2,title:next.title,kind:next.kind,author:next.author,url:next.url,read:false,summary:next.text}]});
    if (pathname === '/api/github/trending' && request.method()==='GET')
      return json({state:'ready',unreadIds:[3],items:[
        {id:3,fullName:'sample/notes',url:'https://github.com/sample/notes',read:false,summary:'为笔记建立索引。',
          useCases:['全文检索。'],limitations:'需要本地索引。',problemSolved:'查找旧笔记。',howItWorks:'解析文档。',
          sources:['https://github.com/sample/notes#readme']}]});
    if (pathname === '/api/zhihu/brief') {
      assert.equal(request.method(),'GET');
      reads++;
      return json(data);
    }
    return request.respond({status:404});
  });
  const panel = '#phoneBriefPanel', rail = panel+' .recommend-articles';
  const active = rail+' li:not([inert]) article.recommend-card';
  async function drawerTab(selector) {
    await page.click(selector);
    await page.waitForSelector(selector+'[aria-pressed=true]');
  }
  const style = selector => page.$eval(selector, el=>{
    const {fontFamily,fontSize,fontWeight,lineHeight,color,textDecorationLine,backgroundColor,
      borderTop,borderRadius,padding,gap}=getComputedStyle(el);
    return {fontFamily,fontSize,fontWeight,lineHeight,color,textDecorationLine,backgroundColor,
      borderTop,borderRadius,padding,gap};
  });
  async function cardStyle(card) {
    await page.waitForSelector(card,{visible:true});
    return {card:await style(card),title:await style(card+' > a'),body:await style(card+' > .recommend-summary')};
  }
  async function choiceStyle(card) {
    const feedback = card+' > .recommend-feedback';
    assert.deepEqual(await page.$$eval(feedback+' > button', buttons=>buttons.map(button=>[
      button.dataset.action,button.querySelector('svg.ui-icon use')?.getAttribute('href')
    ])),[['less','#lucide-check'],['useful','#lucide-check']],feedback);
    assert.ok(await page.$eval(feedback,group=>{
      const [left,right] = [...group.querySelectorAll(':scope > button')].map(b=>b.getBoundingClientRect());
      return left.width>0 && right.width>0 && left.right<=right.left && left.top===right.top;
    }),feedback+' should show less on the left and useful on the right');
    return {feedback:await style(feedback),less:await style(feedback+' > [data-action=less]'),
      useful:await style(feedback+' > [data-action=useful]')};
  }
  async function foldStyle(summary) {
    const icon = summary+' svg.ui-icon';
    assert.equal(await page.$eval(icon+' use',use=>use.getAttribute('href')),'#lucide-chevron-right');
    return {summary:await style(summary),icon:await page.$eval(icon,el=>{
      const {width,height,color,transform}=getComputedStyle(el);
      return {width,height,color,transform};
    })};
  }
  async function reveal(selector) {
    const handle=await page.waitForSelector(selector,{visible:true});
    await handle.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}));
    await page.waitForFunction(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    },{},handle);
    return handle;
  }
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
  const personIds = selector => page.$$eval(selector+' [data-person]',els=>els.map(el=>el.dataset.person));
  async function checkReadOnly() {
    assert.equal(await page.$(panel+' .recommend-feedback'),null);
    assert.deepEqual(await page.$$eval(panel+' :is(button,[role=button])',buttons=>
      buttons.filter(b=>b.dataset.action!=='refresh').map(b=>b.outerHTML)),[],
      'Refresh is the only button in Zhihu Follow');
    assert.doesNotMatch(await page.$eval(panel,el=>el.textContent),/反馈只影响|再点可撤销/);
    assert.deepEqual(writes,[]);
  }
  async function expandAll() {
    // Some disclosures create more disclosures on their first toggle, including on the other card.
    await page.$eval(panel,async root=>{
      for (let group; (group=root.querySelector('details:not([open])'));) {
        const opened = new Promise(resolve=>group.addEventListener('toggle',resolve,{once:true}));
        group.open = true;
        await opened;
      }
    });
  }
  await page.goto('https://loom.invalid/#chat');
  await swipe('#phoneActivityToggle',0,-155);
  await page.waitForSelector('#phoneActivityDrawer[data-panel-open]');
  assert.equal(reads,0,'Load the follow stream on demand');
  assert.equal(await page.$eval('#phoneBriefTab',el=>el.textContent.trim()),'知乎关注');
  await drawerTab('#phoneRecommendTab');
  const recommend = '#phoneRecommendPanel li:not([inert]) article';
  const reference = await cardStyle(recommend);
  const choices = await choiceStyle(recommend);
  const meta = await style(recommend+' > .recommend-meta');
  await drawerTab('#phoneGithubTab');
  const github = '#phoneGithubPanel li:not([inert]) article';
  assert.deepEqual(await cardStyle(github),reference);
  assert.deepEqual(await choiceStyle(github),choices);
  const fold = await foldStyle(github+' .github-details > summary');
  assert.equal(fold.icon.transform,'none');
  await page.focus(github+' .github-details > summary');
  await page.keyboard.press('Enter');
  await page.waitForSelector(github+' .github-details[open] .github-sources a',{visible:true});
  const expanded = await foldStyle(github+' .github-details > summary');
  assert.notEqual(expanded.icon.transform,fold.icon.transform);
  const source = await style(github+' .github-sources a');
  assert.equal(reads,0,'Opening either reference feed must not load follow data');
  await drawerTab('#phoneBriefTab');
  await at(first.title);
  await checkReadOnly();
  assert.deepEqual(await cardStyle(active),reference);
  const order = ['a','.recommend-summary:not(.follow-why, .follow-verdict)','.follow-why',
    '.follow-author','.follow-curators','.follow-originals','.follow-footer'];
  assert.deepEqual(await page.$eval(active,(card,order)=>[...card.children].map(child=>
    order.find(selector=>child.matches(selector)) || child.outerHTML),order),order);
  const why = await page.$eval(active+' > .follow-why',el=>el.innerText);
  assert.ok(why.includes(first.insight.worth));
  assert.doesNotMatch(why,/参与|赞同|收藏/);
  assert.match(await page.$eval(active+' > .follow-author',el=>el.innerText),/只见到这一篇/);
  assert.match(await page.$eval(active+' > .follow-curators',el=>el.innerText),/可留意/);
  assert.deepEqual(await foldStyle(active+' > .follow-originals > summary'),fold);
  assert.equal(await page.$eval(active+' [data-action=refresh] svg.ui-icon use',el=>el.getAttribute('href')),
    '#lucide-rotate-cw');
  const text = await page.$eval(active,el=>el.innerText);
  assert.ok(text.includes(first.insight.claim));
  assert.ok(!text.includes(first.insight.delta));
  assert.equal(await page.$(panel+' :is([data-view],.follow-tabs,[role=tablist])'),null);
  const writer = active+' > .follow-author', picks = active+' > .follow-curators';
  const details = active+' > .follow-originals';
  for (const [selector,profile] of [[writer,author],[picks,curator]]) {
    assert.deepEqual(await personIds(selector),[profile.id]);
    assert.equal(await page.$eval(selector+' .follow-byline',el=>el.href),profile.url);
    assert.ok(!text.includes(profile.reason),'Use profile data instead of the old stock explanation');
  }
  await layout('posts');
  const original=await page.$(active);
  await (await reveal(details+' > summary')).tap();
  await page.waitForSelector(details+' .follow-evidence',{visible:true});
  assert.deepEqual(await style(details+' > .recommend-note'),meta);
  assert.deepEqual(await style(details+' > .follow-author .follow-name a'),reference.title);
  await swipe(rail,0,-145);
  await page.waitForFunction(el=>el.scrollTop>15,{},original);
  await at(first.title);
  assert.ok(await original.evaluate(el=>!el.parentElement.inert),'Vertical scrolling stays on the same discussion');
  await original.evaluate(el=>el.scrollTo({top:0,behavior:'instant'}));
  await swipe(rail,-190);
  await at(next.title);
  assert.match(await page.$eval(active,el=>el.innerText),/节选/);
  assert.match(await page.$eval(picks,el=>el.innerText),/暂未看到/);
  assert.deepEqual(await personIds(picks),[],
    'A person writing an article does not make them a curator of this article');
  await swipe(rail,190);
  await at(first.title);
  await checkReadOnly();
  await page.waitForSelector(details+'[open]');
  assert.ok(await page.$eval(details,(el,s)=>el.innerText.includes(s),first.insight.delta));
  assert.deepEqual(await foldStyle(active+' > .follow-originals > summary'),expanded);
  assert.deepEqual(await style(active+' > .follow-originals .follow-evidence > a'),source);
  assert.ok(await page.$eval(active,(el,s)=>el.innerText.includes(s),first.insight.evidence));
  const links=await page.$$eval(active+' a',nodes=>nodes.map(n=>n.href));
  for(const url of [first.url,other.url,report.url]) assert.ok(links.includes(url),url);
  await layout('evidence');
  await (await reveal(active+' .follow-related > summary')).tap();
  await page.waitForSelector(active+' .follow-related .follow-person',{visible:true});
  assert.deepEqual(await personIds(active+' .follow-related .follow-author'),[another.id]);
  assert.deepEqual(await personIds(active+' .follow-related .follow-curators'),[different.id]);
  assert.deepEqual(await personIds(writer),[author.id]);
  assert.deepEqual(await personIds(picks),[curator.id]);
  const fullPicks = details+' > .follow-curators';
  await reveal(details+' > .follow-author .follow-name a');
  await layout('author');
  await reveal(fullPicks+' .follow-name a');
  await layout('curator');
  await (await reveal(fullPicks+' .follow-works > summary')).tap();
  await page.waitForSelector(fullPicks+' .follow-works .follow-evidence',{visible:true});
  assert.deepEqual(await page.$$eval(fullPicks+' .follow-works .follow-evidence > a',els=>els.map(el=>el.href)),[next.url]);
  await (await reveal(active+' details.follow-digest > summary')).tap();
  await page.waitForSelector(active+' .follow-brief > li',{visible:true});
  assert.deepEqual(await style(active+' .follow-brief > li > a'),reference.title);
  assert.equal(await page.$eval(active+' .follow-brief > li',el=>getComputedStyle(el).scrollSnapAlign),'none');
  assert.ok(await page.$eval(active,(el,s)=>el.innerText.includes(s),note));
  assert.ok(await original.evaluate(el=>!el.parentElement.inert && el.isConnected),
    'All three dimensions remain inside one card');
  await expandAll();
  assert.deepEqual(await personIds(details+' > .follow-people'),[another.id,different.id]);
  await checkReadOnly();
  await layout('expanded');
  const oldReads=reads;
  const reloaded=page.waitForResponse(r=>r.url().endsWith('/api/zhihu/brief'));
  await (await reveal(active+' [data-action=refresh]')).tap();
  await reloaded;
  await at(first.title);
  assert.equal(reads,oldReads+1);
  await checkReadOnly();
  data=changed;
  await drawerTab('#phoneActivityTab');
  await page.waitForSelector(panel+'[hidden]');
  await drawerTab('#phoneBriefTab');
  await page.waitForFunction(sel=>document.querySelector(sel).innerText.includes('账号'),{},panel);
  const locked=await page.$eval(panel,el=>el.textContent);
  for(const privateText of [first.title,next.title,author.name,curator.name,first.insight.claim,note]) assert.ok(!locked.includes(privateText));
  assert.equal(await page.$(panel+' a'),null);
  await checkReadOnly();
  assert.deepEqual(errors,[]);
  await page.close();
}

const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
try {
  for (const width of [320,390]) {
    // GitHub remembers the open disclosure for this repository across page loads.
    const context = await browser.createBrowserContext();
    try { await check(context,width); } finally { await context.close(); }
  }
  console.log('Mobile feed style parity, read-only follow cards, scrolling, exact relationships, evidence and account isolation passed.');
} finally { await browser.close(); }
