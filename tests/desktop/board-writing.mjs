import assert from 'node:assert/strict';

export async function testBoardWriting(browser, origin, run, token, document) {
  document ??= {
    title: '书写',
    marks: [
      {
        id: 'mverse0',
        type: 'text',
        text: '峨眉',
        x: 0,
        y: 0,
        writing: {font: 'liujianmaocao', size: 0.8, direction: 'vertical'},
      },
    ],
  };
  const create = {operation: 'create', key: 'writing', message: 'writing', document};
  const {id} = run(create);
  const mark = document.marks.find((m) => m.writing);
  assert.deepEqual(
    run({operation: 'read', id}).document.marks.find((m) => m.id === mark.id).writing,
    mark.writing,
  );
  assert.throws(
    () =>
      run({
        ...create,
        key: 'invalid-font',
        document: {title: '字', marks: [{...mark, writing: {font: 'unknown'}}]},
      }),
    (e) => e.status === 400,
  );
  const context = await browser.createBrowserContext(),
    page = await context.newPage();
  try {
    await page.setViewport({width: 1000, height: 700});
    await page.setCookie({name: '__Host-loom-web', value: token, url: origin, secure: true, path: '/'});
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url: origin + '/styles.css'});
    await page.addStyleTag({content: '.board-surface{height:440px}'});
    await page.addScriptTag({url: origin + '/session-activity.js'});
    await page.addScriptTag({url: origin + '/pickers.js'});
    await page.evaluate(async (id) => {
      const {mountBoard} = await import('/chat-board.mjs');
      const board = document.createElement('loom-chat-board');
      board.id = 'writing-test';
      board.setAttribute('data-manual-replay', '');
      document.body.replaceChildren(board);
      const api = async (url, options) => {
        const r = await fetch(url, options);
        if (!r.ok) throw Error(await r.text());
        return r.json();
      };
      mountBoard(board, 'main', id, api, () => '/api/boards');
    }, id);
    await page.waitForSelector('.board-writing');
    const frames = await page.$eval(
      '#writing-test',
      async (board, id) => {
        await board.startReplay();
        const player = board.replay;
        await new Promise((resolve, reject) => {
          const end = performance.now() + 12000;
          function ready() {
            if (!player.loadingWriting) return resolve();
            if (performance.now() > end) return reject(Error('fonts did not load'));
            requestAnimationFrame(ready);
          }
          ready();
        });
        const step = player.snapshot.steps.findIndex((s) => s.objects.includes(id));
        player.seek(step);
        const group = player.nodes.get(id);
        const order = player.groups[step].indexOf(group),
          count = group.writing.count;
        const frames = [];
        for (const part of [0.15, 0.58, 0.94]) {
          player.elapsed = ((order + part / count) / player.groups[step].length) * player.drawingDuration;
          player.paint();
          const ink = group.writing.image?.data;
          if (!ink) throw Error('missing pen raster');
          let coverage = 0;
          for (let i = 3; i < ink.length; i += 4) coverage += ink[i];
          const {width, height} = group.querySelector('canvas').getBoundingClientRect();
          frames.push({
            coverage,
            visible: width > 1 && height > 1,
            next: group.writing.glyphs[1].node.style.visibility,
          });
        }
        player.redraw();
        const rebuilt = player.nodes.get(id).writing;
        if (!rebuilt.image || rebuilt.index !== 0) throw Error('resize lost active glyph');
        board.stopReplay();
        board.activate(id);
        return frames;
      },
      mark.id,
    );
    assert.ok(frames.every((f) => f.coverage > 0 && f.visible && f.next === 'hidden'));
    assert.ok(frames[0].coverage < frames[1].coverage && frames[1].coverage < frames[2].coverage);
    await page.click('.board-tools-toggle');
    await page.click('button[aria-label="字体"]');
    const fontTrigger = 'select[aria-label="书写字体"] ~ .picker-field';
    async function pickFont(value) {
      const index = await page.$eval('select[aria-label="书写字体"]', (el, v) =>
        [...el.options].find(o => o.value === v).index, value);
      await page.click(fontTrigger);
      await page.click('.field-options:not([hidden]) [data-id="' + index + '"]');
    }
    await pickFont('mashanzheng');
    await page.click('select[aria-label="书写方向"] ~ .picker-field');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    assert.equal(await page.$eval('select[aria-label="书写方向"]', e => e.value), 'vertical');
    await page.click('button[aria-label="保存文字"]');
    await page.waitForFunction(() => document.getElementById('writing-test').record.revision >= 2);
    assert.equal(
      run({operation: 'read', id}).document.marks.find((m) => m.id === mark.id).writing.font,
      'mashanzheng',
    );
    await page.click('button[aria-label="试写"]');
    await page.waitForFunction(() => document.querySelector('.board-writing canvas')?.isConnected);
    await page.setViewport({width: 380, height: 670});
    await page.click('button[aria-label="字体"]');
    assert.equal(await page.$eval(fontTrigger, e => e.checkVisibility()), true);
    await pickFont('liujianmaocao');
    await page.click('button[aria-label="保存文字"]');
    await page.waitForFunction(() => document.getElementById('writing-test').record.revision >= 3);
    assert.equal(
      run({operation: 'read', id}).document.marks.find((m) => m.id === mark.id).writing.font,
      'liujianmaocao',
    );
  } finally {
    await context.close();
  }
}
