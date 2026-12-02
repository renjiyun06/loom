import assert from 'node:assert/strict';

const topologyPath = '/api/session-requests/topology';
const historyPath = '/api/session-requests';
const detailPath = '/api/session-requests/detail';

export function createSessionRequestsFixture({secondRequest = false} = {}) {
  function row(id, from, to, state, minute, fields = {}) {
    const createdAt = new Date(Date.UTC(2026, 11, 2, 14, minute)).toISOString();
    return {id, from, to, state, outcome: null, hasResult: false, acknowledged: false,
      originCallId: id + '-origin', workCallId: id + '-work', notificationCallId: null,
      createdAt, updatedAt: createdAt, requestPreview: id + ' summary', ...fields};
  }
  const working = row('work', 'main', 'cedar', 'running', 0, {workQueueState: 'queued'});
  const followup = row('followup', 'main', 'cedar', 'running', 4, {workQueueState: 'running'});
  const uncertain = row('uncertain', 'cedar', 'main', 'notification_unknown', 3,
    {outcome: 'succeeded', hasResult: true, notificationCallId: 'uncertain-notify'});
  const done = row('done', 'main', 'cedar', 'delivered', 2,
    {outcome: 'succeeded', hasResult: true, acknowledged: true, notificationCallId: 'done-notify'});
  const old = row('old', 'birch', 'cedar', 'notification_unknown', 1,
    {outcome: 'failed', notificationCallId: 'old-notify'});
  const live = secondRequest ? [followup, working] : [working];
  const records = [...live, uncertain, done, old];
  const details = new Map([
    [working.id, {request: {task: '<img data-fixture-probe>working input'}, result: null}],
    [followup.id, {request: 'Follow-up task', result: null}],
    [uncertain.id, {request: 'Reverse task', result: {found: 7}, notificationError: 'Acknowledgment missing'}],
    [done.id, {request: 'Finished task', result: 'Published output'}],
    [old.id, {request: 'Older task', result: null, error: 'Source unavailable'}],
  ]);
  const reads = [];
  function response(path, params) {
    reads.push([path, params.toString()]);
    const active = live.filter(item => !item.acknowledged);
    let payload;
    if (path === topologyPath) {
      payload = {active, sessions: ['main', 'cedar', 'birch']};
    } else if (path === detailPath) {
      const record = records.find(item => item.id === params.get('id'));
      if (!record) return {status: 404};
      payload = {...record, error: null, notificationError: null, ...details.get(record.id)};
    } else if (path === historyPath) {
      const before = params.get('before');
      if (before !== null && before !== '2') return {status: 400};
      const history = before === null ? [uncertain, done] : [old, ...(working.acknowledged ? [working] : [])];
      payload = {active, history, nextBefore: before === null ? 2 : null};
      const watch = params.get('watch');
      if (watch && ![...active, ...history].some(item => item.id === watch)) {
        payload.watched = records.find(item => item.id === watch) ?? null;
      }
    } else return {status: 404};
    return {contentType: 'application/json', body: JSON.stringify(payload)};
  }
  function startWork() {
    // The dispatcher recorded the work call before it left the session's queue.
    working.workQueueState = 'running';
  }
  function finishWork() {
    Object.assign(working, {state: 'ready', workQueueState: null, outcome: 'succeeded', hasResult: true,
      updatedAt: '2026-12-02T14:30:00.000Z'});
  }
  function notify() {
    Object.assign(working, {state: 'notifying', notificationQueueState: 'running',
      notificationCallId: 'work-notify', updatedAt: '2026-12-02T14:31:00.000Z'});
  }
  function acknowledge(id = working.id) {
    Object.assign(records.find(item => item.id === id), {state: 'delivered', acknowledged: true, updatedAt: '2026-12-02T14:32:00.000Z'});
  }
  function acknowledgeOld() {
    Object.assign(old, {state: 'delivered', acknowledged: true, updatedAt: '2026-12-02T14:33:00.000Z'});
  }
  return {reads, response, startWork, finishWork, notify, acknowledge, acknowledgeOld};
}

