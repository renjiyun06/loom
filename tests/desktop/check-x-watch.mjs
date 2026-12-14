import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {root} from '../../src/tools/paths.mjs';

const wm=join(root,'third_party/worldmonitor');
const {build}=createRequire(join(wm,'package.json'))('esbuild');
const puppeteer=createRequire(join(root,'runtime/mermaid/package.json'))('puppeteer-core');
const {outputFiles}=await build({absWorkingDir:wm,entryPoints:['src/components/XWatchPanel.ts'],
  bundle:true,write:false,outdir:'test',format:'iife',globalName:'watch',
  banner:{js:'function testLocales(){return {}}'},define:{'import.meta.env':'{}','import.meta.glob':'testLocales'}});
const card={id:'12345',title:'一项实验 <img src=x>',summary:'作者自述',why:'比较成本',rule:'实质更新',reason:'新增两组并发负载下的实测耗时。',
  caveat:'尚待复现',change:'新增测试',reviewed:false,
  kind:'实践',at:Date.now(),read:false,github:['example/demo'],
  sources:[{author:'example',via:'resharer',url:'https://x.com/example/status/12345',published:Date.now(),sources:['following','community'],partial:true},
    {author:'another',url:'https://x.com/another/status/54321',published:Date.now(),sources:['following']}]};
const sample=(id,title)=>({...card,id,title,change:'',read:false,rule:'可复现实验',
  sources:[{...card.sources[0],url:'https://x.com/example/status/'+id}]});
