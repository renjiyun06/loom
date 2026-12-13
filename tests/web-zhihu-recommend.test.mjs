import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {createHandler} from '../src/web/server.mjs';

const origin = 'https://lan.example';
const publicOrigin = 'https://phone.example';
const snapshot = {rules:[{id:'math', name:'数学'}], rule:'math', items:[]};

async function setup(t, enabled = true) {
  const businessRoot = await fs.mkdtemp(path.join(tmpdir(), 'loom-recommend-'));
  const loginSessions = new LoginSessions(':memory:');
  t.after(async () => {
    loginSessions.close();
    await fs.rm(businessRoot, {recursive:true});
  });
  if (enabled) {
    await fs.mkdir(path.join(businessRoot, 'runtime/worldmonitor'), {recursive:true});
    await fs.writeFile(path.join(businessRoot, 'runtime/worldmonitor/dependencies.ready'), '');
  }
  const server = http.createServer(createHandler({origin, publicOrigin, businessRoot, loginSessions,
    username:'test', passwordSalt:'0'.repeat(32), passwordHash:'0'.repeat(64)}, {}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const cookie = '__Host-loom-web=' + loginSessions.issue(origin);
  const authorization = 'Bearer ' + loginSessions.issue(publicOrigin);
  const upstream = t.mock.method(globalThis, 'fetch', async () => Response.json(snapshot));
  function request(suffix = '', {body, lan = false, headers = {}, method = body === undefined ? 'GET' : 'POST',
    route='/api/zhihu/recommend'} = {}) {
    const site = lan ? origin : publicOrigin;
    return new Promise((resolve, reject) => {
      const req = http.request({hostname:'127.0.0.1', port:server.address().port, method,
        path:route + suffix, headers:{host:new URL(site).host, origin:site,
          ...(lan ? {cookie} : {authorization}), 'content-type':'application/json', ...headers}}, res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({status:res.statusCode, cache:res.headers['cache-control'], data:JSON.parse(Buffer.concat(chunks))}));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  return {request, upstream};
}

test('follow feedback uses the private local route, validates input and preserves account isolation',async t=>{
  const {request,upstream}=await setup(t);
  const route='/api/zhihu/brief/feedback';
  const vote=(data,opts)=>request('',{route,body:JSON.stringify(data),...opts});
  const topic={target:'topic',id:'https://www.zhihu.com/question/10',value:'useful'};
  assert.equal((await vote(topic,{headers:{authorization:''}})).status,401);
  assert.equal((await vote(topic,{headers:{origin:'https://invalid.example'}})).status,403);
  assert.equal((await vote(topic,{headers:{'content-type':'text/plain'}})).status,415);
  for(const data of [null,{}, {...topic,id:'https://example.org/'}, {...topic,target:'account'},
    {...topic,value:'like'}, {...topic,refresh:true}]) assert.equal((await vote(data)).status,400);
  assert.equal(upstream.mock.callCount(),0);
  for(const data of [topic,{target:'post',id:topic.id+'/answer/100',value:'less'},
      {target:'person',id:'curator:/people/user',value:null}]){
    assert.deepEqual((await vote(data,{lan:data!==topic})).data,{ok:true});
    const [to,opts]=upstream.mock.calls.at(-1).arguments;
    assert.equal(to,'http://127.0.0.1:3000/api/loom-zhihu-follow/feedback');
    assert.deepEqual(opts.headers,{'x-loom-follow':'1','content-type':'application/json'});
    assert.equal(opts.method,'POST');
    assert.deepEqual(JSON.parse(opts.body),data);
  }
  upstream.mock.mockImplementationOnce(async()=>new Response('',{status:400}));
  assert.equal((await vote(topic)).status,409);
  upstream.mock.mockImplementationOnce(async()=>{throw Error('offline')});
  assert.equal((await vote(topic)).status,503);
});

test('phone and LAN recommendation requests forward only the supported route, filters and JSON', async t => {
  const {request, upstream} = await setup(t);
  const feed = 'http://127.0.0.1:3000/api/loom-zhihu-recommend';
  const filter = '?rule=math&limit=20&before=42&unread=1';
  assert.deepEqual(await request(filter + '&ignored=1', {lan:true}), {status:200, cache:'no-store', data:snapshot});
  const [target, init] = upstream.mock.calls[0].arguments;
  assert.equal(target.href, feed + filter);
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(init.headers, {'x-loom-follow':'1'});
  const preview = {state:'ready', matched:2, items:[]};
  upstream.mock.mockImplementationOnce(async () => Response.json(preview));
  for (const [action, input] of Object.entries({preview:{criteria:'证明'}, save:{name:'数学',criteria:'证明'},
    read:{id:11,read:true}, delete:{id:'math'}})) {
    const body = JSON.stringify(input);
    assert.deepEqual((await request('/' + action + filter, {body})).data, action === 'preview' ? preview : snapshot);
    const [to, options] = upstream.mock.calls.at(-1).arguments;
    assert.equal(to.href, feed + '/' + action + filter);
    assert.equal(options.method, 'POST');
    assert.equal(options.body, body);
    assert.deepEqual(options.headers, {'x-loom-follow':'1', 'content-type':'application/json'});
  }
});

test('authentication, origin, action and payload checks run before calling World Monitor', async t => {
  const {request, upstream} = await setup(t);
  const post = {body:'{}'};
  assert.equal((await request('', {headers:{authorization:''}})).status, 401);
  assert.equal((await request('/save', {...post, headers:{authorization:''}})).status, 401);
  assert.equal((await request('', {headers:{'sec-fetch-site':'cross-site'}})).status, 403);
  assert.equal((await request('/delete', {...post, headers:{origin:'https://other.example'}})).status, 403);
  for (const route of ['/refresh','/login','/save/extra']) assert.equal((await request(route, post)).status, 404);
  assert.equal((await request('/read')).status, 405);
  assert.equal((await request('', post)).status, 405);
  assert.equal((await request('/save', {...post, headers:{'content-type':'text/plain'}})).status, 415);
  assert.equal((await request('/save', {body:' '.repeat(8193)})).status, 413);
  for (const body of ['[', '[]', 'null']) assert.equal((await request('/save', {body})).status, 400);
  assert.equal(upstream.mock.callCount(), 0);
});

test('return actionable validation errors and a safe offline response', async t => {
  const {request, upstream} = await setup(t);
  const error = {error:'已有同名分类'};
  upstream.mock.mockImplementationOnce(async () => Response.json(error, {status:400}));
  assert.deepEqual(await request('/save', {body:'{}'}), {status:400, cache:'no-store', data:error});
  for (const failure of [async () => { throw Error('private'); }, async () => new Response('private'),
    async () => Response.json({error:'private'}, {status:500})]) {
    upstream.mock.mockImplementationOnce(failure);
    const {status, data} = await request();
    assert.equal(status, 503);
    assert.match(data.error, /知乎推荐/);
    assert.doesNotMatch(data.error, /private/);
  }
});

test('a site without World Monitor does not call the local worker', async t => {
  const {request, upstream} = await setup(t, false);
  assert.equal((await request()).status, 503);
  assert.equal(upstream.mock.callCount(), 0);
});
