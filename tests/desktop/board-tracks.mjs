import assert from 'node:assert/strict';
import {Geometry} from '../../src/web/vendor/chord-geometry.mjs';

export async function testBoardTracks(browser, origin, run) {
  const stroke = (id, y) => ({
    id,
    type: 'stroke',
    points: [
      [0, y],
      [1, y + 0.2],
      [2, y],
    ],
  });
  const document = {
    title: '诗画并行',
    marks: [
      {id: 'mtext', type: 'text', x: -1, y: 1, text: '山月', writing: {font: 'mashanzheng'}},
      stroke('mboat', 0),
      stroke('mwater', -0.3),
      stroke('mhill', 1),
      stroke('mseal', -1),
    ],
  };
  const {id} = run({operation: 'create', document, key: 'tracks', message: 'parallel'});
  const step = {
    caption: '诗画同起。',
    tracks: [
      {objects: ['mtext'], endMs: 6000, pace: [[0, 0], [0.2, 0.45], [0.4, 0.45], [1, 1]]},
      {objects: ['mboat', 'mwater'], startMs: 1000, endMs: 5000},
      {objects: ['mhill'], startMs: 500, endMs: 3500, reveal: 'fade'},
    ],
  };
  const tail = {caption: '落印。', objects: ['mseal']};
  const replay = {operation: 'replay', id, revision: 1, steps: [step, tail]};
  const invalid = [
    {...step, durationMs: 3000},
    {...step, objects: ['mhill']},
    {...step, tracks: [...step.tracks, {objects: ['mhill'], endMs: 1400}]},
    {...step, tracks: [{objects: ['mtext'], startMs: 1000, endMs: 1000}]},
    {...step, tracks: [{objects: ['munknown'], endMs: 1200}]},
    ...['fast', [[0, 0], [0, 0.3], [1, 1]], [[0, 0], [0.3, 0.7], [0.6, 0.5], [1, 1]],
      [[0, 0.1], [1, 1]], [[0, 0], [1, 0.9]]].map(pace =>
      ({...step, tracks: [{...step.tracks[0], pace}, ...step.tracks.slice(1)]})),
  ];
  for (const bad of invalid)
    assert.throws(
      () => run({...replay, steps: [bad, tail]}),
      (e) => e.status === 400,
    );
  const {replayId} = run(replay);
  const snapshot = run({operation: 'readReplay', id: replayId});
  assert.equal(snapshot.steps[0].durationMs, 6000);
  assert.equal(run({...replay, steps: snapshot.steps}).replayId, replayId);
  const graph = new Geometry();
  const aPoint = graph.add('point', [], {x: 0, y: 0});
  const bPoint = graph.add('point', [], {x: 1, y: 0});
  graph.add('segment', [aPoint, bPoint]);
  const geometry = graph.snapshot();
  const other = run({
    operation: 'create',
    key: 'track-deps',
    message: 'parallel',
    document: {title: '线', geometry, marks: []},
  });
  const geomStep = {
    caption: '同时出场',
    durationMs: 1800,
    tracks: [{objects: ['g3']}, {objects: ['g1', 'g2'], reveal: 'fade'}],
  };
  const geoReplay = {operation: 'replay', id: other.id, revision: 1, steps: [geomStep]};
  assert.throws(
    () =>
      run({
        ...geoReplay,
        steps: [{...geomStep, tracks: [geomStep.tracks[0], {...geomStep.tracks[1], startMs: 100}]}],
      }),
    (e) => e.status === 400,
  );
  // The segment cannot appear while its second vertex is still waiting for ink.
  for (const pace of ['ease-in', [[0, 0], [0.25, 0.5], [0.75, 0.5], [1, 1]]]) {
    const tracks = [{objects: ['g1', 'g2'], pace}, {objects: ['g3'], startMs: 1100}];
    assert.throws(() => run({...geoReplay, steps: [{...geomStep, tracks}]}), e => e.status === 400);
  }
  const geo = run({operation: 'readReplay', id: run(geoReplay).replayId});
  assert.deepEqual(geo.steps[0].objects, ['g1', 'g2', 'g3']);

  const page = await browser.newPage();
  try {
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url: origin + '/styles.css'});
    await page.addScriptTag({url: origin + '/session-activity.js'});
    const checks = await page.evaluate(async (snapshot) => {
      await import('/board-replay.mjs');
      const host = document.createElement('section');
      host.setAttribute('data-replaying', '');
      const surface = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      surface.setAttribute('class', 'board-surface');
      surface.style.cssText = 'width:600px;height:320px';
      const player = document.createElement('loom-board-replay');
      host.append(surface, player);
      document.body.replaceChildren(host);
      player.start(
        surface,
        snapshot,
        () => {},
        false,
        false,
        () => null,
      );
      player.seek(0);
      await (await import('/board-writing.mjs')).prepareWriting('mashanzheng');
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (player.loadingWriting) throw Error('书写资源尚未就绪');
      const view = () => {
        const text = player.nodes.get('mtext').writing;
        const boat = player.nodes.get('mboat'),
          water = player.nodes.get('mwater'),
          hill = player.nodes.get('mhill');
        return {
          glyph: text.index,
          ink: text.image?.data.reduce((sum, v, i) => sum + (i % 4 === 3 ? v : 0), 0) ?? 0,
          boat: boat.style.visibility,
          boatLeft: Number(boat.style.getPropertyValue('--remaining')),
          drawing: boat.hasAttribute('data-tracing'),
          water: water.style.visibility,
          hill: hill.style.opacity,
          fadingStroke: hill.hasAttribute('data-tracing'),
        };
      };
      const sample = (ms) => {
        player.elapsed = ms;
        player.paint();
        return view();
      };
      const early = sample(300),
        a = sample(1400),
        b = sample(2000);
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const paused = view();
      player.redraw();
      const resized = view();
      const after = sample(3800);
      player.seek(1);
      const next = view();
      player.seek(0);
      const rewound = sample(1400);
      player.togglePlaying();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      player.togglePlaying();
      const stoppedAt = player.elapsed,
        stopped = view();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const froze =
        player.elapsed === stoppedAt && view().boatLeft === stopped.boatLeft && view().ink === stopped.ink;
      player.reducedMotion = true;
      const reduced = sample(1400);
      player.remove();
      return {early, a, b, paused, resized, after, next, rewound, reduced, stoppedAt, froze};
    }, snapshot);
    const {early, a, b, paused, resized, after, next, rewound, reduced} = checks;
    assert.equal(early.boat, 'hidden');
    assert.ok(early.ink > 0 && a.ink > early.ink && after.glyph > b.glyph, JSON.stringify(checks));
    assert.equal(a.ink, b.ink);
    assert.ok(a.drawing && b.drawing && !a.fadingStroke);
    assert.equal(a.boatLeft, 0.8);
    assert.equal(b.boatLeft, 0.5);
    assert.equal(Number(a.hill), 0.3);
    assert.equal(Number(b.hill), 0.5);
    assert.equal(b.water, 'hidden');
    assert.deepEqual(paused, b);
    assert.deepEqual(resized, b);
    assert.deepEqual(rewound, a);
    assert.ok(checks.stoppedAt > 1400 && checks.froze);
    assert.ok(!after.drawing && after.water !== 'hidden' && after.hill === '');
    assert.ok(!next.drawing && next.hill === '');
    assert.ok(!reduced.drawing && reduced.hill === '' && reduced.water === 'hidden');
  } finally {
    await page.close();
  }
}