let locked=false, offline=false, pending=25, items=[card];
const writes=[];
const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
try {
  const page=await browser.newPage();
  await page.setViewport({width:850,height:760});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.setRequestInterception(true);
  page.on('request',req=>{
    const {pathname}=new URL(req.url());
    if (pathname==='/') return req.respond({contentType:'text/html',body:'<!doctype html><body></body>'});
    if (!pathname.startsWith('/api/loom-x-watch')) return req.abort();
    assert.equal(req.headers()['x-loom-watch'],'1');
    if (offline) return req.respond({status:503});
    if (pathname.endsWith('/feedback')) {
      assert.equal(req.method(),'POST');
      const {id,field,value}=JSON.parse(req.postData());
      const target=items.find(c=>c.id===id);
      assert.ok(target);
      assert.equal(field,'read');
      writes.push(value);
      target[field]=value;
    }
    return req.respond({contentType:'application/json',body:JSON.stringify({
      state:locked?'accountChanged':'ready',busy:false,pending,scanned:126,lastSuccess:card.at,sources:['following'],
      coverage:{first:true,at:card.at,inserted:118,gap:true,oldest:card.at-3600000},
      items,criteria:{'实质更新':'更新旧卡 · 须有具体增量'},reduced:[{id:'hidden',title:'旧的隐藏卡片'}],
    })});
  });
  await page.goto('https://dashboard.invalid/');
  await page.addStyleTag({content:readFileSync(join(wm,'src/styles/main.css'),'utf8').replace(/^@import .*$/gm,'')});
  await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  await page.evaluate(panels=>{
    window[Symbol.for('worldmonitor.i18nEngine')].init({lng:'zh',resources:{zh:{panels}}});
    const p=window.testPanel=new watch.XWatchPanel();
    const el=p.getElement();
    el.style.cssText='width:310px;height:600px';
    document.body.append(el);
    p.notifyConnected();
  },JSON.parse(readFileSync(join(wm,'src/locales/zh.json'),'utf8')).panels);
  assert.equal(await page.$eval('.panel-title',e=>e.textContent),'X关注精选');
  const click=action=>page.click('[data-action="'+action+'"]');
  const poll=()=>page.evaluate(()=>window.testPanel.fetchData());
  const updates=()=>page.$eval('[data-action=updates]',el=>el.checkVisibility({visibilityProperty:true})?el.textContent:'');
  const waitText=(selector,value)=>page.waitForFunction((s,v)=>document.querySelector(s)?.textContent.includes(v),{},selector,value);
  await waitText('.xw-title','<img src=x>');
  assert.equal(await updates(),'');
  assert.equal(await page.$('.xw-status, .xw-note, .xw-links, details, .xw-new'),null);
  await waitText('.xw-kind','实践');
  await waitText('.xw-change','新增测试');
  await waitText('.xw-card','比较成本');
  await waitText('.xw-reason','入选理由 实质更新 · '+card.reason);
  assert.equal(await page.$eval('.xw-rule',el=>el.textContent),'实质更新');
  assert.equal(await page.$eval('.xw-rule',el=>el.title),'更新旧卡 · 须有具体增量');
  assert.ok(await page.evaluate(()=>{
    const rect=selector=>document.querySelector(selector).getClientRects()[0];
    const inline=(a,b)=>rect(a).right<rect(b).left && rect(a).bottom>rect(b).top && rect(a).top<rect(b).bottom;
    return inline('.xw-kind','.xw-title') && inline('.xw-author','.xw-tools time') && inline('.xw-tools time','.xw-tools button') &&
      rect('.xw-reason').top>rect('.xw-card .xw-change').bottom;
  }));
  assert.equal(await page.$('.xw-card img'),null);
  assert.equal(await page.$eval('.xw-title',e=>e.href),card.sources[0].url);
  assert.equal(await page.$eval('.xw-title',e=>e.target),'_blank');
  assert.equal(await page.$('.panel-tabs, .xw-reduced, [data-action=restore]'),null);
  assert.doesNotMatch(await page.$eval('.panel-content',e=>e.textContent),
    /精选|少看|跟踪|旧的隐藏卡片|关注|社区|@resharer|@another|原帖与资料|节选|尚待复现|Luna|候选|采集|回补|尚未补齐/);
  assert.deepEqual(await page.$$eval('.xw-author',els=>els.map(e=>[e.textContent,e.href,e.target,e.rel,e.referrerPolicy])),
    [['@example','https://x.com/example','_blank','noopener noreferrer','no-referrer']]);
  await page.$eval('.xw-author',a=>a.addEventListener('click',e=>e.preventDefault()));
  await page.click('.xw-author');
  assert.deepEqual(writes,[]);
  assert.equal(await page.$eval('article',e=>e.dataset.read),'false');
  assert.deepEqual(await page.$$eval('.xw-card button',els=>els.map(e=>e.textContent)),['标为已读']);
  const count=()=>page.$eval('.panel-count',e=>e.textContent);
  assert.equal(await count(),'1');
  await page.evaluate(()=>{window.first=document.querySelector('.xw-card');});
  pending=0;
  await poll();
  assert.ok(await page.evaluate(()=>window.first===document.querySelector('.xw-card')));
  assert.ok(await page.$eval('.xw-card',e=>e.scrollWidth<=e.clientWidth+1));
  await click('read');
  await page.waitForSelector('article[data-read=true]');
  assert.equal(await count(),'0');
  assert.ok(await page.evaluate(()=>window.first===document.querySelector('.xw-card')));
  await waitText('[data-action=read]','标为未读');
  await click('read');
  await page.waitForSelector('article[data-read=false]');
  assert.equal(await count(),'1');
  // Exercise the real title listener without opening an external page.
  await page.$eval('.xw-title',a=>a.addEventListener('click',e=>e.preventDefault()));
  await page.click('.xw-title');
  await page.waitForSelector('article[data-read=true]');
  assert.deepEqual(writes,[true,false,true]);
  items=[];
  await poll();
  await waitText('.panel-content','暂时没有值得跟进的新内容。');
  assert.equal(await page.$('.xw-card, .panel-tabs, .xw-reduced'),null);
  const older=Array.from({length:12},(_,i)=>sample(String(20000+i),'实践记录 '+(i+1)));
  older[0].sources[0].author='../unexpected';
  for (const old of older) {
    delete old.rule;
    delete old.reviewed;
    old.reason='旧的用途建议';
  }
  older[1].rule='判断依据'; // Transitional rows without a recorded selection or review.
  items=[card,...older];
  await click('refresh');
  await page.waitForSelector('.xw-title');
  assert.equal(await page.$('[data-id="20000"] .xw-author'),null);
  assert.equal(await updates(),'');
  const position=()=>page.evaluate(()=>[document.querySelector('.panel-content').scrollTop,
    window.current.getBoundingClientRect().top,window.current.isConnected,document.activeElement===window.current]);
  await page.evaluate(()=>{
    window.current=document.querySelectorAll('.xw-title')[6];
    window.current.focus({preventScroll:true});
    const content=document.querySelector('.panel-content');
    content.scrollTop=window.current.offsetTop-content.clientHeight/2;
  });
  const beforeReasons=await position();
  assert.equal(await page.$$eval('.xw-reason:not([hidden])',els=>els.length),1);
  assert.doesNotMatch(await page.$eval('.panel-content',el=>el.textContent),/旧的用途建议/);
  for (const old of older) Object.assign(old,{reviewed:true,rule:'判断依据',reason:'附有两次测试的成本明细 <img src=x>'});
  older[0].rule='依据不足';
  older[0].reason='原帖未说明对照条件。';
  await poll();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const reading=await position();
  assert.ok(Math.abs(reading[1]-beforeReasons[1])<1,'Adding reasons should preserve the visible title');
  assert.deepEqual(reading.slice(2),[true,true]);
  assert.equal(await updates(),'');
  assert.equal(await page.$$eval('.xw-reason:not([hidden])',els=>els.length),13);
  await waitText('[data-id="20000"] .xw-reason','入选理由 依据不足 · 原帖未说明对照条件。');
  await waitText('[data-id="20001"] .xw-reason','入选理由 判断依据 · 附有两次测试的成本明细');
  const labels=await page.$$eval('.xw-reason strong',els=>els.map(e=>[e.textContent,e.title]));
  assert.ok(labels.every(([label])=>label==='入选理由'));
  assert.match(labels[0][1],/选中.*时记录/);
  assert.match(labels[1][1],/补写/);
  assert.equal(await page.$('.xw-card img'),null);
  assert.ok(reading[0]>0);
  const first=sample('30001','自托管的网页搜索工具');
  items=[first,...items];
  await poll();
  assert.equal(await updates(),'↑ 1 条更新');
  assert.deepEqual(await position(),reading);
  const newer=sample('30002','代码评审中的常见误区');
  const revision={...card,at:card.at+1000,read:false,title:'实验有了新的结果',change:'增加了基准测试'};
  items=[newer,first,revision,...older];
  await poll();
  await poll();
  assert.equal(await updates(),'↑ 3 条更新');
  assert.deepEqual(await position(),reading);
  assert.equal(await count(),'15');
  assert.equal(await page.$('.xw-new, [data-id="30001"]'),null);
  // Reading the previous version must not mark its pending replacement read.
  await page.$eval('[data-id="12345"]',el=>{
    el.querySelector('button').click();
    const title=el.querySelector('a');
    title.addEventListener('click',e=>e.preventDefault());
    title.click();
  });
  assert.deepEqual(await position(),reading);
  await click('updates');
  assert.equal(await updates(),'');
  assert.equal(await page.$eval('.panel-content',e=>e.scrollTop),0);
  assert.deepEqual(await page.$$eval('.xw-new .xw-title',els=>els.map(e=>e.textContent)),
    [newer.title,first.title,revision.title]);
  assert.equal(await page.$eval('.xw-title',e=>e.href),newer.sources[0].url);
  assert.equal(await page.$eval('[data-id="12345"]',e=>e.dataset.read),'false');
  assert.deepEqual(writes,[true,false,true]);
  // At the top, background arrivals and read feedback also stay independent.
  await page.evaluate(()=>{
    document.querySelector('.panel').style.width='234px';
    document.documentElement.style.setProperty('--wm-font-scale','1.35');
    document.documentElement.dataset.theme='light';
  });
  const headerHeight=()=>page.$eval('.panel-header',el=>el.getBoundingClientRect().height);
  const narrow=await headerHeight();
  items.unshift(sample('30003','新一轮对比测试'));
  await poll();
  assert.equal(await headerHeight(),narrow);
  assert.equal(await page.$eval('.xw-updates',el=>el.getAttribute('aria-label')),'查看 1 条更新');
  await click('read');
  await page.waitForSelector('[data-id="30002"][data-read=true]');
  assert.deepEqual(writes,[true,false,true,true]);
  assert.equal(await updates(),'↑ 1 条更新');
  assert.equal(await page.$eval('.xw-title',e=>e.textContent),newer.title);
  offline=true;
  await poll();
  assert.ok(await page.$('.xw-title'));
  assert.equal(await updates(),'↑ 1 条更新');
  offline=false;locked=true;
  await poll();
  await waitText('.xw-status','账号已更换');
  assert.doesNotMatch(await page.$eval('.xw-status',e=>e.textContent),/回补|118|关注|尚未补齐/);
  assert.equal(await page.$('article'),null);
  assert.equal(await updates(),'');
  assert.equal(await count(),'0');
  assert.deepEqual(errors,[]);
  console.log('X Watch inline categories, selection reasons, source links, read state, stable scroll/focus, batched arrivals and account lock passed.');
} finally {await browser.close();}
