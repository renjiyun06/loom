import assert from 'node:assert/strict';
import {Geometry} from '../../src/web/vendor/chord-geometry.mjs';

export async function testGeometryPlayback(browser, origin, run, token) {
  const g = new Geometry();
  const o = g.add('point', [], {x: 0, y: 0}), p = g.add('point', [], {x: 4, y: 0});
  const up = g.add('point', [], {x: 0, y: 2});
  const axis = g.add('line', [o, up], {auxiliary: true});
  const q = g.add('rotation', [p, o], {angle: 90});
  const base = g.add('segment', [o, p]), ray = g.add('segment', [o, q]);
  const measure = g.add('angle', [p, o, q]), length = g.add('length', [ray]);
  const flip = g.add('reflection', [ray, axis]), slide = g.add('translation', [up, o, p]);
  const half = g.add('dilation', [base, o], {factor: -0.5});
  const ratio = g.add('ratio', [half, base]);
  const circle = g.add('circle', [o, up]);
  const small = g.add('dilation', [circle, p], {factor: -0.5});
  const right = g.add('rightAngle', [p, o, q]);
  const mirrorPoint = g.add('reflection', [p, axis]);
  const mirrorCircle = g.add('reflection', [circle, axis]);
  const side = g.add('segment', [up, mirrorPoint]);
  const values = g.evaluate();
  assert.equal(values.get(measure).value, 90);
  assert.equal(values.get(length).value, 4);
  assert.equal(values.get(right).value, 90);
  assert.equal(values.get(ratio).value, 0.5);
  assert.equal(values.get(half).x2, -2);
  assert.equal(values.get(slide).x, 4);
  assert.equal(values.get(slide).y, 2);
  assert.ok(Math.abs(values.get(flip).y2 - 4) < 1e-12);
  assert.deepEqual(values.get(small), {kind: 'circle', x: 6, y: 0, r: 1});
  assert.equal(g.evaluate(new Map([[q, {angle: 30}]])).get(right), null);
  assert.throws(() => g.add('ratio', [axis, base]));
  const document = {title: '旋转', geometry: g.snapshot(), guideRims:[small,mirrorCircle],
    marks: [{id: 'mterm', type: 'text', x: 1, y: -1, text: 'OP = OQ', references: [base, ray]}]};
  const {id} = run({operation: 'create', key: 'math', message: 'math', document});
  const steps = [{caption: '准备', objects: [...g.nodes.map(n => n.id), 'mterm']},
    {caption: '旋转', guides: [axis], motion: [{id: q, angle: -90}, {id: p, x: 6, y: 0}],
      effects: [{targets: ['mterm'], highlight: true}], transitionMs: 2000, durationMs: 3000},
    {caption: '保持'},
    {caption: '先转动，再沿轴翻折。', motion: [{id: q, angle: 0, endMs: 500, pace: 'ease-in'}],
      folds: [{targets: [mirrorPoint, mirrorCircle], startMs: 500, endMs: 2500,
        pace: [[0, 0], [0.4, 0.5], [0.6, 0.5], [1, 1]]}]}];
  const replay = {operation: 'replay', revision: 1, id, steps};
  assert.throws(() => run({...replay, steps: [steps[0], {...steps[1], motion: [{id: ray, angle: 90}]}]}));
  for (const extra of [{folds: [{targets: [axis]}]}, {folds: [{targets: [mirrorPoint, mirrorPoint]}]},
    {motion: [{id: q, angle: 10, startMs: 500, endMs: 200}]},
    {durationMs: 300, motion: [{id: q, angle: 10, endMs: 400}]}])
    assert.throws(() => run({...replay, steps: [steps[0], {caption: '无效', ...extra}]}), e => e.status === 400);
  const {replayId} = run(replay);
  const stored = run({operation: 'readReplay', id: replayId}).steps;
  assert.equal(stored.at(-1).durationMs, 2500);
  assert.equal(run({...replay, steps: stored}).replayId, replayId);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  try {
    await page.setViewport({width: 1100, height: 800});
    await page.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url: origin + '/styles.css'});
    await page.addScriptTag({url: origin + '/session-activity.js'});
    await checkReplayFraming(page);
    await page.evaluate(async id => {
      const {mountBoard} = await import('/chat-board.mjs');
      const board = document.createElement('loom-chat-board');
      board.id = 'test-math';
      board.setAttribute('data-manual-replay', '');
      document.body.replaceChildren(board);
      const api = async (url, options) => {
        const r = await fetch(url, options);
        if (!r.ok) throw Error(await r.text());
        return r.json();
      };
      mountBoard(board, 'main', id, api, () => '/api/boards');
    }, id);
    await page.waitForSelector('#test-math .board-measure');
    const rendered = await page.$eval('#test-math', async (board, ids) => {
      const [q, axis, measure, length, ray, base, mirrorPoint, mirrorCircle, side] = ids;
      await board.startReplay();
      const player = board.replay;
      player.seek(1);
      const text = id => player.nodes.get(id).textContent;
      player.elapsed = 1000;
      player.paint();
      const midway = [text(measure), text(length)];
      const highlighted = [base, ray].every(id => player.effectLayers.get(id).style.filter.includes('drop-shadow'));
      const guide = player.nodes.get(axis).style.display;
      player.seek(2);
      const end = [text(measure), text(length), player.nodes.get(axis).style.display];
      player.seek(0);
      const start = [text(measure), text(length)];
      player.seek(1);
      player.redraw();
      const resized = text(length);
      player.seek(3);
      const frame = ms => {
        player.elapsed = ms;
        player.paint();
        const shape = player.nodes.get(mirrorCircle).children[1];
        const x = Number(player.nodes.get(mirrorPoint).children[1].getAttribute('cx'));
        const edgeX = Number(player.nodes.get(side).children[1].getAttribute('x2'));
        if (Math.abs(edgeX - x) > 1e-8) throw Error('顶点的边未同步');
        return [Math.round((x - player.screen([0, 0])[0]) / player.scale * 100) / 100,
          shape.tagName, player.motionState.get(q).angle];
      };
      const fold = [250, 1000, 1350, 1650, 2000, 2500].map(frame);
      player.redraw();
      const redrawn = frame(1650);
      player.reducedMotion = true;
      const reduced = [frame(200), frame(600)];
      board.stopReplay();
      const saved = board.surface.querySelector('[data-object="' + length + '"]').textContent;
      return {midway, highlighted, guide, end, start, resized, saved, fold, redrawn, reduced};
    }, [q, axis, measure, length, ray, base, mirrorPoint, mirrorCircle, side]);
    const {fold, redrawn, reduced, ...ordinary} = rendered;
    assert.deepEqual(fold[0], [6, 'circle', -67.5]);
    assert.ok(fold[1][0] > 0 && fold[1][0] < 6 && fold[1][1] === 'ellipse' && fold[1][2] === 0);
    assert.deepEqual(fold[2], [0, 'line', 0]);
    assert.deepEqual(fold[3], fold[2]);
    assert.deepEqual(redrawn, fold[2]);
    assert.ok(fold[4][0] < 0 && fold[4][0] > -6 && fold[4][1] === 'ellipse');
    assert.deepEqual(fold[5], [-6, 'circle', 0]);
    assert.deepEqual(reduced, [[6, 'circle', 0], [-6, 'circle', 0]]);
    assert.deepEqual(ordinary, {midway: ['0°', '5'], highlighted: true, guide: '', end: ['90°', '6', 'none'],
      start: ['90°', '4'], resized: '6', saved: '4'});
    // Make a new image through the editor, then read the persisted mathematical construction.
    await page.click('#test-math .board-more');
    await page.click('#test-math [data-tool="rotation"]');
    await page.$eval('#test-math .board-parameter input', el => { el.value = '-45'; });
    for (const point of [p, o]) {
      const pos = await page.$eval('#test-math [data-object="' + point + '"] .hit', el => {
        const b = el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2];
      });
      await page.mouse.click(...pos);
    }
    await page.waitForFunction(() => document.querySelector('#test-math').record.revision === 2);
    const saved = run({operation: 'read', id}).document.geometry.nodes.at(-1);
    assert.equal(saved.type, 'rotation');
    assert.equal(saved.angle, -45);
    assert.deepEqual(saved.parents, [p, o]);
    await page.setViewport({width: 390, height: 780});
    await page.waitForSelector('#test-math[data-compact]');
    await page.waitForSelector('#test-math [data-tool="hand"][aria-pressed="true"]');
    await page.click('#test-math [data-tool="select"]');
    const start = await page.$eval('#test-math', (board, id) => {
      board.fit();
      board.draw();
      const b = board.surface.querySelector('[data-object="' + id + '"] .hit').getBoundingClientRect();
      return {x: b.x + b.width / 2, y: b.y + b.height / 2};
    }, p);
    const touch = await page.createCDPSession();
    await touch.send('Emulation.setTouchEmulationEnabled', {enabled: true, maxTouchPoints: 2});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [start]});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [{x: start.x - 23, y: start.y - 17}]});
    await touch.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
    await page.waitForFunction(() => document.querySelector('#test-math').record.revision === 3);
    const edited = run({operation: 'read', id}).values;
    assert.notEqual(edited[length].value, 4);
    assert.equal(edited[ratio].value, 0.5);
  } finally {
    await context.close();
  }
}

