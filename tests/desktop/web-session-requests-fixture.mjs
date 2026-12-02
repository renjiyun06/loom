import assert from 'node:assert/strict';

export function createSessionRequestsFixture() {
  function row(id, from, to, state, index, fields = {}) {
    const createdAt = new Date(Date.UTC(2026, 11, 2, 14, index)).toISOString();
    return {id, from, to, state, outcome: null, hasResult: false, acknowledged: false,
      originCallId: id + '-origin', workCallId: id + '-work', notificationCallId: null,
      createdAt, updatedAt: createdAt, requestPreview: id + ' summary', ...fields};
  }
  const working = row('work', 'main', 'cedar', 'running', 0);
  const uncertain = row('uncertain', 'cedar', 'main', 'notification_unknown', 3,
    {outcome: 'succeeded', hasResult: true, notificationCallId: 'uncertain-notify'});
  const done = row('done', 'main', 'cedar', 'delivered', 2,
    {outcome: 'succeeded', hasResult: true, acknowledged: true, notificationCallId: 'done-notify'});
  const old = row('old', 'birch', 'cedar', 'notification_unknown', 1,
    {outcome: 'failed', notificationCallId: 'old-notify'});
  const records = [working, uncertain, done, old];
  const details = new Map([
    [working.id, {request: {task: '<img data-fixture-probe>working input'}, result: null}],
    [uncertain.id, {request: 'Reverse task', result: {found: 7}, notificationError: 'Acknowledgment missing'}],
    [done.id, {request: 'Finished task', result: 'Published output'}],
    [old.id, {request: 'Older task', result: null, error: 'Source unavailable'}],
  ]);
  const cursor = 2;
  const reads = [];
  function response(path, params) {
    reads.push([path, params.toString()]);
    const active = working.acknowledged ? [] : [working];
    let payload;
    if (path.endsWith('/detail')) {
      const record = records.find(item => item.id === params.get('id'));
      if (!record) return {status: 404};
      payload = {...record, error: null, notificationError: null, ...details.get(record.id)};
    } else {
      const before = params.get('before');
      if (before !== null && before !== String(cursor)) return {status: 400};
      const history = before === null ? [uncertain, done] : [old, ...(working.acknowledged ? [working] : [])];
      payload = {active, history, nextBefore: before === null ? cursor : null};
      const watch = params.get('watch');
      if (watch && ![...active, ...history].some(item => item.id === watch)) {
        payload.watched = records.find(item => item.id === watch) ?? null;
      }
    }
    return {contentType: 'application/json', body: JSON.stringify(payload)};
  }
  function finishWork() {
    Object.assign(working, {state: 'ready', outcome: 'succeeded', hasResult: true,
      updatedAt: '2026-12-02T14:30:00.000Z'});
  }
  function notify() {
    Object.assign(working, {state: 'notifying', notificationCallId: 'work-notify', updatedAt: '2026-12-02T14:31:00.000Z'});
  }
  function acknowledge() {
    Object.assign(working, {state: 'delivered', acknowledged: true, updatedAt: '2026-12-02T14:32:00.000Z'});
  }
  function acknowledgeOld() {
    Object.assign(old, {state: 'delivered', acknowledged: true, updatedAt: '2026-12-02T14:33:00.000Z'});
  }
  return {reads, response, finishWork, notify, acknowledge, acknowledgeOld};
}

