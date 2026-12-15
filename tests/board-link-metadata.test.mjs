import assert from 'node:assert/strict';
import {mkdtempDisposableSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createLinkMetadata, previewAddress} from '../src/web/board-link-metadata.mjs';
import {boardWebURL, linkBounds} from '../src/web/board-web.mjs';

test('older browser rectangles become compact links at the same upper left', () => {
  const mark = {x: 12, y: -5, width: 12, height: 8};
  const box = linkBounds(mark, 50);
  assert.equal(box.width, 4.8);
  assert.equal(box.height, 1.2);
  assert.equal(box.x - box.width / 2, 6);
  assert.equal(box.y + box.height / 2, -1);
  assert.equal(linkBounds(box, 50), box);
  assert.equal(mark.height, 8);
});

test('only public hosts on standard web ports are eligible for automatic metadata', async () => {
  const never = () => assert.fail('unexpected DNS query');
  for (const url of ['http://localhost/', 'http://127.0.0.1', 'http://[::1]', 'http://office.local/',
    'https://example.org:8443', 'http://intranet', 'file:///example', 'https://user:pw@example.org'])
    assert.equal(await previewAddress(boardWebURL(url), never), undefined);
  const site = boardWebURL('https://www.example.org/read');
  for (const address of ['0.0.0.0', '127.0.0.2', '10.0.0.1', '100.64.1.1', '169.254.169.254',
    '172.31.6.7', '192.168.1.1', '198.18.0.2', '203.0.113.1', '239.0.0.1', '255.255.255.255'])
    assert.equal(await previewAddress(site, async () => ({address, family: 4})), undefined);
  assert.equal(await previewAddress(site, async host => {
    assert.equal(host, site.hostname);
    return {address: '93.184.216.34', family: 4};
  }), '93.184.216.34');
});

test('restore is offline, paste deduplicates and saves a display-only preview across restarts', async t => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'board-cards-'));
  t.after(() => temp.remove());
  const requests = [], preview = {title: '图书馆 & 花园', image: 'data:image/png;base64,AA=='};
  const get = createLinkMetadata(temp.path, async url => {
    requests.push(url.href);
    if (url.search) throw Error('unavailable');
    return preview;
  });
  const url = 'https://library.example/hours';
  assert.deepEqual(await get(url, false), {});
  assert.deepEqual(requests, []);
  const paste = get(url + '#one', true);
  assert.deepEqual(await get(url + '#two', true), preview);
  assert.deepEqual(await paste, preview);
  assert.deepEqual(await get(url, true), preview);
  assert.deepEqual(requests, [url]);
  assert.deepEqual(await get(url + '?edition=2', true), {});
  assert.deepEqual(requests, [url, url + '?edition=2']);
  const cached = createLinkMetadata(temp.path, () => assert.fail('unexpected lookup'));
  assert.deepEqual(await cached(url, false), preview);
  assert.deepEqual(await cached(url + '?edition=2', false), {});
});
