import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {renderDesignTokens} from '../../workspace/design-system/render-tokens.mjs';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const [html, shared, business, json, scrollbars] = await Promise.all([
  read('src/web/index.html'), read('src/web/styles.css'), read('src/web/business.css'),
  read('workspace/design-system/tokens.json'), read('src/web/scrollbars.css'),
]);
const {groups} = JSON.parse(json);
assert.equal(renderDesignTokens(shared, groups), shared);
const require = createRequire(new URL('runtime/mermaid/package.json', root));
const browser = await require('puppeteer-core').launch({executablePath: chromiumPath(), headless: true, pipe: true,
  ignoreDefaultArgs: ['--hide-scrollbars']});

async function checkScrollbars(page, phone) {
  // Measure the painted thumb independently of the transparent area used for dragging.
  const probe = await page.evaluateHandle(() => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;width:240px;height:180px;overflow:auto;background:white';
    box.innerHTML = '<div style="width:620px;height:460px"></div>';
    document.body.append(box);
    return box;
  });
  const image = await page.screenshot({clip:{x:0,y:0,width:240,height:180}, captureBeyondViewport:false, encoding:'base64'});
  const widths = await page.evaluate(async data => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.canvas.height = img.height;
    ctx.drawImage(img,0,0);
    const ink = (x,y) => ctx.getImageData(x,y,1,1).data[0] < 190;
    const offsets = Array.from({length:15}, (_,i) => i + 1);
    return [offsets.filter(i => ink(240-i,18)).length, offsets.filter(i => ink(18,180-i)).length];
  }, image);
  assert.deepEqual(widths, phone ? [0,0] : [3,3], 'Hide phone thumbs and keep both desktop thumbs at 3px');
  if (phone) {
    assert.deepEqual(await probe.evaluate(box => {
      box.scrollTo(35,50);
      return [box.clientWidth, box.clientHeight, box.scrollLeft, box.scrollTop];
    }), [240,180,35,50], 'Hidden bars take no space and both axes still scroll');
  } else {
    await page.mouse.move(232,19); // Inside the transparent margin, outside the painted strip.
    await page.mouse.down();
    await page.mouse.move(232,89,{steps:6});
    await page.mouse.up();
    await page.waitForFunction(box => box.scrollTop > 0, {timeout:2000}, probe);
  }
  await probe.evaluate(box => box.remove());
  await probe.dispose();
}

