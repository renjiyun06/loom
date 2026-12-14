import assert from 'node:assert/strict';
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
const card={id:'12345',title:'一项实验 <img src=x>',summary:'作者自述',why:'比较成本',caveat:'尚待复现',change:'新增测试',
  kind:'实践',at:Date.now(),read:false,less:false,github:['example/demo'],
  sources:[{author:'example',url:'https://x.com/example/status/12345',published:Date.now(),sources:['following','community'],partial:true}]};
let locked=false, offline=false, gap=false;
const browser=await puppeteer.launch({executablePath:chromiumPath(),headless:true,pipe:true});
try {
  const page=await browser.newPage();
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
      assert.equal(id,card.id);
      card[field]=value;
    }
    return req.respond({contentType:'application/json',body:JSON.stringify({
      state:locked?'accountChanged':'ready',busy:false,pending:0,scanned:126,lastSuccess:card.at,sources:['following'],
      coverage:{first:true,at:card.at,inserted:118,gap,oldest:card.at-3600000},
      items:card.less?[]:[card],reduced:card.less?[card]:[],
    })});
  });
  await page.goto('https://dashboard.invalid/');
  await page.addStyleTag({content:outputFiles.find(f=>f.path.endsWith('.css')).text});
  await page.addScriptTag({content:outputFiles.find(f=>f.path.endsWith('.js')).text});
  await page.evaluate(()=>{
    const p=window.testPanel=new watch.XWatchPanel();
    const el=p.getElement();
    el.style.cssText='width:310px;height:600px';
    document.body.append(el);
    p.notifyConnected();
  });
  const click=action=>page.click('[data-action="'+action+'"]');
  const tab=async i=>page.click('.xw-tabs button:nth-child('+i+')');
  const waitText=(selector,value)=>page.waitForFunction((s,v)=>document.querySelector(s)?.textContent.includes(v),{},selector,value);
  await waitText('.xw-title','<img src=x>');
  await waitText('.xw-status','回补 · 新增 118 条动态');
  gap=true;
  await page.evaluate(()=>window.testPanel.fetchData());
  await waitText('.xw-status','尚未补齐');
  assert.equal(await page.$('.xw-card img'),null);
  assert.equal(await page.$eval('.xw-title',e=>e.href),card.sources[0].url);
  await page.click('.xw-links summary');
  await waitText('.xw-links','节选');
  assert.deepEqual(await page.$$eval('.xw-tabs button',els=>els.map(e=>e.textContent)),['精选','少看']);
  assert.equal(await page.$('[data-action=track]'),null);
  assert.doesNotMatch(await page.$eval('.xw-card',e=>e.textContent),/跟踪/);
  assert.ok(await page.$('.xw-card details[open]'));
  assert.ok(await page.$eval('.xw-card',e=>e.scrollWidth<=e.clientWidth+1));
  await click('read');
  await page.waitForSelector('article[data-read=true]');
  await click('less');
  await page.waitForSelector('article',{hidden:true});
  await tab(2);
  await click('restore');
  await page.waitForSelector('.xw-reduced',{hidden:true});
  await tab(1);
  await page.waitForSelector('.xw-title');
  offline=true;
  await page.evaluate(()=>window.testPanel.fetchData());
  assert.ok(await page.$('.xw-title'));
  offline=false;locked=true;
  await page.evaluate(()=>window.testPanel.fetchData());
  await waitText('.xw-status','账号已更换');
  assert.doesNotMatch(await page.$eval('.xw-status',e=>e.textContent),/回补|118|关注|尚未补齐/);
  assert.equal(await page.$('article'),null);
  assert.deepEqual(errors,[]);
  console.log('X Watch panel labels, safe rendering, sources, absence of tracking, hiding, restoring, read and account lock passed.');
} finally {await browser.close();}
