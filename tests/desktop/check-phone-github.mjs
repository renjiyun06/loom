// Run with runtime/node/node.exe. Intercept the entire page, including both feeds.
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
function repo(id, name) {
  const fullName = 'sample/' + name;
  return {
    id, fullName, url:'https://github.com/' + fullName, read:false, feedback:null, feedbackReason:null,
    summary:'把项目里的零散笔记整理成可以全文搜索的文档站。',
    problemSolved:'团队成员不再需要逐个文件搜索旧笔记。',
    useCases:['把团队笔记整理成内部手册。', '为开源库发布离线文档。'],
    limitations:'需要先在本机生成索引。', howItWorks:'解析本地文件，按标题构建静态索引。',
    updateNote:id === 3 ? '新增离线搜索支持。' : null,
    sources:['https://github.com/' + fullName + '#readme','javascript:void(0)'],
  };
}
async function check(browser, width) {
  const page = await browser.newPage();
  const first = repo(2, 'notebook'), second = repo(1, 'library');
  const rows = [first, second];
  const errors = [];
  let reads = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({width, height:width === 320 ? 740 : 844, isMobile:true, hasTouch:true});
  page.setDefaultTimeout(6000);
  await page.setRequestInterception(true);
  page.on('request', request => {
    const {origin, pathname, searchParams} = new URL(request.url());
    if (origin !== 'https://loom.invalid') return request.abort();
    const json = data => request.respond({contentType:'application/json', body:JSON.stringify(data)});
    if (pathname === '/') return request.respond({contentType:'text/html; charset=utf-8',
      body:readFileSync(join(root,'src/web/index.html'),'utf8').replace('<html ', '<html data-world-monitor ')});
    if (/^\/(vendor\/)?[\w.-]+\.(m?js|css)$/.test(pathname)) {
      const file = pathname === '/vendor/katex.min.js' ? 'node_modules/katex/dist/katex.min.js' : pathname;
      return request.respond({contentType:pathname.endsWith('.css') ? 'text/css' : 'application/javascript',
        body:readFileSync(join(root,'src/web',file))});
    }
    if (api[pathname]) return json(api[pathname]);
    if (pathname === '/api/zhihu/recommend') return json({state:'ready',rules:[{name:'数学'}],unreadIds:[2],
      items:[{id:2,title:'几何构造',kind:'回答',url:'https://www.zhihu.com/question/1/answer/2',
        read:false,summary:'通过几何作图解释勾股定理。'}]});
    assert.notEqual(pathname,'/api/zhihu/recommend/read','Never send GitHub votes or receipts to Zhihu');
    if (pathname === '/api/github/trending/read') {
      assert.equal(request.method(),'POST');
      const {id,...change} = JSON.parse(request.postData());
      Object.assign(rows.find(p=>p.id===id), change);
      return json({ok:true});
    }
    if (pathname !== '/api/github/trending') return request.respond({status:404});
    assert.equal(request.method(),'GET');
    assert.equal(searchParams.get('unread'),'1');
    reads++;
    const items = rows.filter(row => !row.read);
    return json({state:'ready',items,unreadIds:items.map(p=>p.id),more:false,pending:0});
  });
  await page.goto('https://loom.invalid/#chat');
  const panel = '#phoneGithubPanel', rail = panel+' .recommend-articles';
  const active = rail+' li:not([inert]) article';
  const at = id => page.waitForSelector(rail+' li[data-post="'+id+'"]:not([inert]) article', {visible:true});
  const action = id => page.tap(active+' [data-action="'+id+'"]');
  const style = selector => page.$eval(selector, card =>
    [card, ...[':scope > a','.recommend-summary','[data-action=less]'].map(sel=>card.querySelector(sel))].map(el=>{
      const {fontFamily,fontSize,fontWeight,lineHeight,color,backgroundColor,borderRadius} = getComputedStyle(el);
      return {fontFamily,fontSize,fontWeight,lineHeight,color,backgroundColor,borderRadius};
    }));
  async function screenshot(name) {
    assert.deepEqual(await page.$$eval('html, #phoneActivityDrawer, #phoneGithubPanel, '+active,
      nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.className)),[]);
    if (process.env.LOOM_PHONE_SCREENSHOTS) await page.screenshot({
      path:join(process.env.LOOM_PHONE_SCREENSHOTS,'phone-github-'+width+'-'+name+'.png'),
    });
  }
  async function swipe(selector, dx, dy=0) {
    const {x,y,width,height} = await (await page.waitForSelector(selector,{visible:true})).boundingBox();
    const sx = x + width/2 - dx/2, sy = y + height/2;
    const finger = await page.touchscreen.touchStart(sx,sy);
    for (let i=1;i<=6;i++) await finger.move(sx+dx*i/6,sy+dy*i/6);
    await finger.end();
  }
  await swipe('#phoneActivityToggle',0,-155);
  await page.waitForSelector('#phoneActivityDrawer[data-panel-open]');
  await swipe('.phone-drawer-tabs', -224);
  await page.waitForFunction(() => {
    const tabs = document.querySelector('.phone-drawer-tabs');
    return tabs.scrollLeft+tabs.clientWidth>=tabs.scrollWidth-1;
  });
  await page.tap('#phoneRecommendTab');
  const zhihu = '#phoneRecommendPanel article';
  await page.waitForSelector(zhihu);
  const reference = await style(zhihu);
  assert.equal(reads,0);
  assert.equal(await page.$eval('#phoneRecommendTab + #phoneGithubTab', el=>el.textContent.trim()),'GitHub 热门');
  await page.tap('#phoneGithubTab');
  await at(first.id);
  assert.deepEqual(await style(active),reference);
  assert.equal(await page.$(panel+' :is(header, .recommend-position, [data-rule])'),null);
  assert.deepEqual(await page.$eval(active+' > a', a=>[a.textContent.trim(),a.href]),[first.fullName,first.url]);
  const text = await page.$eval(active, card=>card.innerText);
  for (const field of [first.summary,first.useCases[0],first.limitations]) assert.ok(text.includes(field),field);
  assert.ok(!text.includes(first.howItWorks));
  await screenshot('feed');
  await page.tap(active+' details summary');
  await page.waitForSelector(active+' details[open]');
  assert.ok(await page.$eval(active, (card, how)=>card.innerText.includes(how),first.howItWorks));
  assert.deepEqual(await page.$$eval(active+' .github-sources a', links=>links.map(a=>a.href)),[first.sources[0]]);
  await screenshot('details');
  await page.tap(active+' details summary');
  await action('less');
  const reason = active+' textarea';
  await page.waitForSelector(reason,{visible:true});
  const note = '工具与之前的项目重复。';
  await page.type(reason,note);
  const receipt = page.waitForResponse(r=>r.url().includes('/api/github/trending/read') &&
    JSON.parse(r.request().postData()).feedbackReason===note);
  await action('save-reason');
  await receipt;
  await page.waitForSelector(active+' [data-action=less]:enabled');
  assert.deepEqual([first.feedback,first.feedbackReason,first.read],['less',note,false]);
  await screenshot('reason');
  await swipe(rail,-190);
  await at(second.id);
  await page.waitForSelector(rail+' [data-post="2"][data-read=true]');
  await swipe(rail,190);
  await at(first.id);
  await page.tap('#phoneRecommendTab');
  await page.waitForSelector(zhihu);
  assert.equal(await page.$eval(zhihu+' a', a=>a.textContent),'几何构造');
  await page.tap('#phoneGithubTab');
  await page.waitForSelector(panel+' .recommend-empty');
  assert.equal(first.read && second.read,true);
  await page.tap('#phoneRecommendTab');
  const update = repo(3, 'notebook');
  rows.unshift(update);
  await page.tap('#phoneGithubTab');
  await at(update.id);
  assert.ok(await page.$eval(active, (card,note)=>card.innerText.includes(note),update.updateNote));
  assert.equal(await page.$(panel+' [data-post="2"]'),null);
  rows.unshift(repo(4,'archive'));
  await swipe(rail,-190);
  const fresh = rail+' .recommend-end:not([inert]) [data-action=fresh]:not([hidden])';
  await page.waitForSelector(fresh,{visible:true});
  await page.tap(fresh);
  await at(4);
  assert.deepEqual(errors,[]);
  await page.close();
}

const browser = await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
try {
  for (const width of [320,390]) await check(browser,width);
  console.log('GitHub mobile typography, details, feedback, read isolation and arrivals passed.');
} finally {
  await browser.close();
}
