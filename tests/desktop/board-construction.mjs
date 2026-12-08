import assert from 'node:assert/strict';
import {Geometry} from '../../src/web/vendor/chord-geometry.mjs';

export async function testBoardConstruction(browser, origin, run, token) {
  const graph = new Geometry();
  const a = graph.add('point', [], {x: -3, y: -1});
  const b = graph.add('point', [], {x: 1, y: -1});
  const p = graph.add('point', [], {x: 2, y: 2, label: 'P'});
  const ab = graph.add('segment', [a, b]);
  const d = graph.add('foot', [p, ab], {label: 'D'});
  const mid = graph.add('midpoint', [p, d]);
  assert.deepEqual(graph.evaluate().get(d).extensionFrom, [1, -1]);
  const document = {title: '作垂足', geometry: graph.snapshot(), marks: []};
  const {id} = run({operation: 'create', key: 'foot', message: 'construction', document});
  const first = {caption: '点和底边', objects: [a, b, p, ab]};
  const last = {caption: '标出中点', objects: [mid]};
  const pen = {extension: {startMs: 0, endMs: 2000}, perpendicular: {startMs: 300, endMs: 3000, pace: 'ease-in-out'}};
  const track = {objects: [d], endMs: 4000, construction: pen};
  const step = {caption: '作垂足 D', tracks: [track]};
  const replay = steps => run({operation: 'replay', id, revision: 1, steps});
  const invalid = (s, match) => assert.throws(() => replay([first, s, last]), e => e.status === 400 && match.test(e.message));
  invalid({...step, tracks: [{...track, construction: {...pen, pointAtMs: 1000}}]}, /1000.*垂线/);
  invalid({...step, tracks: [{...track, construction: {...pen, extension: {endMs: 3600}, pointAtMs: 3000}}]}, /延长线/);
  invalid({...step, tracks: [{...track, reveal: 'fade'}]}, /独立的绘制轨道/);
  invalid({...step, effects: [{targets: [ab], opacity: 0}]}, /可见性/);
  assert.throws(() => replay([first, {...step, tracks: [track, {objects: [mid], startMs: 500, endMs: 1200}]}]),
    e => e.status === 400 && /垂足 D/.test(e.message));
  const auto = run({operation: 'readReplay', id: 'first-' + id});
  assert.ok(auto.steps.some(s => s.tracks?.some(t => t.objects.includes(d) && t.construction)));
  const {replayId} = replay([first, step, last]);
  assert.equal(replay(run({operation: 'readReplay', id: replayId}).steps).replayId, replayId);

  // Inside AB there is no extra line to draw. If AB itself is being traced,
  // only the part up to D must be present. A pause at D counts as contact.
  graph.movePoint(p, -1, 2);
  const inner = run({operation: 'create', key: 'inside-foot', message: 'construction',
    document: {...document, geometry: graph.snapshot()}});
  const innerSteps = [{caption: '给定点', objects: [a, b, p]}, {caption: '作图', tracks: [
    {objects: [ab], endMs: 4000, pace: [[0, 0], [0.25, 0.5], [0.75, 0.5], [1, 1]]},
    {...track, construction: {extension: {endMs: 3900}, perpendicular: {endMs: 1100}, pointAtMs: 1100}},
  ]}, last];
  run({operation: 'replay', id: inner.id, revision: 1, steps: innerSteps});
  assert.equal(graph.evaluate().get(d).extensionFrom, null);
  graph.movePoint(p, -5, 2);
  assert.deepEqual(graph.evaluate().get(d).extensionFrom, [-3, -1]);
  graph.movePoint(b, -3, -1);
  assert.equal(graph.evaluate().get(d), null);

  const old = new Geometry().load(document.geometry);
  old.remove(d);
  const support = old.add('line', [a, b], {auxiliary: true});
  const normal = old.add('perpendicular', [p, support], {auxiliary: true});
  const projected = old.add('intersection', [support, normal], {label: 'D'});
  const blue = old.add('segment', [p, projected]);
  const legacy = run({operation: 'create', key: 'manual-foot', message: 'construction',
    document: {...document, geometry: old.snapshot()}});
  const manual = [first, {caption: '交点和蓝线', objects: [support, normal, projected, blue]}];
  const saveManual = () => run({operation: 'replay', id: legacy.id, revision: 1, steps: manual});
  assert.throws(saveManual, e => e.status === 400 && /实际落笔进度/.test(e.message));
  manual[1].guides = [support, normal];
  saveManual();

  const ctx = await browser.createBrowserContext(), page = await ctx.newPage();
  try {
    await page.setViewport({width: 1100, height: 800});
    await page.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url: origin + '/styles.css'});
    await page.addScriptTag({url: origin + '/session-activity.js'});
    await page.evaluate(async id => {
      const {mountBoard} = await import('/chat-board.mjs');
      const board = document.createElement('loom-chat-board');
      board.setAttribute('data-manual-replay', '');
      document.body.replaceChildren(board);
      const api = async (url, options) => {
        const response = await fetch(url, options);
        if (!response.ok) throw Error(await response.text());
        return response.json();
      };
      mountBoard(board, 'main', id, api, () => '/api/boards');
    }, id);
    await page.waitForSelector('.board-foot-construction .foot-angle');
    const frames = await page.$eval('loom-chat-board', async (board, id) => {
      await board.startReplay();
      const player = board.replay;
      const sample = time => {
        player.elapsed = time;
        player.paint();
        const el = player.nodes.get(id);
        const visible = sel => el.querySelector(sel).getBoundingClientRect().width > 0;
        return [visible('.board-point'), visible('.foot-angle'), el.querySelector('.foot-extension').style.strokeDashoffset,
          el.querySelector('.foot-perpendicular').style.strokeDashoffset];
      };
      player.seek(1);
      const middle = sample(2000), before = sample(2999), touch = sample(3000);
      player.redraw();
      const resize = sample(2000);
      player.seek(2);
      const afterSeek = player.nodes.get(id).querySelector('.board-point').getBoundingClientRect().width > 0;
      player.seek(1);
      player.reducedMotion = true;
      const reduced = sample(2000);
      board.stopReplay();
      return {middle, before, touch, resize, afterSeek, reduced};
    }, d);
    assert.deepEqual(frames.middle.slice(0, 3), [false, false, '']);
    assert.ok(Number(frames.middle[3]) > 0 && Number(frames.middle[3]) < 1);
    assert.equal(frames.before[0], false);
    assert.deepEqual(frames.touch, [true, true, '', '']);
    assert.deepEqual(frames.resize, frames.middle);
    assert.ok(frames.afterSeek && !frames.reduced[0]);
    if (await page.$eval('.board-tools-toggle', el => el.getAttribute('aria-expanded') === 'false'))
      await page.click('.board-tools-toggle');
    await page.click('button[aria-label="作图"]');
    await page.click('[data-tool="foot"]');
    for (const id of [p, ab]) {
      const [x,y] = await page.$eval('[data-object="'+id+'"] .hit', el => {
        const r = el.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      });
      await page.mouse.click(x,y);
    }
    await page.waitForFunction(() => document.querySelector('loom-chat-board').record.revision === 2);
    const saved = run({operation: 'read', id}).document.geometry.nodes.at(-1);
    assert.equal(saved.type, 'foot');
    assert.deepEqual(saved.parents, [p, ab]);
  } finally {
    await ctx.close();
  }
}
