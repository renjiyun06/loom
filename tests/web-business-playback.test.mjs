import assert from 'node:assert/strict';
import test from 'node:test';
import {createBusinessPlayback} from '../src/web/business-playback.js';
import {businessComponents} from '../src/web/business-components.js';
import {EMBED_MODEL} from '../third_party/worldmonitor/scripts/lib/brief-dedup-consts.mjs';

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

test('every session shares one two-way connection with the relay regardless of its role', () => {
  const sessions = ['main', 'birch', 'cedar', 'other'];
  const links = active => {
    const {edges} = businessComponents({topology:{sessions, active}});
    const connections = edges.filter(e => [e.source,e.target].includes('delegation') &&
      [e.source,e.target].some(id => id.startsWith('session:')));
    assert.deepEqual(connections.map(e => e.target), sessions.map(id => 'session:' + id));
    assert.deepEqual(edges.filter(e => e.bidirectional), connections);
    return connections;
  };
  const idle = links([]);
  assert.ok(idle.every(e => !e.label && !e.active));
  const work = {id:'work', from:'birch', to:'main', state:'running', workQueueState:'running'};
  const reply = {id:'reply', from:'main', to:'cedar', state:'notifying', notificationQueueState:'running'};
  const mixed = links([work,reply]);
  assert.equal(mixed[0].label, '办理中、回送中');
  assert.ok(mixed[0].active);
  assert.equal(links([{...work, to:'cedar'}])[2].label, '办理中');
  assert.equal(links([{...reply, from:'birch'}])[1].label, '回送中');
  assert.deepEqual(mixed.map(e => ({...e, label:'', active:false})), idle);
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
  for (const id of ['project:project-a', 'schedule:daily', 'programs']) assert.ok(current.nodes.some(n => n.id === id));
  assert.deepEqual(current.nodes.find(n => n.id === 'programs').programs.map(p => [p.id, p.status]), [['example', '已就绪']]);
  assert.ok(!current.nodes.some(n => n.id === 'program:example'));
  assert.ok(!current.edges.some(e => e.target === 'program:example'));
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
  assert.deepEqual([...nodes.keys()].sort(), ['project', 'project:a', 'project:b', 'project:c']);
  assert.equal(nodes.get('project:a').subtitle, '2 份资料');
  assert.equal(nodes.get('project:b').subtitle, '1 份资料');
  assert.equal(nodes.get('project:c').subtitle, '0 份资料');
  assert.deepEqual(nodes.get('project:a').project.materialNames, ['A.pdf', 'B.pdf']);
  assert.deepEqual(nodes.get('project:a').project.snapshot, snapshot);
  assert.deepEqual(nodes.get('project:b').project.materialNames, ['C.pdf']);
  assert.equal(nodes.get('project:b').project.snapshot, null);
  assert.ok(!graph.edges.some(e => /^project-(material|snapshot|artifacts):/.test(e.id)));
});

test('World Monitor routes through groups and keeps a draining worker until its last task completes', () => {
  const group = {id:'luna', model:'gpt-6-luna', desired:1, running:1, queued:2,
    workers:[{id:'wm-luna-01',state:'paused',calls:0,succeeded:0,failed:0,interrupted:0},
      {id:'wm-luna-02',state:'draining',calls:7,succeeded:3,failed:2,interrupted:1}]};
  const sources = {worldText:{groups:[group]}, inventory:{programs:[], schedules:[], projects:[]}};
  const sessions = ['main','wm-luna-01','wm-luna-02','wm-luna-03'].map(id => ({id,state:'idle'}));
  const graph = () => businessComponents({sessions,sources});
  const {nodes, edges} = graph();
  assert.ok(edges.some(e => e.source === 'world-monitor' && e.target === 'world-text'));
  assert.ok(edges.some(e => e.source === 'world-text' && e.target === 'world-text:luna'));
  assert.ok(edges.some(e => e.source === 'world-text:luna' && e.target === 'session:wm-luna-02' && e.active && /退场/.test(e.label)));
  assert.equal(nodes.find(n => n.sessionId === 'wm-luna-01').state, 'paused');
  assert.equal(nodes.find(n => n.sessionId === 'wm-luna-02').subtitle, '完成后退场');
  assert.equal(nodes.find(n => n.sessionId === 'wm-luna-01').callSummary, '调用 0 · 成功 0 · 失败 0 · 中断 0');
  assert.equal(nodes.find(n => n.sessionId === 'wm-luna-02').callSummary, '调用 7 · 成功 3 · 失败 2 · 中断 1');
  assert.equal(nodes.find(n => n.sessionId === 'main').callSummary, undefined);
  delete group.workers[0].interrupted;
  assert.deepEqual(graph().nodes.find(n => n.sessionId === 'wm-luna-01').callMetrics.at(-1), ['中断', '—']);
  delete group.workers[0].calls;
  assert.equal(graph().nodes.find(n => n.sessionId === 'wm-luna-01').callSummary, '调用统计待读取');
  assert.ok(!edges.some(e => e.source === 'delegation' && e.target.startsWith('session:wm-')));
  const active = [{id:'task', from:'wm-luna-01', to:'main', state:'pending'}];
  const involved = businessComponents({sessions, sources, topology:{active}});
  assert.deepEqual(involved.edges.filter(e => e.bidirectional).map(e => e.target), ['session:main','session:wm-luna-01']);
  assert.ok(!nodes.some(n => n.sessionId === 'wm-luna-03'));
  group.workers.pop();
  assert.ok(!graph().nodes.some(n => n.sessionId === 'wm-luna-02'));
});

