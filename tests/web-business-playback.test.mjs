import assert from 'node:assert/strict';
import test from 'node:test';
import {createBusinessPlayback} from '../src/web/business-playback.js';
import {businessComponents} from '../src/web/business-components.js';
import '../src/web/session-requests-graph.js';

test('only fresh stages animate in the architecture view, including across visits', async () => {
  const stage = (id, kind) => ({requestId:id, key:id + '/' + kind, kind, from:'main', to:'cedar'});
  const submission = stage('old', 'submitted'), result = stage('old', 'result');
  const recent = [{id:'old', events:[submission, result]}];
  const flights = [];
  const playback = createBusinessPlayback({canvas:{
    clearPlayback() {},
    playHandoff(event) { flights.push(event.key); return Promise.resolve(); },
  }});
  playback.update({recent, events:[submission, result]});
  playback.update({recent, events:[stage('older', 'submitted')], reconciled:true});
  assert.deepEqual(flights, []);
  const fresh = stage('new', 'submitted');
  playback.update({recent, events:[fresh, fresh]});
  await Promise.resolve();
  playback.update({recent, events:[fresh]});
  assert.deepEqual(flights, [fresh.key]);
  playback.reset();
  playback.update({recent, events:[fresh]});
  assert.deepEqual(flights, [fresh.key]);
});

test('only a confirmed working request marks its worker, and registered instances appear in the graph', () => {
  const request = {id:'job', from:'main', to:'worker', state:'running', workCallId:'call', workQueueState:'running'};
  const sources = {inventory:{projects:[{id:'project-a', name:'档案', sessionIds:['worker']}],
    schedules:[{id:'daily', enabled:1, handler:'task'}], programs:[{id:'example', name:'示例', phase:'ready'}]}};
  function graph() {
    return businessComponents({sessions:[{id:'worker', state:'idle'}], topology:{sessions:['main', 'worker'], active:[request]}, sources});
  }
  const current = graph();
  const worker = current.nodes.find(node => node.id === 'session:worker');
  assert.equal(worker.state, 'running');
  assert.equal(worker.subtitle, '办理中');
  for (const id of ['project:project-a', 'schedule:daily', 'program:example']) assert.ok(current.nodes.some(n => n.id === id));
  assert.ok(current.edges.some(e => e.source === 'project:project-a' && e.target === worker.id));
  request.workQueueState = 'queued';
  const idle = graph().nodes.find(n => n.id === worker.id);
  assert.equal(idle.state, 'idle');
  assert.equal(idle.subtitle, '空闲');
});
