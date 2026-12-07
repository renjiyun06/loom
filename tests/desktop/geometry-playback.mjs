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
  const document = {title: '旋转', geometry: g.snapshot(),
    marks: [{id: 'mterm', type: 'text', x: 1, y: -1, text: 'OP = OQ', references: [base, ray]}]};
  const {id} = run({operation: 'create', key: 'math', message: 'math', document});
  const steps = [{caption: '准备', objects: [...g.nodes.map(n => n.id), 'mterm']},
    {caption: '旋转', guides: [axis], motion: [{id: q, angle: -90}, {id: p, x: 6, y: 0}],
      effects: [{targets: ['mterm'], highlight: true}], transitionMs: 2000, durationMs: 3000},
    {caption: '保持'}];
  const replay = {operation: 'replay', revision: 1, id, steps};
  assert.throws(() => run({...replay, steps: [steps[0], {...steps[1], motion: [{id: ray, angle: 90}]}]}));
  run(replay);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  try {
    await page.setViewport({width: 1100, height: 800});
    await page.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url: origin + '/styles.css'});
    await page.addScriptTag({url: origin + '/session-activity.js'});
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
      const [q, axis, measure, length, ray, base] = ids;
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
      board.stopReplay();
      const saved = board.surface.querySelector('[data-object="' + length + '"]').textContent;
      return {midway, highlighted, guide, end, start, resized, saved};
    }, [q, axis, measure, length, ray, base]);
    assert.deepEqual(rendered, {midway: ['0°', '5'], highlighted: true, guide: '', end: ['90°', '6', 'none'],
      start: ['90°', '4'], resized: '6', saved: '4'});
    // Make a new image through the editor, then read the persisted mathematical construction.
    await page.click('#test-math .board-tools-toggle');
    await page.click('#test-math .board-head button');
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