export async function verifySessionRequestsPage(page, fixture, assertNeutralChrome) {
  const node = '#requestGraph .sr-graph-node[data-session]';
  const pair = '#requestGraph .sr-graph-pair[data-from="main"][data-to="cedar"]';
  const historyRow = '#requestList button[data-request-id]';
  const liveRow = '#requestInspectorList button[data-request-id]';
  const row = (selector, id) => selector + '[data-request-id="' + id + '"]';
  const visibleIds = (selector, ids) => page.waitForFunction((selector, expected) => {
    const ids = [...document.querySelectorAll(selector)].filter(el => el.checkVisibility()).map(el => el.dataset.requestId);
    return JSON.stringify(ids.sort()) === JSON.stringify(expected.sort());
  }, {}, selector, ids);
  const edgeAt = text => page.waitForFunction((selector, text) => {
    const edge = document.querySelector(selector);
    return edge?.checkVisibility() && edge.textContent.includes(text);
  }, {}, pair, text);
  const detailContains = text => page.waitForFunction(text => {
    const body = document.getElementById('requestDetailBody');
    return body?.checkVisibility() && body.innerText.includes(text);
  }, {}, text);
  await page.waitForSelector('#navSessionRequests', {visible: true});
  assert.deepEqual(fixture.reads, [], 'Chat should not poll the delegation page');
  await page.click('#navSessionRequests');
  await page.waitForSelector('#sessionRequestsPage', {visible: true});
  assert.equal(new URL(page.url()).hash, '#session-requests');
  assert.equal(await page.$eval('#navSessionRequests', link => link.getAttribute('aria-current')), 'page');
  await edgeAt('等待办理');
  assert.deepEqual(await page.$$eval(node, nodes => nodes.map(el => el.dataset.session).sort()), ['birch', 'cedar', 'main']);
  assert.equal(await page.$eval('#requestHistoryPanel', el => el.checkVisibility()), false);
  assert.equal(await page.$eval('#requestInspector', el => el.checkVisibility()), false);
  assert.ok(fixture.reads.length > 0 && fixture.reads.every(([path]) => path === topologyPath),
    'Opening the canvas should only fetch the topology');
  await assertNeutralChrome(page, '#sessionRequestsPage, #requestHistoryToggle, #requestGraph .sr-graph-node, #requestGraph .sr-graph-pair');
  const desktop = page.viewport();
  for (const width of [960, desktop.width]) {
    await page.setViewport({...desktop, width});
    const layout = await page.evaluate(() => {
      const main = document.getElementById('sessionRequestsPage');
      const graph = document.getElementById('requestGraph').getBoundingClientRect();
      return {fit: main.scrollWidth <= main.clientWidth + 1 && graph.right <= innerWidth + 1,
        width: graph.width, height: graph.height, viewport: innerHeight};
    });
    assert.ok(layout.fit && layout.width > width * 0.7 && layout.height > layout.viewport * 0.5,
      'The default view should dedicate the desktop surface to the graph at ' + width + 'px: ' + JSON.stringify(layout));
  }

  await page.focus(pair);
  await page.keyboard.press('Enter');
  await visibleIds(liveRow, ['work']);
  await page.click(row(liveRow, 'work'));
  await detailContains('<img data-fixture-probe>working input');
  assert.equal(await page.$('#requestDetailBody [data-fixture-probe]'), null);
  fixture.startWork();
  await edgeAt('办理中');
  await detailContains('办理中');
  fixture.finishWork();
  await edgeAt('待回送');
  await detailContains('null');
  fixture.notify();
  await edgeAt('回送中');
  fixture.acknowledge();
  await page.waitForSelector(pair, {hidden: true});
  await detailContains('已签收');
  assert.equal(await page.$('#requestGraph .sr-graph-wire[data-from="main"][data-to="cedar"]'), null);
  assert.deepEqual(await page.$$eval(node, nodes => nodes.map(el => el.dataset.session).sort()), ['birch', 'cedar', 'main']);
  assert.ok(fixture.reads.every(([path]) => path !== historyPath), 'Finishing a live request should not load the history');
  if (await page.$eval('#requestInspectorClose', el => el.checkVisibility())) await page.click('#requestInspectorClose');

  await page.click(node + '[data-session="birch"]');
  await page.waitForSelector('#requestInspector', {visible: true});
  await visibleIds(liveRow, []);
  await page.click('#requestInspectorClose');
  await page.waitForSelector('#requestInspector', {hidden: true});
  await page.click('#requestHistoryToggle');
  await page.waitForSelector('#requestHistoryPanel', {visible: true});
  await visibleIds(historyRow, ['uncertain', 'done']);
  await page.click(row(historyRow, 'uncertain'));
  await detailContains('Acknowledgment missing');
  await detailContains('found');
  await page.click('#requestHistoryBack');
  await page.click('#requestOlder');
  await visibleIds(historyRow, ['uncertain', 'done', 'old', 'work']);
  await page.click(row(historyRow, 'old'));
  await detailContains('Source unavailable');
  await detailContains('签收待确认');
  fixture.acknowledgeOld();
  await detailContains('已签收');
  assert.ok(fixture.reads.some(([path, query]) => path === historyPath && new URLSearchParams(query).get('watch') === 'old'));
  await page.click('#requestHistoryBack');
  await page.click(row(historyRow, 'work'));
  await detailContains('签收');
  await detailContains('working input');
  assert.equal(await page.$(pair), null, 'Opening an old request should not put it back on the live graph');
  assert.ok(fixture.reads.some(([path, query]) => path === historyPath && new URLSearchParams(query).get('before') === '2'));
  await page.click('#requestInspectorClose');
  await page.waitForSelector('#requestInspector', {hidden: true});
  assert.equal(await page.$eval('#requestHistoryPanel', el => el.checkVisibility()), false);
}