async function checkReplayFraming(page) {
  const g = new Geometry();
  const o = g.add('point', [], {x: 0, y: 0}), q = g.add('point', [], {x: 0, y: 3});
  const circle = g.add('circle', [o, q]);
  const remote = g.add('point', [], {x: 800, y: 0});
  const guide = g.add('point', [], {x: -900, y: 140, auxiliary: true});
  const document = {geometry: g.snapshot(), marks: [{id: 'note', type: 'text', text: '备注', x: 2000, y: 0}]};
  const hidden = {targets: [remote, 'note'], opacity: 0};
  const steps = [
    {caption: '看圆', objects: [o, q, circle, remote, guide, 'note'], effects: [hidden], transitionMs: 0},
    {caption: '辅助点在幕后移动', objects: [], motion: [{id: remote, x: 4, y: 0}], effects: [hidden]},
    {caption: '显示点并移动', objects: [], motion: [{id: remote, x: 6, y: 0}], effects: [{targets: ['note'], opacity: 0}]},
  ];
  const samples = await page.evaluate(async ({snapshot, circle, remote}) => {
    await import('/board-replay.mjs');
    const samples = [];
    for (const [width, height] of [[350, 280], [690, 420]]) {
      const host = document.createElement('section');
      host.setAttribute('data-replaying', '');
      const surface = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      surface.classList.add('board-surface');
      surface.style.cssText = 'width:' + width + 'px;height:' + height + 'px';
      const player = document.createElement('loom-board-replay');
      host.append(surface, player);
      document.body.append(host);
      player.start(surface, snapshot, () => {}, false, false, () => null);
      player.seek(0);
      const radius = player.nodes.get(circle).querySelector('circle').getBoundingClientRect().width / 2;
      player.seek(2);
      const point = player.nodes.get(remote).querySelector('circle').getBoundingClientRect();
      const view = surface.getBoundingClientRect();
      samples.push({diameter: 2 * radius, height, inside: point.left >= view.left && point.right <= view.right});
      host.remove();
    }
    return samples;
  }, {snapshot: {document, steps}, circle, remote});
  for (const sample of samples) {
    assert.ok(sample.diameter >= sample.height / 2, 'Hidden geometry or notes shrank the main circle');
    assert.ok(sample.inside, 'The later visible motion must still fit');
  }
}
