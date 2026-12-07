import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {chromiumPath} from '../../src/tools/chromium.mjs';
import {renderDesignTokens} from '../../workspace/design-system/render-tokens.mjs';

const root = new URL('../../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const [html, shared, business, json] = await Promise.all([
  read('src/web/index.html'), read('src/web/styles.css'), read('src/web/business.css'),
  read('workspace/design-system/tokens.json'),
]);
const {groups} = JSON.parse(json);
assert.equal(renderDesignTokens(shared, groups), shared);
const require = createRequire(new URL('runtime/mermaid/package.json', root));
const browser = await require('puppeteer-core').launch({executablePath: chromiumPath(), headless: true, pipe: true});
try {
  const page = await browser.newPage();
  await page.setViewport({width: 1280, height: 800});
  await page.setRequestInterception(true);
  const assets = new Map([['/', ['text/html', html]], ['/styles.css', ['text/css', shared]], ['/business.css', ['text/css', business]]]);
  page.on('request', request => {
    const asset = assets.get(new URL(request.url()).pathname);
    return asset ? request.respond({contentType: asset[0], body: asset[1]}) : request.abort();
  });
  await page.goto('http://design.test/');
  await page.evaluate(() => {
    // Activity cards are created by the session activity renderer once a session arrives.
    document.querySelector('#activitySessions').append(Object.assign(document.createElement('article'), {className: 'activity-card'}));
  });
  const borders = () => page.evaluate(() => ['#composer', '#activitySessions .activity-card', '#businessMinimap'].map(selector =>
    getComputedStyle(document.querySelector(selector)).borderTopWidth));
  const initial = await borders();
  assert.ok(initial.every(width => width === initial[0]));
  const probeWidth = initial[0] === '7px' ? '8px' : '7px';
  groups.global.values['--border-width'] = probeWidth;
  groups.global.values['--business-grid-step'] = '23px';
  groups.desktop.values['--chat-padding'] = '17px';
  groups.compact.values['--chat-padding'] = '13px';
  // Substitute the generated stylesheet only in this browser document.
  await page.addStyleTag({content: renderDesignTokens(shared, groups)});
  assert.deepEqual(await borders(), [probeWidth, probeWidth, probeWidth]);
  assert.equal(await page.$eval('.desktop-business-stage', stage => getComputedStyle(stage).backgroundSize), '23px 23px');
  const chatPadding = () => page.$eval(':root', node => getComputedStyle(node).getPropertyValue('--chat-padding').trim());
  assert.equal(await chatPadding(), '17px');
  await page.setViewport({width: 390, height: 844});
  await page.waitForFunction(() => matchMedia('(max-width: 52rem)').matches);
  assert.equal(await chatPadding(), '13px');

  groups.global.values['--chat-default-share'] = '58';
  groups.global.values['--activity-default-share'] = '63';
  assets.set('/styles.css', ['text/css', renderDesignTokens(shared, groups)]);
  assets.set('/app.js', ['text/javascript', await read('src/web/app.js')]);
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