try {
  const page = await browser.newPage();
  await page.setViewport({width: 1280, height: 800});
  await page.setRequestInterception(true);
  const assets = new Map([['/', ['text/html', html]], ['/styles.css', ['text/css', shared]], ['/business.css', ['text/css', business]]]);
  assets.set('/scrollbars.css', ['text/css', scrollbars]);
  page.on('request', request => {
    const asset = assets.get(new URL(request.url()).pathname);
    return asset ? request.respond({contentType: asset[0], body: asset[1]}) : request.abort();
  });
  await page.goto('http://design.test/');
  await checkScrollbars(page, false);
  await page.evaluate(() => {
    // These three titles are normally populated by their respective page renderers.
    document.querySelector('#messageList').innerHTML = '<li><div class="message-text"><h2>回复标题</h2></div></li>';
    document.querySelector('#activitySessions').innerHTML =
      '<article class="activity-card"><h2 class="activity-card-heading"><span class="session-name">会话</span></h2></article>';
    document.querySelector('#businessCanvas').innerHTML = '<g class="bc-node"><text class="bc-title">项目</text></g>';
  });
  const titleStyles = () => page.evaluate(() =>
    ['#messageList h2', '#activitySessions .session-name', '#businessCanvas .bc-title'].map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return [style.fontFamily.split(',')[0].trim(), style.fontSize, style.fontWeight];
    }));
  assert.deepEqual(await titleStyles(), Array(3).fill(['"Noto Sans SC"', '15px', '500']));
  const borders = () => page.evaluate(() => ['#composer', '#activitySessions .activity-card', '#businessMinimap'].map(selector =>
    getComputedStyle(document.querySelector(selector)).borderTopWidth));
  const initial = await borders();
  assert.ok(initial.every(width => width === initial[0]));
  const probeWidth = initial[0] === '7px' ? '8px' : '7px';
  groups.global.values['--border-width'] = probeWidth;
  groups.global.values['--business-grid-step'] = '23px';
  groups.desktop.values['--chat-padding'] = '17px';
  Object.assign(groups.desktopTypography.values, {
    '--font-ui': 'serif', '--type-section-title': '19px', '--weight-emphasis': '575',
  });
  groups.compact.values['--chat-padding'] = '13px';
  // Substitute the generated stylesheet only in this browser document.
  await page.addStyleTag({content: renderDesignTokens(shared, groups)});
  assert.deepEqual(await borders(), [probeWidth, probeWidth, probeWidth]);
  assert.deepEqual(await titleStyles(), Array(3).fill(['serif', '19px', '575']));
  assert.equal(await page.$eval('.desktop-business-stage', stage => getComputedStyle(stage).backgroundSize), '23px 23px');
  const chatPadding = () => page.$eval(':root', node => getComputedStyle(node).getPropertyValue('--chat-padding').trim());
  assert.equal(await chatPadding(), '17px');
  await page.setViewport({width: 390, height: 844});
  await page.waitForFunction(() => matchMedia('(max-width: 52rem)').matches);
  await checkScrollbars(page, true);
  assert.equal(await chatPadding(), '13px');
  const [narrowChat, ...otherTitles] = await titleStyles();
  assert.deepEqual(narrowChat.slice(1), ['19px', '575']);
  assert.ok(otherTitles.every(([font, size, weight]) => font !== 'serif' && size !== '19px' && weight !== '575'));

  // The narrow popup must follow changes to desktop tokens, including when
  // its transcript is mounted outside the main Chat and Business containers.
  await page.setViewport({width: 600, height: 600});
  await page.evaluate(() => {
    document.documentElement.classList.add('extension-chat');
    const panel = document.querySelector('#businessSessionChat');
    document.querySelector('#shell').append(panel);
    panel.append(document.querySelector('#messageScroll'));
  });
  assert.equal(await chatPadding(), '17px');
  assert.deepEqual((await titleStyles())[0], ['serif', '19px', '575']);
  await checkScrollbars(page, false);

  await page.setViewport({width: 390, height: 844, isMobile: true, hasTouch: true});
  await page.goto('http://design.test/');
  await page.evaluate(() => {
    document.querySelector('#entry').hidden = true;
    document.querySelector('#shell').hidden = false;
    document.querySelector('#messageList').innerHTML = [
      '<li class="message" data-role="user"><div class="message-body"><div class="message-text">手机上阅读一段中文消息。</div></div></li>',
      '<li class="message message-progress" data-role="assistant"><div class="message-text">正在处理</div></li>',
      '<li class="message" data-role="assistant"><div class="message-text"><h2>回复标题</h2><p>回复正文与 <code>code</code></p></div></li>',
    ].join('');
    document.querySelector('#phoneActivityView').innerHTML =
      '<ol class="chat-turn-messages"><li class="chat-turn-message message-text"><h3>活动标题</h3>展开的对话</li></ol>';
    document.querySelector('#phoneBusinessCanvas').innerHTML =
      '<g class="bc-node"><text class="bc-title">业务名称</text><text class="bc-subtitle">状态</text></g>';
  });
  const phoneTitles = ['#messageList h2', '#phoneActivityView h3', '#phoneBusinessCanvas .bc-title'];
  const phoneBodies = ['[data-role="user"] .message-text', '.message-progress .message-text',
    '[data-role="assistant"]:last-child .message-text', '#phoneActivityView .chat-turn-message'];
  const stylesOf = (selectors, properties) => page.evaluate((selectors, properties) => selectors.map(selector => {
    const style = getComputedStyle(document.querySelector(selector));
    return properties.map(property => style[property]);
  }), selectors, properties);
  for (const [width, height] of [[320, 690], [390, 844], [896, 414]]) {
    await page.setViewport({width, height, isMobile: true, hasTouch: true});
    await checkScrollbars(page, true);
    assert.deepEqual(await stylesOf(phoneTitles, ['fontSize', 'fontWeight']),
      [['15px', '500'], ['15px', '500'], ['17px', '500']]);
    assert.deepEqual(await stylesOf(phoneBodies, ['fontSize', 'lineHeight']), phoneBodies.map(() => ['14px', '22.4px']));
    assert.deepEqual(await stylesOf(['#messageInput', '#chatSession', '#phoneBusinessCanvas .bc-subtitle'], ['fontSize']),
      [['16px'], ['13px'], ['14px']]);
    assert.equal(await page.$eval('html', el => el.scrollWidth), width, 'Chat should fit the touch viewport');
    assert.match((await stylesOf(['#messageList code'], ['fontFamily']))[0][0], /monospace/);
    for (const [font] of await stylesOf(phoneTitles, ['fontFamily'])) assert.match(font, /^"Noto Sans SC"/);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = '20px'; });
  assert.deepEqual(await stylesOf(['#messageInput', '.message-text', '#messageList h2'], ['fontSize']),
    [['20px'], ['17.5px'], ['18.75px']]);
  await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
  Object.assign(groups.mobileTypography.values, {'--type-section-title': '18px', '--weight-emphasis': '550', '--reading-leading': '1.75'});
  await page.addStyleTag({content: renderDesignTokens(shared, groups)});
  // Chat and expanded activity use the same reading styles as the desktop,
  // while the rest of the phone still uses its own control and canvas scale.
  assert.deepEqual(await stylesOf(phoneTitles, ['fontSize', 'fontWeight']),
    [['19px', '575'], ['19px', '575'], ['18px', '550']]);
  assert.deepEqual(await stylesOf(phoneBodies, ['lineHeight']), phoneBodies.map(() => ['22.4px']));

  groups.global.values['--chat-default-share'] = '58';
  groups.global.values['--activity-default-share'] = '63';
  assets.set('/styles.css', ['text/css', renderDesignTokens(shared, groups)]);
  for (const script of ['session-activity.js', 'call-queue.js', 'pickers.js', 'voice-recorder.js', 'app.js']) {
    assets.set('/' + script, ['text/javascript', await read('src/web/' + script)]);
  }
  const shares = () => page.evaluate(() => ['chatWidthSeparator', 'chatRailSeparator'].map(id =>
    document.getElementById(id).getAttribute('aria-valuenow')));
  await page.reload();
  assert.deepEqual(await shares(), ['58', '63']);
  await page.evaluate(() => localStorage.setItem('loom-chat-width-share', '49'));
  await page.reload();
  assert.deepEqual(await shares(), ['49', '63']);
  console.log('Cross-page tokens, responsive overrides, divider defaults and saved preferences verified.');
} finally {
  await browser.close();
}