test('Semantic decisions are independent of the catalog and only World Monitor links to them', () => {
  const today = {calls:8, judgments:32, cost:.125, elapsedMs:4000};
  const decisions = {model:'typesafe/jev-1.14', today, month:today};
  const inventory = {programs:[{id:'jev', name:'语义决策'}, {id:'joke'}, {id:'chat-board'}], schedules:[{id:'daily'}]};
  for (const catalog of [null, inventory]) {
    const {nodes, edges} = businessComponents({sources:{decisions, inventory:catalog, worldText:{groups:[]}}});
    const find = id => nodes.find(n => n.id === id);
    const card = find('decisions'), monitor = find('world-monitor');
    assert.deepEqual(nodes.filter(n => n.title === '语义决策'), [card]);
    assert.equal(card.kind, 'component');
    assert.equal(card.decisions, decisions);
    assert.equal(card.statusTag, undefined);
    assert.equal(find('program:jev'), undefined);
    if (catalog) {
      assert.deepEqual(find('programs').programs.map(p => p.id), ['joke','chat-board']);
      assert.equal(find('programs').subtitle, '2 项已接入');
    }
    const links = edges.filter(e => e.target === card.id || e.source === card.id);
    assert.deepEqual(links.map(e => [e.source, e.target, e.label]), [['world-monitor','decisions','新闻与知乎']]);
    assert.ok(card.y > monitor.y + monitor.height);
    assert.equal(monitor.x + monitor.width * links[0].fromPort, card.x + card.width * links[0].toPort);
    assert.ok(nodes.every(n => n === card || n.x + n.width <= card.x || card.x + card.width <= n.x ||
      n.y + n.height <= card.y || card.y + card.height <= n.y));
  }
  const {nodes, edges} = businessComponents({sources:{decisions:{unavailable:true}}});
  assert.equal(nodes.find(n => n.id === 'decisions').subtitle, '用量暂不可用');
  assert.ok(!edges.some(e => e.target === 'decisions'));
});

test('World Monitor shows measured text and vector calls in its shared model component', () => {
  const group = {id:'sol',model:'gpt-6.2-sol',desired:2,calls:10,running:1,queued:0,workers:[]};
  const embeddings = {calls:8,running:3,capacity:4};
  const graph = businessComponents({sessions:[],sources:{worldText:{groups:[group],embeddings}}});
  const nodes = new Map(graph.nodes.map(n => [n.id,n]));
  const {edges} = graph;
  assert.equal(nodes.get('world-text').subtitle,'18 次调用 · 4 在办');
  assert.deepEqual(nodes.get('world-text').callMetrics, [['调用',18],['在办',4]]);
  assert.deepEqual(nodes.get('world-text:sol').callMetrics, [['会话',2],['在办',1],['排队',0]]);
  assert.deepEqual(nodes.get('world-embeddings').callMetrics, [['调用',8],['在办','3/4']]);
  assert.equal(nodes.get('world-text').embeddings,embeddings);
  assert.equal(nodes.get('world-embeddings').title, EMBED_MODEL.split('/').at(-1));
  assert.match(nodes.get('world-embeddings').subtitle,/3\/4 在办/);
  assert.ok(edges.some(e => e.source === 'world-text' && e.target === 'world-embeddings' && e.active));
});

test('one shared call queue represents every session including an empty registry', () => {
  for (const ids of [[], ['main'], ['main', 'cedar', 'team:voice'], Array.from({length: 12}, (_, i) => 'team:' + i)]) {
    const {nodes, edges} = businessComponents({
      sessions: ids.map(id => ({id, state: 'idle'})),
      topology: {sessions: ids},
      sources: {inventory: {programs: [], schedules: [], projects: [{id: 'a', name: 'A', materialCount: 1, sessionIds: ids.slice(0, 1)}]}},
    });
    const queues = nodes.filter(n => n.id === 'call-queue' || n.id.startsWith('queue:'));
    assert.equal(queues.length, 1);
    const [queue] = queues;
    assert.equal(queue.id, 'call-queue');
    assert.equal(queue.kind, 'component');
    assert.equal(queue.title, '调用队列');
    assert.equal(queue.sessionId, undefined);
    assert.deepEqual(edges.filter(e => e.source === queue.id || e.target === queue.id)
      .map(e => [e.source, e.target]), [['delegation', queue.id]]);
    assert.ok(edges.every(e => !e.id.startsWith('queue-dispatch:')));
    const sessions = nodes.filter(n => n.kind === 'session');
    assert.deepEqual(new Set(sessions.map(n => n.sessionId)), new Set(ids));
    for (const session of sessions) {
      assert.equal(session.id, 'session:' + session.sessionId);
      assert.equal(session.title, session.sessionId);
    }
    if (ids.length) assert.ok(edges.some(e => e.source === 'project:a' && e.target === 'session:' + ids[0]));
    for (const component of [queue, ...sessions]) {
      assert.ok(nodes.every(n => n === component || n.x + n.width <= component.x ||
        component.x + component.width <= n.x || n.y + n.height <= component.y ||
        component.y + component.height <= n.y), component.id + ' overlaps another node');
    }
  }
});
