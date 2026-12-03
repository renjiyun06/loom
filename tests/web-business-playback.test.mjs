import assert from 'node:assert/strict';
import test from 'node:test';
import {createBusinessPlayback} from '../src/web/business-playback.js';
import {businessComponents} from '../src/web/business-components.js';
import '../src/web/session-requests-graph.js';

test('only fresh stages animate automatically, and a replay keeps its own mode', async () => {
  const stage = (id, kind) => ({requestId:id, key:id + '/' + kind, kind, from:'main', to:'cedar'});
  const submission = stage('old', 'submitted'), result = stage('old', 'result');
  const recent = [{id:'old', events:[submission, result]}];
  const flights = [];
  const playback = createBusinessPlayback({canvas:{
    clearPlayback() {}, focusHandoff() {}, canPlayHandoff() { return true; },
    playHandoff(event, {mode}) { flights.push([event.key, mode]); return Promise.resolve(); },
  }});
  playback.update({recent, events:[submission, result]});
  playback.update({recent, events:[stage('older', 'submitted')], reconciled:true});
  assert.deepEqual(flights, []);
  const fresh = stage('new', 'submitted');
  playback.update({recent, events:[fresh, fresh]});
  await Promise.resolve();
  playback.update({recent, events:[fresh]});
  assert.deepEqual(flights, [[fresh.key, 'live']]);
  assert.equal(playback.replay('old'), true);
  await Promise.resolve();
  assert.deepEqual(flights.slice(1), [[submission.key, 'replay'], [result.key, 'replay']]);
  playback.reset();
  playback.update({recent, events:[fresh]});
  assert.equal(flights.length, 3);
});

test('only a confirmed working request marks its worker, and registered instances appear in the graph', () => {
  const request = {id:'job', from:'main', to:'worker', state:'running', workCallId:'call', workQueueState:'running'};
  const sources = {inventory:{projects:[{id:'project-a', name:'档案', sessionIds:['worker']}],
    schedules:[{id:'daily', enabled:1, handler:'task'}], programs:[{id:'example', name:'示例', phase:'ready'}]}};
  function graph() {
    return businessComponents({topology:{sessions:['main', 'worker'], active:[request]}, sources, expandPrograms:true});
  }
  const current = graph();
  const worker = current.nodes.find(node => node.id === 'session:worker');
  assert.equal(worker.working, true);
  assert.match(worker.subtitle, /办理中/);
  for (const id of ['project:project-a', 'schedule:daily', 'program:example']) assert.ok(current.nodes.some(n => n.id === id));
  assert.ok(current.edges.some(e => e.source === 'project:project-a' && e.target === worker.id));
  request.workQueueState = 'queued';
  assert.equal(graph().nodes.find(n => n.id === worker.id).working, false);
});
