import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import {root} from '../src/tools/paths.mjs';
import {createHandler} from '../src/web/server.mjs';
import {TrustedDevices} from '../src/web/trusted-devices.mjs';

const lan = 'https://192.168.1.3:8443';
const publicOrigin = 'https://8.134.166.10:10443';
const otherPort = 'https://8.134.166.10:10088';
const password = 'web-public-test-password';
const passwordHash = createHash('sha256').update(password).digest('hex');

test('public and LAN sessions remain isolated and signed media is scoped and revocable', async t => {
  const audioDir = path.join(root, 'state', 'audio');
  await fs.mkdir(audioDir, {recursive: true});
  const fixture = await fs.mkdtemp(path.join(audioDir, 'web-origin-test-'));
  const file = path.join(fixture, 'recording.wav');
  const deviceFile = path.join(fixture, 'trusted-devices.sqlite');
  let trustedDevices = new TrustedDevices(deviceFile);
  t.after(async () => {
    trustedDevices.close();
    for (const entry of [file, deviceFile]) await fs.unlink(entry).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await fs.rmdir(fixture);
  });
  await fs.writeFile(file, '0123456789');

  const state = {messages: [{id: 'msg', audio: {id: 'recording'}, attachments: [{id: 'contract'}]}], activities: []};
  const bridge = {
    state: () => state,
    audio: () => ({name: 'recording.wav', path: file}),
    attachment: () => null,
  };
  const freshHandler = () => createHandler({origin: lan, publicOrigin, passwordHash, trustedDevices}, bridge);
  let handler = freshHandler();
  const server = http.createServer((request, response) => handler(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  function request(origin, pathname, {method = 'GET', headers = {}, body} = {}) {
    return new Promise((resolve, reject) => {
      const req = http.request({hostname: '127.0.0.1', port: server.address().port, path: pathname, method,
        headers: {Host: new URL(origin).host, ...headers}}, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({status: response.statusCode, headers: response.headers,
          body: Buffer.concat(chunks).toString()}));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  function login(origin, headerOrigin = origin) {
    return request(origin, '/api/login', {method: 'POST', headers: {Origin: headerOrigin}, body: JSON.stringify({password})});
  }

  assert.match((await request(publicOrigin, '/')).body, /data-public-session="true"/);
  assert.doesNotMatch((await request(lan, '/')).body, /data-public-session/);
  assert.equal((await request(otherPort, '/')).status, 421);
  assert.equal((await login(publicOrigin, otherPort)).status, 403);
  assert.equal((await login(publicOrigin, '')).status, 403);

  const lanLogin = await login(lan);
  assert.equal(lanLogin.status, 200);
  assert.equal(JSON.parse(lanLogin.body).token, undefined);
  const Cookie = lanLogin.headers['set-cookie'][0].split(';')[0];
  const publicLogin = await login(publicOrigin);
  assert.equal(publicLogin.status, 200);
  assert.equal(publicLogin.headers['set-cookie'], undefined);
  const {token} = JSON.parse(publicLogin.body);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const Authorization = `Bearer ${token}`;
  assert.equal((await request(publicOrigin, '/api/state', {headers: {Cookie}})).status, 401);
  assert.equal((await request(lan, '/api/state', {headers: {Authorization}})).status, 401);

  const publicState = await request(publicOrigin, '/api/state', {headers: {Authorization}});
  assert.equal(publicState.status, 200);
  const [message] = JSON.parse(publicState.body).messages;
  assert.match(message.attachments[0].url, /^\/api\/attachment\/contract\?media=/);
  assert.match(message.audio.url, /^\/api\/audio\/recording\?media=/);
  assert.ok(!message.audio.url.includes(token));
  const lanState = await request(lan, '/api/state', {headers: {Cookie}});
  assert.deepEqual(JSON.parse(lanState.body), state);

  const range = await request(publicOrigin, message.audio.url, {headers: {Range: 'bytes=2-4'}});
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], 'bytes 2-4/10');
  assert.equal(range.body, '234');
  assert.equal((await request(publicOrigin, message.audio.url.replace('/recording?', '/another?'))).status, 401);
  assert.equal((await request(publicOrigin, message.audio.url, {headers: {'Sec-Fetch-Site': 'same-site'}})).status, 401);
  assert.equal((await request(publicOrigin, message.audio.url, {headers: {Origin: otherPort}})).status, 401);
  assert.equal((await request(lan, message.audio.url)).status, 401);
  assert.equal((await request(publicOrigin, '/api/logout', {method: 'POST', headers: {Authorization, Origin: publicOrigin}})).status, 200);
  assert.equal((await request(publicOrigin, message.audio.url)).status, 401);
  assert.equal((await request(publicOrigin, '/api/state', {headers: {Authorization}})).status, 401);

  const invite = trustedDevices.issue(publicOrigin);
  const enroll = (origin, token) => request(origin, '/api/login', {
    method: 'POST', headers: {Origin: origin}, body: JSON.stringify({invite: token}),
  });
  assert.equal((await enroll(lan, invite)).status, 401);
  assert.equal((await enroll(publicOrigin, trustedDevices.issue(otherPort))).status, 401);
  const attempts = await Promise.all([enroll(publicOrigin, invite), enroll(publicOrigin, invite)]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [200, 401]);
  const enrollment = JSON.parse(attempts.find(response => response.status === 200).body);
  assert.equal(enrollment.remember, true);
  assert.notEqual(enrollment.token, invite);
  const remembered = {Authorization: `Bearer ${enrollment.token}`};
  trustedDevices.close();
  trustedDevices = new TrustedDevices(deviceFile);
  handler = freshHandler();
  assert.equal((await request(publicOrigin, '/api/state', {headers: remembered})).status, 200);
  assert.equal((await request(lan, '/api/state', {headers: remembered})).status, 401);
  assert.equal((await request(publicOrigin, '/api/logout', {
    method: 'POST', headers: {...remembered, Origin: publicOrigin},
  })).status, 200);
  handler = freshHandler();
  assert.equal((await request(publicOrigin, '/api/state', {headers: remembered})).status, 401);

  const rememberInInstalledApp = value => request(publicOrigin, '/api/login', {
    method: 'POST', headers: {Origin: publicOrigin},
    body: JSON.stringify({password: value, remember: true}),
  });
  assert.equal((await rememberInInstalledApp('incorrect')).status, 401);
  const installedLogin = await rememberInInstalledApp(password);
  assert.equal(installedLogin.status, 200);
  const installedSession = JSON.parse(installedLogin.body);
  assert.equal(installedSession.remember, true);
  handler = freshHandler();
  const installedHeaders = {Authorization: `Bearer ${installedSession.token}`};
  assert.equal((await request(publicOrigin, '/api/state', {headers: installedHeaders})).status, 200);
  assert.equal((await request(lan, '/api/state', {headers: installedHeaders})).status, 401);
});
