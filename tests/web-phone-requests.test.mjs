import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {setImmediate as settle} from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

test('phone topology polling preserves its last count on failure and discards hidden or expired reads', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const window = vm.createContext({AbortController, clearTimeout, setTimeout});
  window.window = window;
  for (const filename of ['session-requests-graph.js', 'session-requests.js']) {
    vm.runInContext(await fs.readFile(new URL('../src/web/' + filename, import.meta.url), 'utf8'), window);
  }
  const reads = [], views = [];
  let unauthorized = 0;
  const count = {dataset: {}, getAttribute() {return this.label;}, setAttribute(key, value) {this.label = value;}};
  window.LoomSessionRequestsGraph.createPhoneView = () => {
    const view = {update(value) {this.latest = value;}, destroy() {this.closed = true;}};
    views.push(view);
    return view;
  };
  const controller = window.LoomSessionRequests.createPhoneRequests({
    api(path, {signal}) {
      assert.equal(path, 'session-requests/topology');
      const read = Promise.withResolvers();
      reads.push({...read, signal});
      return read.promise;
    },
    onUnauthorized() { unauthorized++; }, count, container: {},
  });
  const row = {id: 'old', from: 'main', to: 'cedar', state: 'running', workQueueState: 'running'};
  const active = {active: [row], sessions: ['main', 'cedar']};
  assert(count.hidden);
  t.mock.timers.tick(25000);
  assert.equal(reads.length, 0);
  controller.setVisible(true);
  controller.setVisible(true);
  assert.equal(reads.length, 1);
  reads[0].resolve(active);
  await settle();
  assert.equal(count.textContent, '1');
  assert.equal(count.label, '1 笔未签收');
  assert.equal(views.length, 0);
  controller.setExpanded(true);
  assert.equal(views.length, 1);
  assert.equal(views[0].latest.active[0], row);
  assert.equal(reads.length, 1);
  t.mock.timers.tick(2500);
  reads[1].reject(new Error('offline'));
  await settle();
  assert.equal(count.textContent, '1');
  assert.equal(count.dataset.state, 'stale');
  assert.equal(count.label, '上次同步有 1 笔未签收');
  assert.match(views[0].latest.error, /offline/);
  controller.setExpanded(false);
  assert(views[0].closed);
  t.mock.timers.tick(5000);
  controller.setVisible(false);
  assert(reads[2].signal.aborted);
  t.mock.timers.tick(30000);
  assert.equal(reads.length, 3);
  assert.equal(count.textContent, '1');
  controller.setVisible(true);
  reads[2].resolve({active: [], sessions: []});
  await settle();
  assert.equal(count.textContent, '1');
  reads[3].resolve({active: [], sessions: []});
  await settle();
  assert(count.hidden);
  assert.equal(count.textContent, '0');
  assert.equal(count.dataset.state, 'ready');
  t.mock.timers.tick(2500);
  reads[4].reject(Object.assign(new Error('expired'), {status: 401}));
  await settle();
  assert.equal(unauthorized, 1);
  t.mock.timers.tick(30000);
  assert.equal(reads.length, 5);
  controller.reset();
  assert(count.hidden);
  assert.equal(count.textContent, '—');
});