export async function verifySessionRequestsPage(page, fixture) {
  const list = '#requestList button[data-request-id]';
  const row = id => list + '[data-request-id="' + id + '"]';
  const visibleIds = ids => page.waitForFunction((selector, expected) => {
    const actual = [...document.querySelectorAll(selector)].filter(node => node.checkVisibility())
      .map(node => node.dataset.requestId);
    return JSON.stringify(actual.sort()) === JSON.stringify(expected.sort());
  }, {}, list, ids);
  const detailContains = text => page.waitForFunction(expected =>
    document.querySelector('#requestDetail').innerText.includes(expected), {}, text);
  const reached = () => page.$$eval('#requestDetail .requests-stages li', stages =>
    stages.filter(stage => stage.dataset.reached === 'true').map(stage => stage.textContent));
  await page.waitForSelector('#navSessionRequests', {visible: true});
  assert.deepEqual(fixture.reads, [], 'Chat should not poll the delegation page');
  await page.click('#navSessionRequests');
  await page.waitForSelector('#sessionRequestsPage', {visible: true});
  assert.equal(new URL(page.url()).hash, '#session-requests');
  assert.equal(await page.$eval('#navSessionRequests', link => link.getAttribute('aria-current')), 'page');
  await visibleIds(['work', 'uncertain', 'done']);
  const desktop = page.viewport();
  for (const width of [960, desktop.width]) {
    await page.setViewport({...desktop, width});
    const layout = await page.evaluate(() => {
      const main = document.getElementById('sessionRequestsPage');
      const graph = document.getElementById('requestGraph').getBoundingClientRect();
      const detail = document.getElementById('requestDetail').getBoundingClientRect();
      return [main.scrollWidth <= main.clientWidth + 1, graph.width > 0, detail.left >= graph.right, detail.right <= innerWidth];
    });
    assert.ok(layout.every(Boolean), 'Graph and detail should fit side by side at ' + width + 'px');
  }

  await page.click(row('work'));
  await detailContains('<img data-fixture-probe>working input');
  assert.equal(await page.$('#requestDetail [data-fixture-probe]'), null);
  assert.deepEqual(await reached(), ['登记']);
  await page.click(row('uncertain'));
  await detailContains('Acknowledgment missing');
  await detailContains('found');
  assert.deepEqual(await reached(), ['登记', '应答']);

  const edge = await page.waitForSelector('#requestGraph button[aria-label^="main 向 cedar 交办 2 笔"]', {visible: true});
  assert.equal(await page.$$eval('#requestGraph .sr-graph-pulse', nodes => nodes.length), 1);
  assert.equal(await page.$('#requestGraph .sr-graph-wire.is-reply.is-live'), null);
  await edge.focus();
  await page.keyboard.press('Enter');
  await visibleIds(['work', 'done']);
  await page.click('#requestPairFilter');
  await visibleIds(['work', 'uncertain', 'done']);

  await page.select('#requestStateFilter', 'issue');
  await visibleIds(['uncertain']);
  await page.select('#requestStateFilter', '');
  await page.click('#requestOlder');
  await visibleIds(['work', 'uncertain', 'done', 'old']);
  await page.select('#requestSessionFilter', 'birch');
  await visibleIds(['old']);
  await page.click(row('old'));
  await detailContains('Source unavailable');
  assert.deepEqual(await reached(), ['登记', '应答']);
  await page.select('#requestSessionFilter', 'main');
  await visibleIds(['work', 'uncertain', 'done']);

  await page.click(row('work'));
  await detailContains('working input');
  fixture.finishWork();
  await detailContains('null');
  assert.deepEqual(await reached(), ['登记', '应答']);
  assert.equal(await page.$eval('#requestSessionFilter', select => select.value), 'main');
  await page.select('#requestStateFilter', 'reply');
  await visibleIds(['work']);
  assert.equal(await page.$('#requestGraph .sr-graph-pulse'), null);
  await detailContains('working input');
  fixture.notify();
  await detailContains('应答回送中');
  await page.waitForSelector('#requestGraph .sr-graph-wire.is-reply.is-live');
  assert.deepEqual(await reached(), ['登记', '应答']);
  fixture.acknowledge();
  await page.waitForSelector('#requestDetail li[aria-label="签收已确认"]');
  await detailContains('working input');
  await visibleIds([]);
  assert.equal(await page.$eval('#requestStateFilter', select => select.value), 'reply');
  assert.match(await page.$eval('#requestScope', node => node.innerText), /移出当前筛选/);
  await page.select('#requestStateFilter', '');
  await visibleIds(['work', 'uncertain', 'done']);
  assert.equal(await page.$eval(row('work'), node => node.getAttribute('aria-pressed')), 'true');
  assert.equal(await page.$('#requestGraph .sr-graph-pulse'), null);
  await page.select('#requestSessionFilter', 'birch');
  await visibleIds(['old']);
  await detailContains('签收待确认');
  fixture.acknowledgeOld();
  await page.waitForSelector('#requestDetail li[aria-label="签收已确认"]');
  await detailContains('Source unavailable');
  await visibleIds(['old']);
  assert.equal(await page.$eval(row('old'), node => node.getAttribute('aria-pressed')), 'true');
  for (const id of ['work', 'old']) {
    assert.ok(fixture.reads.some(([path, query]) => path === '/api/session-requests' &&
      !new URLSearchParams(query).has('before') && new URLSearchParams(query).get('watch') === id));
  }
  assert.ok(fixture.reads.some(([path, query]) => path === '/api/session-requests' &&
    new URLSearchParams(query).get('before') === '2'));
}
