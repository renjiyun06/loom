import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import {LoginSessions} from '../src/web/login-sessions.mjs';
import {createMermaidRenderer} from '../src/web/mermaid-renderer.mjs';
import {createHandler} from '../src/web/server.mjs';

const lan = 'https://lan.example.test:8443';
const publicOrigin = 'https://public.example.test:10443';
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZ0AAAAASUVORK5CYII=',
  'base64',
);

test('web Mermaid rendering validates requests and preserves LAN and public authentication', async t => {
  const loginSessions = new LoginSessions(':memory:');
  const cookie = {'Cookie': '__Host-loom-web=' + loginSessions.issue(lan)};
  const bearer = {'Authorization': 'Bearer ' + loginSessions.issue(publicOrigin)};
  const renders = [];
  const mermaid = {
    async render(source) {
      renders.push(source);
      if (source === 'invalid diagram') throw new Error('local renderer diagnostic');
      return png;
    },
  };
  const server = http.createServer(createHandler({
    origin: lan, publicOrigin, username: 'loom', passwordSalt: '00'.repeat(16),
    passwordHash: '00'.repeat(32), loginSessions, mermaid,
  }, {}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    loginSessions.close();
  });

  function request(origin, body, headers = {}, pathname = '/api/mermaid') {
    return new Promise((resolve, reject) => {
      const method = body === undefined ? 'GET' : 'POST';
      const req = http.request({
        hostname: '127.0.0.1', port: server.address().port, path: pathname, method,
        headers: {
          Host: new URL(origin).host,
          ...(method === 'POST' && {'Origin': origin, 'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body)}),
          ...headers,
        },
        signal: AbortSignal.timeout(5000),
      }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve({
          status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks),
        }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  const source = 'flowchart TD\n  A["查看快照"] --> B["显示正文"]';
  const body = JSON.stringify({source});
  assert.equal((await request(lan, body)).status, 401);
  assert.equal((await request(publicOrigin, body, cookie)).status, 401);
  assert.equal((await request(lan, body, bearer)).status, 401);
  assert.equal((await request(publicOrigin, body, {...bearer, Origin: lan})).status, 403);
  assert.equal((await request(lan, undefined, {}, '/app.js')).status, 200);

  for (const invalid of ['{', 'null', '{}', '{"source":123}', '{"source":"   "}']) {
    assert.equal((await request(lan, invalid, cookie)).status, 400);
  }
  assert.equal((await request(lan, JSON.stringify({source: '图'.repeat(11_000)}), cookie)).status, 413);
  assert.deepEqual(renders, []);

  const failure = await request(lan, JSON.stringify({source: 'invalid diagram'}), cookie);
  assert.equal(failure.status, 422);
  assert.doesNotMatch(failure.bytes.toString(), /local renderer diagnostic/);
  for (const [origin, headers] of [[lan, cookie], [publicOrigin, bearer]]) {
    const success = await request(origin, body, headers);
    assert.equal(success.status, 200);
    assert.equal(success.headers['content-type'], 'image/png');
    assert.deepEqual(success.bytes, png);
  }
  assert.deepEqual(renders, ['invalid diagram', source, source]);
});

test('web Mermaid renderer coalesces identical work and serializes one browser page', async t => {
  const firstStarted = Promise.withResolvers();
  const allowFirstToFinish = Promise.withResolvers();
  const sources = [];
  let opened = 0;
  let closed = 0;
  const renderer = createMermaidRenderer({
    async open() {
      opened++;
      return {
        async render(source) {
          sources.push(source);
          if (source === 'first') {
            firstStarted.resolve();
            await allowFirstToFinish.promise;
          }
          if (source === 'invalid') throw new Error('cannot parse the diagram');
          return {png: png.toString('base64')};
        },
        async close() { closed++; },
      };
    },
  });
  t.after(() => renderer.close());

  const first = renderer.render('first');
  const duplicate = renderer.render('first');
  const next = renderer.render('next');
  await firstStarted.promise;
  const initialSources = [...sources];
  allowFirstToFinish.resolve();
  assert.deepEqual(await Promise.all([first, duplicate, next]), [png, png, png]);
  assert.deepEqual(initialSources, ['first']);
  assert.deepEqual(sources, ['first', 'next']);
  assert.deepEqual(await renderer.render('first'), png);
  await assert.rejects(renderer.render('invalid'), /cannot parse the diagram/);
  await assert.rejects(renderer.render('invalid'), /cannot parse the diagram/);
  assert.deepEqual(sources, ['first', 'next', 'invalid']);
  assert.equal(opened, 1);
  await renderer.close();
  assert.equal(closed, 1);
});
