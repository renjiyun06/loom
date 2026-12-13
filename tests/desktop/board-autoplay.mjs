import assert from 'node:assert/strict';

export async function testBoardAutoplay(browser, origin, snapshot, wave) {
  const page = await browser.newPage();
  try {
    await page.setViewport({width: 1280, height: 900});
    await page.goto(origin + '/styles.css');
    await page.addStyleTag({url: origin + '/styles.css'});
    await page.addScriptTag({url: origin + '/session-activity.js'});
    await page.evaluate(async (snapshot, audio) => {
      const {mountBoard} = await import('/chat-board.mjs');
      document.body.replaceChildren();
      document.body.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);align-content:start';
      document.documentElement.dataset.boardAutoReplay = 'true';
      const voice = Promise.withResolvers(), firstRead = Promise.withResolvers();
      window.releaseVoice = () => voice.resolve(new Blob([Uint8Array.from(atob(audio), c => c.charCodeAt(0))],
        {type: 'audio/wav'}));
      window.releaseRead = firstRead.resolve;
      window.addBoard = id => {
        const board = document.createElement('loom-chat-board');
        board.id = id;
        document.body.append(board);
        mountBoard(board, 'autoplay', id, async url => {
          if (url.includes('&speech=')) return voice.promise;
          if (url.includes('?id=')) {
            if (id === 'slow') await firstRead.promise;
            return {document: snapshot.document, revision: 1, replayId: id};
          }
          if (id === 'broken') throw new Error('Missing replay');
          if (id === 'legacy') return {...snapshot, document: {...snapshot.document, spatial: {}}};
          const step = {...snapshot.steps[0], durationMs: 30000};
          if (id !== 'first') step.caption = '';
          return {...snapshot, steps: [step]};
        }, () => '/boards');
      };
      addBoard('first');
    }, snapshot, wave.toString('base64'));
    const players = () => page.$$eval('loom-chat-board[data-replaying]', boards =>
      boards.map(board => [board.id, board.replay.hasAttribute('data-automatic')]));
    const ready = id => page.waitForFunction(id => {
      const board = document.getElementById(id);
      return board.inView && board.record.replayId;
    }, {}, id);
    await page.waitForFunction(() => document.querySelector('#first').replay?.narration.waiting);
    // Two later messages arrive while the first drawing is finished but its speech is still loading.
    await page.evaluate(() => {
      document.querySelector('#first').replay.elapsed = 30000;
      addBoard('second');
      addBoard('third');
    });
    await ready('third');
    assert.deepEqual(await players(), [['first', true]]);
    assert.equal(await page.$eval('#second', board => Boolean(board.surface.querySelector('.board-point'))), true);
    await page.evaluate(() => releaseVoice());
    await page.waitForSelector('#second[data-replaying]');
    assert.deepEqual(await players(), [['second', true]]);
    await page.evaluate(() => {
      const player = document.querySelector('#second').replay;
      player.togglePlaying();
      player.elapsed = player.duration;
      document.querySelector('#third').update();
    });
    assert.deepEqual(await players(), [['second', true]]);
    await page.evaluate(() => document.querySelector('#second').replay.togglePlaying());
    await page.waitForSelector('#third[data-replaying]');
    assert.deepEqual(await players(), [['third', true]]);
    await page.evaluate(() => {
      document.querySelector('#first').remove();
      addBoard('manual');
    });
    await ready('manual');
    assert.equal(await page.$eval('#manual', b => b.hasAttribute('data-replay-queued')), true);
    await page.click('#manual .board-replay-open');
    await page.waitForSelector('#manual[data-replaying]');
    assert.deepEqual(await players(), [['third', true], ['manual', false]]);
    assert.equal(await page.$$eval('loom-board-replay', ps => ps.every(p => p.playing)), true);
    await page.evaluate(() => {
      document.documentElement.dataset.boardAutoReplay = 'false';
      window.dispatchEvent(new Event('loom-board-autoplay-changed'));
    });
    assert.deepEqual(await players(), [['manual', false]]);
    await page.evaluate(() => {
      document.body.replaceChildren();
      document.documentElement.dataset.boardAutoReplay = 'true';
      addBoard('slow');
      addBoard('broken');
      addBoard('legacy');
      addBoard('last');
    });
    await ready('last');
    assert.deepEqual(await players(), []);
    await page.evaluate(() => releaseRead());
    await page.waitForSelector('#slow[data-replaying]');
    await page.evaluate(() => document.querySelector('#slow').remove());
    await page.waitForSelector('#last[data-replaying]');
    assert.equal(await page.$eval('#broken', board => board.record.autoReplayFailed), true);
    assert.equal(await page.$eval('#legacy', board => board.record.autoReplayFailed), true);
    assert.deepEqual(await players(), [['last', true]]);
    console.log('Passed ordered board autoplay, speech completion, manual overlap, removal and failed replay.');
  } finally {
    await page.close();
  }
}
