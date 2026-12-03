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

test('only registered projects and their own materials and snapshots appear on the canvas', () => {
  const snapshot = {generatedAt: '2026-12-01T10:30:00Z', firstSequence: 1, lastSequence: 2, turnCount: 2};
  const archives = {projects: [{id: 'gone', messageCount: 2, materialCount: 1, materialNames: ['旧资料'], snapshot}]};
  const projectNodes = graph => graph.nodes.filter(node => /^(project|material|snapshot)(:|$)/.test(node.id));
  const graphFor = inventory => businessComponents({sessions: [], sources: {inventory, archives}});
  for (const inventory of [{projects: []}, null]) {
    const graph = graphFor(inventory);
    const nodes = projectNodes(graph);
    assert.deepEqual(nodes.map(node => node.id), ['project']);
    assert.equal(nodes[0].sideMetric, undefined);
    assert.equal(nodes[0].statusTag, undefined);
    assert.doesNotMatch(nodes[0].subtitle, /存档/);
  }

  const graph = graphFor({projects: [
    {id: 'a', name: '课程', sessionIds: [], messageCount: 2, materialCount: 2, materialNames: ['A.pdf', 'B.pdf'], snapshot},
    {id: 'b', name: '研讨', sessionIds: [], messageCount: 0, materialCount: 1, materialNames: ['C.pdf'], snapshot: null},
    {id: 'c', name: '计划', sessionIds: [], messageCount: 0, materialCount: 0, materialNames: [], snapshot: null},
  ]});
  const nodes = new Map(projectNodes(graph).map(node => [node.id, node]));
  assert.deepEqual([...nodes.keys()].sort(), ['material:a', 'material:b', 'project', 'project:a',
    'project:b', 'project:c', 'snapshot:a']);
  assert.equal(nodes.get('project:a').subtitle, '2 份资料');
  assert.equal(nodes.get('project:b').subtitle, '1 份资料');
  assert.equal(nodes.get('project:c').subtitle, '0 份资料');
  for (const [id, name] of [['a', '课程'], ['b', '研讨']]) {
    const material = nodes.get('material:' + id);
    assert.ok([material.title, material.subtitle].some(label => label?.includes(name)));
  }
  for (const [target, owner] of [['material:a', 'project:a'], ['material:b', 'project:b'], ['snapshot:a', 'project:a']]) {
    const parents = graph.edges.filter(edge => edge.target === target).map(edge => edge.source);
    assert.deepEqual(parents, [owner], target + ' must belong to its registered project');
  }
});

test('each registered session owns one queue with a separate node and dispatch connection', () => {
  const ids = ['main', 'cedar', 'team:voice'];
  const {nodes, edges} = businessComponents({
    sessions: ['team:voice', {id: 'cedar', state: 'idle'}],
    topology: {sessions: ['main', 'cedar']},
    sources: {inventory: {programs: [], schedules: [], projects: []}},
  });
  const queues = nodes.filter(n => n.id.startsWith('queue:'));
  assert.deepEqual(queues.map(n => n.sessionId), ids);
  for (const queue of queues) {
    const id = queue.sessionId;
    const session = nodes.find(n => n.id === 'session:' + id);
    assert.equal(session.sessionId, id);
    assert.equal(queue.id, 'queue:' + id);
    assert.equal(queue.kind, 'component');
    assert.ok(queue.title.includes(id) && queue.title.includes('调用队列'));
    assert.deepEqual(edges.filter(e => e.source === queue.id).map(e => e.target), [session.id]);
    assert.ok(nodes.every(other => other === queue || queue.x + queue.width <= other.x ||
      other.x + other.width <= queue.x || queue.y + queue.height <= other.y ||
      other.y + other.height <= queue.y), 'Queue overlaps another component: ' + id);
  }
  assert.equal(businessComponents().nodes.some(n => n.id.startsWith('queue:')), false);
});
