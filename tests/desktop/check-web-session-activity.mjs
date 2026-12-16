// Run with the bundled Node and Chromium browser used by the offline diagram renderer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createSessionRequestsFixture} from './web-session-requests-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(root, 'runtime/mermaid/package.json'));
const puppeteer = require('puppeteer-core');
const executablePath = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
  .filter(Boolean).flatMap(dir => ['Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe']
    .map(filename => path.join(dir, filename))).find(filename => fs.existsSync(filename));

async function assertNoTooltips(page) {
  const tips = await page.$$eval('body [title]:not([title=""]), [role="tooltip"], svg title', nodes =>
    nodes.filter(node => {
      if (node.closest('[hidden]')) return false;
      // The mode picker already names the selected modes when its label shows a count.
      if (node.id === 'conversationMode') {
        const selected = [...document.querySelectorAll('#modeOptions [aria-selected="true"]')];
        return node.title !== selected.map(option => option.dataset.label).join('、');
      }
      return true;
    }).map(node => node.id || node.className || node.tagName));
  assert.deepEqual(tips, [], 'Unexpected hover tips');
}

async function openPhoneSessionMenu(page) {
  if (await page.$('#chatSessionMenu[hidden] .composer-session-actions')) await page.click('#chatSession');
}

async function controlPaint(page, selector) {
  return page.$eval(selector, control => [control, ...control.querySelectorAll('*'), control.closest('.composer')].filter(Boolean).map(node => {
    const style = getComputedStyle(node);
    return [style.color, style.backgroundColor, style.borderColor, style.borderStyle, style.boxShadow,
      style.textShadow, style.textDecorationLine, style.opacity, style.transform, style.filter];
  }));
}

async function assertMouseFeedback(page, selector) {
  await page.mouse.move(0, 0);
  const rest = await controlPaint(page, selector);
  await page.hover(selector);
  const hovered = await controlPaint(page, selector);
  assert.notDeepEqual(hovered, rest, selector + ' should visibly respond to a mouse');
  await page.mouse.down();
  assert.deepEqual(await controlPaint(page, selector), hovered, selector + ' should stay highlighted while pressed');
  // Release outside the control so this visual check does not invoke its action.
  await page.mouse.move(0, 0);
  await page.mouse.up();
  assert.deepEqual(await controlPaint(page, selector), rest, selector + ' changes appearance after release');
}

const runningStatus = ' .chat-summary-status[data-state="running"]';
async function assertSpinnerGeometry(page, selector) {
  const result = await page.$eval(selector, status => {
    const [svg, duplicate] = status.querySelectorAll('svg.loom-loading-spinner');
    if (!svg || duplicate || svg.getAttribute('aria-hidden') !== 'true') return {validIcon: false};
    const [track, arc] = svg.querySelectorAll('circle');
    if (!track || !arc) return {circles: svg.querySelectorAll('circle').length};
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const [spin] = status.getAnimations({subtree: true});
    const slot = (status.matches('.chat-summary-status') ? status : svg).getBoundingClientRect();
    const radius = slot.width * 9 / 24;
    let frameError = 0, radiusError = 0;
    const offsets = [], priorTime = spin?.currentTime;
    spin?.pause();
    for (let phase = 0; phase < (spin ? 8 : 1); phase++) {
      if (spin) spin.currentTime = spin.effect.getTiming().duration * phase / 8;
      const box = svg.getBoundingClientRect();
      frameError = Math.max(frameError, Math.abs(box.width - slot.width), Math.abs(box.height - slot.width),
        Math.abs(box.left - slot.left), Math.abs(box.top - slot.top));
      for (const circle of [track, arc]) {
        const matrix = circle.getScreenCTM(), length = circle.getTotalLength();
        for (let i = 0; i < 8; i++) {
          const p = circle.getPointAtLength(length * i / 8).matrixTransform(matrix);
          const distance = Math.hypot(p.x - slot.left - slot.width / 2, p.y - slot.top - slot.height / 2);
          radiusError = Math.max(radiusError, Math.abs(distance - radius));
        }
      }
      offsets.push(parseFloat(getComputedStyle(arc).strokeDashoffset));
    }
    if (spin) {spin.currentTime = priorTime; spin.play();}
    return {frameError, radiusError, radius, reduce, moving: !!spin, offsets, cycle: arc.pathLength.baseVal,
      track: getComputedStyle(track).strokeDasharray, arc: getComputedStyle(arc).strokeDasharray};
  });
  assert.ok(result.radius > 2 && result.frameError < .2 && result.radiusError < .2,
    'The icon frame, track and highlight must stay concentric throughout the rotation: ' + JSON.stringify({selector, result}));
  assert.equal(result.track, 'none', 'Keep a complete stationary track behind the moving highlight');
  const [mark, gap] = result.arc.split(/[ ,]+/).map(parseFloat);
  assert.ok(mark > 0 && gap > 0 && Math.abs(2 * (mark + gap) - result.cycle) < .1,
    'Opposite sides of the circle should carry equal highlights: ' + JSON.stringify(result));
  assert.equal(result.moving, !result.reduce);
  const {offsets} = result;
  if (result.moving) {
    const step = (offsets.at(-1) - offsets[0]) / 7;
    assert.ok(Math.abs(Math.abs(step) - 12.5) < .1 && offsets.slice(1).every((offset, i) =>
      Math.abs(offset - offsets[i] - step) < .1), 'The highlight should travel evenly around one full circle: ' + offsets);
  }
}

async function assertActivityPreviewRevisions(page) {
  await page.click('#chatActivityToggle');
  const preview = '#chatActivitySummary .chat-activity-current';
  const rolls = await page.evaluateHandle(() => {
    const counter = {count: 0, statusCopies: 0};
    counter.observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node.classList?.contains('chat-activity-outgoing')) {
          counter.count++;
          if (node.querySelector('.chat-summary-status')) counter.statusCopies++;
        }
      }
    });
    counter.observer.observe(document.getElementById('chatActivitySummary'), {childList: true, subtree: true});
    return counter;
  });
  for (const [seq, kind, title] of [[1000, 'reasoning', '思考'], [1001, 'tool', 'runtime_eval']]) {
    const start = {seq, revision: seq, kind, title, status: 'running'};
    const before = await rolls.evaluate(counter => counter.count);
    await page.evaluate(item => activityFeed.send(item), start);
    await page.waitForFunction((selector, title) => {
      const node = document.querySelector(selector);
      return node.querySelector('.chat-summary-title')?.textContent === title && !!node.querySelector('[data-state="running"]');
    }, {}, preview, title);
    assert.equal(await rolls.evaluate(counter => counter.count), before + 1, 'A distinct live activity should roll in once');
    const current = await page.$(preview);
    await page.evaluate(item => activityFeed.send(item), {...start, revision: seq + 1, status: 'completed', durationMs: 123});
    await page.waitForFunction(selector =>
      document.querySelector(selector + ' .chat-summary-duration')?.textContent === '0.123 秒', {}, preview);
    assert.ok(await current.evaluate(node => node.isConnected && node.classList.contains('chat-activity-current')),
      'The running preview should show its own completion in place');
    assert.equal(await rolls.evaluate(counter => counter.count), before + 1, 'A revision must not start a second roll');
    await current.dispose();
  }
  assert.equal(await rolls.evaluate(counter => counter.statusCopies), 0, 'Only the activity title and type should roll out');
  await rolls.evaluate(counter => counter.observer.disconnect());
  await rolls.dispose();
}

async function assertNeutralChrome(page, selector) {
  const colors = await page.$$eval(selector, nodes => [...new Set(nodes.flatMap(node => {
    const style = getComputedStyle(node);
    return [style.color, style.backgroundColor, style.borderInlineEndColor];
  }))]);
  assert.ok(colors.length);
  for (const color of colors) {
    const channels = color.match(/[\d.]+/g)?.map(Number);
    assert.ok(channels && channels[0] === channels[1] && channels[1] === channels[2], color);
  }
}

async function assertRepositoryLink(page, phone = false) {
  const href = 'a[href="https://github.com/renjiyun06/loom"]';
  assert.equal(await page.$('#settingsDialog ' + href), null);
  const placement = await page.$eval((phone ? '#phoneChatHeader' : '.workspace-nav') + ' ' + href, (link, phone) => {
    const area = link.closest(phone ? '#phoneChatTools' : '.workspace-nav');
    const bounds = area.getBoundingClientRect(), box = link.getBoundingClientRect();
    const padding = getComputedStyle(area);
    const settings = document.querySelector('#openGlobalSettings').getBoundingClientRect();
    return {width: box.width, height: box.height, name: link.getAttribute('aria-label') || link.textContent,
      external: link.target === '_blank' && link.relList.contains('noopener'),
      reachable: link.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
      aligned: phone ? link.previousElementSibling?.id === 'openGlobalSettings' && settings.width >= 44 && settings.height >= 44 &&
        Math.abs(box.left - settings.right) <= 1 && Math.abs(bounds.right - box.right - parseFloat(padding.paddingRight)) <= 1 :
        bounds.left <= 1 && Math.abs(bounds.bottom - box.bottom - parseFloat(padding.paddingBottom)) <= 1};
  }, phone);
  assert.match(placement.name, /GitHub/i);
  assert.ok(placement.width > 0 && placement.height > 0 && placement.external && placement.reachable && placement.aligned,
    'The repository link should be accessible at the end of the ' + (phone ? 'phone header' : 'desktop sidebar') + ': ' + JSON.stringify(placement));
}

async function assertSharedIcons(page) {
  const problems = await page.evaluate(() => {
    const catalog = document.querySelector('.icon-library defs');
    const roots = [document, ...Array.from(document.querySelectorAll('template'), template => template.content)];
    const errors = [];
    for (const root of roots) {
      for (const use of root.querySelectorAll('use')) {
        const id = use.getAttribute('href')?.slice(1);
        if (!id || document.getElementById(id)?.parentElement !== catalog) errors.push(id || 'empty icon reference');
      }
      for (const svg of root.querySelectorAll('svg')) {
        if (svg.matches('.bc-lower-surface > .bc-depth-plane')) continue;
        if (svg.matches('.icon-library, .business-canvas, .business-minimap, .loom-loading-spinner') || svg.closest('#repoLink')) continue;
        if (!svg.querySelector(':scope > use')) errors.push(svg.outerHTML.slice(0, 100));
      }
    }
    return errors;
  });
  assert.deepEqual(problems, [], 'Web controls and their templates must reference the shared icon catalog');
}

async function assertChatTypography(page, container, phone = false) {
  const sizes = await page.$eval(container, root => {
    const size = selector => getComputedStyle(root.querySelector(selector)).fontSize;
    const message = '[data-id="fixture-57"] .message-text';
    return [size(message), size(message + ' h2'), size(message + ' h3'),
      size(message + ' h4'), size('.message-time'), size('textarea')];
  });
  const desktopChat = container === '#chat' && !phone;
  assert.deepEqual(sizes, ['14px', '15px', '15px', '15px', '12px', phone ? '16px' : '14px']);
  if (desktopChat) {
    const styles = await page.$eval(container, root => {
      const type = selector => {
        const style = getComputedStyle(root.querySelector(selector));
        return [style.fontSize, style.lineHeight, style.fontWeight];
      };
      return [type('textarea'), type('.message-text h3'), type('.rail-panel-title'),
        type('[data-id="fixture-57"] strong'), type('[data-id="fixture-57"] th'),
        type('#conversationMode'), type('.message-time'), type('#toolbarModel'),
        getComputedStyle(root.querySelector('.message-time')).fontVariantNumeric,
        getComputedStyle(root.querySelector('.message-text code')).fontFamily];
    });
    assert.deepEqual(styles, [['14px', '22.4px', '400'], ['15px', '22.5px', '500'], ['13px', '20px', '500'],
      ['14px', '22.4px', '500'], ['14px', '22.4px', '500'],
      ['13px', '20px', '400'], ['12px', '18px', '400'], ['12px', '18px', '400'], 'tabular-nums', 'Consolas, ui-monospace, monospace']);
  }
}

async function assertComposerLayout(page, phone = false) {
  await assertSharedIcons(page);
  await assertRepositoryLink(page, phone);
  await assertChatTypography(page, '#chat', phone);
  if (phone) await openPhoneSessionMenu(page);
  const reset = await page.$eval('#newConversation', button => {
    const icon = button.querySelector('svg');
    const {width, height} = button.getBoundingClientRect();
    return {text: button.innerText.trim(), icon: icon.checkVisibility(), label: button.getAttribute('aria-label'), width, height};
  });
  assert.equal(reset.label, '重置模型上下文');
  assert.equal(reset.text, '重置模型上下文');
  assert.equal(reset.icon, phone);
  if (phone) assert.ok(reset.width >= 44 && reset.height >= 44, JSON.stringify(reset));
  const controls = ['chatSession', 'toolbarModel', 'toolbarEffort', 'toolbarContext', 'toolbarWeekly', 'openSettings', 'newConversation'];
  const layout = await page.evaluate(ids => {
    const composer = document.getElementById('composer');
    const header = document.getElementById('phoneChatHeader');
    const inputRect = document.getElementById('messageInput').getBoundingClientRect();
    const scroll = document.getElementById('messageScroll').getBoundingClientRect();
    const compactControls = ids.map(id => {
      const control = document.getElementById(id);
      const rect = control.getBoundingClientRect();
      return {id, inside: composer.contains(control), inHeader: header.contains(control), inMenu: !!control.closest('#chatSessionMenu'),
        visible: rect.width > 0 && rect.height > 0,
        belowInput: rect.top >= inputRect.bottom - 1,
        inViewport: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
        reachable: control.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))};
    });
    const iconSize = id => {
      const {width, height} = document.querySelector('#' + id + ' > svg').getBoundingClientRect();
      return [width, height];
    };
    return {compactControls, width: document.documentElement.scrollWidth, viewport: innerWidth, scrollTop: scroll.top,
      attachment: iconSize('attachButton'), microphone: iconSize('recordButton'),
      headerBottom: header.getBoundingClientRect().bottom,
      headerHeight: header.getBoundingClientRect().height,
      bottomActions: ['sendButton', 'attachButton'].every(id => composer.contains(document.getElementById(id)))};
  }, controls);
  assert.ok(layout.width <= layout.viewport, 'The shell overflows horizontally');
  assert.ok(layout.bottomActions);
  assert.ok(layout.attachment.every(size => size > 0));
  assert.deepEqual(layout.microphone, layout.attachment, 'Chat microphone and attachment icons should be the same size');
  if (phone) {
    assert.equal(await page.$('#phoneChatHeader :is([href="#zhihu"], #openSettings, #newConversation)'), null);
    assert.equal(layout.headerHeight, 44, JSON.stringify(layout));
    assert.ok(Math.abs(layout.headerBottom - layout.scrollTop) <= 1,
      'Phone chat history should begin directly under the session header: ' + JSON.stringify(layout));
  } else {
    assert.ok(layout.headerHeight === 0 && layout.scrollTop <= 1, 'Desktop chat history starts at the top');
  }
  for (const control of layout.compactControls) {
    assert.ok(control.visible && control.inViewport, JSON.stringify(control));
    if (phone && ['openSettings', 'newConversation'].includes(control.id)) assert.ok(control.inMenu && control.inside && !control.inHeader, JSON.stringify(control));
    else assert.ok(control.inside && control.belowInput && !control.inHeader, JSON.stringify(control));
    if (['openSettings', 'newConversation'].includes(control.id)) assert.ok(control.reachable, control.id);
  }
  if (phone) await page.keyboard.press('Escape');
}

async function assertWhiteSurfaces(page) {
  const surfaces = await page.evaluate(() => {
    const selectors = ['body', '.entry', '.workspace-nav', '#messageScroll', '.chat-bottom', '#chatActivityRail',
      '#chatActivityToggle', '#chatActivityPanel', '.activity-page', '.activity-workspace'];
    return selectors.map(selector => {
      let node = document.querySelector(selector);
      while (node && getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)') node = node.parentElement;
      return [selector, node && getComputedStyle(node).backgroundColor];
    });
  });
  for (const [selector, color] of surfaces) assert.equal(color, 'rgb(255, 255, 255)', selector);
  const divider = await page.$eval('.workspace-nav', nav => {
    const style = getComputedStyle(nav);
    return [style.borderInlineEndWidth, style.borderInlineEndStyle, style.borderInlineEndColor];
  });
  assert.deepEqual(divider.slice(0, 2), ['1px', 'solid']);
  assert.notEqual(divider[2], 'rgb(255, 255, 255)');
  assert.equal(await page.$eval('#chat', chat => getComputedStyle(chat).borderInlineStartWidth), '0px');
}

async function assertActivityScrollContained(page) {
  const layout = await page.evaluate(() => {
    const root = document.scrollingElement;
    const transcript = document.querySelector('#chatActivityPanel .activity-transcript');
    const panel = document.getElementById('chatActivityPanel');
    const rail = document.getElementById('chatActivityRail');
    const history = document.getElementById('messageScroll');
    const previous = transcript.scrollTop;
    const historyTop = history.scrollTop;
    transcript.scrollTop = previous > 60 ? previous - 60 : previous + 60;
    const movement = Math.abs(previous - transcript.scrollTop);
    window.scrollTo(0, root.scrollHeight);
    const result = {rootHeight: root.scrollHeight, viewportHeight: root.clientHeight, rootTop: root.scrollTop,
      movement, panelTop: panel.scrollTop, railTop: rail.scrollTop, chatMovement: history.scrollTop - historyTop,
      overshoot: panel.getBoundingClientRect().bottom - innerHeight,
      scrollStyle: getComputedStyle(transcript).overflowY};
    transcript.scrollTop = previous;
    return result;
  });
  assert.ok(layout.rootHeight <= layout.viewportHeight + 1 && layout.overshoot <= 1,
    'Expanded activity must fit the viewport: ' + JSON.stringify(layout));
  assert.deepEqual([layout.rootTop, layout.panelTop, layout.railTop, layout.chatMovement], [0, 0, 0, 0]);
  assert.ok(layout.movement >= 59 && ['auto', 'scroll'].includes(layout.scrollStyle),
    'Only the activity transcript should scroll: ' + JSON.stringify(layout));
}

async function assertSingleLineActivities(page, longTool) {
  const layout = await page.$eval('#chatActivityPanel .activity-transcript', (transcript, tool) => {
    const rows = [...transcript.querySelectorAll('.chat-summary-row')];
    const overflow = [document.scrollingElement, transcript, ...rows].find(node => node.scrollWidth > node.clientWidth + 1);
    const badRows = rows.filter(row => {
      const cells = [row.querySelector('.activity-icon'), row.querySelector('.chat-summary-title'),
        ...row.querySelectorAll('.chat-summary-status:not(.sr-only), .chat-summary-duration:not([hidden])')];
      if (cells.some(cell => !cell)) return true;
      const boxes = cells.map(node => node.getBoundingClientRect());
      const bounds = row.getBoundingClientRect();
      const sameLine = Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom));
      return !sameLine || boxes.some((box, i) => !box.width || !box.height || box.left < bounds.left - 1 ||
        box.right > bounds.right + 1 || (i && box.left < boxes[i - 1].right - 1));
    }).map(row => row.closest('li').dataset.seq);
    const row = transcript.querySelector(`li[data-seq="${tool.seq}"] .chat-summary-row`);
    const title = row.querySelector('.chat-summary-title');
    const duration = row.querySelector('.chat-summary-duration');
    const range = document.createRange();
    range.selectNodeContents(duration);
    const rects = [...range.getClientRects()];
    const box = duration.getBoundingClientRect();
    return {overflow: overflow?.tagName, badRows, title: title.textContent, ellipsis: getComputedStyle(title).textOverflow,
      titleClipped: title.scrollWidth > title.clientWidth && getComputedStyle(title).overflowX === 'hidden',
      duration: duration.innerText, durationFits: rects.length === 1 && rects[0].width > 0 &&
        rects[0].left >= box.left - 1 && rects[0].right <= box.right + 1,
      hasTime: !!transcript.querySelector('time') || /\d{1,2}:\d{2}/.test(transcript.innerText)};
  }, longTool);
  assert.equal(layout.overflow, undefined, 'Activity rows, transcript and viewport must fit horizontally');
  assert.deepEqual(layout.badRows, [], 'Every activity should keep its icon, title and metadata together on one line');
  assert.equal(layout.title, longTool.title);
  assert.equal(layout.ellipsis, 'ellipsis');
  assert.ok(layout.titleClipped, 'The long tool name should use the space left by the metadata');
  assert.equal(layout.duration, '1.2 秒');
  assert.ok(layout.durationFits, 'The duration beside a clipped tool name must remain fully visible');
  assert.equal(layout.hasTime, false, 'Chat activity should omit wall-clock timestamps');
}

async function assertCompactRail(page) {
  const headers = await page.evaluate(() => {
    const rail = document.getElementById('chatActivityRail');
    const activity = document.getElementById('chatActivityToggle');
    const queue = document.getElementById('queueToggle');
    return {inside: rail.contains(queue) && rail.contains(activity), gap: queue.getBoundingClientRect().left - activity.getBoundingClientRect().right,
      expanded: [activity, queue].map(node => node.getAttribute('aria-expanded'))};
  });
  assert.ok(headers.inside && Math.abs(headers.gap) <= 3, 'Place both compact headers together at the top: ' + JSON.stringify(headers));
  assert.deepEqual(headers.expanded, ['false', 'false']);
}

async function assertScrollbars(page) {
  const failures = await page.$$eval('html, body, #messageScroll, #messageInput, .message-text pre, .activity-transcript, #settingsDialog, #imagePreviewContent', nodes =>
    nodes.filter(node => {
      const style = getComputedStyle(node);
      const bar = getComputedStyle(node, '::-webkit-scrollbar');
      if (matchMedia('(max-width: 52rem), (pointer: coarse) and (max-height: 32rem)').matches &&
          !document.documentElement.classList.contains('extension-chat')) {
        return style.scrollbarWidth !== 'none' || style.scrollbarGutter !== 'auto' ||
          bar.display !== 'none' || bar.width !== '0px' || bar.height !== '0px';
      }
      const thumb = getComputedStyle(node, '::-webkit-scrollbar-thumb');
      return style.scrollbarWidth !== 'auto' || style.scrollbarColor !== 'auto' ||
        bar.display === 'none' || bar.width !== '9px' || bar.height !== bar.width ||
        thumb.backgroundClip !== 'padding-box' || thumb.borderLeftWidth !== '3px';
    }).map(node => node.id || node.className || node.localName));
  assert.deepEqual(failures, [], 'Hide both scrollbar axes on phones and show slim desktop thumbs');
}

async function assertPhoneChatStaysAtBottom(page) {
  const launch = await page.evaluate(async () => {
    const s = document.querySelector('#messageScroll'), jump = document.querySelector('#jumpButton');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await frame();
    await frame();
    let flashed = !jump.hidden;
    const observer = new MutationObserver(() => { if (!jump.hidden) flashed = true; });
    observer.observe(jump, {attributeFilter:['hidden']});
    // Two layouts before the scroll event. The browser clamps scrollTop when
    // more space is available, then the composer takes that space back.
    const before = s.scrollTop;
    const footer = document.querySelector('#chat > .chat-bottom');
    footer.hidden = true;
    const clamped = before - s.scrollTop;
    footer.hidden = false;
    await frame();
    await frame();
    observer.disconnect();
    return {clamped, flashed, gap: s.scrollHeight - s.clientHeight - s.scrollTop};
  });
  assert.ok(launch.clamped > 64, JSON.stringify(launch));
  assert.ok(!launch.flashed && launch.gap <= 2, 'Opening the phone chat lost the latest message: ' + JSON.stringify(launch));
}

async function assertPhoneMessagesReachable(page, touch) {
  const history = '#messageScroll';
  const target = await page.$eval(history, scroll => {
    const viewport = scroll.getBoundingClientRect();
    for (const message of scroll.querySelectorAll('.message-body')) {
      const rect = message.getBoundingClientRect();
      const top = Math.max(rect.top, viewport.top);
      const bottom = Math.min(rect.bottom, viewport.bottom);
      if (bottom - top < 8) continue;
      const x = (rect.left + rect.right) / 2, y = (top + bottom) / 2;
      if (message.contains(document.elementFromPoint(x, y))) return {x, y, scrollTop: scroll.scrollTop};
    }
    return {};
  });
  assert.ok(Number.isFinite(target.x), 'Phone messages should be readable and reachable');
  const direction = target.scrollTop > 32 ? 1 : -1;
  await touch('touchStart', target.x, target.y);
  for (const delta of [15, 30, 48]) await touch('touchMove', target.x, target.y + direction * delta);
  await touch('touchEnd');
  await page.waitForFunction(previous => Math.abs(document.getElementById('messageScroll').scrollTop - previous) > 8, {}, target.scrollTop);
}

async function assertVoiceClock(page, selector, expected) {
  const layout = await page.$eval(selector, voice => {
    const player = voice.querySelector('.message-voice-player');
    const clock = player.querySelector('.message-voice-time');
    const range = document.createRange();
    range.selectNodeContents(clock);
    const text = range.getBoundingClientRect();
    const container = player.getBoundingClientRect();
    const controls = [player.querySelector('button.voice-play'), player.querySelector('input.voice-seek[type="range"]')];
    const bar = player.querySelector('.voice-controls').getBoundingClientRect();
    return {width:bar.width, height:bar.height, touch:matchMedia('(pointer: coarse)').matches,
      time: clock.innerText.trim(), outside: [...voice.children].filter(node => node !== player && node.checkVisibility()).map(n => n.innerText).join(' '),
      fits: text.width > 0 && text.left >= container.left - 1 && text.right <= container.right + 1 &&
        container.left >= 0 && container.right <= innerWidth + 1 && clock.scrollWidth <= clock.clientWidth + 1,
      inline: controls.every(control => {
        const rect = control.getBoundingClientRect();
        return rect.width > 0 && Math.min(text.bottom, rect.bottom) > Math.max(text.top, rect.top);
      }), nativeControls: player.querySelector('audio').controls};
  });
  assert.equal(layout.time, expected);
  assert.ok(layout.width <= 280 && layout.height <= (layout.touch ? 44 : 38), JSON.stringify(layout));
  assert.doesNotMatch(layout.outside, /总时长|\d+:\d{2}/, 'A recording must not repeat the total under the player');
  assert.ok(layout.fits && layout.inline && !layout.nativeControls, JSON.stringify(layout));
}

async function assertPhoneMessageMetadata(page, activeMessage, desktopAnimation) {
  const expected = [
    ['complete', '', []], ['active', '处理中...', ['cancel']], ['suspended', '等待继续', ['cancel']],
    ['queued', '等待处理', ['promote', 'cancel']], ['priority', '优先排队中', ['cancel']],
    ['short', '等待处理', ['promote', 'cancel']],
  ];
  const measure = id => page.$eval('[data-id="' + id + '-user"]', async row => {
    row.scrollIntoView({block: 'center'});
    // The scroll handler hides the jump-to-latest button when the last row comes into view.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const body = row.querySelector('.message-body').getBoundingClientRect();
    const time = row.querySelector('.message-time');
    const date = time.getBoundingClientRect();
    const state = row.querySelector('.message-state-label');
    const textTop = node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().top;
    };
    const actions = [...row.querySelectorAll('.message-action')].filter(node => !node.hidden).map(node => {
      const box = node.getBoundingClientRect();
      return {name: node.classList.contains('message-promote') ? 'promote' : 'cancel', height: box.height,
        textDecorationLine: getComputedStyle(node).textDecorationLine,
        reachable: !node.disabled && node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))};
    });
    return {gap: date.top - body.bottom, textGap: textTop(time) - body.bottom, right: date.right - body.right,
      status: state.checkVisibility() ? state.innerText : '', statusOffset: textTop(state) - textTop(time), date: time.textContent,
      spinners: state.querySelectorAll('.loom-loading-spinner').length, actions,
      animatedDots: state.querySelector('.processing-dots').getAnimations().length};
  });
  const reference = await measure('complete');
  assert.ok(reference.date && reference.gap >= 0 && reference.gap <= 8);
  const compareDate = (id, result) => {
    assert.equal(result.date, reference.date);
    assert.ok(Math.abs(result.right) <= 1, 'Date must stay aligned to the right edge of ' + id);
    assert.ok(Math.abs(result.gap - reference.gap) <= 1 && Math.abs(result.textGap - reference.textGap) <= 1,
      'Body-to-date spacing must match the completed message for ' + id + ': ' + JSON.stringify({reference, result}));
  };
  for (const [id, status, controls] of expected) {
    const result = await measure(id);
    compareDate(id, result);
    assert.equal(result.status, status);
    assert.equal(result.spinners, 0, 'Phone message status should show text without a loading icon');
    if (id !== 'active') assert.equal(result.animatedDots, 0, id + ' should have a stationary status');
    if (status) assert.ok(Math.abs(result.statusOffset) <= 2, 'Status text should align with its date: ' + JSON.stringify(result));
    assert.deepEqual(result.actions.map(item => item.name), controls);
    for (const action of result.actions) assert.equal(action.textDecorationLine, 'none', 'Phone message action: ' + action.name);
    assert.ok(result.actions.every(item => item.reachable && item.height >= 24), 'Phone message actions must remain tappable: ' + JSON.stringify(result));
  }
  const short = '[data-id="short-user"]';
  await page.tap(short + ' .message-promote');
  await page.waitForSelector(short + ' [role="alert"]:not([hidden])');
  await page.waitForFunction(selector => !document.querySelector(selector).disabled, {}, short + ' .message-promote');
  assert.ok(await page.$eval(short + ' [role="alert"]', error => error.getBoundingClientRect().height > parseFloat(getComputedStyle(error).lineHeight) * 1.5),
    'Exercise a status error that wraps across multiple lines');
  compareDate('wrapped action error', await measure('short'));
  const active = '[data-id="active-user"]';
  const assertActiveDots = async label => {
    const sample = await page.$eval(active, async row => {
      row.scrollIntoView({block: 'center'});
      const dots = row.querySelector('.processing-dots');
      const style = getComputedStyle(dots);
      const elements = [dots.previousElementSibling, dots, row.querySelector('.message-cancel'), row.querySelector('.message-time')];
      const positions = () => {
        const origin = row.getBoundingClientRect();
        return elements.flatMap(node => {
          const box = node.getBoundingClientRect();
          return [box.left - origin.left, box.top - origin.top, box.width, box.height];
        });
      };
      const initial = positions();
      const clips = new Set([style.clipPath]);
      const deadline = performance.now() + 1800;
      let maxShift = 0;
      while (dots.getAnimations().length && clips.size < 3 && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        clips.add(style.clipPath);
        positions().forEach((value, index) => {maxShift = Math.max(maxShift, Math.abs(value - initial[index]));});
      }
      return {animation: style.animation, clips: [...clips], maxShift};
    });
    assert.equal(sample.animation, desktopAnimation, label + ' should use the desktop dot animation');
    assert.ok(sample.clips.length >= 3 && sample.clips.every(clip => clip.startsWith('inset(')), label + ': ' + sample.clips);
    assert.ok(sample.maxShift <= 1, label + ' dot phases moved the footer by ' + sample.maxShift + 'px');
  };
  const assertReducedDots = async () => {
    await page.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
    assert.deepEqual(await page.$eval(active + ' .processing-dots', dots =>
      [dots.textContent, getComputedStyle(dots).clipPath, dots.getAnimations().length]), ['...', 'none', 0]);
    await page.emulateMediaFeatures([]);
  };
  await assertActiveDots('处理中');
  await assertReducedDots();
  for (const [stage, label] of [['preparing', '准备音频中'], ['uploading', '上传中'], ['transcribing', '转录中'],
    ['correcting', '纠正中'], ['corrected', '处理中']]) {
    activeMessage.audio = {state: stage};
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction((selector, label) => document.querySelector(selector)?.textContent === label + '...',
      {}, active + ' .message-state-label', label);
    assert.equal(await page.$(active + ' .loom-loading-spinner'), null);
    assert.equal(await page.$eval(active + ' .message-meta-details', node => node.innerText.replace(/\s/g, '')), label + '...取消');
    await assertActiveDots(label);
    if (stage === 'transcribing') await assertReducedDots();
  }
  await page.tap(active + ' .message-cancel');
  await page.waitForFunction(() => document.querySelector('[data-id="active-user"] .message-state-label').textContent === '已取消');
  assert.equal(await page.$(active + ' .loom-loading-spinner'), null);
  const cancelled = await measure('active');
  assert.equal(cancelled.animatedDots, 0);
  compareDate('cancelled', cancelled);
}

async function assertPhoneActivityCollapsed(page) {
  const visible = await page.$$eval('#navActivity, #activityPage, #navSessionRequests, #sessionRequestsPage, #chatActivityRail, #chatActivityToggle, #chatActivitySummary, #callQueue, #queueToggle, #queuePanel, #queueHeadlines, #queueCount, #chatRailSeparator',
    nodes => nodes.filter(node => node.checkVisibility()).map(node => node.id));
  assert.deepEqual(visible, [], 'The desktop rail, expanded history and queue should be absent on the phone');
  assert.doesNotMatch(await page.$eval('#composer', node => node.innerText), /调用队列|活动记录/);
  assert.equal(await page.$('::-p-aria(拖动调用队列上边缘，调整活动与队列高度[role="separator"])'), null);
  const chip = await page.$eval('#phoneActivityToggle', toggle => {
    const box = toggle.getBoundingClientRect();
    const input = document.querySelector('#messageInput').getBoundingClientRect();
    const title = document.querySelector('#phoneActivitySummary .chat-summary-title');
    const glyph = title?.parentElement.querySelector('.activity-icon svg');
    const centerY = node => {
      const {top, height} = node.getBoundingClientRect();
      return top + height / 2;
    };
    const content = document.getElementById('phoneActivityContent');
    const drawer = toggle.closest('#phoneActivityDrawer');
    const tabs = ['phoneActivityTab', 'phoneBusinessTab'].map(id => document.getElementById(id));
    const bounds = drawer.getBoundingClientRect();
    return {collapsed: toggle.getAttribute('aria-expanded') === 'false' && content?.inert && content.getBoundingClientRect().height <= 1,
      drawer: drawer.nextElementSibling?.contains(document.querySelector('#composer')) &&
        toggle.getAttribute('aria-controls') === 'phoneActivityContent composer' && content.getAttribute('role') === 'region',
      fullWidth: Math.abs(box.left - bounds.left) <= 1 && Math.abs(box.right - bounds.right) <= 1,
      hiddenTabs: tabs.every(tab => !tab.checkVisibility() && !tab.getClientRects().length),
      height: bounds.height, gap: input.top - bounds.bottom,
      iconOffset: glyph && centerY(glyph) - centerY(title),
      visible: box.width > 0 && box.left >= 0 && box.right <= innerWidth + 1 && title?.checkVisibility()};
  });
  assert.ok(chip.visible && chip.collapsed && chip.drawer && chip.fullWidth && chip.hiddenTabs && chip.height > 0 && chip.height <= 48 &&
    chip.gap >= -1 && chip.gap <= 24, 'Latest activity should occupy a single row just above the input: ' + JSON.stringify(chip));
  assert.ok(Math.abs(chip.iconOffset) <= 0.5, 'Activity glyph should align with the center of its title: ' + JSON.stringify(chip));
}

async function assertPhoneStatusLayout(page) {
  const layout = await page.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect();
    const footer = document.getElementById('sessionToolbar');
    const context = rect('toolbarContext'), weekly = footer.querySelector('.weekly-usage').getBoundingClientRect();
    const last = document.getElementById('toolbarFast').hidden ? rect('toolbarEffort') : rect('toolbarFast');
    return {noHeaderUsage: !document.querySelector('#phoneChatHeader :is(.context-usage, .weekly-usage)'),
      inFooter: ['chatSession','toolbarModel','toolbarEffort','toolbarContext','toolbarWeekly'].every(id => footer.contains(document.getElementById(id))),
      compactLabel: footer.querySelector('.context-usage .sr-only').getBoundingClientRect().width <= 1,
      contextGap: context.left - last.right, weeklyGap: weekly.left - context.right,
      endGap: footer.getBoundingClientRect().right - weekly.right,
      contextAligned: Math.abs(context.top - last.top) <= 3,
      weeklyWrapped: weekly.top >= context.bottom,
      text: footer.querySelector('.weekly-usage [aria-hidden]').innerText};
  });
  assert.ok(layout.noHeaderUsage && layout.inFooter && layout.compactLabel && layout.contextAligned, JSON.stringify(layout));
  assert.ok(layout.contextGap >= 0 && layout.contextGap <= 10 && (layout.weeklyWrapped || layout.weeklyGap >= 4) &&
    layout.endGap >= 0 && layout.endGap <= 8, JSON.stringify(layout));
  assert.equal(layout.text, 'weekly');
}

async function assertUsage(page, expected) {
  const usage = await page.$$eval('#toolbarContext, #toolbarWeekly', nodes => nodes.map(node => node.innerText));
  assert.deepEqual(usage, expected);
  const footer = await page.$eval('.composer-session', node => {
    const copy = node.cloneNode(true);
    copy.querySelectorAll('.sr-only').forEach(el => el.remove());
    return copy.textContent;
  });
  assert.doesNotMatch(footer, /上下文占用|本周剩余/);
  assert.match(footer, /weekly/);
  assert.doesNotMatch(footer, /[·•]/);
}

async function assertModelStatus(page, label, fastEnabled, phone = false) {
  const status = await page.$eval('.composer-model', group => {
    const fast = group.querySelector('#toolbarFast');
    const visible = group.cloneNode(true);
    visible.querySelectorAll('.sr-only, [hidden], .context-usage').forEach(node => node.remove());
    const usage = document.querySelector('.weekly-usage');
    const context = group.querySelector('#toolbarContext').getBoundingClientRect();
    const last = fast.hidden ? group.querySelector('#toolbarEffort') : fast;
    const modelRect = group.getBoundingClientRect();
    const usageRect = usage.getBoundingClientRect();
    const stacked = usageRect.top >= modelRect.bottom;
    const innerGaps = [group, usage].map(node => parseFloat(getComputedStyle(node)[stacked ? 'rowGap' : 'columnGap']));
    return {
      text: visible.textContent.trim().replace(/\s+/g, ' '),
      fastVisible: fast.getClientRects().length > 0,
      contextGap: context.left - last.getBoundingClientRect().right,
      weights: [...group.querySelectorAll('[id]')].map(node => getComputedStyle(node).fontWeight),
      assistiveLabels: [...group.querySelectorAll('.sr-only')].map(node => node.textContent.trim()),
      groupGap: stacked ? usageRect.top - modelRect.bottom : usageRect.left - modelRect.right,
      innerGap: Math.max(...innerGaps),
    };
  });
  assert.equal(status.text, [label, 'Ultra', ...(fastEnabled ? ['Fast'] : [])].join(' '));
  assert.equal(status.fastVisible, fastEnabled);
  assert.ok(status.weights.every(weight => weight === '400'), JSON.stringify(status.weights));
  assert.deepEqual(status.assistiveLabels, ['模型', '思考强度', '上下文占用']);
  assert.ok(status.contextGap >= 0 && status.contextGap <= 10, JSON.stringify(status));
  if (!phone) assert.ok(status.groupGap > status.innerGap, JSON.stringify(status));
}

const browser = await puppeteer.launch({executablePath, headless: true, pipe: true,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']});
async function verifyActivityCards(errors) {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({width: 1280, height: 760});
  const html = fs.readFileSync(path.join(root, 'src/web/index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  await page.setContent(html);
  await page.addStyleTag({path: path.join(root, 'src/web/styles.css')});
  await page.addStyleTag({path: path.join(root, 'src/web/scrollbars.css')});
  await page.$eval('#shell', shell => {shell.hidden = false;});
  assert.equal(await page.$eval('#toolbarFast', fast => fast.getClientRects().length), 0,
    'Fast must be absent before the first toolbar response');
  await page.addScriptTag({path: path.join(root, 'src/web/call-queue.js')});
  await page.addScriptTag({path: path.join(root, 'src/web/session-activity.js')});
  await page.addScriptTag({path: path.join(root, 'src/web/pickers.js')});
  await page.evaluate(() => {
    document.getElementById('entry').hidden = true;
    document.getElementById('shell').hidden = false;
    document.getElementById('chat').hidden = true;
    document.getElementById('activityPage').hidden = false;
    document.getElementById('navChat').removeAttribute('aria-current');
    document.getElementById('navActivity').setAttribute('aria-current', 'page');
    const fixture = window.fixture = {connections: 0, reads: [], held: null};
    const sessions = [
      {id: 'main', state: 'running', modelLabel: 'GPT-6.2-Astra', effort: 'ultra', fast: true, contextPercent: 37},
      {id: 'github-trending', state: 'idle', modelLabel: 'GPT-6.2-Sol', effort: 'medium', fast: false, contextPercent: 0},
      {id: 'empty', state: 'unbound'},
      {id: 'monthly-close', state: 'idle', modelLabel: 'Long model display name with an extended context window', effort: 'high'},
      {id: 'session-check', state: 'idle', modelLabel: 'GPT-6.2-Sol', effort: 'ultra', fast: false, contextPercent: 6},
    ];
    const workerId = n => 'worker-' + String(n).padStart(2, '0');
    for (let i = 0; i < 80; i++) sessions.push({id: workerId(i), state: 'idle'});
    const row = (seq, kind, fields) => ({seq, revision: seq, kind, title: kind, status: 'completed', ...fields});
    const onMain = (seq, kind, fields) => row(seq, kind, {turnId: 'main-current', turnStatus: 'running', ...fields});
    const initial = onMain(3, 'request', {text: '检查附件'});
    const progress = onMain(4, 'message', {phase: 'commentary', text: '正在核对附件。'});
    const tool = onMain(5, 'tool', {title: 'runtime_eval', status: 'running'});
    sessions[0].latestActivity = tool;
    const older = row(1, 'request', {turnId: 'main-earlier', turnStatus: 'completed', text: '上一次请求'});
    const olderReply = row(2, 'message', {turnId: 'main-earlier', turnStatus: 'completed', phase: 'final_answer', text: '上次已完成'});
    const mainItems = [initial, progress, tool];
    const resume = row(1, 'request', {turnId: 'report', turnStatus: 'completed', phase: 'callResume', text: '继续'});
    const report = row(2, 'message', {turnId: 'report', turnStatus: 'completed', phase: 'final_answer', text: '已收录 3 个项目。'});
    const cursorFor = items => {
      const last = items.at(-1);
      return last ? last.revision + '-' + last.seq : '0-0';
    };
    const pausedSessions = new Set();
    const api = async (endpoint, options) => {
      if (endpoint === 'session-pause') {
        const {session, paused} = JSON.parse(options.body);
        if (paused) pausedSessions.add(session); else pausedSessions.delete(session);
        return {paused};
      }
      if (endpoint === 'session-call-queues') return {empty: {paused: pausedSessions.has('empty'), current: null, waiting: []},
        main:{current:{id:'c', title:'核对附件'}, waiting:[{id:'n', title:'处理来信'}]}};
      const url = new URL(endpoint, 'https://fixture.invalid/api/');
      const id = url.searchParams.get('session');
      const after = url.searchParams.get('after');
      const before = url.searchParams.get('before');
      const limit = url.searchParams.get('limit');
      if (url.pathname !== '/api/chat-activity' || !sessions.some(session => session.id === id)) {
        throw Error('Unexpected activity endpoint ' + endpoint);
      }
      fixture.reads.push({id, after, before, limit});
      if (after !== null) {
        const [revision, seq] = after.split('-').map(Number);
        const available = id === 'main' ? mainItems : [];
        const items = available.filter(item => item.revision > revision || item.revision === revision && item.seq > seq);
        return {items, cursor: items.length ? cursorFor(items) : after, more: false};
      }
      if (fixture.held === id) await new Promise(resolve => {fixture.release = resolve;});
      if (before) {
        if (id !== 'main' || before !== '4') throw Error('Unexpected older page ' + endpoint);
        return {items: [older, olderReply, initial], context: [], turns: [], cursor: cursorFor(mainItems), nextBefore: null};
      }
      if (limit !== '25') throw Error('Unexpected recent page ' + endpoint);
      if (id === 'main') return {items: mainItems.slice(1), context: [initial],
        turns: [{id: 'main-current', prompt: initial.text, status: mainItems.at(-1).turnStatus}], cursor: cursorFor(mainItems), nextBefore: 4};
      if (id === 'github-trending') return {items: [report], turns: [{id: 'report', prompt: '查看今日榜单', status: 'completed'}],
        context: [resume], cursor: cursorFor([report]), nextBefore: null};
      const items = id === 'empty' ? [] : [row(1, 'message', {turnId: id, turnStatus: 'completed', phase: 'final_answer', text: id + ' 已完成'})];
      return {items, turns: [], context: [], cursor: cursorFor(items), nextBefore: null};
    };
    fixture.send = (type, value) => {
      const bytes = new TextEncoder().encode('event: ' + type + '\r\ndata: ' + JSON.stringify(value) + '\r\n\r\n');
      // Split both SSE framing and multibyte text across arbitrary network reads.
      for (let i = 0; i < bytes.length; i += 53) fixture.stream.enqueue(bytes.slice(i, i + 53));
    };
    fixture.notify = (id, changes = {}) => {
      const session = sessions.find(session => session.id === id);
      Object.assign(session, changes);
      fixture.send('session', session);
    };
    fixture.finish = () => {
      mainItems.push(onMain(6, 'message', {turnStatus: 'completed', phase: 'final_answer', text: '附件已核对。<img data-injected>'}));
      fixture.notify('main', {state: 'idle', contextPercent: 42});
    };
    const openOverview = async signal => {
      fixture.connections++;
      return new Response(new ReadableStream({start(controller) {
        fixture.stream = controller;
        fixture.send('snapshot', {sessions});
        signal.addEventListener('abort', () => {try {controller.close();} catch {}}, {once: true});
      }}));
    };
    fixture.activity = LoomSessionActivity.create({api, openOverview,
      renderReply(node, value) {node.textContent = value; node.dataset.renderedReply = 'true';},
      onUnauthorized() {throw Error('unexpected expiry');}});
    fixture.activity.show();
  });
  {
    const card = id => '.activity-card[data-session="' + id + '"]';
    const switcher = id => card(id) + ' .activity-card-section-toggle';
    const heading = id => card(id) + ' .activity-card-heading';
    const visibleRows = id => page.$$eval(card(id) + ' .chat-turn-message:not([hidden])', nodes =>
      nodes.map(node => [node.dataset.side, node.dataset.phase || '', node.innerText]));
    const toggle = id => page.$eval(switcher(id), node => node.click());
    const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const settings = id => page.$eval(heading(id), node =>
      ['model', 'effort', 'fast', 'context'].map(field => {
        const label = node.querySelector('.session-' + field);
        return label.getClientRects().length ? label.textContent : '';
      }));
    await page.waitForSelector(switcher('worker-79'));
    const control = card('empty') + ' .session-pause';
    await page.waitForSelector(control + ':enabled');
    assert.deepEqual(await page.$$eval(card('empty') + ' button:enabled', buttons =>
      buttons.filter(b => b.getClientRects().length).map(b => b.className)),
    ['quiet session-pause', 'queue-toggle', 'activity-card-section-toggle']);
    await page.click(heading('empty'));
    await page.click(control);
    await page.waitForSelector(control + '[aria-label="继续empty 会话"]');
    await assertSharedIcons(page);
    assert.equal(await page.$eval(switcher('empty'), n => n.getAttribute('aria-expanded')), 'false');
    assert.equal(await page.$eval(card('main') + ' .session-pause', n => n.textContent), '暂停');
    await page.click(control);
    await page.waitForSelector(control + '[aria-label="暂停empty 会话"]');
    const preview = id => card(id) + ' .activity-card-preview';
    assert.equal(await page.$eval(preview('main') + ' .chat-summary-title', n => n.textContent), 'runtime_eval');
    assert.equal(await page.$eval(preview('empty'), n => n.innerText), '暂无活动记录');
    await page.evaluate(() => fixture.notify('github-trending', {latestActivity: {seq:1, kind:'file', title:'修改文件', status:'completed', durationMs:900}}));
    await page.waitForSelector(preview('github-trending') + ' .chat-summary-duration');
    const queueToggle = card('main') + ' .queue-toggle';
    await page.waitForFunction(sel => document.querySelector(sel).innerText.includes('核对附件'), {}, queueToggle);
    assert.ok(!(await page.$eval(queueToggle, node => node.innerText)).includes('处理来信'));
    assert.equal(await page.$eval(card('empty') + ' .queue-headlines', node => node.textContent), '');
    await page.click(queueToggle);
    await page.waitForSelector(card('main') + ' .queue-panel li:nth-child(2)', {visible:true});
    assert.equal(await page.$eval(switcher('main'), node => node.getAttribute('aria-expanded')), 'false');
    await page.click(queueToggle);
    await assertMouseFeedback(page, switcher('main'));
    assert.deepEqual(await page.evaluate(() => fixture.reads), [], 'Collapsed cards must load only the shared overview');
    assert.equal(await page.$$eval('.activity-card-section-toggle[aria-expanded="false"]', nodes => nodes.length), 85);
    assert.deepEqual(await settings('main'), ['GPT-6.2-Astra', 'Ultra', 'Fast', '上下文 37%']);
    assert.deepEqual(await settings('github-trending'), ['GPT-6.2-Sol', 'Medium', '', '上下文 0%']);
    assert.equal(await page.$eval(card('github-trending') + ' .session-name', n => n.textContent), 'github-trending');
    assert.deepEqual(await settings('empty'), ['', '', '', '上下文 —']);
    assert.equal(await page.$eval(card('empty') + ' .session-state', n => n.textContent), '未绑定');
    assert.equal(await page.$('#activityPage :is(textarea, input, [contenteditable="true"], .activity-preview)'), null);
    await assertNoTooltips(page);
    await assertNeutralChrome(page, '.activity-card');

    const cdp = await page.createCDPSession();
    for (const [width, columns] of [[1680, 4], [1280, 4], [1258, 4], [850, 3]]) {
      await page.setViewport({width, height: 760});
      await settle();
      const metrics = await page.$$eval('.activity-card', cards => {
        const boxes = cards.map(node => node.getBoundingClientRect());
        const widths = [...new Set(boxes.map(box => box.left))];
        const main = cards.find(card => card.dataset.session === 'main');
        const header = main.querySelector('.activity-card-header');
        const fields = ['.session-name', '.session-model', '.session-effort', '.session-fast', '.session-context'].map(sel => {
          const {left, right, top, bottom, width} = header.querySelector(sel).getBoundingClientRect();
          return {left, right, center: (top + bottom) / 2, width};
        });
        const nameText = document.createRange();
        nameText.selectNodeContents(header.querySelector('.session-name'));
        const nameToModel = fields[1].left - nameText.getBoundingClientRect().right;
        const edge = header.getBoundingClientRect();
        const leftInset = header.querySelector('.session-state').getBoundingClientRect().left - edge.left;
        const centers = [...main.querySelectorAll('.session-pause, .activity-card-chevron')].map(node => {
          const box = node.getBoundingClientRect();
          return (box.left + box.right) / 2;
        });
        return {columns: widths.length, right: Math.max(...boxes.map(box => box.right)), fields, nameToModel, leftInset, centers, rightInset: edge.right - centers[0], header: header.offsetHeight,
          card: header.closest('.activity-card').offsetHeight, overflow: document.documentElement.scrollWidth - innerWidth};
      });
      assert.equal(metrics.columns, columns, 'Columns at ' + width);
      assert.ok(metrics.nameToModel <= 8, 'Model should sit next to the session name at ' + width);
      assert.ok(Math.min(metrics.leftInset, metrics.rightInset) >= 10, 'Inset the state dot and pause icon at ' + width);
      assert.equal(metrics.centers.length, 3);
      assert.ok(Math.max(...metrics.centers) - Math.min(...metrics.centers) < 1, 'Align pause and both disclosures at ' + width + ': ' + metrics.centers);
      assert.ok(metrics.right <= width && metrics.overflow <= 0, 'Cards overflow at ' + width);
      assert.ok(metrics.card > metrics.header && metrics.card < metrics.header + 90, 'Two compact disclosures below the header');
      assert.ok(metrics.fields.every((field, i) => field.width > 0 && Math.abs(field.center - metrics.fields[0].center) < 3 &&
        (!i || field.left >= metrics.fields[i - 1].right - 1)), 'Header should read on one line at ' + width + ': ' + JSON.stringify(metrics.fields));
      if (width === 1258 || width === 1280) {
        for (const id of ['main', 'session-check']) {
          const clipped = await page.$eval(heading(id), heading => {
            const range = document.createRange();
            return ['name', 'model', 'effort', 'fast', 'context-value'].flatMap(field => {
              const node = heading.querySelector('.session-' + field);
              if (node.hidden) return [];
              range.selectNodeContents(node);
              const content = range.getBoundingClientRect();
              const box = node.getBoundingClientRect();
              return content.width === 0 || content.left < box.left - .5 || content.right > box.right + .5 ? [{field, required: content.width, available: box.width}] : [];
            });
          });
          assert.deepEqual(clipped, [], id + ' has clipped fields at ' + width);
        }
        const {nodes} = await cdp.send('Accessibility.getFullAXTree');
        const labels = nodes.filter(node => node.role.value === 'heading').map(node => node.name.value);
        assert.ok(labels.some(text => /\bmain\b.*上下文\s*37%/.test(text)), 'Compact cards must announce context usage');
      }
    }
    await cdp.detach();
    await page.setViewport({width: 1280, height: 760});
    await settle();
    await page.evaluate(() => fixture.notify('github-trending', {effort: 'high'}));
    await page.waitForFunction(selector => document.querySelector(selector).textContent === 'High', {}, card('github-trending') + ' .session-effort');
    assert.deepEqual(await page.evaluate(() => fixture.reads), [], 'Metadata updates must not fetch closed histories');
    await page.click(switcher('main'));
    assert.equal(await page.$eval(queueToggle, node => node.getAttribute('aria-expanded')), 'false');
    await page.click(queueToggle);
    await page.focus(switcher('main'));
    await page.keyboard.press('Escape');
    assert.equal(await page.$eval(queueToggle, node => node.getAttribute('aria-expanded')), 'true');
    assert.equal(await page.$eval(switcher('main'), node => document.activeElement === node), true);
    await page.click(queueToggle);
    await page.click(switcher('main'));
    await page.waitForSelector(card('main') + ' .chat-turn-live:not([hidden]) .chat-summary-title');
    assert.equal(await page.$eval(card('main') + ' .chat-turn-live .chat-summary-title', n => n.textContent), 'runtime_eval');
    await assertSpinnerGeometry(page, card('main') + ' .chat-turn-live' + runningStatus);
    assert.deepEqual(await visibleRows('main'), [['incoming', '', '检查附件'], ['outgoing', 'commentary', '正在核对附件。']]);
    await page.focus(switcher('github-trending'));
    await page.keyboard.press('Space');
    await page.waitForSelector(card('github-trending') + ' [data-rendered-reply]');
    assert.deepEqual(await visibleRows('github-trending'), [['incoming', '', '查看今日榜单'],
      ['incoming', 'callResume', '继续'], ['outgoing', 'final_answer', '已收录 3 个项目。']]);
    assert.equal(await page.$$eval('.activity-card[data-expanded="true"]', cards => cards.length), 2);
    assert.equal(await page.$eval(card('github-trending') + ' .chat-turn-live', n => n.hidden), true);
    await page.click(card('main') + ' .activity-more');
    await page.waitForSelector(card('main') + ' [data-turn-id="main-earlier"]');
    assert.deepEqual(await page.$$eval(card('main') + ' .chat-turn', nodes => nodes.map(n => n.dataset.turnId)), ['main-earlier', 'main-current']);
    assert.deepEqual((await visibleRows('main')).map(r => r[2]), ['上一次请求', '上次已完成', '检查附件', '正在核对附件。']);
    assert.equal(await page.$eval(card('main') + ' .activity-more', n => n.hidden), true);
    await page.evaluate(() => fixture.finish());
    await page.waitForSelector(card('main') + ' [data-turn-id="main-current"] [data-phase="final_answer"]');
    assert.equal(await page.$eval(card('main') + ' .chat-turn-live', n => n.hidden), true);
    assert.deepEqual((await visibleRows('main')).at(-1), ['outgoing', 'final_answer', '附件已核对。<img data-injected>']);
    assert.equal(await page.$('[data-injected]'), null);
    assert.deepEqual(await settings('main'), ['GPT-6.2-Astra', 'Ultra', 'Fast', '上下文 42%']);
    assert.deepEqual(await settings('github-trending'), ['GPT-6.2-Sol', 'High', '', '上下文 0%']);
    const reads = await page.evaluate(() => fixture.reads);
    assert.deepEqual(reads.filter(r => r.limit).map(r => r.id), ['main', 'main', 'github-trending']);
    assert.deepEqual(reads.filter(r => r.before).map(r => [r.id, r.before]), [['main', '4']]);
    assert.ok(reads.some(r => r.id === 'main' && r.after === '5-5'));
    await page.evaluate(() => fixture.stream.close());
    await page.waitForFunction(() => fixture.connections === 2 && fixture.reads.some(r => r.id === 'main' && r.after === '6-6'));
    await toggle('main');
    await toggle('github-trending');
    await toggle('empty');
    await page.waitForFunction(selector => document.querySelector(selector).innerText.includes('还没有活动记录'), {}, card('empty'));
    await toggle('empty');

    // Emulate a delayed history response while scrolled well below the first row.
    await page.setViewport({width: 1280, height: 540});
    await settle();
    const target = card('worker-40');
    const neighbor = card('worker-41');
    await page.$eval(target, n => n.scrollIntoView({block: 'center'}));
    await page.evaluate(() => {fixture.held = 'worker-40';});
    const position = () => page.evaluate((target, neighbor) => {
      const rect = document.querySelector(target).getBoundingClientRect();
      return {top: rect.top, height: rect.height, neighbor: document.querySelector(neighbor).getBoundingClientRect().top,
        scroll: document.querySelector('.activity-workspace').scrollTop};
    }, target, neighbor);
    const compact = await position();
    assert.ok(compact.scroll > 0, 'The board must be scrolled before toggling the card');
    await toggle('worker-40');
    await page.waitForFunction(() => typeof fixture.release === 'function');
    await settle();
    const pending = await position();
    await page.evaluate(() => fixture.release());
    await page.waitForSelector(target + ' [data-rendered-reply]');
    await settle();
    const expanded = await position();
    assert.ok(expanded.height > compact.height);
    for (const p of [pending, expanded]) {
      for (const prop of ['top', 'neighbor', 'scroll']) {
        assert.ok(Math.abs(p[prop] - compact[prop]) <= 2, 'Expansion changed ' + prop + ': ' + JSON.stringify({compact, p}));
      }
    }
    await toggle('worker-40');
    await settle();
    assert.deepEqual(await position(), compact);
    // Closing during a request discards the stale result, including when reopening other cards.
    await page.evaluate(() => {fixture.held = 'worker-41'; fixture.release = undefined;});
    await toggle('worker-41');
    await page.waitForFunction(() => typeof fixture.release === 'function');
    await toggle('worker-41');
    await page.evaluate(() => fixture.release());
    await settle();
    assert.equal(await page.$(neighbor + ' .chat-turn'), null);
    assert.equal(await page.$eval(neighbor, n => n.dataset.expanded), 'false');
    await page.focus(switcher('worker-79'));
    assert.ok(await page.$eval(switcher('worker-79'), n => {
      const rect = n.getBoundingClientRect();
      return document.activeElement === n && rect.top >= 0 && rect.bottom <= innerHeight + 1;
    }));
    await page.evaluate(() => fixture.activity.reset());
    assert.equal(await page.$$eval('#activitySessions > *', nodes => nodes.length), 0);
  }
  await page.close();
}

function businessFixture(pathname, params) {
  if (pathname === '/api/artifacts') return {artifacts: params.get('project') === 'chord' ?
    [{id:'lesson', title:'几何课件', version:1}] : []};
  const createdAt = '2026-12-01T10:30:00.000Z';
  if (pathname === '/api/business/sources') {
    const channel = (total, pending) => ({ready: true, total, pending, latestAt: createdAt});
    return {indexActivity:{running:1}, channels: {web: channel(123456789, 9876543), mail: channel(24, 2), weixin: channel(13, 0)},
      inventory: {projects: [{id: 'chord', name: '几何课程', sessionIds: ['cedar'], messageCount: 3,
        artifactCount: 1, materialCount: 1, materialNames: ['练习样稿.pdf'], materials:[{id:'exercise',name:'练习样稿.pdf'}],
        snapshot: {generatedAt: createdAt, firstSequence: 1, lastSequence: 3, turnCount: 3}},
        {id: 'new-project', name: '新项目', sessionIds: [], messageCount: 0, materialCount: 0, snapshot: null}], programs: [
        {id:'joke', name:'LoomJoke 讲个笑话', phase:'ready', action:'joke', description:'讲个笑话。'},
        {id:'voice', name:'录音转录', phase:'ready', description:'处理录音。'},
        {id:'session-browser', name:'会话浏览器', phase:'ready', description:'登记并启动会话浏览器。'},
        ...['material-index', 'github-trending', 'project-artifact', 'project-snapshot', 'post-message', 'session-requests']
          .map(id => ({id, name:id, phase:'ready'})),
        {id:'mobius-reader', name:'Möbius 工作环境', phase:'ready', receiver:'LoomMobiusReader', selector:'read:'},
      ], schedules: []}};
  }
  if (pathname === '/api/business/mobius') {
    const owner = params.get('account'), op = params.get('operation');
    const id = owner === 'klein' ? 'mobius' : 'nry';
    const name = owner === 'klein' ? 'Möbius' : '纽瑞优';
    if (op === 'projects') return {items:[{id,name}],total:1};
    if (params.get('project') !== id) throw new Error('Project does not belong to the selected account');
    if (op === 'project') return {id,name,defaultAreaId:'docs',areas:[{id:'docs',label:'文档'},{id:'issues',label:'问题'}]};
    if (op === 'docs') return {items:[{id:'notes',title:name + '说明'}],total:1};
    if (op === 'document') return {id:'notes',text:name + '正文',length:5};
    if (op === 'issues') return {items:[],total:0};
  }
  if (pathname === '/api/business/material-index') {
    if (params.get('view') === 'quota') return {status:'ready', pagesLeft:0, pagesUsed:1000,
      filesLeft:4994, filesAllowed:5000, checkedAt:Date.now()/1000};
    if (params.get('view') === 'search') {
      return {hits:params.get('q') === '圆幂' && params.get('project') === 'chord' ?
        [{kind:'source', entry:'page15', project:'chord', title:'练习样稿.pdf', pdfPage:15, snippet:'圆幂定理'}] : [], more:false};
    }
    if (params.get('view') === 'entry') return {title:'练习样稿.pdf', pdfPage:15, text:'圆幂的原文', sources:[]};
    return {documents:[{id:'doc', project:'chord', material:'mat1', name:'练习样稿.pdf', units:2, pages:[[15,16]], sessions:['cedar']}],
      notes:[], jobs:[{project:'chord', name:'长文档.pdf', session:'main', first_page:1, last_page:100, indexed:25,
        state:'running', detail:'正在解析'}]};
  }
  if (pathname === '/api/business/material-description' && params.get('material') === 'exercise' && params.get('project') === 'chord') {
    return {entry:{name:'README.md',previewable:true,url:'/description-fixture'}};
  }
  if (pathname === '/api/business/project-snapshot') {
    return {snapshot: params.get('project') === 'chord' ? {generatedAt: createdAt, turnCount: 3,
      coverageByChat:{main:{turnCount:2,firstSequence:1,lastSequence:3},cedar:{turnCount:1,firstSequence:1,lastSequence:1}},
      text: '# 教学目标\n\n准备**平面几何**讲义。\n\n' + '备课记录。\n\n'.repeat(55)} : null};
  }
  if (pathname === '/api/business/handoffs') {
    const id = 'fixture-card', from = 'main', to = 'cedar';
    const events = ['submitted','workStarted','result','returnStarted','acknowledged'].map((kind, i) => ({
      key: id + '/' + kind, requestId: id, kind, from, to, at: new Date(Date.parse(createdAt) + i * 1000).toISOString(),
      outcome: i >= 2 ? 'succeeded' : null,
    }));
    return {recent: [{id, from, to, state: 'delivered', outcome: 'succeeded', hasResult: true, acknowledged: true,
      createdAt, updatedAt: events.at(-1).at, requestPreview: '核对样稿编号', events}],
      events: [], cursor: '5', hasMore: false};
  }
}

async function verifyProjectReminders(page, origin) {
  let saved = ['核对原稿'];
  for (const [width, height] of [[1280,760], [390,844], [320,640]]) {
    const phone = width < 800;
    const canvas = phone ? '#phoneBusinessCanvas' : '#businessCanvas';
    const press = selector => phone ? page.tap(selector) : page.click(selector);
    const folder = canvas + ' [data-node-id="project:chord"]';
    const other = canvas + ' [data-node-id="project:new-project"]';
    const tab = ' [role="tab"]:nth-child(4)';
    const panel = folder + ' .bc-reminders';
    const rows = panel + ' .bc-reminder-list li';
    const input = panel + ' textarea';
    const save = panel + ' .primary';
    const texts = () => page.$$eval(rows + ' span', nodes => nodes.map(n => n.textContent));
    async function openProject(card, scope) {
      if (!phone) await page.click('#businessFit');
      await press(card + ' .bc-reader-toggle');
      assert.deepEqual(await page.$$eval(card + ' [role="tab"]', nodes => nodes.map(n => n.textContent)),
        ['制品', '资料', '快照', '提醒']);
      await press(card + tab);
      await page.waitForSelector(card + ' .bc-reminder-add:enabled', {visible:true});
      assert.equal(await page.$eval(card + ' .bc-reminder-scope', n => n.textContent), scope);
      assert.ok(await page.$eval(card, node => {
        const active = node.querySelector('[role="tab"][aria-selected="true"]');
        const editor = node.querySelector('.bc-reminders');
        return active.getAttribute('aria-controls') === editor.id && editor.getAttribute('aria-labelledby') === active.id &&
          node.querySelectorAll('[role="tabpanel"]:not([hidden])').length === 1;
      }));
    }
    async function commit(button, expected) {
      await press(button);
      await page.waitForSelector(panel + ' form', {hidden:true});
      assert.deepEqual(await texts(), expected);
      saved = expected;
    }
    async function editLast() {
      const button = rows + ':last-child button';
      assert.ok(await page.$eval(button, node => {
        node.scrollIntoView({block:'nearest'});
        const r = node.getBoundingClientRect();
        return node === document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      }), 'Last reminder edit button obscured at width ' + width);
      await press(button);
      await page.waitForSelector(input, {visible:true});
    }
    await page.setViewport({width, height, hasTouch:phone, isMobile:phone});
    await page.goto(origin + '?width=' + width + '#business');
    await page.waitForSelector(folder + ' .bc-reader-toggle', {visible:true});
    await openProject(folder, '下次调用时提醒 cedar。');
    await assertScrollbars(page);
    assert.deepEqual(await texts(), saved);
    await press(panel + ' .bc-reminder-add');
    const note = '校对第 ' + width + ' 页';
    await page.type(input, note + '\n临时提醒');
    assert.ok(await page.$eval(folder, (node, phone) => {
      const editor = node.querySelector('.bc-reminders'), tabs = node.querySelector('[role="tablist"]');
      const field = editor.querySelector('textarea').getBoundingClientRect();
      return editor.scrollWidth <= editor.clientWidth + 1 && tabs.scrollWidth <= tabs.clientWidth + 1 &&
        field.left >= 0 && field.right <= innerWidth && field.width > (phone ? 220 : 100);
    }, phone), 'The project reminder editor and its tabs fit at width ' + width);
    await press(folder + ' [role="tab"]:nth-child(2)');
    await page.waitForSelector(folder + ' [data-material="exercise"]', {visible:true});
    await press(folder + tab);
    assert.equal(await page.$eval(input, n => n.value), note + '\n临时提醒');
    await commit(save, [...saved, note, '临时提醒']);
    await editLast();
    assert.equal(await page.$eval(input, n => n.value), '临时提醒');
    await page.keyboard.press('End');
    await page.type(input, '已修改');
    await commit(save, [...saved.slice(0, -1), '临时提醒已修改']);
    await editLast();
    await commit(panel + ' .bc-reminder-remove', saved.slice(0, -1));
    if (!phone) {
      await press(rows + ':first-child button');
      await page.keyboard.press('End');
      await page.type(input, '草稿');
      const status = await page.evaluate(async () => (await fetch('/api/business/project-reminders?project=chord', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:4, items:['另一个窗口']})
      })).status);
      assert.equal(status, 200);
      await press(save);
      await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('草稿已保留'), {}, panel);
      assert.deepEqual(await texts(), ['另一个窗口']);
      assert.equal(await page.$eval(input, n => n.value), '核对原稿草稿');
      assert.ok(await page.$eval(save, n => n.disabled));
      await press(panel + ' .bc-reminder-add');
      await commit(save, ['另一个窗口', '核对原稿草稿']);
    }
    await press(folder + tab);
    await page.waitForSelector(panel, {hidden:true});
    await openProject(other, '暂无关联会话。可以先保存提醒，关联后生效。');
    if (!phone) {
      await page.waitForSelector(other + ' .bc-reminder-empty', {visible:true});
      await press(other + ' .bc-reminder-add');
      await page.type(other + ' textarea', '新项目专用');
      await press(other + ' .primary');
      await page.waitForSelector(other + ' form', {hidden:true});
    }
    assert.deepEqual(await page.$$eval(other + ' li span', nodes => nodes.map(n => n.textContent)), ['新项目专用']);
    await press(other + tab);
    const global = canvas + ' [data-node-id="global-reminders"]';
    if (!phone) await page.click('#businessFit');
    await press(global + ' .bc-reader-toggle');
    await page.waitForSelector(global + ' li button:enabled', {visible:true});
    await press(global + ' li button');
    assert.equal(await page.$eval(global + ' textarea', n => n.value), 'Previously saved');
    await page.type(global + ' textarea', ' draft');
    await press(global + ' form .quiet');
    assert.equal(await page.$eval(global + ' li span', n => n.textContent), 'Previously saved');
    await press(global + ' .bc-reader-toggle');
  }
}

async function verifyWorldCallMetrics(page, origin) {
  for (const [width, height, selector] of [[1280,760,'#businessCanvas'],[390,844,'#phoneBusinessCanvas']]) {
    const phone = width === 390;
    await page.setViewport({width, height, hasTouch:phone, isMobile:phone});
    await page.goto(origin + '#business');
    await page.waitForSelector(selector + ' [data-node-id="session:wm-luna-02"] .bc-call-value', {visible:true});
    const read = id => page.$eval(selector + ' [data-node-id="' + id + '"]', node => {
      const rect = el => el.getBoundingClientRect();
      const frame = rect(node.querySelector('.bc-shape'));
      const fields = [...node.querySelectorAll('.bc-call-metrics text')];
      const boxes = fields.map(rect);
      const above = rect(node.querySelector('.bc-session-info') ?? node.querySelector('.bc-title'));
      const controls = node.querySelector('.bc-summary-slot');
      const overlaps = (a,b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      if (boxes.some((a,i) => a.left < frame.left || a.right > frame.right ||
        a.top < above.bottom || a.bottom > frame.bottom || (controls && overlaps(a,rect(controls))) ||
        boxes.slice(i+1).some(b => overlaps(a,b))))
        throw Error('Overlapping or clipped metrics in ' + node.dataset.nodeId + ' ' + JSON.stringify(
          [frame,above,controls && rect(controls),...boxes].filter(Boolean).map(b => [b.x,b.y,b.width,b.height].map(n => +n.toFixed(2)))));
      return fields.map(field => field.textContent);
    });
    assert.deepEqual(await read('session:wm-luna-02'), ['调用','1102','成功','1098','失败','2','中断','1']);
    assert.deepEqual(await read('session:wm-luna-01'), ['调用','1234567890','成功','1234567889','失败','0','中断','0']);
    assert.deepEqual(await read('world-text'), ['调用','1234569091','在办','4']);
    assert.deepEqual(await read('world-text:luna'), ['会话','2','在办','2','排队','12345678']);
    assert.deepEqual(await read('world-embeddings'), ['调用','99','在办','2/4']);
    const decision = selector + ' [data-node-id="decisions"]';
    assert.equal(await page.$(decision + ' .bc-tag-text'), null);
    const link = selector + ' [data-edge-id="world-monitor-decisions"]';
    assert.equal(await page.$eval(link + ' .bc-edge-label', el => el.textContent), '新闻与知乎');
    assert.equal(await page.$eval(link + ' .bc-edge-line', el => el.hasAttribute('marker-end') && el.getTotalLength() > 0), true);
    assert.equal(await page.$eval(decision + ' .bc-reader-toggle', el => getComputedStyle(el).pointerEvents !== 'none'), true);
    assert.deepEqual(await read('decisions'), ['今日调用','8','今日判断','32','今日费用','$0.000123','本月费用','$0.45*','平均耗时','500 ms']);
    await page.$eval(decision + ' .bc-reader-toggle', b => b.click());
    await page.waitForSelector(decision + ' table', {visible:true});
    assert.equal(await page.$eval(decision + ' .bc-decision-model', el => el.textContent), 'Jev 1.14');
    assert.match(await page.$eval(decision + ' tbody', el => el.textContent), /画板讲解.*新闻类别与风险.*媒体报道倾向.*知乎推荐初筛/);
    assert.equal(await page.$eval(decision + ' .bc-decisions', body => body.scrollWidth <= body.clientWidth+1), true);
    assert.equal(await page.$eval(decision + ' tfoot td', cell => cell.textContent), '8');
    assert.match(await page.$eval(decision + ' tfoot', footer => footer.textContent), /失败 0 次，含超时 0 次/);
    await page.$eval(decision + ' [data-period="month"]', b => b.click());
    assert.equal(await page.$eval(decision + ' tfoot td', cell => cell.textContent), '39');
    assert.match(await page.$eval(decision + ' tfoot', footer => footer.textContent), /失败 1 次，含超时 1 次/);
    assert.match(await page.$eval(decision + ' .bc-decisions', body => body.textContent), /1 次请求未返回费用/);
    await page.$eval(decision + ' [data-period="total"]', b => b.click());
    assert.equal(await page.$eval(decision + ' [aria-pressed="true"]', b => b.textContent), '累计');
    if (phone) {
      await page.setViewport({width:320,height:640,hasTouch:true,isMobile:true});
      await page.waitForFunction(sel => document.querySelector(sel).getBoundingClientRect().width < 320,
        {}, decision + ' .bc-decisions');
      assert.equal(await page.$eval(decision + ' [aria-pressed="true"]', b => b.textContent), '累计');
      await page.$eval(decision + ' [data-period="today"]', b => b.click());
      assert.equal(await page.$eval(decision + ' .bc-decisions', body => body.scrollWidth <= body.clientWidth+1), true);
      assert.equal(await page.$eval(decision + ' tfoot td', cell => cell.textContent), '8');
    }
    await page.$eval(decision + ' .bc-reader-toggle', b => b.click());
    if (!phone) await page.click('#businessZoomIn');
    await page.$eval(selector + ' [data-node-id="world-text"] .bc-reader-toggle', button => button.click());
    await page.waitForSelector(selector + ' .bc-model-metrics', {visible:true});
    assert.deepEqual(await read('world-text'), ['调用','1234569091','在办','4']);
    await page.$eval(selector + ' [data-node-id="world-text"] .bc-reader-toggle', button => button.click());
  }
}

async function verifyBusinessSessionStatus(page) {
  const selector = '#businessCanvas [data-node-id="session:other"]';
  const state = value => page.waitForSelector(selector + '[data-state="' + value + '"]');
  const hasPulse = (node, expected) => node.getAnimations({subtree:true})
    .some(animation => animation.effect?.getTiming().iterations === Infinity) === expected;
  await state('idle');
  assert.match(await page.$eval(selector + ' .bc-detail-toggle', el => el.textContent), /空闲/);
  const fields = selector + ' .bc-session-info tspan';
  const readFields = () => page.$$eval(fields, nodes => nodes.map(el => el.textContent));
  assert.deepEqual(await readFields(), ['—', '—', '—']);
  await page.evaluate(() => activityFeed.session({id:'other', state:'idle', model:'fixture-model',
    modelLabel:'示例模型', effort:'ultra', fast:false, contextPercent:0}));
  await page.waitForFunction(sel => document.querySelector(sel)?.textContent === '示例模型', {}, fields);
  assert.deepEqual(await readFields(), ['示例模型', 'Ultra', '0%']);
  assert.doesNotMatch(await page.$eval('#businessCanvas [data-node-id="session:main"]', el => el.getAttribute('aria-label')), /示例模型/);
  await page.evaluate(() => activityFeed.session({id:'other', state:'idle', model:'a-very-long-model-identifier-that-cannot-fit',
    effort:'medium', fast:true, contextPercent:74}));
  await page.waitForFunction(sel => document.querySelector(sel)?.textContent === '74%', {}, fields + ':last-child');
  assert.deepEqual((await readFields()).slice(1), ['Medium', 'Fast', '74%']);
  assert.match(await page.$eval(selector, el => el.getAttribute('aria-label')), /a-very-long-model-identifier-that-cannot-fit/);
  assert.ok(await page.$$eval(fields, nodes => {
    const rects = nodes.map(node => node.getBoundingClientRect());
    const card = nodes[0].closest('.bc-node').querySelector('.bc-shape').getBoundingClientRect();
    return rects[0].left > card.left && rects.at(-1).right < card.right && rects.every((rect, index) =>
      !index || (rects[index-1].right < rect.left && Math.abs(rects[0].top - rect.top) < 1));
  }));
  await page.evaluate(() => activityFeed.session({id:'other', state:'idle', model:'a-very-long-model-identifier-that-cannot-fit',
    effort:'medium', fast:false, contextPercent:74}));
  await page.waitForFunction(sel => document.querySelectorAll(sel).length === 3, {}, fields);
  assert.deepEqual((await readFields()).slice(1), ['Medium', '74%']);
  await page.evaluate(() => activityFeed.session({id:'other', state:'running', recent:[]}));
  await state('running');
  assert.equal(await page.$('#businessCanvas [data-kind="session"] .bc-title ~ circle'), null,
    'Session names should have no status dot, including while running');
  assert.match(await page.$eval(selector + ' .bc-detail-toggle', el => el.textContent), /运行中|工作中|办理中/);
  assert.ok(await page.$eval(selector, hasPulse, true), 'A running session should have visible activity');
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion', value:'reduce'}]);
  assert.ok(await page.$eval(selector, hasPulse, false), 'The reduced-motion preference should suppress the pulse');
  await page.emulateMediaFeatures([]);
  await page.evaluate(() => activityFeed.session({id:'other', state:'idle', recent:[]}));
  await state('idle');
  assert.ok(await page.$eval(selector, hasPulse, false), 'An idle session must stop pulsing');
}

function canvasInputRoutes(page) {
  return page.$$eval('[data-edge-id^="channel"][data-edge-id$="-main"] .bc-edge-line',
    paths => paths.map(path => [path.closest('[data-edge-id]').dataset.edgeId, path.getAttribute('d')]).sort());
}

async function assertCanvasGeometry(page, selector = '#businessCanvas') {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const result = await page.$eval(selector, svg => {
    const overlaps = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
    const boxes = [...svg.querySelectorAll('.bc-node')].map(node => {
      const b = node.querySelector('.bc-shape').getBBox();
      const {e, f} = node.transform.baseVal.consolidate().matrix;
      return {id: node.dataset.nodeId, box: [e + b.x, f + b.y, e + b.x + b.width, f + b.y + b.height]};
    });
    const lines = [], labels = [], issues = [];
    for (let i = 0; i < boxes.length; i++) {
      for (const other of boxes.slice(i+1)) {
        if (overlaps(boxes[i].box, other.box)) issues.push(['cards overlap', boxes[i].id, other.id]);
      }
    }
    for (const group of svg.querySelectorAll('.bc-edge')) {
      const id = group.dataset.edgeId;
      const points = group.querySelector('.bc-edge-line').getAttribute('d').slice(1)
        .split('L').map(pair => pair.trim().split(/\s+/).map(Number));
      for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i], [px, py] = points[i - 1];
        if (x !== px && y !== py) issues.push([id, 'diagonal']);
        if (i > 1) {
          const [ax, ay] = points[i-2];
          if ((x-px)*(px-ax) + (y-py)*(py-ay) < 0) issues.push([id, 'doubles back', points[i-1]]);
        }
        for (const {id: card, box} of boxes) {
          if ([points[0], points.at(-1)].some(([x,y]) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])) continue;
          if (overlaps([Math.min(x,px),Math.min(y,py),Math.max(x,px),Math.max(y,py)], box)) issues.push([id, 'crosses', card]);
        }
        lines.push({id, box: [Math.min(x, px)-0.5, Math.min(y, py)-0.5, Math.max(x, px)+0.5, Math.max(y, py)+0.5]});
      }
      const text = group.querySelector('.bc-edge-label');
      if (!text.textContent) continue;
      const b = text.getBBox(), halo = parseFloat(getComputedStyle(text).strokeWidth) / 2;
      labels.push({id, box: [b.x-halo, b.y-halo, b.x+b.width+halo, b.y+b.height+halo]});
    }
    for (const label of labels) {
      const ownLines = lines.filter(line => line.id === label.id);
      if (!ownLines.some(line => overlaps(line.box, label.box))) {
        const leader = [...svg.querySelectorAll('.bc-label-leaders line')].find(el => el.dataset.labelFor === label.id);
        if (!leader) { issues.push(label.id + ' has no leader'); continue; }
        const x = leader.x1.baseVal.value, y = leader.y1.baseVal.value;
        if (!ownLines.some(({box}) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3])) {
          issues.push(label.id + ' has a detached leader');
        }
        const endX = leader.x2.baseVal.value, endY = leader.y2.baseVal.value;
        const [l,t,r,b] = label.box;
        if (endX < l-2 || endX > r+2 || endY < t-2 || endY > b+2) issues.push(label.id + ' leader misses text');
      }
      for (const obstacle of [...boxes, ...lines, ...labels]) {
        if (obstacle.id !== label.id && overlaps(obstacle.box, label.box)) issues.push([label.id, obstacle.id]);
      }
    }
    const links = [...svg.querySelectorAll('.bc-edge-line[marker-start]')];
    for (const line of links) {
      if (line.getAttribute('marker-start') !== line.getAttribute('marker-end')) issues.push('missing return arrow');
    }
    return {links:links.map(line => line.parentNode.dataset.edgeId).sort(),
      sessions:boxes.filter(n => n.id.startsWith('session:') && !/^session:wm-(luna|terra|sol)-\d{2}$/.test(n.id))
        .map(n => n.id.replace('session:', 'delegation:')).sort(), issues};
  });
  assert.ok(result.links.includes('delegation:main'));
  assert.deepEqual(result.links, result.sessions);
  assert.deepEqual(result.issues, [], 'Cards, routed arrows and edge labels must remain clear');
}

async function verifyDelegationLinks(page, origin, submit) {
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion', value:'no-preference'}]);
  await page.goto(origin + '#business');
  await page.waitForSelector('#businessCanvas [data-edge-id="delegation:cedar"]');
  await assertCanvasGeometry(page);
  assert.equal(await page.$eval('#businessCanvas marker', m => m.getAttribute('orient')), 'auto-start-reverse');
  submit();
  // Exercise a peer initiating work for main, with the response taking the same two paths back.
  for (const [kind, session, reverse] of [['submitted','cedar',true], ['workStarted','main',false],
    ['result','main',true], ['returnStarted','cedar',false]]) {
    const selector = '#businessCanvas [data-edge-id="delegation:' + session + '"] [data-kind="' + kind + '"] .bc-handoff-dot';
    const atEndpoint = (selector, start, tolerance) => {
      const dot = document.querySelector(selector);
      if (!dot) return false;
      const line = dot.closest('.bc-edge').querySelector('.bc-edge-line');
      const length = line.getTotalLength(), end = line.getPointAtLength(start ? 0 : length);
      return Math.hypot(dot.cx.baseVal.value - end.x, dot.cy.baseVal.value - end.y) < tolerance * length;
    };
    await page.waitForFunction(atEndpoint, {timeout:8000}, selector, !reverse, .35);
    await page.waitForFunction(atEndpoint, {timeout:4000}, selector, reverse, .005);
  }
  const path = '#businessCanvas [data-edge-id="delegation:cedar"] .bc-edge-line';
  const route = await page.$eval(path, line => line.getAttribute('d'));
  await page.$eval('#businessCanvas [data-node-id="session:cedar"]', node => node.focus());
  await page.keyboard.press('ArrowRight');
  await assertCanvasGeometry(page);
  assert.notEqual(await page.$eval(path, line => line.getAttribute('d')), route);
  await page.click('#businessDepth');
  await page.waitForFunction(() => document.querySelector('.bc-depth-decor')?.style.opacity === '1');
  await assertCanvasGeometry(page, '.bc-upper-surface #businessCanvas');
  await page.emulateMediaFeatures([]);
  await page.setViewport({width:390, height:844, hasTouch:true, isMobile:true});
  await page.goto(origin + '#business');
  await page.waitForSelector('#phoneBusinessCanvas [data-edge-id="delegation:cedar"]');
  await assertCanvasGeometry(page, '#phoneBusinessCanvas');
}

async function assertMainRows(page, {recording = false, expanded = false} = {}) {
  const layout = await page.$eval('#businessCanvas [data-node-id="session:main"]', node => {
    const rect = element => element?.getBoundingClientRect().toJSON();
    const summary = node.querySelector('.bc-activity-toggle');
    const details = document.getElementById(summary.getAttribute('aria-controls'));
    const panel = document.getElementById('businessVoicePanel');
    const recording = panel.querySelector('#recordingStrip')?.checkVisibility();
    const controls = summary.closest('.bc-session-controls');
    const border = getComputedStyle(controls);
    return {shape: rect(node.querySelector('.bc-shape')), scale: node.getScreenCTM().a,
      title: rect(node.querySelector('.bc-title')), mic: rect(document.getElementById('businessRecordButton')),
      info: rect(node.querySelector('.bc-session-info')),
      summary: rect(controls), divider: [border.borderTopStyle, parseFloat(border.borderTopWidth), border.borderTopColor],
      recorder: recording ? rect(panel) : null,
      send: recording ? rect(panel.querySelector('#confirmRecording')) : null,
      expanded: summary.getAttribute('aria-expanded'), details: details.checkVisibility() ? rect(details) : null};
  });
  const {shape, scale, title, mic, info, summary, divider, recorder, send, details} = layout;
  const centerX = box => box.left + box.width / 2;
  const centerY = box => box.top + box.height / 2;
  const diagnostic = JSON.stringify(layout);
  assert.equal(Boolean(recorder), recording, diagnostic);
  assert.equal(layout.expanded, String(expanded), diagnostic);
  assert.equal(Boolean(details), expanded, diagnostic);
  assert.ok(shape.width / scale > 188 && shape.height / scale > 76, 'The main bubble has room for distinct rows: ' + diagnostic);
  assert.ok(title.right < mic.left && Math.abs(centerY(title) - centerY(mic)) < 8 * scale,
    'Title and microphone share the header row: ' + diagnostic);
  assert.ok(info.top >= Math.max(title.bottom, mic.bottom) - 1 && info.bottom <= summary.top + 1,
    'The session settings fit between the header and the activity row: ' + diagnostic);
  assert.ok(Math.max(title.bottom, mic.bottom) <= summary.top + 1,
    'The activity summary is below the header: ' + diagnostic);
  assert.ok(Math.abs(summary.left - shape.left) <= 2 * scale && Math.abs(summary.right - shape.right) <= 2 * scale,
    'The summary spans the usable bubble width: ' + diagnostic);
  assert.ok(divider[0] === 'solid' && divider[1] >= 1 && !['transparent','rgba(0, 0, 0, 0)'].includes(divider[2]),
    'The summary starts with a visible horizontal rule: ' + diagnostic);
  if (recording) {
    assert.ok(title.right <= recorder.left + 1 && recorder.bottom <= info.top + 1,
      'The recorder fits beside the title, above the session settings: ' + diagnostic);
    assert.ok(Math.abs(centerX(mic) - centerX(send)) <= 1 && Math.abs(centerY(mic) - centerY(send)) <= 1,
      'Microphone and send centers differ by more than one screen pixel: ' + diagnostic);
  }
  if (expanded) assert.ok(details.top >= summary.bottom - 1, 'Activity details follow the summary: ' + diagnostic);
}

async function assertWaveformBars(page, surface, perWave) {
  const counts = await page.$$eval(surface + ' .recording-wave', waves => waves.map(wave =>
    [...wave.children].filter(bar => bar.getBoundingClientRect().width > 0).length));
  assert.deepEqual(counts, [perWave, perWave], 'Visible waveform samples on ' + surface);
}

async function waitForWaveSignal(page, surface) {
  await page.waitForFunction(surface => [...document.querySelectorAll(surface + ' .recording-wave span')].some(bar =>
    bar.checkVisibility() && new DOMMatrixReadOnly(getComputedStyle(bar).transform).d * bar.offsetHeight > 3.5), {}, surface);
}

async function visibleRecorderArtwork(page) {
  return page.$$eval('#recordingStrip button > svg', svgs => svgs.filter(svg => svg.checkVisibility()).map(svg => {
    const use = svg.querySelector('use');
    if (!use || use.getBBox().width <= 0) throw new Error('Missing recorder artwork');
    return use.getAttribute('href');
  }));
}

async function assertCanvasVoiceIconSizes(page) {
  const sizes = await page.evaluate(async () => {
    const panel = document.querySelector('#businessVoicePanel');
    const controls = document.querySelector('#businessVoiceControls');
    await Promise.all(controls.getAnimations().map(animation => animation.finished));
    const mic = document.querySelector('#businessRecordButton').getBoundingClientRect();
    const toolbar = document.querySelector('#businessTools #recordButton');
    const reference = getComputedStyle(toolbar.querySelector('svg'));
    const buttons = [...controls.querySelectorAll('button')];
    return {inline: !panel.hasAttribute('data-docked'), mic: mic.toJSON(),
      send: buttons.at(-1).getBoundingClientRect().toJSON(),
      matches: buttons.every(button => {
        const style = getComputedStyle(button.querySelector('svg:not([hidden])'));
        return style.width === reference.width && style.height === reference.height &&
          style.strokeWidth === reference.strokeWidth && button.offsetWidth === toolbar.offsetWidth &&
          button.offsetHeight === toolbar.offsetHeight;
      })};
  });
  assert.ok(sizes.matches, 'The card and toolbar share icon sizing, stroke and button dimensions: ' + JSON.stringify(sizes));
  if (sizes.inline) {
    const {mic, send} = sizes;
    assert.ok(Math.abs(mic.x + mic.width / 2 - send.x - send.width / 2) <= 1 &&
      Math.abs(mic.y + mic.height / 2 - send.y - send.height / 2) <= 1, JSON.stringify(sizes));
  }
}

async function verifyDepthView(page) {
  const state = () => page.evaluate(() => {
    const canvas=document.querySelector('#businessCanvas');
    const upper=canvas.closest('.bc-upper-surface');
    return {flat:canvas.querySelector('.bc-world').getAttribute('transform'),
      projected:upper ? upper.style.transform+' '+upper.parentElement.style.transform : '',
      saved:localStorage.getItem('loom.business-canvas.layout.v1')};
  });
  async function measureProjection() {
    return page.evaluate(() => {
      // Measure painted positions independently of the camera's matrix code.
      function point(parent,x,y) {
        const mark=document.createElementNS('http://www.w3.org/2000/svg','rect');
        for (const [k,v] of Object.entries({x:x-.01,y:y-.01,width:.02,height:.02})) mark.setAttribute(k,v);
        parent.append(mark);
        const box=mark.getBoundingClientRect(); mark.remove();
        return [box.x+box.width/2,box.y+box.height/2];
      }
      const distance=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
      function edgePoint(el,left,top) {
        const probe=document.createElement('i');
        Object.assign(probe.style,{position:'absolute',width:'0',height:'0',left,top});
        el.append(probe);
        const box=probe.getBoundingClientRect(); probe.remove();
        return [box.x, box.y];
      }
      // Negate screen Y so positive angles mean counterclockwise to the viewer.
      const direction=(a,b)=>Math.atan2(a[1]-b[1],b[0]-a[0])*180/Math.PI;
      const sheets=['.bc-sheet-upper','.bc-sheet-lower'].map(sel=>{
        const sheet=document.querySelector(sel);
        const p=Array.from(sheet.points,({x,y})=>point(sheet.parentElement,x,y));
        return {back:distance(p[0],p[1]), front:distance(p[3],p[2]), angle:direction(p[3],p[2]), corner:p[0]};
      });
      const pin=document.querySelector('.bc-depth-pin'), node=document.querySelector('.bc-example-node');
      const line=document.querySelector('.bc-depth-link');
      const top=point(pin.parentElement,pin.cx.baseVal.value,pin.cy.baseVal.value);
      const bottom=point(node,node.getBBox().width/2,0);
      return {sheets, stackAngle:direction(sheets[0].corner,sheets[1].corner),
        error: Math.max(distance(top,edgePoint(line,'0','50%')),distance(bottom,edgePoint(line,'100%','50%')))};
    });
  }
  const before=await state();
  const depthButton = '#businessTools > #businessDepth';
  const readButton = () => page.$eval(depthButton, el => ({
    label: el.getAttribute('aria-label'), pressed: el.getAttribute('aria-pressed'), title: el.title,
    icon: el.querySelector('use')?.getAttribute('href'), drawn: el.querySelector('use')?.getBBox().width > 0 && el.checkVisibility(),
  }));
  const flatButton = {label:'多层视图', pressed:'false', title:'多层视图', icon:'#lucide-layers', drawn:true};
  assert.deepEqual(await readButton(), flatButton);
  assert.equal(await page.$('#businessCanvas .bc-layer-divider'),null);
  await page.click('#businessDepth');
  await page.waitForFunction(()=>document.querySelector('.bc-depth-decor')?.style.opacity === '1');
  assert.equal(await page.$('#businessDepthOptions, .bc-orbit-help'),null);
  const start=await state();
  assert.deepEqual(await readButton(), {...flatButton, pressed:'true', title:'返回平面'});
  assert.ok(start.projected.includes('perspective(') && start.projected.includes('matrix3d('));
  assert.ok(await page.$eval('.bc-upper-surface #businessCanvas', canvas =>
    canvas.querySelectorAll('.bc-node').length > 0 && canvas.querySelector('.bc-sheet-title').textContent === '业务层'));
  assert.deepEqual(await page.$$eval('.bc-lower-surface svg text', labels => labels.map(el=>el.textContent)), ['示例层','示例节点']);
  assert.equal(await page.$('.bc-scene [data-execution-id], .bc-scene .bc-depth-card'), null);
  const home = await measureProjection();
  for (const sheet of home.sheets) assert.ok(sheet.front > sheet.back * 1.10, JSON.stringify(home));
  assert.ok(home.sheets[0].front > home.sheets[1].front, 'The closer of two identical sheets appears larger');
  assert.ok(home.error<1, JSON.stringify(home));
  assert.equal(await page.$$eval('.bc-depth-link', links=>links.filter(l=>l.offsetWidth>10 && getComputedStyle(l).display!=='none').length),1);
  const box=await page.$eval('#businessOrbit',el=>el.getBoundingClientRect().toJSON());
  const x=box.x+box.width*.54, y=box.y+box.height*.4;
  await page.mouse.click(x,y);
  assert.equal((await readButton()).pressed, 'true', 'A background click only dismisses a session panel');
  const angles=projection=>[...projection.sheets.map(sheet=>sheet.angle),projection.stackAngle];
  const delta=(a,b)=>(a-b+540)%360-180;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+80,y,{steps:5});
  const turns=angles(await measureProjection()).map((a,i)=>delta(a,angles(home)[i]));
  assert.ok(turns.every(a=>a>1 && Math.abs(a-turns[0])<.1), 'Dragging right should turn the whole scene counterclockwise: '+turns);
  await page.mouse.move(x,y,{steps:5});
  await page.mouse.up();
  assert.ok(angles(await measureProjection()).every((a,i)=>Math.abs(delta(a,angles(home)[i]))<.1),
    'Dragging back to the left should reverse the turn');
  await page.keyboard.press('ArrowRight');
  const rotated=await state(); assert.notEqual(rotated.projected,start.projected);
  assert.ok(angles(await measureProjection()).every((a,i)=>delta(a,angles(home)[i])>1), 'Right arrow should follow a right drag');
  assert.ok((await measureProjection()).error<1,'Both endpoints stay attached after rotating');
  await page.mouse.wheel({deltaY:-170}); await page.waitForFunction(previous=>{
    const el=document.querySelector('.bc-upper-surface');
    return el.style.transform+' '+el.parentElement.style.transform!==previous;
  },{},rotated.projected);
  assert.ok((await measureProjection()).error<1,'Zoom preserves projected link endpoints');
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.querySelector('.desktop-business-stage').hasAttribute('data-depth'));
  const after=await state(); assert.equal(after.projected,'');
  assert.deepEqual(await readButton(), flatButton);
  await page.click(depthButton);
  await page.waitForSelector('#businessOrbit', {visible:true});
  await page.click(depthButton);
  await page.waitForFunction(()=>!document.querySelector('.desktop-business-stage').hasAttribute('data-depth'));
  assert.deepEqual(await readButton(), flatButton);
  assert.equal(after.flat,before.flat); assert.equal(after.saved,before.saved);
  const mainSelector='#businessCanvas [data-node-id="session:main"]';
  const activity=mainSelector+' .bc-activity-toggle';
  await page.click(activity);
  await page.waitForSelector(activity+'[aria-expanded="true"]');
  const mainCard=await page.$(mainSelector);
  const originalBox=await mainCard.boundingBox();
  await page.click('#businessDepth');
  await page.waitForFunction(()=>document.querySelector('.bc-depth-decor').style.opacity==='1');
  await page.mouse.move(box.x+box.width*.45,box.y+box.height*.3);
  await page.mouse.down(); await page.mouse.move(box.x+box.width*.45,box.y+box.height*.3+250,{steps:8}); await page.mouse.up();
  await page.waitForFunction(()=>!document.querySelector('.desktop-business-stage').hasAttribute('data-depth'));
  assert.ok(await mainCard.evaluate((el,sel)=>el===document.querySelector(sel),mainSelector),'Docking returns the original live card');
  assert.deepEqual(await mainCard.boundingBox(),originalBox);
  assert.equal(await page.$eval(activity,el=>el.getAttribute('aria-expanded')),'true');
  await page.click(activity);
  await page.waitForSelector(activity+'[aria-expanded="false"]');
  // Opening details zooms the regular canvas. Fit the fixture in view again.
  await page.click('#businessFit');
}

async function assertSessionActionRow(page) {
  const row = await page.$eval('#sessionToolbar', footer => {
    const bounds = footer.getBoundingClientRect();
    const box = selector => footer.querySelector(selector).getBoundingClientRect();
    const model = box('.composer-model > span:first-child'), effort = box('#toolbarEffort');
    const settings = box('#openSettings'), reset = box('#newConversation');
    const center = rect => (rect.top + rect.bottom) / 2;
    return {
      aligned: [model, effort, settings].every(rect => Math.abs(center(rect) - center(reset)) <= 3),
      visible: model.width > 0 && effort.width > 0 && settings.width > 0 && reset.width > 0,
      inBounds: model.left >= bounds.left && effort.right <= settings.left && settings.right <= reset.left && reset.right <= bounds.right + 1,
      fits: footer.scrollWidth <= footer.clientWidth + 1,
    };
  });
  assert.ok(Object.values(row).every(Boolean), 'Composer model, effort, settings and reset share a visible row: ' + JSON.stringify(row));
}

async function verifySessionIds(page, origin) {
  // The fixture has a project with the same ID as a chat but a different title.
  const tab = '#businessChatTabs button[data-id="chord"]';
  const all = '#businessAllChats';
  const results = all + ' button';
  const assertTab = async () => {
    await page.waitForSelector(tab, {visible:true});
    assert.equal(await page.$eval(tab, n => n.lastElementChild.textContent), 'chord');
  };
  const verifySearch = async () => {
    await page.click(all + ' summary');
    await page.waitForSelector(all + ' input:focus', {visible:true});
    await page.type(all + ' input', '几何课程');
    await page.waitForFunction(sel => document.querySelectorAll(sel).length === 1, {}, results);
    assert.deepEqual(await page.$$eval(results, nodes => nodes.map(n => n.lastElementChild.textContent)), ['chord']);
    await page.click(all + ' summary');
    await assertTab();
  };
  await page.setViewport({width:1280, height:760});
  await page.goto(origin + '#business');
  const project = '#businessCanvas [data-node-id="project:chord"] .bc-title';
  await page.waitForSelector(project);
  await page.click('#businessKeyboardButton');
  await page.waitForFunction(() => document.activeElement === document.querySelector('#businessSessionChat textarea'));
  await assertTab();
  await verifySearch();
  assert.equal(await page.$eval(project, n => n.textContent), '几何课程');

  await page.goto('about:blank');
  let inventories = 0;
  const countInventory = req => { if (req.url().endsWith('/api/business/sources')) inventories++; };
  page.on('request', countInventory);
  await page.setViewport({width:600,height:600});
  await page.goto(origin + '?view=extension-chat');
  await assertTab();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  assert.equal(inventories, 0);
  await verifySearch();
  assert.equal(inventories, 1);
  const refresh = page.waitForResponse(r => r.url().endsWith('/business/recent-chats') && r.request().method() === 'GET');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await refresh;
  await assertTab();
  assert.equal(inventories, 1);
  page.off('request', countInventory);
}

async function verifyWorldMonitorNavigation(page, origin, signOut) {
  let checks = 0, loads = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/world-monitor/status') checks++;
    if (url.hostname === 'wm.fixture.test' && request.isNavigationRequest()) loads++;
  });
  await page.goto(origin + '?world-monitor#chat');
  await page.waitForSelector('#navWorldMonitor', {visible:true});
  assert.deepEqual([checks, loads], [0, 0]);
  await page.click('#navWorldMonitor');
  const dashboard = await page.waitForFrame(frame => frame.url() === 'https://wm.fixture.test/');
  await dashboard.waitForSelector('#map', {visible:true});
  await dashboard.$eval('#map', el => { el.dataset.region = 'Asia'; });

  for (const link of ['#navBusiness', '#navChat', '#navActivity']) {
    await page.click(link);
    await page.waitForSelector('#worldMonitorPage', {hidden:true});
    assert.equal(await page.$eval('#worldMonitorFrame', el => el.hasAttribute('src')), true);
    // A data update while away must be visible on return, along with the user's selection.
    await dashboard.$eval('#map', (el, value) => new Promise(resolve => {
      setTimeout(() => { el.textContent = value; resolve(); }, 30);
    }), link);
    if (link === '#navActivity') await page.goBack();
    else await page.click('#navWorldMonitor');
    await page.waitForSelector('#worldMonitorFrame', {visible:true});
    assert.deepEqual(await dashboard.$eval('#map', el => [el.dataset.region, el.textContent]), ['Asia', link]);
    assert.deepEqual([checks, loads], [1, 1]);
  }
  await page.click('#navChat');
  await page.waitForSelector('#worldMonitorPage', {hidden:true});
  signOut();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForSelector('#loginForm', {visible:true});
  await page.waitForSelector('#worldMonitorFrame:not([src])');
  await page.waitForFunction(() => document.querySelector('#worldMonitorFrame').contentDocument?.URL === 'about:blank');
}

async function verifyExtensionChat(page, origin, publishReply) {
  const panel = '#businessSessionChat';
  const tabs = panel + ' #businessChatTabs';
  const field = panel + ' #messageInput';
  const button = id => tabs + ' [data-id="' + id + '"]';
  const chatStyles = async container => {
    await page.waitForSelector(container + ' [data-id="fixture-57"] h2');
    return page.$eval(container, root => {
      const selectors = ['[data-role="user"] .message-text', '.message-text h2',
        '[data-id="fixture-57"] strong', '[data-id="fixture-57"] th', '.message-text code',
        '.message-time', '.message-scroll', '.message-list', 'textarea', '#toolbarModel', '#conversationMode'];
      return Object.fromEntries(selectors.map(selector => {
        const s = getComputedStyle(root.querySelector(selector));
        return [selector, [s.fontFamily, s.fontSize, s.lineHeight, s.fontWeight, s.color,
          s.backgroundColor, s.padding, s.gap, s.scrollbarGutter]];
      }));
    });
  };
  await page.setViewport({width:1280, height:760});
  await page.goto(origin + '#chat');
  const desktop = await chatStyles('#chat');
  await page.goto(origin + '#business');
  await page.waitForSelector('#businessKeyboardButton', {visible:true});
  assert.equal(await page.$('#mainChatToggle, #mainChatFloat'), null);
  await page.click('.workspace-brand img');
  assert.equal(await page.$eval(panel, el => el.hidden), true);
  await page.$eval('.bc-keyboard-button[data-session="cedar"]', el => el.click());
  await page.waitForSelector(button('cedar') + '[aria-pressed="true"]', {visible:true});
  await page.setViewport({width:600, height:600});
  await page.goto(origin + '?view=extension-chat');
  await page.waitForSelector(button('main') + '[aria-pressed="true"]', {visible:true});
  await page.waitForSelector(field, {visible:true});
  assert.ok(await page.$eval(panel, el => el.parentElement.id === 'shell' && el.offsetWidth === innerWidth));
  assert.equal(await page.$eval('.workspace-nav', el => el.checkVisibility()), false);
  await assertChatTypography(page, panel);
  assert.deepEqual(await chatStyles(panel), desktop);
  await assertSessionActionRow(page);
  await page.type(field, '扩展主会话草稿');
  await page.click(button('cedar'));
  await page.waitForSelector(button('cedar') + '[aria-pressed="true"]');
  assert.notEqual(await page.$eval(field, el=>el.value), '扩展主会话草稿');
  await page.type(field, '独立草稿');
  await page.click(button('main'));
  await page.waitForFunction(field => document.querySelector(field).value.includes('扩展主会话草稿'), {}, field);
  publishReply();
  await page.waitForSelector(panel + ' [data-id="floating-reply"]', {visible:true});
  const replyStyle = id => page.$eval('[data-id="' + id + '"] .message-text', el => {
    const s = getComputedStyle(el);
    return [s.fontSize, s.lineHeight, s.color];
  });
  assert.deepEqual(await replyStyle('floating-progress'), ['14px', '22.4px', 'rgb(89, 89, 89)']);
  assert.deepEqual(await replyStyle('floating-reply'), ['14px', '22.4px', 'rgb(41, 41, 41)']);
  await page.evaluate(() => activityFeed.session({id:'cedar', state:'running', latestActivity:{kind:'thinking'}}));
  await page.waitForSelector(button('cedar') + ' [data-icon="brain"]', {visible:true});
  await page.evaluate(() => activityFeed.pulse('cedar', {kind:'command'}));
  await page.waitForSelector(button('cedar') + ' [data-icon="terminal"]', {visible:true});
  await page.evaluate(() => activityFeed.session({id:'cedar', state:'idle'}));
  await page.waitForSelector(button('cedar') + ' [data-icon="idle"]', {visible:true});
  const sent = page.waitForRequest(request => new URL(request.url()).pathname === '/api/messages' && request.method() === 'POST');
  await page.click(panel + ' #sendButton');
  assert.ok((await (await sent).fetchPostData()).includes('扩展主会话草稿'));
  await page.click(button('cedar'));
  await page.reload();
  await page.waitForSelector(button('cedar') + '[aria-pressed="true"]', {visible:true});
  assert.ok((await page.$eval(field, el=>el.value)).includes('独立草稿'));
  await page.goto('about:blank');
  const restored = page.waitForRequest(req => new URL(req.url()).pathname.endsWith('/state'));
  await page.goto(origin + '?view=extension-chat');
  assert.equal(new URL((await restored).url()).pathname, '/api/chat/cedar/state');
  await page.waitForSelector(button('cedar') + '[aria-pressed="true"]', {visible:true});
  assert.ok((await page.$eval(field, el=>el.value)).includes('独立草稿'));
  await page.evaluate(() => localStorage.setItem('loom-extension-chat-id', 'removed'));
  await page.goto('about:blank');
  await page.goto(origin + '?view=extension-chat');
  await page.waitForSelector(button('main') + '[aria-pressed="true"]', {visible:true});
  assert.equal(await page.evaluate(() => localStorage.getItem('loom-extension-chat-id')), 'main');
  await page.setViewport({width:1280,height:760});
  await page.goto(origin + '#chat');
}

async function verifyCanvasKeyboard(page, publishChatActivity) {
  const panel = '#businessSessionChat', field = panel + ' textarea';
  const draftNames = () => page.$$eval(panel + ' .draft-files .attachment-name', nodes => nodes.map(el => el.textContent));
  const pasteFile = (name, content) => page.$eval(field, (el, name, content) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([content], name, {type:'text/plain'}));
    el.dispatchEvent(new ClipboardEvent('paste', {bubbles:true, cancelable:true, clipboardData}));
  }, name, content);
  const button = id => '#businessCanvas .bc-keyboard-button[data-session="' + id + '"]';
  assert.deepEqual(await page.$$eval('#businessCanvas .bc-keyboard-button', buttons =>
    buttons.map(el => el.dataset.session).sort()), ['cedar', 'main']);
  const spacing = await page.$eval('#businessKeyboardButton', keyboard => {
    const mic = document.getElementById('businessRecordButton');
    const keyBox = keyboard.getBoundingClientRect(), micBox = mic.getBoundingClientRect();
    const center = el => { const box = el.getBoundingClientRect(); return box.left + box.width / 2; };
    const scale = keyboard.closest('foreignObject').getScreenCTM().a;
    return {centers: (center(mic.querySelector('svg')) - center(keyboard.querySelector('svg'))) / scale,
      separateTargets: keyBox.right <= micBox.left + .1 && keyboard.offsetWidth === 44 && mic.offsetWidth === 44};
  });
  assert.ok(spacing.separateTargets && Math.abs(spacing.centers - 36) < .5, JSON.stringify(spacing));
  const flatPosition = () => page.$eval(button('main'), el => el.getBoundingClientRect().toJSON());
  const beforeOpen = await flatPosition();
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion', value:'no-preference'}]);
  await page.evaluate(() => {
    const el = document.getElementById('businessSessionChat');
    window.originalChatControls = ['messageScroll', 'composer', 'sessionToolbar'].map(id => document.getElementById(id));
    window.chatRise = new Promise(resolve => {
      const heights = [];
      function sample() {
        if (!el.hidden) heights.push(el.getBoundingClientRect().height);
        if (document.activeElement === el.querySelector('textarea')) resolve(heights);
        else requestAnimationFrame(sample);
      }
      document.getElementById('businessKeyboardButton').addEventListener('click', () => requestAnimationFrame(sample), {once:true});
    });
  });
  await page.click('#businessKeyboardButton svg');
  await page.waitForFunction(sel => document.activeElement === document.querySelector(sel), {}, field);
  const heights = await page.evaluate(() => window.chatRise);
  assert.ok(heights.some(height => height > 0 && height < heights.at(-1) * .8), 'The panel should unfold from its base on the card');
  await page.waitForSelector(panel + ' [data-id="fixture-57"] h2');
  await assertChatTypography(page, panel);
  assert.equal(new URL(page.url()).hash, '#business');
  async function checkAnchor(id) {
    const geometry = await page.$eval(panel, (el, id) => {
      const card = document.querySelector('#businessCanvas [data-node-id="session:' + id + '"]');
      const marker = document.createElementNS('http://www.w3.org/2000/svg','circle');
      marker.setAttribute('cx', card.querySelector('.bc-shape').getBBox().width / 2);
      marker.setAttribute('cy', '2');
      marker.setAttribute('r', '.01');
      card.append(marker);
      const anchor = marker.getBoundingClientRect(), box = el.getBoundingClientRect();
      marker.remove();
      return {error:Math.hypot(anchor.x - box.x - box.width / 2, anchor.y - box.bottom),
        visible:box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight};
    }, id);
    assert.ok(geometry.visible && geometry.error < 2, JSON.stringify(geometry));
  }
  const waitForInput = () => page.waitForFunction(sel => document.activeElement === document.querySelector(sel), {}, field);
  async function openSession(id) {
    await page.click(button(id));
    await waitForInput();
    assert.equal(await page.$eval(panel + ' h2', el => el.textContent), id);
  }
  async function closeSession(id) {
    await page.focus('#businessCloseChat');
    await page.keyboard.press('Enter');
    await page.waitForFunction(sel => document.activeElement === document.querySelector(sel), {}, button(id));
    assert.ok(await page.$('#railMonitor > #chatActivityPanel'));
    assert.ok(await page.$('#railMonitor > #callQueue'));
  }
  await checkAnchor('main');
  const grip = panel + ' #phoneActivityToggle';
  await page.waitForSelector(grip, {visible:true});
  const messageHeight = () => page.$eval(panel + ' #messageScroll', el => el.clientHeight);
  const initialHeight = await messageHeight();
  await page.click(grip);
  await page.waitForSelector(panel + ' #phoneActivityView [data-turn-id="canvas-task"]', {visible:true});
  await page.waitForFunction(initial => {
    const h = document.getElementById('messageScroll').clientHeight;
    return h > 0 && h < initial;
  }, {}, initialHeight);
  await page.click(panel + ' #phoneQueueTab');
  await page.waitForSelector(panel + ' #phoneQueuePanel .queue-list li', {visible:true});
  await page.click(grip);
  await page.waitForSelector(panel + ' #phoneActivityContent', {hidden:true});
  const handle = await page.$eval(grip, el => {
    const r = el.getBoundingClientRect();
    return {x:r.left + r.width/2, y:r.top + r.height/2};
  });
  await page.mouse.move(handle.x, handle.y);
  await page.mouse.down();
  await page.mouse.move(handle.x, handle.y + 72, {steps:8});
  await page.mouse.up();
  await page.waitForSelector(panel + ' #phoneComposerSlot[inert]');
  assert.ok(await messageHeight() > initialHeight);
  await page.evaluate(() => {
    const devices = navigator.mediaDevices, original = devices.getUserMedia;
    devices.getUserMedia = async () => {
      devices.getUserMedia = original;
      const context = new AudioContext(), tone = context.createOscillator();
      const gain = context.createGain(), output = context.createMediaStreamDestination();
      gain.gain.value = 0;
      tone.connect(gain).connect(output);
      tone.start();
      await context.resume();
      window.testWaveInput = {gain:gain.gain, close:() => context.close()};
      return output.stream;
    };
  });
  const foldedStrip = panel + ' #phoneActivityVoice #recordingStrip';
  const gripBox = await page.$eval(grip, el => el.getBoundingClientRect().toJSON());
  await page.mouse.move(gripBox.x + gripBox.width/2, gripBox.y + gripBox.height/2);
  await page.mouse.down();
  await page.waitForSelector(foldedStrip + ' #toggleRecording[aria-label="暂停录音"]:enabled', {visible:true});
  await page.mouse.up();
  const wave = foldedStrip + ' .recording-wave';
  const counts = await page.$$eval(wave, groups => groups.map(el => el.childElementCount));
  assert.ok(counts[0] > 48 && counts[0] === counts[1], 'A wide desktop grip fills both sides with a denser waveform');
  await page.evaluate(() => { window.testWaveInput.gain.value = .02; });
  await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' span')]
    .filter(el => new DOMMatrixReadOnly(el.style.transform).d * el.offsetHeight >= 6).length > 24, {}, wave);
  await page.$eval(panel, el => { el.style.width = '32rem'; });
  await page.waitForFunction((selector, before) => {
    const n = document.querySelector(selector).childElementCount;
    return n > 24 && n < before;
  }, {}, wave, counts[0]);
  await page.evaluate(() => { window.testWaveInput.gain.value = 0; });
  await page.waitForFunction(selector => [...document.querySelectorAll(selector + ' span')]
    .every(el => new DOMMatrixReadOnly(el.style.transform).d * el.offsetHeight <= 3.1), {}, wave);
  await page.click(foldedStrip + ' #cancelRecording');
  await page.waitForSelector('#phoneActivityVoice:empty');
  await page.evaluate(() => window.testWaveInput.close());
  await page.$eval(panel, el => el.style.removeProperty('width'));
  await page.click(grip);
  await page.waitForSelector(field, {visible:true});
  assert.equal(await page.$eval(panel + ' #phoneComposerSlot', el => el.inert), false);
  assert.ok(await page.$eval(panel, el => window.originalChatControls.every(node => el.contains(node))));
  assert.equal(await page.$eval(panel + ' #chatSession', button => button.checkVisibility()), false);
  assert.equal(await page.$(panel + ' #chatActivityRail'), null);
  assert.equal(await page.$eval(field, el => el.value), '聊天文字草稿');
  assert.deepEqual(await draftNames(), ['chat-draft.txt']);
  assert.ok(await page.$eval(panel + ' #recordButton', mic => {
    const attach = document.querySelector('#attachButton').getBoundingClientRect(), rect = mic.getBoundingClientRect();
    return mic.checkVisibility() && document.querySelector('#attachButton').nextElementSibling.contains(mic) &&
      Math.abs(attach.right - rect.left) <= 1 && Math.abs(attach.top + attach.height/2 - rect.top - rect.height/2) <= 1;
  }), 'The standing composer uses the Chat microphone immediately after the attachment button');
  await page.click(panel + ' [aria-label="移除附件 chat-draft.txt"]');
  const chooser = page.waitForFileChooser();
  await page.click(panel + ' [data-attach]');
  await (await chooser).accept(['icon-192.png', 'apple-touch-icon.png'].map(name => path.join(root,'src/web/icons',name)));
  await page.waitForSelector(panel + ' [aria-label="移除附件 apple-touch-icon.png"]');
  await page.click(panel + ' [aria-label="移除附件 apple-touch-icon.png"]');
  assert.deepEqual(await draftNames(), ['icon-192.png']);
  await page.focus(field);
  await page.keyboard.press('End');
  await page.type(field, 'Business keyboard draft');
  const corner = await page.$eval('#businessOrbit', el => {
    const box = el.getBoundingClientRect();
    return {x:box.left + 20, y:box.top + 20};
  });
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(corner.x + 32, corner.y, {steps:4});
  await page.mouse.move(corner.x, corner.y, {steps:4});
  await page.mouse.up();
  assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert), 'Dragging the background can rotate the open panel');
  await page.mouse.click(corner.x, corner.y);
  assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert), 'Clicking the canvas keeps the chat open');
  await page.keyboard.press('Escape');
  assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert), 'Escape on the canvas keeps the chat open');
  assert.equal(await page.$eval('#businessDepth', el => el.disabled), true);
  await page.focus(field);
  await page.keyboard.press('Escape');
  assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert), 'Escape in the composer keeps the chat open');
  await closeSession('main');
  assert.deepEqual(await flatPosition(), beforeOpen, 'Closing returns to the same flat card position');
  await openSession('cedar');
  await checkAnchor('cedar');
  await page.waitForFunction(() => document.querySelector('#phoneActivitySummary').innerText.includes('cedar 工作'));
  await page.click(grip);
  await page.waitForFunction(() => document.querySelector('#phoneActivityView').innerText.includes('cedar 工作'));
  assert.equal(await page.$(panel + ' #phoneActivityView [data-turn-id="canvas-task"]'), null);
  await page.click(panel + ' #phoneArtifactsTab');
  await page.waitForFunction(() => document.querySelector('#phoneArtifactsPanel').innerText.includes('还没有交付制品'));
  await page.keyboard.press('Escape');
  await page.waitForSelector(panel + ' #phoneActivityContent', {hidden:true});
  assert.ok(await page.$eval(panel, el => el.checkVisibility()));
  const settingsRead = page.waitForRequest(req => new URL(req.url()).pathname === '/api/chat/cedar/settings');
  await page.click(panel + ' #openSettings');
  await settingsRead;
  await page.waitForFunction(() => document.querySelector('#settingsModel').value === 'gpt-6.2-sol' &&
    !document.querySelector('#settingsFields').disabled);
  await page.click('#closeSettings');
  await page.focus(field);
  assert.ok(await page.$eval(panel + ' #sessionPause', el => el.getAttribute('aria-label').includes('cedar')));
  await page.waitForSelector(panel + ' [data-id="cedar-update-assistant"]');
  assert.equal(await page.$eval(field, el => el.value), '');
  assert.deepEqual(await draftNames(), []);
  await pasteFile('cedar.txt', 'draft for cedar');
  await page.type(field, 'Cedar keyboard draft');
  // Deliver a late send error while another session owns the visible editor.
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = (resource, options) => {
      if (new URL(resource, location.href).pathname === '/api/chat/cedar/messages' && options?.body?.get('text') === 'Cedar keyboard draft') {
        window.fetch = fetch;
        window.failedUploadNames = options.body.getAll('files').map(f => f.name);
        return new Promise(resolve => {
          window.rejectCedarSend = () => resolve(new Response(JSON.stringify({error:'测试发送失败'}), {status:503}));
        });
      }
      return fetch(resource, options);
    };
  });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => typeof window.rejectCedarSend === 'function');
  assert.deepEqual(await page.evaluate(() => window.failedUploadNames), ['cedar.txt']);
  assert.equal(await page.$eval(panel + ' [data-attach]', el => el.disabled), true);
  await closeSession('cedar');
  await openSession('main');
  await page.evaluate(() => window.rejectCedarSend());
  assert.equal(await page.$(panel + ' [data-id="cedar-update-assistant"]'), null);
  assert.equal(await page.$eval(panel + ' #composerError', el => el.hidden), true);
  assert.equal(await page.$eval(field, el => el.value), '聊天文字草稿Business keyboard draft');
  assert.deepEqual(await draftNames(), ['icon-192.png']);
  const posted = page.waitForRequest(req => new URL(req.url()).pathname === '/api/messages' && req.method() === 'POST');
  await page.keyboard.press('Enter');
  const mainBody = await (await posted).fetchPostData();
  assert.match(mainBody, /Business keyboard draft/);
  assert.match(mainBody, /name="files"; filename="icon-192.png"/);
  await page.waitForFunction(sel => !document.querySelector(sel).value, {}, field);
  await page.waitForSelector(panel + ' [data-id="keyboard-reply"]', {visible:true});
  assert.deepEqual(await draftNames(), []);
  await page.type(field, '从画布继续的草稿');
  await pasteFile('chat-draft.txt', 'new shared draft');
  await closeSession('main');
  await openSession('cedar');
  assert.equal(await page.$eval(field, el => el.value), 'Cedar keyboard draft');
  assert.deepEqual(await draftNames(), ['cedar.txt']);
  assert.match(await page.$eval(panel + ' #composerError', el => el.textContent), /测试发送失败/);
  assert.equal(await page.$(panel + ' [data-id="keyboard-reply"]'), null);
  const cedarPost = page.waitForRequest(req => new URL(req.url()).pathname === '/api/chat/cedar/messages' && req.method() === 'POST');
  await page.keyboard.press('Enter');
  const cedarBody = await (await cedarPost).fetchPostData();
  assert.match(cedarBody, /Cedar keyboard draft/);
  assert.match(cedarBody, /name="files"; filename="cedar.txt"/);
  await page.waitForSelector(panel + ' [data-id="cedar-keyboard-reply"]', {visible:true});
  assert.deepEqual(await draftNames(), []);
  await pasteFile('only.txt', 'attachment without a caption');
  const fileOnly = page.waitForRequest(req => new URL(req.url()).pathname === '/api/chat/cedar/messages' && req.method() === 'POST');
  await page.click(panel + ' button[type=submit]');
  assert.match(await (await fileOnly).fetchPostData(), /name="files"; filename="only.txt"/);
  await page.waitForFunction(sel => document.querySelector(sel + ' .draft-files').hidden, {}, panel);
  await pasteFile('voice-note.txt', 'Cedar voice attachment');
  await page.type(field, '保留语音旁的文字草稿');
  for (const [trigger, host, endpoint] of [
    ['#businessToolbarRecord', '#businessPage', '/api/messages'],
    [panel + ' #recordButton', panel, '/api/chat/cedar/messages'],
  ]) {
    await page.click(trigger);
    if (host !== panel) assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert));
    const toggle = host + ' #toggleRecording';
    await page.waitForSelector(toggle + '[aria-label="暂停录音"]:enabled', {visible:true});
    const hit = await page.$eval(toggle, async button => {
      await Promise.all(button.closest('.voice-strip-controls').getAnimations().map(animation => animation.finished));
      const box = button.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button')?.id;
    });
    assert.equal(hit, 'toggleRecording', 'The pause control must be reachable after the recorder opens');
    await page.click(toggle);
    await page.waitForSelector(toggle + '[aria-label="继续录音"]:enabled', {visible:true});
    assert.ok(await page.$eval(host === panel ? '#businessToolbarRecord' : '#businessCanvas .bc-voice-button[data-session="cedar"]', el => el.disabled));
    const posted = page.waitForRequest(req => new URL(req.url()).pathname === endpoint && req.method() === 'POST');
    await page.click(host + ' #confirmRecording');
    const body = await (await posted).fetchPostData();
    assert.match(body, /name="audio"; filename=/);
    assert.equal(body.includes('filename="voice-note.txt"'), host === panel);
    if (host === panel) await page.waitForSelector(trigger + ':enabled', {visible:true});
    else {
      await page.waitForSelector('#recordingStrip', {hidden:true});
      assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert));
    }
    assert.equal(await page.$eval(field, el => el.value), '保留语音旁的文字草稿');
  }
  assert.deepEqual(await draftNames(), []);
  await page.click('#businessCloseChat');
  await page.waitForFunction(() => !document.querySelector('.desktop-business-stage').hasAttribute('data-depth'));
  assert.ok(await page.$eval('#chat', el => window.originalChatControls.every(node => el.contains(node))));
  assert.equal(await page.$eval('#chat #messageInput', el => el.value), '从画布继续的草稿');
  await openSession('cedar');
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.fetch = (resource, options) => {
      if (new URL(resource, location.href).pathname === '/api/chat/cedar/new-conversation' && options?.method === 'POST') {
        window.fetch = fetch;
        return new Promise(resolve => { window.finishCedarReset = () => resolve(new Response('{}')); });
      }
      return fetch(resource, options);
    };
  });
  await page.waitForSelector(panel + ' #newConversation:enabled');
  await page.click(panel + ' #newConversation');
  await page.waitForFunction(() => typeof window.finishCedarReset === 'function');
  await page.click('#navChat');
  await page.waitForSelector('#chat #messageInput', {visible:true});
  assert.equal(await page.$eval('#chatSessionName', el => el.textContent), 'main');
  assert.equal(await page.$eval('#messageInput', el => el.value), '从画布继续的草稿');
  assert.deepEqual(await page.$$eval('#chat #draftFiles .attachment-name', nodes => nodes.map(el => el.textContent)), ['chat-draft.txt']);
  await page.click('#navBusiness');
  await page.waitForSelector(button('main'), {visible:true});
  await openSession('cedar');
  assert.equal(await page.$eval(panel + ' #openSettings', el => el.disabled), true);
  await page.evaluate(() => window.finishCedarReset());
  await page.waitForSelector(panel + ' #newConversation:enabled');
  const tab = id => '#businessChatTabs button[data-id="' + id + '"]';
  const fixed = await page.$eval(panel, el => el.getBoundingClientRect().toJSON());
  const order = () => page.$$eval('#businessChatTabs button', buttons => buttons.map(b => b.dataset.id));
  assert.deepEqual(await order(), ['cedar','main']);
  await page.click(tab('main'));
  await page.waitForSelector(tab('main') + '[aria-pressed="true"]');
  assert.deepEqual(await order(), ['cedar','main']);
  assert.equal(await page.$eval(tab('main'), b => getComputedStyle(b).boxShadow), 'none');
  await page.waitForFunction(() => document.querySelector('#businessSessionChatTitle').textContent === 'main');
  await page.waitForFunction(() => document.querySelector('#businessSessionChat textarea').value === '从画布继续的草稿');
  // Wait until the destination card reaches the standing panel.
  await page.waitForFunction(() => {
    const shape = document.querySelector('#businessCanvas [data-node-id="session:main"] .bc-shape');
    const point = new DOMPoint(shape.getBBox().width/2, 2).matrixTransform(shape.getScreenCTM());
    const box = document.querySelector('#businessSessionChat').getBoundingClientRect();
    return Math.hypot(point.x - box.x - box.width/2, point.y - box.bottom) < 2;
  });
  await checkAnchor('main');
  const moved = await page.$eval(panel, el => el.getBoundingClientRect().toJSON());
  assert.ok(Math.abs(fixed.x - moved.x) < 2 && Math.abs(fixed.y - moved.y) < 2);
  const tabPaint = id => page.$eval(tab(id), button => {
    const {width, height, x, y} = button.getBoundingClientRect();
    const style = getComputedStyle(button);
    return {box:[width,height,x,y], fill:style.backgroundColor, border:style.borderTopWidth};
  });
  const slot = id => tab(id) + ' .bc-chat-indicator';
  const idleTab = await tabPaint('cedar'), selectedTab = await tabPaint('main');
  assert.equal(idleTab.border, '0px');
  assert.notEqual(selectedTab.fill, idleTab.fill);
  await page.waitForSelector(slot('cedar') + '[data-icon="idle"] .bc-chat-idle');
  assert.ok(await page.$eval(tab('cedar'), button => {
    const slot = button.firstElementChild, dot = slot.querySelector('.bc-chat-idle');
    const style = getComputedStyle(dot);
    return slot.getBoundingClientRect().right < button.lastElementChild.getBoundingClientRect().left &&
      dot.offsetWidth === 5 && style.backgroundColor !== 'transparent' && getComputedStyle(slot).overflow === 'hidden';
  }));
  await page.evaluate(() => {
    for (const id of ['main','cedar']) activityFeed.session({id,state:'running',recent:[],
      latestActivity:{seq:1,kind:'search',title:'检索',status:'running'}});
  });
  await page.waitForSelector(slot('cedar') + ' use[href="#lucide-search"]');
  await page.waitForSelector(slot('main') + ' use[href="#lucide-search"]');
  const stroke = selector => page.$eval(selector, icon => getComputedStyle(icon).stroke);
  const activityStroke = await stroke(panel + ' #phoneActivitySummary .activity-icon svg');
  for (const id of ['cedar','main']) assert.equal(await stroke(slot(id) + ' svg'), activityStroke);
  assert.deepEqual(await tabPaint('cedar'), idleTab);
  assert.deepEqual(await tabPaint('main'), selectedTab);
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion', value:'no-preference'}]);
  await page.$eval(tab('cedar'), button => {
    const animate = Element.prototype.animate;
    window.tabRolls = [];
    window.restoreTabAnimation = () => { Element.prototype.animate = animate; };
    Element.prototype.animate = function(frames, options) {
      if (button.contains(this) && options?.id === 'chat-activity-roll') {
        const incoming = this.lastElementChild.querySelector('use');
        window.tabRolls.push([incoming?.getAttribute('href'), this.children.length, frames.at(-1).transform]);
      }
      return animate.call(this, frames, options);
    };
    for (const item of [{kind:'command'}, {kind:'tool',tool:'functions.exec_command'}, {kind:'message'}]) {
      activityFeed.pulse('cedar', item);
    }
  });
  await page.waitForFunction(() => window.tabRolls.length === 3);
  assert.deepEqual(await page.evaluate(() => window.tabRolls), ['terminal','terminal','message-square'].map(name =>
    ['#lucide-' + name, 2, 'translateY(-50%)']));
  await page.waitForFunction(sel => !document.querySelector(sel).getAnimations({subtree:true}).length, {}, slot('cedar'));
  assert.deepEqual(await tabPaint('cedar'), idleTab);
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion', value:'reduce'}]);
  await page.evaluate(() => activityFeed.pulse('cedar', {kind:'tool',tool:'apply_patch'}));
  await page.waitForSelector(slot('cedar') + ' use[href="#lucide-file-pen-line"]');
  assert.equal(await page.evaluate(() => window.tabRolls.length), 3);
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion', value:'no-preference'}]);
  await page.evaluate(() => {
    window.restoreTabAnimation();
    for (const id of ['main','cedar']) activityFeed.session({id,state:'idle',recent:[]});
  });
  await page.waitForFunction(sel => !document.querySelector(sel).hasAttribute('aria-description') ||
    !document.querySelector(sel).getAttribute('aria-description').includes('工作中'), {}, tab('cedar'));
  assert.equal(await page.$eval(slot('cedar'), el => el.dataset.icon), 'file-pen-line');
  await page.waitForSelector(slot('cedar') + '[data-icon="idle"] .bc-chat-idle');
  assert.equal(await page.$eval(tab('cedar'), button => button.getAttribute('aria-description')), '空闲');
  assert.deepEqual(await tabPaint('cedar'), idleTab);
  assert.equal(await page.$eval(tab('main'), b => b.getAttribute('aria-pressed')), 'true');
  // An arriving chat may enter the strip once the user's pointer leaves.
  const nextSnapshot = page.waitForResponse(r => r.url().endsWith('/business/recent-chats') && r.request().method() === 'GET');
  publishChatActivity('daily');
  await nextSnapshot;
  assert.deepEqual(await order(), ['cedar','main']);
  await page.click(field);
  await page.waitForFunction(() => document.querySelector('#businessChatTabs button').dataset.id === 'daily');
  assert.deepEqual(await order(), ['daily','main','cedar']);
  assert.equal(await page.$eval(tab('main'), b => b.getAttribute('aria-pressed')), 'true');
  await checkAnchor('main');
  ['alder','ruichong','ruxiayuan','extra'].forEach(publishChatActivity);
  await page.waitForSelector('#businessAllChats', {visible:true});
  await page.click('#businessAllChats summary');
  await page.type('#businessAllChats input', 'ced');
  await page.evaluate(() => activityFeed.pulse('cedar', {kind:'command'}));
  await page.waitForSelector('#businessAllChats button[data-id="cedar"] use[href="#lucide-terminal"]');
  await page.click('#businessAllChats button[data-id="cedar"]');
  await page.waitForSelector(tab('cedar') + '[aria-pressed="true"]');
  assert.equal(await page.$eval('#businessChatTabs button', rows => rows.length), 6);
  const cedarDraft = await page.$eval(field, input => input.value);
  await page.$eval(field, input => { window.panelInput = input; input.setSelectionRange(1, 2); });
  const otherTab = await page.browser().newPage();
  try {
    await otherTab.bringToFront();
    await page.waitForFunction(() => document.hidden, {polling:100, timeout:5000});
    assert.ok(await page.$eval(panel, el => !el.hidden && !el.inert));
    await page.bringToFront();
    await page.waitForFunction(() => !document.hidden);
    assert.deepEqual(await page.$eval(field, input =>
      [window.panelInput === input, input.value, input.selectionStart, input.selectionEnd]),
      [true, cedarDraft, Math.min(1,cedarDraft.length), Math.min(2,cedarDraft.length)]);
  } finally { await otherTab.close(); }
  assert.equal(await page.$eval(button('cedar'), el => el.getAttribute('aria-expanded')), 'true');
  await closeSession('cedar');
  await page.click('#openGlobalSettings');
  assert.equal(await page.$('#businessChatLimit'), null);
  await page.click('#saveGlobalSettings');
  await page.waitForSelector('#globalSettingsDialog', {hidden:true});
  await page.click('#businessFit');
}

async function verifyCanvasVoice(page) {
  const mic = '#businessRecordButton';
  const panel = '#businessVoicePanel';
  const toggle = panel + ' #toggleRecording';
  const confirm = panel + ' #confirmRecording';
  const outline = '#businessCanvas [data-node-id="session:main"] .bc-shape';
  const bounds = () => page.$eval(outline, shape => shape.getBoundingClientRect().toJSON());
  const inputPaths = () => canvasInputRoutes(page);
  assert.deepEqual(await page.$$eval('#businessCanvas [data-node-id^="session:"] .bc-voice-button', buttons =>
    buttons.map(button => button.closest('[data-node-id]').dataset.nodeId).sort()), ['session:cedar', 'session:main']);

  // Exercise Chromium's real recorder on its synthetic microphone; reject one upload locally.
  await page.evaluate(() => {
    const probe = window.canvasVoiceProbe = {uploads: []};
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function(...args) {
      probe.recorder = this;
      return start.apply(this, args);
    };
    const fetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      if (new URL(resource, location.href).pathname === '/api/chat/cedar/messages' && options?.body instanceof FormData) {
        const form = options.body, file = form.get('audio');
        probe.uploads.push({file, text: form.get('text'), files: form.getAll('files').map(item => item.name)});
        if (probe.uploads.length === 1) {
          return Promise.resolve(new Response(JSON.stringify({error: '测试用录音发送失败'}), {
            status: 503, headers: {'Content-Type': 'application/json'},
          }));
        }
      }
      return fetch(resource, options);
    };
  });

  const point = await page.$eval(mic, button => {
    const bounds = button.getBoundingClientRect();
    return {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2};
  });
  const micPaint = () => page.$eval(mic, button => [button, button.querySelector('svg')].map(el => {
    const style = getComputedStyle(el);
    return [style.borderTopWidth, style.backgroundColor, style.boxShadow];
  }));
  const plain = ['0px', 'rgba(0, 0, 0, 0)', 'none'];
  await page.mouse.move(0, 0);
  assert.deepEqual(await micPaint(), [plain, plain]);
  assert.equal(await page.$eval(mic, button => button.title), '');
  const nodeFill = () => page.$eval(outline, shape => getComputedStyle(shape).fill);
  const restingFill = await nodeFill();
  await page.mouse.move(point.x, point.y);
  const [buttonPaint, iconPaint] = await micPaint();
  assert.notDeepEqual(buttonPaint, plain);
  assert.deepEqual(iconPaint, plain);
  assert.equal(await nodeFill(), restingFill, 'Hovering the microphone should not highlight the session card');
  await page.mouse.down();
  await page.mouse.move(point.x + 12, point.y, {steps: 3});
  await page.mouse.up();
  assert.ok(await page.$eval(panel, el => el.hidden), 'Dragging across the microphone must not start recording');

  await assertMainRows(page);
  const closed = await bounds();
  const originalPaths = await inputPaths();
  assert.equal(originalPaths.length, 2);
  await page.focus(mic);
  await page.keyboard.press('Enter');
  await page.waitForSelector(toggle + '[aria-label="暂停录音"]:enabled', {visible: true});
  assert.ok(await page.$eval(toggle, button => button.matches(':focus-visible') &&
    parseFloat(getComputedStyle(button, '::after').borderBottomWidth) > 0), 'Keyboard focus has a visible underline');
  assert.deepEqual(await micPaint(), [plain, plain]);
  await assertMainRows(page, {recording: true});
  await assertSharedIcons(page);
  const open = await bounds();
  assert.deepEqual(open, closed, 'Recording in the header keeps the card and activity rows in place');
  const outgoing = await page.$eval('[data-edge-id="main-conversation"] .bc-edge-line', path =>
    path.getPointAtLength(0).matrixTransform(path.getScreenCTM()).y);
  const scale = await page.$eval(outline, shape => shape.getScreenCTM().a);
  const bubbleFloor = open.bottom - Math.min(10, open.height / scale / 6) * scale;
  assert.ok(Math.abs(outgoing - bubbleFloor) < 1, 'The conversation link follows the expanded bubble');
  assert.deepEqual(await inputPaths(), originalPaths, 'Opening the recorder must keep all three input routes aligned');
  await assertNeutralChrome(page, '#businessVoicePanel :is(.recording-wave span, .composer-icon svg)');
  await assertCanvasVoiceIconSizes(page);
  const activeArtwork = await visibleRecorderArtwork(page);
  const stage = await page.$eval('#businessCanvas', el => el.getBoundingClientRect().toJSON());
  const panLeft = point.x < stage.left + stage.width / 2;
  const endX = panLeft ? stage.left + 8 : stage.right - 8, endY = stage.bottom - 8;
  await page.mouse.move(panLeft ? stage.right - 8 : stage.left + 8, stage.top + stage.height / 2);
  await page.mouse.down({button:'middle'});
  await page.mouse.move(endX, endY, {steps:12});
  await page.mouse.up({button:'middle'});
  await page.waitForSelector(panel + '[data-docked]', {visible:true});
  const floatingBox = () => page.$eval(panel, el => el.getBoundingClientRect().toJSON());
  const floating = await floatingBox();
  assert.ok(floating.left >= stage.left && floating.right <= stage.right && floating.top >= stage.top &&
    floating.bottom <= stage.bottom && Math.abs(endY - floating.bottom) <= 16 &&
    endX >= floating.left - 16 && endX <= floating.right + 16, 'Dock the recorder beside the pointer inside the canvas');
  assert.ok(!(await page.$eval(panel, el => el.innerText)).includes('main录音'));
  assert.equal(await page.evaluate(() => canvasVoiceProbe.recorder.state), 'recording');
  await page.hover(confirm);
  assert.deepEqual(await floatingBox(), floating, 'The controls stay still while the pointer approaches');
  await page.click(toggle);
  await page.waitForSelector(toggle + '[aria-label="继续录音"]:enabled');
  assert.equal(await page.evaluate(() => canvasVoiceProbe.recorder.state), 'paused');
  await page.click('#businessFit');
  await page.waitForSelector(panel + ':not([data-docked])', {visible:true});
  await page.click('#navActivity');
  await page.click('#navBusiness');
  await page.waitForSelector('#businessVoiceControls #resumeIcon', {visible: true});
  assert.equal(await page.evaluate(() => canvasVoiceProbe.recorder.state), 'paused');
  const pausedArtwork = await visibleRecorderArtwork(page);
  for (const deltaY of [0, 160, -160, -650, -650]) {
    if (deltaY) {
      const bubble = await bounds();
      const previous = await page.$eval('#businessZoomValue', el => el.textContent);
      await page.mouse.move(bubble.left + 3, bubble.top + 3);
      await page.mouse.wheel({deltaY});
      await page.waitForFunction(value => document.querySelector('#businessZoomValue').textContent !== value, {}, previous);
    }
    await assertCanvasVoiceIconSizes(page);
  }
  assert.ok(await page.$eval('#businessZoomValue', el => parseInt(el.textContent) >= 300));
  await page.click('#businessZoomIn');
  await page.click('#businessZoomIn');
  assert.equal(await page.$eval('#businessZoomValue', el => el.textContent), '400%');
  await assertCanvasVoiceIconSizes(page);
  await page.click('#businessFit');
  for (let i = 0; i < 12; i++) await page.click('#businessZoomOut');
  assert.equal(await page.$eval('#businessZoomValue', el => el.textContent), '10%');
  await page.waitForSelector(panel + '[data-docked] #toggleRecording:enabled', {visible: true});
  await assertCanvasVoiceIconSizes(page);
  assert.ok(await page.$eval(toggle, el => {
    const rect = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  }), 'The paused recorder stays reachable at overview zoom');
  await page.click('#businessFit');
  await page.waitForSelector(panel + ':not([data-docked]) #toggleRecording:enabled', {visible: true});
  await page.click(toggle);
  await page.waitForSelector(toggle + '[aria-label="暂停录音"]:enabled');
  assert.equal(await page.evaluate(() => canvasVoiceProbe.recorder.state), 'recording');
  await page.click(panel + ' #cancelRecording');
  await page.waitForSelector(panel, {hidden: true});
  const collapsed = await bounds();
  assert.deepEqual(await inputPaths(), originalPaths, 'The input routes keep their alignment after recording');
  assert.ok(Math.abs(collapsed.width - closed.width) < 1 && Math.abs(collapsed.height - closed.height) < 1,
    'Cancelling restores the resting node size');
  assert.deepEqual(await page.evaluate(() => [canvasVoiceProbe.uploads.length,
    ...canvasVoiceProbe.recorder.stream.getTracks().map(track => track.readyState)]), [0, 'ended']);

  await page.evaluate(() => {
    const devices = navigator.mediaDevices;
    const get = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async options => {
      const stream = await get(options);
      await new Promise(resolve => { canvasVoiceProbe.allow = resolve; });
      devices.getUserMedia = get;
      return stream;
    };
  });
  const cedarMic = '#businessCanvas .bc-voice-button[data-session="cedar"]';
  await page.click(cedarMic);
  await page.waitForFunction(() => Boolean(canvasVoiceProbe.allow));
  assert.ok(await page.$eval('#businessTools #recordButton', button => button.disabled));
  assert.ok(await page.$eval(mic, button => button.disabled));
  await page.click('#navActivity');
  await page.evaluate(() => canvasVoiceProbe.allow());
  await page.waitForFunction(() => canvasVoiceProbe.recorder.state === 'recording');
  await page.evaluate(() => { canvasVoiceProbe.crossPage = canvasVoiceProbe.recorder; });
  for (const route of ['#navChat', '#navBusiness', '#navActivity', '#navBusiness']) {
    await page.click(route);
    assert.ok(await page.evaluate(() => canvasVoiceProbe.crossPage === canvasVoiceProbe.recorder &&
      canvasVoiceProbe.recorder.state === 'recording' && canvasVoiceProbe.recorder.stream.active));
  }
  await page.waitForSelector(confirm + ':enabled', {visible: true});
  assert.equal(await page.$eval(panel, el => el.getAttribute('aria-label')), 'cedar录音');
  assert.equal(await page.$eval(cedarMic, el => el.getAttribute('aria-expanded')), 'true');
  await waitForWaveSignal(page, '#businessVoicePanel');
  await page.mouse.move(stage.right - 10, stage.top + 8);
  await page.mouse.wheel({deltaY:1800});
  await page.waitForSelector(panel + '[data-docked] #confirmRecording:enabled', {visible:true});
  assert.ok(!(await page.$eval(panel, el => el.innerText)).includes('cedar录音'));
  await page.click(confirm);
  await page.waitForFunction(() => window.canvasVoiceProbe.uploads.length === 1 &&
    !document.querySelector('#confirmRecording').disabled &&
    document.querySelector('#businessVoiceNotice').checkVisibility() &&
    document.querySelector('#businessVoiceNotice').textContent.includes('测试用录音发送失败'));
  const notice = await page.$eval('#businessVoiceNotice', el => el.getBoundingClientRect().toJSON());
  assert.ok(notice.right <= stage.right && notice.left >= stage.left && notice.top >= stage.top &&
    notice.bottom <= stage.bottom, 'A failed upload can be read and retried at the canvas edge');
  const posted = page.waitForRequest(request => new URL(request.url()).pathname === '/api/chat/cedar/messages' &&
    request.method() === 'POST' && request.headers()['content-type']?.startsWith('multipart/form-data'));
  await page.click(confirm);
  await posted;
  await page.waitForSelector(panel + ' #recordingStrip', {hidden: true});
  assert.ok(await page.$eval(panel, node => node.hidden));
  assert.ok(await page.$eval(mic, button => button.checkVisibility()));
  const sent = await page.evaluate(() => {
    const {uploads, recorder} = canvasVoiceProbe;
    return {attempts: uploads.length, sameAudio: uploads[0].file === uploads[1].file,
      size: uploads[1].file?.size, type: uploads[1].file?.type, text: uploads[1].text, files: uploads[1].files,
      stopped: recorder.stream.getTracks().every(track => track.readyState === 'ended'),
      draft: document.querySelector('#messageInput').value, draftFiles: document.querySelector('#draftFiles').textContent};
  });
  assert.equal(sent.attempts, 2);
  assert.ok(sent.sameAudio && sent.size > 0 && sent.stopped, 'Retry sends the captured audio after releasing the microphone');
  assert.match(sent.type, /^audio\//);
  assert.equal(sent.text, '');
  assert.deepEqual(sent.files, []);
  assert.equal(sent.draft, '从画布继续的草稿');
  assert.match(sent.draftFiles, /chat-draft.txt/);
  assert.equal(new URL(page.url()).hash, '#business');
  await page.click('#businessFit');
  return {activeArtwork, pausedArtwork};
}

async function snapshotActivity(page, selector) {
  await page.waitForSelector(selector + ' .chat-turn[data-turn-id="canvas-task"] [data-phase="commentary"] strong', {visible: true});
  return page.$eval(selector, body => ({
    messages: [...body.querySelectorAll('.chat-turn-message[data-seq]')].map(el =>
      [el.dataset.side, el.dataset.phase, el.textContent, el.querySelector('strong')?.textContent]),
    tool: body.querySelector('.chat-turn-live .chat-summary-title')?.textContent,
  }));
}

async function verifyWorkspaceVoice(page, origin) {
  await page.setViewport({width:1280, height:760, isMobile:false, hasTouch:false});
  await page.goto(origin + '?world-monitor#activity');
  await page.waitForSelector('#navActivity[aria-current="page"]', {visible:true});
  const inline = '#inlineVoice';
  const active = inline + ' #toggleRecording[aria-label="暂停录音"]:enabled';
  const openVoice = () => page.click('#recordButton');
  async function checkPhoneReveal(anchor) {
    const states = await page.evaluate(() => {
      document.querySelector('#recordButton').click();
      const strip = document.querySelector('#inlineVoiceControls');
      const [animation] = strip.getAnimations();
      const duration = animation.effect.getTiming().duration;
      animation.pause();
      const sample = time => {
        animation.currentTime = time;
        const box = strip.getBoundingClientRect(), y = box.top + box.height/2;
        return {width: box.width, left: strip.contains(document.elementFromPoint(box.left + 8,y)),
          right: strip.contains(document.elementFromPoint(box.right - 8,y))};
      };
      const frames = [0, duration/2, duration].map(sample);
      animation.finish();
      return frames;
    });
    assert.ok(states.every(s => s.width === states[0].width), 'Revealing the recorder must not resize the toolbar');
    assert.deepEqual([states[0].left, states[0].right], [anchor === 'left', anchor === 'right']);
    assert.ok(states[2].left && states[2].right);
  }
  const micRect = () => page.$eval('#recordButton', mic => mic.getBoundingClientRect().toJSON());
  const recorderStyle = () => page.$eval('#recordingStrip', strip => {
    const frame = getComputedStyle(strip.closest('.tool-buttons #inlineVoice, .canvas-toolbar'));
    const waves = [...strip.querySelectorAll('.recording-wave')].map(wave => {
      const bar = getComputedStyle(wave.firstElementChild);
      return [wave.childElementCount, getComputedStyle(wave).justifyContent, bar.backgroundColor, bar.height, bar.borderRadius];
    });
    const buttons = [...strip.querySelectorAll('button')].map(button => {
      const style = getComputedStyle(button), icon = getComputedStyle(button.querySelector('svg:not([hidden])'));
      return [button.offsetWidth, button.offsetHeight, style.borderStyle, style.borderWidth, style.borderRadius, style.backgroundColor,
        icon.width, icon.height, icon.stroke, icon.strokeWidth];
    });
    return {frame:[frame.backgroundColor, frame.border, frame.borderRadius, frame.padding], waves, buttons,
      order:[...strip.children].map(child => child.id || child.className)};
  });
  const waveWidths = () => page.$$eval('#recordingStrip .recording-wave', waves => waves.map(wave => wave.getBoundingClientRect().width));
  const assertInlineWaves = async () => {
    await assertWaveformBars(page, '#recordingStrip', 24);
    assert.ok(await page.$eval('#recordingStrip', strip => {
      const rects = [...strip.children].map(child => child.getBoundingClientRect());
      const [cancel, leftWave, pause, rightWave, send] = rects;
      return rects.length === 5 && leftWave.width >= 20 && Math.abs(leftWave.width - rightWave.width) < 1 &&
        [leftWave, rightWave].every(wave => Math.abs(wave.top + wave.height / 2 - pause.top - pause.height / 2) < 1) &&
        cancel.right <= leftWave.left + 1 && leftWave.right <= pause.left + 1 &&
        pause.right <= rightWave.left + 1 && rightWave.right <= send.left + 1;
    }), 'Both waveforms occupy visible space between the three buttons on the same row');
  };
  const assertPhoneComposerGroups = async () => {
    assert.ok(await page.$eval('.composer-actions', row => {
      const rect = selector => row.querySelector(selector).getBoundingClientRect();
      const mode = rect('#conversationMode'), pause = rect('#sessionPause'), send = rect('#sendButton');
      const attach = rect('#attachButton');
      const mic = rect(row.querySelector('#recordButton').hidden ? '#inlineVoice' : '#recordButton');
      const edge = row.getBoundingClientRect(), gap = .2 * parseFloat(getComputedStyle(document.documentElement).fontSize);
      const style = getComputedStyle(row.querySelector('#sendButton'));
      return Math.abs(attach.left - edge.left) < 1 && Math.abs(mic.left - attach.right) < 1 &&
        mic.right <= mode.left && Math.abs(pause.left - mode.right - gap) < 1 &&
        Math.abs(send.left - pause.right - gap) < 1 && Math.abs(send.right - edge.right) < 1 &&
        style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.boxShadow === 'none';
    }), 'Voice stays on the left and mode, session pause and send form a compact group on the right');
  };
  const assertComposerRow = async () => {
    const actions = await page.evaluate(() => ['#attachButton', '#cancelRecording', '#toggleRecording', '#confirmRecording',
      '#conversationMode', '#sessionPause', '#sendButton'].map(sel => {
      const button = document.querySelector(sel), r = button.getBoundingClientRect();
      return {x:r.x, right:r.right, y:r.y + r.height/2, width:r.width,
        reachable:button.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2))};
    }));
    assert.ok(actions.every((item, i) => item.reachable && item.width > 0 && Math.abs(item.y - actions[0].y) < 2 &&
      (!i || actions[i - 1].right <= item.x + 1)), 'Keep each composer action reachable on one row: ' + JSON.stringify(actions));
  };
  const assertExpandedAt = async (mic, host) => {
    const row = await page.$eval(host + ' #inlineVoiceControls', async controls => {
      await Promise.all(controls.getAnimations().map(animation => animation.finished));
      return ['#cancelRecording', '#toggleRecording', '#confirmRecording'].map(selector => {
        const button = controls.querySelector(selector), rect = button.getBoundingClientRect();
        const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        return {...rect.toJSON(), reachable: button.contains(target)};
      });
    });
    const [cancel, pause, send] = row;
    assert.ok(row.every(button => button.reachable), 'All recording controls are reachable: ' + JSON.stringify(row));
    assert.ok(cancel.left >= 0 && cancel.right <= pause.left && pause.right <= send.left, JSON.stringify(row));
    assert.ok(row.every(button => Math.abs(button.y + button.height / 2 - mic.y - mic.height / 2) <= 1),
      'Controls stay on the microphone row: ' + JSON.stringify({mic, row}));
    if (host === '.composer-actions') {
      const attachment = await page.$eval('#attachButton', el => el.getBoundingClientRect().toJSON());
      const frame = await page.$eval('#inlineVoice', el => {
        const style = getComputedStyle(el);
        return {left:el.getBoundingClientRect().left, inset:parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth)};
      });
      assert.ok(Math.abs(attachment.right - mic.left) <= 1 && Math.abs(attachment.right - frame.left) <= 1 &&
        Math.abs(frame.left + frame.inset - cancel.left) <= 1 &&
        Math.abs(attachment.top + attachment.height / 2 - mic.top - mic.height / 2) <= 1,
        'The microphone and expanded strip start immediately after the attachment: ' + JSON.stringify({attachment, mic, row}));
      await assertComposerRow();
      return;
    }
    assert.ok(cancel.left < mic.left, 'Floating toolbars expand to the left.');
    assert.ok(Math.abs(send.right - mic.right) <= 1 && Math.abs(send.width - mic.width) <= 1,
      'Send occupies the original microphone position: ' + JSON.stringify({mic, send}));
  };
  const installProbe = () => page.evaluate(() => {
    if (window.workspaceVoiceProbe) return;
    const probe = window.workspaceVoiceProbe = {captures:0, uploads:[], deny:false};
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async options => {
      probe.captures++;
      if (probe.deny) throw new DOMException('Denied', 'NotAllowedError');
      probe.stream = await get(options);
      return probe.stream;
    };
    const fetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      if (location.hash === '#business' && new URL(resource, location.href).pathname === '/api/messages' && options?.body instanceof FormData) {
        probe.uploads.push(options.body.get('audio'));
        if (probe.uploads.length === 1) return Promise.resolve(new Response(JSON.stringify({error:'请重试发送'}), {status:503}));
      }
      return fetch(resource, options);
    };
  });
  await installProbe();
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.press('KeyV');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  assert.equal(await page.evaluate(() => workspaceVoiceProbe.captures), 0);
  const assertNoCornerMic = async () => {
    await page.waitForSelector('#businessVoiceDock', {hidden:true});
    await page.waitForSelector('#recordButton', {hidden:true});
    assert.equal(await page.$eval('#inlineVoice', el => el.checkVisibility()), false);
  };
  await assertNoCornerMic();
  await page.click('#navWorldMonitor');
  await page.waitForSelector('#worldMonitorPage', {visible:true});
  await assertNoCornerMic();
  await page.click('#navBusiness');
  await page.waitForSelector('#businessTools #recordButton', {visible:true});
  const dockMic = await micRect();
  await openVoice();
  await page.waitForSelector(active, {visible:true});
  await assertExpandedAt(dockMic, '#businessTools');
  assert.equal(await page.$eval('#inlineVoiceControls', controls => getComputedStyle(controls).animationName), 'voice-reveal');
  await page.click('#navActivity');
  await page.waitForSelector('#activityPage', {visible:true});
  await assertNoCornerMic();
  await page.click('#navChat');
  await page.waitForSelector('.composer-actions ' + active, {visible:true});
  await page.click('#navBusiness');
  await page.waitForSelector('#businessTools ' + active, {visible:true});
  await page.click(active);
  await page.waitForSelector(inline + ' #toggleRecording[aria-label="继续录音"]', {visible:true});
  assert.equal(await page.evaluate(() => workspaceVoiceProbe.captures), 1);
  await page.click(inline + ' #confirmRecording');
  await page.waitForFunction(() => document.querySelector('#inlineVoiceNotice').textContent === '请重试发送');
  await page.click(inline + ' #confirmRecording');
  await page.waitForFunction(() => workspaceVoiceProbe.uploads.length === 2 &&
    !document.querySelector('#confirmRecording .loom-loading-spinner'));
  assert.ok(await page.$eval('#businessTools #recordButton', button => button.checkVisibility()));
  assert.ok(await page.$$eval('#inlineVoiceNotice, #businessVoiceNotice', notices =>
    notices.every(notice => notice.hidden && !notice.textContent)));
  assert.ok(await page.evaluate(() => workspaceVoiceProbe.uploads.length === 2 && workspaceVoiceProbe.uploads[0].size > 0 &&
    workspaceVoiceProbe.uploads[0] === workspaceVoiceProbe.uploads[1] && !workspaceVoiceProbe.stream.active));

  await page.click('#navChat');
  await page.waitForSelector('#messageInput', {visible:true});
  await page.type('#messageInput', '保留草稿');
  const draftText = await page.$eval('#messageInput', input => input.value);
  const chatMic = await micRect();
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
  await openVoice();
  await page.waitForSelector(active, {visible:true});
  await assertExpandedAt(chatMic, '.composer-actions');
  const chatStyle = await recorderStyle();
  const chatWaveWidths = await waveWidths();
  assert.equal(await page.$eval('#inlineVoiceControls', controls => getComputedStyle(controls).animationName), 'none');
  await page.click(inline + ' #cancelRecording');
  assert.deepEqual(await page.$eval('#messageInput', input => [input.value, document.activeElement.id]), [draftText,'recordButton']);
  await page.emulateMediaFeatures([]);

  await page.click('#navBusiness');
  await page.waitForSelector('#businessTools #recordButton', {visible:true});
  assert.ok(await page.$eval('#businessTools', tools => {
    const buttons = [...tools.querySelectorAll('button')].filter(b => b.checkVisibility());
    const rect = tools.getBoundingClientRect(), stage = tools.parentElement.getBoundingClientRect();
    return buttons.length === 6 && buttons.at(-1).id === 'recordButton' &&
      buttons.every(b => b.offsetWidth <= 30 && b.offsetHeight <= 30) &&
      stage.right - rect.right < 12 && stage.bottom - rect.bottom < 12;
  }));
  for (const id of ['businessZoomOut', 'businessZoomIn', 'businessFit', 'businessReset', 'businessDepth', 'recordButton']) {
    await assertMouseFeedback(page, '#businessTools #' + id);
  }
  const canvasMic = await micRect();
  await openVoice();
  await page.waitForSelector(active, {visible:true});
  assert.equal(await page.$eval(inline, el => el.getAttribute('aria-label')), 'main语音输入');
  assert.ok(await page.$eval('#voiceDestination', el => el.hidden));
  await assertExpandedAt(canvasMic, '#businessTools');
  const toolbarStyle = await recorderStyle();
  const desktopStripWidth = await page.$eval('#recordingStrip', strip => strip.getBoundingClientRect().width);
  await assertWaveformBars(page, '#inlineVoice', 24);
  assert.deepEqual(chatStyle, toolbarStyle, 'Chat and Business should display the same expanded recorder');
  assert.deepEqual(await waveWidths(), chatWaveWidths, 'The two waveforms should occupy the same space on desktop');
  for (const id of ['cancelRecording', 'toggleRecording', 'confirmRecording']) {
    await assertMouseFeedback(page, inline + ' #' + id);
  }
  await page.click(inline + ' #cancelRecording');
  await page.click('#businessRecordButton');
  await page.waitForSelector('#businessVoicePanel #toggleRecording:enabled', {visible:true});
  assert.deepEqual(await recorderStyle(), toolbarStyle, 'The card recorder uses the same frame, buttons and waves as the toolbar');
  const captures = await page.evaluate(() => workspaceVoiceProbe.captures);
  await openVoice();
  await page.waitForSelector(active, {visible:true});
  assert.equal(await page.evaluate(() => workspaceVoiceProbe.captures), captures);
  await page.click(inline + ' #cancelRecording');

  await page.setViewport({width:320,height:700,isMobile:true,hasTouch:true});
  await installProbe();
  await page.waitForSelector('#businessVoiceDock #recordButton', {visible:true});
  await page.tap('#recordButton');
  await page.waitForSelector(active, {visible:true});
  assert.equal(await page.$eval(inline, el => el.getAttribute('aria-label')), 'main语音输入');
  await page.$eval('#inlineVoiceControls', controls => Promise.all(controls.getAnimations().map(animation => animation.finished)));
  await page.tap(inline + ' #cancelRecording');
  await page.waitForSelector(inline, {hidden:true});
  await page.evaluate(() => { workspaceVoiceProbe.deny = true; });
  await page.evaluate(() => { location.hash = 'business'; });
  await page.waitForSelector('#businessVoiceDock #recordButton', {visible:true});
  await openVoice();
  await page.waitForFunction(() => document.querySelector('#inlineVoiceNotice').checkVisibility() &&
    document.querySelector('#inlineVoiceNotice').textContent.includes('允许访问麦克风'));
  await page.tap('#dismissVoiceNotice');
  await page.evaluate(() => { workspaceVoiceProbe.deny = false; });
  const phoneMic = await micRect();
  await checkPhoneReveal('right');
  await page.waitForSelector(active, {visible:true});
  await assertExpandedAt(phoneMic, '#businessVoiceDock');
  const phoneStyle = await recorderStyle();
  assert.deepEqual(phoneStyle.order, toolbarStyle.order);
  assert.deepEqual(phoneStyle.waves, toolbarStyle.waves);
  assert.deepEqual(phoneStyle.frame, toolbarStyle.frame, 'Phone and desktop use the same expanded recorder frame');
  assert.equal(await page.$eval('#recordingStrip', strip => strip.getBoundingClientRect().width), desktopStripWidth,
    'The recorder keeps its desktop width when it fits on a narrow phone');
  assert.ok(phoneStyle.buttons.every(([width, height]) => width >= 44 && height >= 44), 'Recording controls remain touch-sized');
  await assertInlineWaves();
  assert.ok(await page.$eval(inline, panel => {
    const r = panel.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && r.bottom < visualViewport.height && r.top > visualViewport.height / 2;
  }));
  await page.evaluate(() => { location.hash = 'chat'; });
  await page.waitForSelector('.composer-actions #inlineVoice #toggleRecording:enabled', {visible:true});
  assert.equal(await page.$eval('#voiceDestination', el => el.innerText), 'main');
  await assertComposerRow();
  await page.evaluate(() => { location.hash = 'business'; });
  await page.waitForSelector('#businessVoiceDock #inlineVoice #cancelRecording', {visible:true});
  await page.tap(inline + ' #cancelRecording');
  await page.waitForSelector('#businessVoiceDock #recordButton', {visible:true});
  await page.evaluate(() => { location.hash = 'chat'; });
  await page.waitForSelector('.composer-actions #recordButton', {visible:true});
  const phoneChatMic = await micRect();
  await assertPhoneComposerGroups();
  for (const [action, icon] of [['暂停', 'pause'], ['继续', 'play']]) {
    await page.waitForFunction((action, icon) => {
      const button = document.querySelector('#sessionPause');
      const svg = button.querySelector('svg');
      return !button.disabled && button.getAttribute('aria-label') === action + 'main 会话' &&
        !button.querySelector('span')?.checkVisibility() && svg?.checkVisibility() &&
        svg.firstElementChild.getAttribute('href') === '#lucide-' + icon && svg.getBBox().width > 0;
    }, {}, action, icon);
    await page.tap('#sessionPause');
  }
  await page.waitForSelector('#sessionPause[aria-label="暂停main 会话"]:enabled');
  await checkPhoneReveal('left');
  await page.waitForSelector(active, {visible:true});
  await assertExpandedAt(phoneChatMic, '.composer-actions');
  await assertPhoneComposerGroups();
  await page.tap('#conversationMode');
  const humor = '#modeOptions [data-id="humor"]';
  await page.waitForSelector(humor, {visible:true});
  assert.ok(await page.$eval(humor, option => {
    const r = option.getBoundingClientRect(), trigger = document.querySelector('#conversationMode').getBoundingClientRect();
    return r.bottom <= trigger.top && r.left >= 0 && r.right <= innerWidth &&
      option.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
  }), 'Mode options can be tapped above the open recorder');
  const modeSaved = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/mode' && response.request().method() === 'POST');
  await page.tap(humor);
  assert.deepEqual((await (await modeSaved).json()).selectedIds, ['humor']);
  await page.waitForSelector(humor + '[aria-selected="true"]', {visible:true});
  assert.equal(await page.$eval('#conversationMode', trigger => trigger.getAttribute('aria-expanded')), 'true');
  await page.tap('#conversationMode');
  await page.waitForSelector('#modeOptions', {hidden:true});
  assert.equal(await page.$eval('#conversationMode', trigger => trigger.value), 'humor');
  await page.waitForSelector(active, {visible:true});
  await assertExpandedAt(phoneChatMic, '.composer-actions');
  const phoneChatStyle = await recorderStyle();
  assert.deepEqual(phoneChatStyle.frame, chatStyle.frame);
  assert.deepEqual(phoneChatStyle.order, chatStyle.order);
  assert.deepEqual(phoneChatStyle.waves, chatStyle.waves);
  assert.deepEqual(phoneChatStyle.buttons.map(button => button.slice(2)), chatStyle.buttons.map(button => button.slice(2)));
  assert.ok(phoneChatStyle.buttons.every(([width, height]) => width >= 24 && height >= 44));
  const [leftWave] = await waveWidths();
  await assertInlineWaves();
  await page.tap('#messageInput');
  assert.equal(await page.$eval('#messageInput', input => input.value), draftText);
  await page.$eval('#messageInput', input => input.select());
  await page.type('#messageInput', '录音时的草稿');
  await page.tap(inline + ' #cancelRecording');
  assert.equal(await page.$eval('#messageInput', input => input.value), '录音时的草稿');
  await page.waitForSelector('.composer-actions #recordButton', {visible:true});
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.waitForFunction(() => parseFloat(document.documentElement.style.getPropertyValue('--visible-height')) === 844);
  const widerMic = await micRect();
  await assertPhoneComposerGroups();
  await page.tap('#recordButton');
  await page.waitForSelector(active, {visible:true});
  await assertExpandedAt(widerMic, '.composer-actions');
  await assertPhoneComposerGroups();
  const widerWaves = await waveWidths();
  await assertInlineWaves();
  assert.ok(widerWaves[0] > leftWave,
    'The waveform grows into the available space on the wider phone');
  await page.setViewport({width:844,height:390,isMobile:true,hasTouch:true});
  await assertPhoneComposerGroups();
  await assertInlineWaves();
  await waitForWaveSignal(page, '#recordingStrip');
  await page.tap(inline + ' #toggleRecording');
  await page.waitForFunction(() => document.querySelector('#inlineVoiceState').textContent === '已暂停');
  const levels = () => page.$$eval('#recordingStrip .recording-wave span', bars => bars.map(bar => bar.style.transform));
  const pausedLevels = await levels();
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual(await levels(), pausedLevels);
  await page.setViewport({width:1100,height:800,isMobile:true,hasTouch:true});
  await assertWaveformBars(page, '#recordingStrip', 24);
  await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
  await page.waitForSelector(inline + ' #recordingStrip', {visible:true});
  await assertInlineWaves();
  assert.deepEqual(await levels(), pausedLevels);
  await page.tap(inline + ' #toggleRecording');
  await page.waitForFunction(() => document.querySelector('#inlineVoiceState').textContent === '录音中');
  await page.tap(inline + ' #cancelRecording');
  await page.waitForSelector('#recordingStrip', {hidden:true});

  const grip = '#phoneActivityToggle', foldedRecorder = '#phoneActivityVoice #recordingStrip';
  const normalHeight = await page.$eval(grip, node => node.offsetHeight);
  await page.focus(grip);
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('#phoneComposerSlot').inert);
  assert.ok(await page.$eval(grip, (node, normal) => node.offsetHeight >= 48 && node.offsetHeight > normal, normalHeight));
  await page.keyboard.down('Shift');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Shift');
  await page.waitForSelector(foldedRecorder + ' #toggleRecording:enabled', {visible:true});
  for (const [width, height] of [[320,700], [844,390], [390,844]]) {
    await page.setViewport({width,height,isMobile:true,hasTouch:true});
    await assertWaveformBars(page, foldedRecorder, 24);
    const boxes = await page.$eval(foldedRecorder, strip => {
      const rect = node => node.getBoundingClientRect().toJSON();
      return [rect(strip.closest('#phoneActivityDrawer')), rect(strip.closest('#inlineVoice')), ...Array.from(strip.children, rect)];
    });
    const [row, frame, cancel, left, pause, right, send] = boxes;
    assert.ok(Math.abs(frame.left - row.left) <= 1 && Math.abs(frame.right - row.right) <= 1 &&
      Math.abs(cancel.left - row.left) < 4 && Math.abs(row.right - send.right) < 4, 'The recorder and its controls must span the activity row at ' + width + 'px');
    assert.ok(Math.abs(pause.x + pause.width / 2 - (row.x + row.width / 2)) <= 1 &&
      Math.abs(left.width - right.width) <= 1 && left.width + right.width > row.width / 2, 'The waves should fill the space around Pause');
    const style = await recorderStyle();
    assert.deepEqual(style.frame, phoneChatStyle.frame);
    assert.deepEqual(style.order, phoneChatStyle.order);
    assert.deepEqual(style.waves, phoneChatStyle.waves);
    assert.ok(style.buttons.every(([w,h]) => w >= 44 && h >= 44));
  }
  const confirmPoint = await page.$eval('#confirmRecording', node => {
    const r = node.getBoundingClientRect();
    return {x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2)};
  });
  await page.tap('#cancelRecording');
  await page.waitForSelector('#phoneActivityVoice:empty');
  await page.evaluate(() => {
    window.foldedVoiceUploads = 0;
    const fetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      if (options?.body instanceof FormData && options.body.get('audio')) window.foldedVoiceUploads++;
      return fetch(resource, options);
    };
  });
  const touch = await page.createCDPSession();
  const down = () => touch.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[confirmPoint]});
  const lift = type => touch.send('Input.dispatchTouchEvent', {type, touchPoints:[]});
  const capturesBefore = await page.evaluate(() => workspaceVoiceProbe.captures);
  await down();
  await lift('touchCancel');
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.equal(await page.evaluate(() => workspaceVoiceProbe.captures), capturesBefore);
  await down();
  await page.waitForSelector(foldedRecorder + ' #toggleRecording[aria-label="暂停录音"]:enabled', {visible:true});
  await waitForWaveSignal(page, foldedRecorder);
  await lift('touchEnd');
  await page.tap(foldedRecorder + ' .recording-wave');
  assert.ok(await page.$eval('#phoneComposerSlot', node => node.inert), 'Tapping the waveform should keep the recorder in the activity row');
  await page.tap('#toggleRecording');
  await page.waitForSelector(foldedRecorder + ' #toggleRecording[aria-label="继续录音"]', {visible:true});
  assert.equal(await page.evaluate(() => foldedVoiceUploads), 0, 'Releasing the long press over Send must never upload the recording');
  await page.tap('#confirmRecording');
  await page.waitForFunction(() => window.foldedVoiceUploads === 1);
  await page.waitForSelector('#phoneActivityVoice:empty');
  assert.ok(await page.$eval('#phoneComposerSlot', node => node.inert), 'Sending should restore the folded activity summary');
  await page.evaluate(() => { workspaceVoiceProbe.deny = true; });
  await down();
  await page.waitForSelector('#phoneActivityVoice #inlineVoiceNotice:not([hidden])', {visible:true});
  await lift('touchEnd');
  assert.ok(await page.$eval('#inlineVoiceNotice', node => {
    const r = node.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && node.textContent.includes('允许访问麦克风');
  }), 'The folded recorder should keep a microphone permission error on screen');
  await page.tap('#dismissVoiceNotice');
  await page.waitForSelector('#phoneActivityVoice:empty');
  await page.evaluate(() => { workspaceVoiceProbe.deny = false; });
  await touch.detach();
}

async function verifyCanvasSessionDetails(page, expectedActivity) {
  const control = (kind, id) => '#businessCanvas [data-node-id="' + kind + ':' + id + '"] .bc-detail-toggle';
  const main = control('session', 'main'), other = control('session', 'other');
  const sharedQueue = '#businessCanvas [data-node-id="call-queue"] .bc-detail-toggle';
  async function open(selector, keyboard = false) {
    if (keyboard) {
      await page.focus(selector);
      await page.keyboard.press('Enter');
    } else await page.click(selector);
    await page.waitForSelector(selector + '[aria-expanded="true"]');
    const panel = await page.$eval(selector, el => '#' + CSS.escape(el.getAttribute('aria-controls')));
    await page.waitForSelector(panel, {visible: true});
    return panel;
  }
  async function close(selector) {
    await page.focus(selector);
    await page.keyboard.press('Enter');
    await page.waitForSelector(selector + '[aria-expanded="false"]');
  }
  const owners = prefix => page.$$eval('[data-node-id^="' + prefix + ':"]', (nodes, prefix) =>
    nodes.map(el => el.dataset.nodeId.slice(prefix.length + 1)).sort(), prefix);
  const sessions = await owners('session');
  assert.deepEqual(await owners('queue'), [], 'The canvas has no per-session queue components');
  assert.equal(await page.$$eval('#businessCanvas [data-node-id="call-queue"]', nodes => nodes.length), 1);
  assert.equal(await page.$('#businessCanvas [data-edge-id^="queue-dispatch:"]'), null);
  for (const selector of [sharedQueue, ...sessions.map(id => control('session', id))]) {
    assert.equal(await page.$eval(selector, el => el.getAttribute('aria-expanded')), 'false', selector);
  }
  const inputRoutes = await canvasInputRoutes(page);
  const updateSummary = (seq, title) => page.evaluate((seq, title) => {
    activityFeed.session({id: 'main', state: 'running', latestActivity: {
      seq, revision: seq, kind: 'tool', title, status: 'running'}, recent: []});
  }, seq, title);
  await updateSummary(24, '核对输入');
  await page.waitForFunction(s => document.querySelector(s)?.textContent.includes('核对输入'), {}, main);
  await updateSummary(25, '检查会话资料');
  await page.waitForFunction(s => {
    const summary = document.querySelector(s);
    return summary?.textContent.includes('检查会话资料') && summary.getAnimations({subtree: true})
      .some(animation => animation.effect.getTiming().iterations === 1);
  }, {}, main);
  async function openActivity(selector, keyboard = false) {
    const panel = await open(selector, keyboard);
    await page.waitForSelector(panel + ' .bc-conversation-body', {visible: true});
    await page.click('[role="tab"][aria-controls="' + panel.slice(1) + '-activity"]');
    await page.waitForSelector(panel + ' .bc-activity-body', {visible: true});
    return panel;
  }
  const mainPanel = await openActivity(main);
  await assertMainRows(page, {expanded: true});
  assert.deepEqual(await canvasInputRoutes(page), inputRoutes);
  assert.deepEqual((await snapshotActivity(page, mainPanel)).messages, expectedActivity.messages, 'The canvas uses the same grouped messages and Markdown as Chat');
  const footer = mainPanel + ' .bc-session-footer';
  assert.equal(await page.$eval(footer + ' .chat-summary-row > .chat-summary-title', el => el.textContent), expectedActivity.tool);
  assert.equal(await page.$(mainPanel + ' .chat-turn-live'), null);
  async function checkActivityType() {
    const sizes = await page.$eval(mainPanel, body => {
      const node = body.closest('.bc-node');
      const size = el => parseFloat(getComputedStyle(el).fontSize) * (el.closest('foreignObject') || el).getScreenCTM().a;
      const title = node.querySelector('.bc-title');
      const scale = title.getScreenCTM().a;
      const caption = document.getElementById('businessZoomValue');
      return {
        body: size(node.querySelector('.bc-session-info')), heading: size(title),
        caption: parseFloat(getComputedStyle(caption).fontSize) * scale,
        summary: size(body.querySelector('.bc-session-footer .chat-activity-current')),
        question: size(body.querySelector('[data-side="incoming"]:not([hidden])')),
        reply: size(body.querySelector('[data-side="outgoing"] strong')),
        replyHeading: size(body.querySelector('.bc-activity-body .message-text h2')),
        status: size(body.querySelector('.bc-session-footer .chat-summary-meta')),
      };
    });
    for (const field of ['summary', 'question', 'reply']) {
      assert.ok(Math.abs(sizes[field] - sizes.body) < .02, JSON.stringify(sizes));
    }
    assert.ok(Math.abs(sizes.replyHeading - sizes.heading) < .02 &&
      Math.abs(sizes.status - sizes.caption) < .02, JSON.stringify(sizes));
  }
  await checkActivityType();
  await page.click('#businessZoomIn');
  await checkActivityType();
  await page.click('#businessZoomOut');
  assert.equal(await page.$(mainPanel + ' .queue-list'), null);
  await page.click('#businessRecordButton');
  await page.waitForSelector('#businessVoicePanel #toggleRecording:enabled', {visible: true});
  await assertMainRows(page, {recording: true, expanded: true});
  await assertWaveformBars(page, '#businessVoicePanel', 24);
  await close(main);
  await assertWaveformBars(page, '#businessVoicePanel', 24);
  await openActivity(main);
  await assertWaveformBars(page, '#businessVoicePanel', 24);
  assert.deepEqual(await canvasInputRoutes(page), inputRoutes);
  await page.$eval('#businessVoiceControls', controls => Promise.all(controls.getAnimations().map(a => a.finished)));
  await page.click('#businessVoicePanel #cancelRecording');
  await page.waitForSelector('#businessVoicePanel', {hidden: true});
  await assertMainRows(page, {expanded: true});
  assert.deepEqual(await canvasInputRoutes(page), inputRoutes);
  assert.equal(await page.$eval(main, el => el.getAttribute('aria-expanded')), 'true');
  const transcript = mainPanel + ' .activity-transcript';
  const scroll = await page.$eval(transcript, el => {
    el.scrollTop = 12;
    return {top: el.scrollTop, range: el.scrollHeight - el.clientHeight};
  });
  assert.ok(scroll.range > 80 && scroll.top > 0, 'Long activity is scrollable inside the node');
  await page.waitForFunction(() => activityFeed.clients.size === 1);
  await page.evaluate(() => {
    const tool = {seq: 26, revision: 26, turnId: 'canvas-task', turnStatus: 'running',
      kind: 'tool', title: '核对最新记录', status: 'completed', durationMs: 203};
    activityFeed.send(tool);
    activityFeed.session({id:'main', state:'running', latestActivity:tool, recent:[]});
  });
  await page.waitForFunction(s => document.querySelector(s)?.textContent.includes('核对最新记录') &&
    document.querySelector(s).textContent.includes('0.203 秒'), {}, footer);
  assert.deepEqual(await page.$$eval('#businessCanvas [data-node-id="session:main"] .chat-summary-duration', labels =>
    labels.filter(el => el.checkVisibility() && el.textContent === '0.203 秒').map(el => !!el.closest('.bc-session-footer'))), [true]);
  assert.ok(Math.abs(await page.$eval(transcript, el => el.scrollTop) - scroll.top) <= 2, 'A live update preserves the reader’s position');
  await close(main);
  await page.waitForFunction(() => activityFeed.clients.size === 0);
  const otherPanel = await openActivity(other, true);
  await page.waitForSelector(otherPanel + ' .chat-turn[data-turn-id="other-turn"] strong', {visible: true});
  assert.equal(await page.$(otherPanel + ' .chat-turn-live'), null);
  assert.equal(await page.$eval(otherPanel + ' strong', el => el.textContent), '独立会话');
  await close(other);
  const queuePanel = await open(sharedQueue, true);
  const groups = queuePanel + ' .bc-queue-group[data-session]';
  await page.waitForSelector(groups + '[data-session="main"] .queue-row-title', {visible: true});
  const ids = await page.$$eval(groups, elements => elements.map(el => el.dataset.session));
  assert.equal(ids[0], 'main');
  assert.deepEqual(await page.$$eval(queuePanel + ' .bc-queue-counts dd', nodes => nodes.map(el => el.textContent)), ['2', '1']);
  assert.deepEqual([...ids].sort(), sessions, 'The shared queue lists every registered session exactly once');
  assert.equal(await page.$(queuePanel + ' .activity-transcript'), null);
  for (const [id, titles, states] of [
    ['main', ['回复语音消息', '拟定邮件回复'], ['当前', '等待 1']], ['cedar', ['核对样稿编号'], ['当前']],
  ]) {
    const group = groups + '[data-session="' + id + '"]';
    await page.waitForSelector(group + ' .queue-row-title', {visible: true});
    assert.deepEqual(await page.$$eval(group + ' .queue-row-title', rows => rows.map(el => el.textContent)), titles);
    assert.deepEqual(await page.$$eval(group + ' .queue-row-state', rows => rows.map(el => el.textContent)), states);
  }
  const mainGroup = groups + '[data-session="main"]';
  for (const [id, metadata] of [['a', ['主对话', 'replyTo:usingContext:', '整理会议记录']],
    ['b', ['邮件', 'replyToMail:usingContext:', '<img data-queue-test>']]]) {
    const item = mainGroup + ' .queue-list [data-id="' + id + '"]';
    await page.focus(item + ' summary');
    await page.keyboard.press('Enter');
    await page.waitForSelector(item + ' details[open] .queue-meta', {visible: true});
    const values = await page.$eval(item + ' .queue-meta', el => el.textContent);
    for (const value of metadata) assert.ok(values.includes(value), values);
    assert.equal(await page.$(item + ' .queue-meta img'), null);
  }
  const idle = groups + '[data-session="other"]';
  assert.equal(await page.$eval(idle + ' .queue-toggle', el => el.getAttribute('aria-expanded')), 'false');
  assert.match(await page.$eval(idle, el => el.innerText), /暂无调用/);
  const cedarToggle = groups + '[data-session="cedar"] .queue-toggle';
  const nextPoll = page.waitForResponse(response => new URL(response.url()).pathname === '/api/session-call-queues');
  await close(cedarToggle);
  await nextPoll;
  assert.equal(await page.$eval(cedarToggle, el => el.getAttribute('aria-expanded')), 'false');
  assert.equal(await page.$$eval(mainGroup + ' details[open]', rows => rows.length), 2);
  const queueVisibility = await page.$eval(sharedQueue, button => {
    const group = button.closest('[data-node-id]'), bounds = group.querySelector('.bc-shape').getBoundingClientRect();
    const obscuring = [...document.querySelectorAll('#businessCanvas .bc-node[data-node-id]')].filter(node => {
      if (node === group) return false;
      const other = node.querySelector('.bc-shape').getBoundingClientRect();
      return Math.min(bounds.right, other.right) - Math.max(bounds.left, other.left) > 1 &&
        Math.min(bounds.bottom, other.bottom) - Math.max(bounds.top, other.top) > 1;
    }).map(node => node.dataset.nodeId);
    const arrow = button.querySelector('.activity-card-chevron').getBoundingClientRect();
    const x = arrow.left + arrow.width / 2, y = arrow.top + arrow.height / 2;
    return {obscuring, x, y, reachable: button.contains(document.elementFromPoint(x, y))};
  });
  assert.deepEqual(queueVisibility.obscuring, [], 'The expanded queue must leave neighboring components clear');
  assert.ok(queueVisibility.reachable, 'The expanded queue disclosure arrow must receive pointer events');
  await page.mouse.click(queueVisibility.x, queueVisibility.y);
  await page.waitForSelector(sharedQueue + '[aria-expanded="false"]');
}

async function verifyBusinessPage(page, origin, publishReply, jokeRuns, publishChatActivity) {
  const nodes = '#businessCanvas .bc-node[data-node-id]';
  const zoom = () => page.$eval('#businessZoomValue', element => Number.parseFloat(element.textContent));
  async function checkConversation() {
    const main = '#businessCanvas [data-node-id="session:main"]';
    const toggle = main + ' .bc-activity-toggle';
    const panel = main + ' .bc-conversation-body';
    const tabs = main + ' .bc-session-tabs';
    async function checkSessionView(label) {
      const layout = await page.$eval(main, node => {
        const tabs = node.querySelector('.bc-session-tabs');
        const buttons = [...tabs.querySelectorAll('button')], active = buttons.find(b => b.getAttribute('aria-selected') === 'true');
        const pane = document.getElementById(active.getAttribute('aria-controls'));
        const rect = el => el.getBoundingClientRect();
        const footer = node.querySelector('.bc-session-footer');
        return {active: active.textContent, ordered: rect(tabs).bottom <= rect(pane).top + 1 &&
          rect(pane).height > 0 && rect(pane).bottom <= rect(footer).top + 1 && rect(footer).height > 0,
          colors: buttons.map(b => getComputedStyle(b).color),
          weight: Number(getComputedStyle(active).fontWeight),
          inactiveWeight: Number(getComputedStyle(buttons.find(b => b !== active)).fontWeight),
          underlined: buttons.some(b =>
            getComputedStyle(b).borderBottomWidth !== '0px' || getComputedStyle(b).textDecorationLine.includes('underline')),
          summaryCount: node.querySelectorAll('.bc-session-footer > .chat-activity-current').length};
      });
      assert.equal(layout.active, label);
      assert.ok(layout.ordered, 'Tabs, scrollable pane and activity footer should appear in order');
      assert.equal(layout.summaryCount, 1);
      assert.notEqual(...layout.colors);
      assert.ok(layout.weight === 500 && layout.inactiveWeight < layout.weight);
      assert.equal(layout.underlined, false);
    }
    assert.equal(await page.$('#businessCanvas [data-node-id="channel"]'), null);
    await page.click(toggle);
    assert.deepEqual(await page.$$eval(tabs + ' [role="tab"]', buttons => buttons.map(b => b.textContent)), ['对话', '活动']);
    await checkSessionView('对话');
    await page.focus(tabs + ' [aria-selected="true"]');
    await page.keyboard.press('ArrowRight');
    await checkSessionView('活动');
    await page.keyboard.press('ArrowLeft');
    await page.waitForSelector(panel + ' .message-list [data-id="fixture-63"]', {visible: true});
    await checkSessionView('对话');
    assert.equal(new URL(page.url()).hash, '#business');
    assert.ok(await page.$(panel + ' [data-role="assistant"] pre'));
    assert.ok(await page.$(panel + ' [data-id="fixture-60"] .message-voice audio'));
    const viewport = await page.$eval(panel + ' .message-scroll', el => el.getBoundingClientRect().toJSON());
    assert.ok(viewport.width > 260 && viewport.height > 160, 'Conversation should have space to read: ' + JSON.stringify(viewport));
    assert.ok(viewport.width <= 381 && viewport.height <= 281, 'The opened transcript should stay compact: ' + JSON.stringify(viewport));
    assert.ok(await page.$eval(panel + ' .message-scroll', el => el.scrollWidth <= el.clientWidth + 1),
      'Long code lines should scroll within their block without widening the transcript');
    const bounds = await page.$eval(panel, el => el.getBoundingClientRect().toJSON());
    assert.ok(Math.abs(viewport.width - bounds.width) < 2 && Math.abs(viewport.height - bounds.height) < 2,
      'The transcript fills the expanded desktop node');
    assert.equal(await page.$(panel + ' :is(#chatActivityRail, #callQueue, #phoneActivityDrawer, #sessionToolbar, #composer)'), null);
    publishReply();
    await page.waitForSelector(panel + ' [data-id="canvas-live"] h2', {visible: true});
    const checkType = async () => {
      const sizes = await page.$eval(panel, body => {
        const graph = body.closest('.bc-node');
        const typeSize = el => parseFloat(getComputedStyle(el).fontSize) * (el.closest('foreignObject') || el).getScreenCTM().a;
        return {label: typeSize(graph.querySelector('.bc-session-info')), title: typeSize(graph.querySelector('.bc-title')),
          question: typeSize(body.querySelector('[data-role="user"] .message-text')),
          playIcon: body.querySelector('[data-id="fixture-60"] .voice-play-icon').getBoundingClientRect().width,
          reply: typeSize(body.querySelector('[data-id="canvas-live"] strong')),
          heading: typeSize(body.querySelector('[data-id="canvas-live"] h2')),
          time: typeSize(body.querySelector('.message-time:not([hidden])'))};
      });
      assert.ok(Math.abs(sizes.reply - sizes.label) < .02 && Math.abs(sizes.question - sizes.label) < .02 &&
        Math.abs(sizes.heading - sizes.title) < .02 && sizes.time < sizes.reply, JSON.stringify(sizes));
      assert.ok(Math.abs(sizes.playIcon - sizes.label) < .2, JSON.stringify(sizes));
    };
    await checkType();
    await page.click('#businessZoomIn');
    await checkType();
    await page.click('#businessZoomOut');
    assert.ok(await page.$(panel + ' [data-id="canvas-live"] .message-attachments a[download="讲义.pdf"]'));
    await page.$eval(panel + ' .load-history', b => b.click());
    await page.waitForSelector(panel + ' [data-id="fixture-0"]');
    const voice = panel + ' [data-id="fixture-6"] .message-voice';
    await page.click(voice + ' .voice-play');
    await page.waitForFunction(sel => document.querySelector(sel).currentTime > 0, {}, voice + ' audio');
    await page.click(voice + ' .voice-play');
    await page.$eval(panel + ' .message-scroll', el => { el.scrollTop = 240; });
    await page.waitForSelector(panel + ' .jump', {visible: true});
    const reader = await page.$eval(panel + ' .message-scroll', el => el.getBoundingClientRect().toJSON());
    const originalZoom = await zoom();
    await page.mouse.move(reader.left + reader.width / 2, reader.top + reader.height / 2);
    await page.mouse.wheel({deltaY: 200});
    await page.waitForFunction(() => document.querySelector('#businessCanvas [data-node-id="session:main"] .bc-conversation-body .message-scroll').scrollTop >= 400);
    const readingTop = await page.$eval(panel + ' .message-scroll', el => el.scrollTop);
    assert.equal(await zoom(), originalZoom);
    await page.click('#navChat');
    await page.waitForSelector('#shell > #chat #messageInput', {visible: true});
    await page.waitForSelector('#chat #chatActivityToggle', {visible: true});
    await page.waitForSelector('#chat #queueToggle', {visible: true});
    assert.equal(await page.$eval('#messageInput', el => el.value), '聊天文字草稿');
    await page.click('#navBusiness');
    await page.waitForSelector(panel + ' .jump', {visible: true});
    assert.ok(await page.$eval(panel + ' .message-scroll', (el, top) => Math.abs(el.scrollTop - top) < 2, readingTop));
    await page.click(panel + ' .jump');
    await page.waitForSelector(panel + ' .jump', {hidden: true});
    await page.click(tabs + ' button[aria-selected="true"]');
    await page.waitForSelector(toggle + '[aria-expanded="false"] .chat-activity-current', {visible: true});
    await page.waitForSelector(tabs, {hidden: true});
    await page.click(toggle);
    await checkSessionView('对话');
    await page.click(tabs + ' [role="tab"]:last-child');
    await checkSessionView('活动');
    await page.keyboard.press('Escape');
    await page.waitForSelector(toggle + '[aria-expanded="false"]');
    await page.click(toggle);
    await checkSessionView('对话');
    await page.click(toggle);
    await page.waitForSelector(toggle + '[aria-expanded="false"]');
    assert.ok(await page.$('#shell > #chat #messageList'));
    await page.click('#businessFit');
  }
  const positions = () => page.$$eval(nodes, elements => elements.map(element => {
    const {x, y, width, height} = element.getBoundingClientRect();
    return {id: element.dataset.nodeId, x, y, width, height};
  }));
  function relativePosition(data, id, referenceId) {
    const node = data.find(item => item.id === id);
    const reference = data.find(item => item.id === referenceId);
    assert.ok(node && reference && reference.width > 0, 'Both canvas nodes must have a measurable position');
    return {x: (node.x - reference.x) / reference.width, y: (node.y - reference.y) / reference.width};
  }
  function assertSamePosition(actual, expected, message) {
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < .02,
      `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  async function checkNodeSpacing() {
    const rows = await page.$$eval(nodes, elements => elements.map(node => {
      const rect = selector => node.querySelector(selector)?.getBoundingClientRect();
      const shape = rect('.bc-shape'), title = rect('.bc-title');
      const sub = rect('.bc-subtitle'), metric = rect('.bc-side-metric');
      const scale = node.getScreenCTM().a;
      const kind = node.dataset.kind;
      const rim = (kind === 'records' || kind === 'project') ? rect('.bc-seam').bottom : shape.top;
      const notch = Math.min(10, shape.height / scale / 6);
      const floor = shape.bottom - ((kind === 'records' || kind === 'session') ? notch * scale : 0);
      const last = Math.max(title.bottom, sub?.bottom ?? -Infinity, metric?.bottom ?? -Infinity);
      return {id: node.dataset.nodeId, kind,
        top: (title.top - rim) / scale, bottom: (floor - last) / scale,
        subtitleGap: sub ? (sub.top - title.bottom) / scale : null,
        metricOffset: metric ? (metric.top - sub.top) / scale : null,
        metricGap: metric ? (metric.top - sub.bottom) / scale : null};
    }));
    assert.deepEqual([...new Set(rows.map(row => row.kind))].sort(),
      ['channel', 'component', 'project', 'records', 'session']);
    for (const row of rows) {
      const detail = JSON.stringify(row);
      // Allow half a diagram unit for font hinting as the camera zoom changes.
      assert.ok(row.top >= 7.5 && row.bottom >= 7.5, 'Text clearance inside the usable outline: ' + detail);
      if (row.subtitleGap !== null) assert.ok(row.subtitleGap >= -1, 'Title overlaps its subtitle: ' + detail);
    }
    const mail = rows.find(row => row.id === 'channel:mail');
    assert.ok(Math.abs(mail.metricOffset) <= 1, 'Short counts should share a row: ' + JSON.stringify(mail));
  }
  const waitForCanvas = async () => {
    await page.waitForSelector('#businessPage', {visible: true});
    await page.waitForFunction((selector, ids) => {
      const rendered = new Set([...document.querySelectorAll(selector)].map(node => node.dataset.nodeId));
      return ids.every(id => rendered.has(id));
    }, {}, nodes, ['delegation', 'project', 'project:new-project', 'session:main', 'session:cedar', 'session:other',
      'call-queue',
      'channel:mail', 'channel:weixin', 'project:chord', 'programs', 'program:joke']);
    assert.equal(await page.$eval('[data-node-id="program:joke"] .bc-title', el => el.textContent), 'LoomJoke 讲个笑话');
    await checkNodeSpacing();
    const splitRows = await page.$$eval('#businessCanvas [data-node-id^="session:"]', sessions => sessions.map(node => {
      const summary = node.querySelector('.bc-session-controls'), rule = getComputedStyle(summary);
      const box = node.querySelector('.bc-shape').getBoundingClientRect(), row = summary.getBoundingClientRect();
      const title = node.querySelector('.bc-title').getBoundingClientRect(), scale = node.getScreenCTM().a;
      return {id: node.dataset.nodeId, topGap: (row.top - title.bottom) / scale,
        leftGap: (row.left - box.left) / scale, rightGap: (box.right - row.right) / scale,
        border: rule.borderTopStyle, thickness: parseFloat(rule.borderTopWidth), color: rule.borderTopColor};
    }));
    for (const row of splitRows) {
      assert.ok(row.topGap >= 0 && Math.abs(row.leftGap) <= 2 && Math.abs(row.rightGap) <= 2 &&
        row.border === 'solid' && row.thickness >= 1 && !['transparent', 'rgba(0, 0, 0, 0)'].includes(row.color),
        'Every session has a distinct full-width activity row: ' + JSON.stringify(row));
    }
  };

  await page.setViewport({width: 1280, height: 760});
  await page.goto(origin + '#chat');
  await page.waitForSelector('#navBusiness', {visible: true});
  if (await page.$eval('#chatActivityToggle', el => el.getAttribute('aria-expanded') !== 'true')) await page.click('#chatActivityToggle');
  const chatSnapshot = await snapshotActivity(page, '#chatActivityPanel');
  await page.$eval('#messageInput', input => {
    input.value = '聊天文字草稿';
    input.dispatchEvent(new Event('input', {bubbles: true}));
    const fileInput = document.getElementById('fileInput'), transfer = new DataTransfer();
    transfer.items.add(new File(['chat draft'], 'chat-draft.txt'));
    fileInput.files = transfer.files;
    fileInput.dispatchEvent(new Event('change', {bubbles: true}));
  });
  const historyReads = [];
  const watchHistory = request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/chat-activity') historyReads.push(url.searchParams.get('session') ?? 'main');
  };
  page.on('request', watchHistory);
  await page.evaluate(() => { location.hash = '#session-requests'; });
  await waitForCanvas();
  assert.equal(new URL(page.url()).hash, '#business');
  assert.equal(await page.$eval('#navBusiness', link => link.getAttribute('aria-current')), 'page');
  await page.waitForSelector('#chat', {hidden: true});
  assert.deepEqual(historyReads, [], 'Collapsed nodes take their summaries from the shared overview without fetching history');
  await checkConversation();

  assert.equal(await page.$eval('[data-node-id="channel:mail"] .bc-subtitle', el => el.textContent), '共 24 封');
  assert.equal(await page.$eval('[data-node-id="channel:mail"] .bc-side-metric.needs-attention', el => el.textContent), '2 封待办');
  assert.equal(await page.$eval('[data-node-id="channel:weixin"] .bc-side-metric:not(.needs-attention)', el => el.textContent), '0 条待回复');
  assert.equal(await page.$('[data-node-id="project"] .bc-side-metric'), null);
  assert.equal(await page.$('[data-node-id="project:chord"] .bc-tag-text'), null);
  assert.equal(await page.$('[data-node-id="material:chord"]'), null);
  assert.equal(await page.$eval('[data-node-id="project:chord"] .bc-subtitle', el => el.textContent), '1 份资料');
  assert.equal(await page.$('#businessPage .business-header, #businessHelp, #businessDetail, #businessHistory, #businessHistoryToggle'), null);
  assert.deepEqual(await page.$$eval('#businessPage .business-tools button', buttons => buttons.filter(b => b.checkVisibility()).map(b => b.id).sort()),
    ['businessDepth', 'businessFit', 'businessReset', 'businessZoomIn', 'businessZoomOut', 'recordButton']);
  const toolbar = await page.$eval('#businessReset', button => {
    const tools = button.closest('.business-tools').getBoundingClientRect();
    const stage = button.closest('.business-stage').getBoundingClientRect();
    return {right: stage.right - tools.right, bottom: stage.bottom - tools.bottom, text: button.innerText.trim(),
      label: button.getAttribute('aria-label'), icon: button.querySelector('svg').checkVisibility()};
  });
  assert.deepEqual(toolbar, {right: 4, bottom: 4, text: '', label: '还原布局', icon: true});
  assert.equal(await page.$eval('[data-node-id="session:main"] .bc-title', el => el.textContent), 'main');
  assert.equal(await page.$eval('[data-node-id="session:cedar"] .bc-title', el => el.textContent), 'cedar');
  await verifyDepthView(page);
  await verifyCanvasKeyboard(page, publishChatActivity);
  const canvasRecorder = await verifyCanvasVoice(page);
  await verifyBusinessSessionStatus(page);
  await verifyCanvasSessionDetails(page, chatSnapshot);
  page.off('request', watchHistory);

  await page.click('#businessFit');
  const jokeCard = '#businessCanvas [data-node-id="program:joke"]';
  const registryCard = '#businessCanvas [data-node-id="program:session-browser"]';
  const indexCard = '#businessCanvas [data-node-id="program:material-index"]';
  const indexPanel = indexCard + ' .bc-material-index';
  await page.waitForSelector(indexCard + '[data-state="running"]');
  assert.equal(await page.$eval(indexCard + ' .bc-subtitle', el => el.textContent), '1 个任务正在收录');
  await page.$eval(indexCard, card => {
    const rect = card.getBoundingClientRect();
    const scale = card.getScreenCTM().a;
    card.dispatchEvent(new WheelEvent('wheel', {bubbles:true, cancelable:true,
      clientX:rect.x + rect.width / 2, clientY:rect.y + rect.height / 2, deltaY:Math.log(scale / .45) / .0015}));
  });
  assert.equal(await zoom(), 45);
  await page.click(indexCard + ' .bc-reader-toggle');
  await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('25/100 页'), {}, indexPanel);
  await page.waitForSelector(indexPanel + ' .mi-quota dl:not([hidden])');
  assert.deepEqual(await page.$$eval(indexPanel + ' .mi-quota dl > div', fields =>
    fields.map(field => [field.querySelector('dt').textContent, field.querySelector('.mi-reading').textContent,
      field.querySelector('meter').value, field.querySelector('meter').max])),
  [['高优先级页数', '0 页', 0, 1000], ['可提交文件', '4,994 个', 4994, 5000]]);
  const progress = indexPanel + ' .mi-progress progress';
  assert.deepEqual(await page.$eval(progress, el => [el.value, el.max]), [25, 100]);
  const quotaSummary = indexPanel + ' .mi-quota summary';
  const disclosureStyle = summary => [getComputedStyle(summary).listStyleType,
    summary.querySelector('svg use').getAttribute('href'), getComputedStyle(summary.querySelector('svg')).transform];
  assert.deepEqual(await page.$eval(quotaSummary, disclosureStyle), ['none','#lucide-chevron-right','matrix(0, 1, -1, 0, 0, 0)']);
  await page.focus(quotaSummary);
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval(indexPanel + ' .mi-quota dl', el => el.checkVisibility()), false);
  assert.deepEqual(await page.$eval(quotaSummary, disclosureStyle), ['none','#lucide-chevron-right','none']);
  await page.keyboard.press('Space');
  assert.ok(await page.$eval(indexPanel + ' .mi-quota dl', el => el.checkVisibility()));
  assert.equal(await zoom(), 45);
  assert.deepEqual(await page.$$eval(indexCard + ' [role="tab"]', tabs => tabs.map(t => t.textContent)), ['任务','文档','搜索']);
  const type = await page.$eval(indexCard, card => {
    const size = el => parseFloat(getComputedStyle(el).fontSize) * el.closest('foreignObject').getScreenCTM().a;
    return [size(card.querySelector('[role="tab"]')), size(card.querySelector('article strong'))];
  });
  assert.ok(Math.abs(type[0] - type[1]) < .02, 'Index text and shared tabs follow the same canvas scale');
  await page.click(indexCard + ' [role="tab"]:nth-child(2)');
  const library = indexPanel + ' .mi-scroll:not([hidden])';
  assert.match(await page.$eval(library, el => el.innerText), /原 PDF 第 15–16 页/);
  const source = library + ' article details';
  assert.deepEqual(await page.$eval(source + ' summary', disclosureStyle), ['none','#lucide-chevron-right','none']);
  await page.click(source + ' summary');
  assert.deepEqual(await page.$eval(source + ' summary', disclosureStyle), ['none','#lucide-chevron-right','matrix(0, 1, -1, 0, 0, 0)']);
  assert.deepEqual(await page.$$eval(source + ' .fact-list dd', nodes => nodes.map(el => el.textContent)),
    ['练习样稿.pdf','mat1','cedar']);
  await page.focus(indexCard + ' [role="tab"]:nth-child(2)');
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.$eval(indexCard + ' [role="tab"][aria-selected="true"]', el => el.textContent), '搜索');
  const scope = indexPanel + ' [aria-haspopup="listbox"]';
  await page.click(scope);
  await page.keyboard.press('Escape');
  assert.equal(await page.$eval(scope, b => b.getAttribute('aria-expanded')), 'false');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval(scope, el => el.textContent), '几何课程');
  await page.type(indexPanel + ' input', '圆幂');
  await page.keyboard.press('Enter');
  await page.waitForSelector(indexPanel + ' article button', {visible:true});
  await page.click(indexPanel + ' .mi-scroll:not([hidden]) article button');
  await page.waitForFunction(sel => document.querySelector(sel).innerText.includes('圆幂的原文'), {}, indexPanel);
  await page.click(indexPanel + ' .mi-entry > button');
  await page.click(scope);
  await page.click(indexPanel + ' [role="option"][data-id="new-project"]');
  await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('未找到匹配'), {}, indexPanel);
  await page.click(indexCard + ' .bc-reader-toggle');
  assert.equal(await zoom(), 45);
  await page.click('#businessFit');
  const catalog = '#businessCanvas [data-node-id="programs"]';
  const reminder = '#businessCanvas [data-node-id="global-reminders"]';
  const reminderRows = reminder + ' .bc-reminder-list li';
  const reminderTexts = () => page.$$eval(reminderRows + ' span', rows => rows.map(row => row.textContent));
  const reminderCount = count => page.waitForFunction((sel, count) => document.querySelectorAll(sel).length === count,
    {}, reminderRows, count);
  await page.click(reminder + ' .bc-reader-toggle');
  await reminderCount(1);
  assert.deepEqual(await reminderTexts(), ['Previously saved']);
  assert.equal(await page.$eval(reminder + ' form', el => el.hidden), true);
  await page.click(reminder + ' .bc-reminder-add');
  await page.type(reminder + ' textarea', 'Open in browser\nKeep the original tab');
  await page.click(reminder + ' .primary');
  await reminderCount(3);
  assert.deepEqual(await reminderTexts(), ['Previously saved', 'Open in browser', 'Keep the original tab']);
  await page.click(reminderRows + ':nth-child(2) button');
  assert.equal(await page.$eval(reminder + ' textarea', el => el.value), 'Open in browser');
  await page.keyboard.press('End');
  await page.type(reminder + ' textarea', ' first');
  await page.click(reminder + ' .primary');
  await page.waitForSelector(reminder + ' form', {hidden:true});
  assert.deepEqual(await reminderTexts(), ['Previously saved', 'Open in browser first', 'Keep the original tab']);
  await page.click(reminderRows + ':last-child button');
  await page.click(reminder + ' .bc-reminder-remove');
  await reminderCount(2);
  assert.deepEqual(await reminderTexts(), ['Previously saved', 'Open in browser first']);
  await page.click(reminderRows + ':first-child button');
  await page.keyboard.press('End');
  await page.type(reminder + ' textarea', ' (draft)');
  await page.evaluate(() => fetch('/api/business/global-reminders', {method:'POST',
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({revision:4, items:['Updated elsewhere']})}));
  await page.click(reminder + ' .primary');
  await page.waitForFunction(sel => document.querySelector(sel + ' span').textContent === 'Updated elsewhere', {}, reminderRows);
  assert.ok((await page.$eval(reminder + ' textarea', el => el.value)).endsWith(' (draft)'));
  assert.ok(await page.$eval(reminder + ' .primary', el => el.disabled));
  await page.click(reminderRows + ' button');
  assert.equal(await page.$eval(reminder + ' textarea', el => el.value), 'Previously saved (draft)');
  await page.click(reminder + ' form .quiet');
  assert.deepEqual(await reminderTexts(), ['Updated elsewhere']);
  await page.click(reminder + ' .bc-reader-toggle');
  const catalogPanel = catalog + ' .bc-program-catalog';
  assert.deepEqual(await page.$$eval('#businessCanvas [data-node-id^="program:"]', rows =>
    rows.map(row => row.dataset.nodeId).sort()), ['program:joke', 'program:material-index', 'program:mobius-reader', 'program:session-browser']);
  const mobius = '#businessCanvas [data-node-id="program:mobius-reader"]';
  await page.click(mobius + ' .bc-reader-toggle');
  await page.waitForSelector(mobius + ' .bc-mobius-reader', {visible:true});
  await page.waitForSelector(mobius + ' .mb-list button');
  await page.click(mobius + ' .mb-list button');
  await page.waitForFunction(s => document.querySelector(s).textContent.includes('纽瑞优正文'), {}, mobius);
  await page.select(mobius + ' select', 'klein');
  await page.waitForFunction(s => document.querySelector(s + ' .mb-list button')?.textContent === 'Möbius说明', {}, mobius);
  assert.ok(await page.$eval(mobius, node => node.textContent.includes('只读 · 已就绪') && !node.textContent.includes('纽瑞优正文')));
  await page.select(mobius + ' label:last-child select', 'issues');
  await page.waitForFunction(s => document.querySelector(s).textContent.includes('该区域暂无记录'), {}, mobius);
  await page.focus(mobius + ' .bc-mobius-reader');
  await page.keyboard.press('Escape');
  await page.waitForSelector(mobius + ' .bc-mobius-reader', {hidden:true});
  await page.click(catalog + ' .bc-title');
  await page.waitForSelector(catalogPanel, {visible:true});
  assert.deepEqual(await page.$$eval(catalogPanel + ' li strong', rows => rows.map(row => row.textContent)),
    ['LoomJoke 讲个笑话', '录音转录', '会话浏览器', 'material-index', 'github-trending',
     'project-artifact', 'project-snapshot', 'post-message', 'session-requests', 'Möbius 工作环境']);
  await assertCanvasGeometry(page);
  const catalogZoom = await zoom();
  await page.hover(catalogPanel);
  await page.mouse.wheel({deltaY:800});
  await page.waitForFunction(sel => {
    const panel = document.querySelector(sel);
    return panel.scrollTop > 0 &&
      panel.querySelector('li:last-child').getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1;
  }, {}, catalogPanel);
  assert.equal(await zoom(), catalogZoom);
  await page.focus(catalogPanel);
  await page.keyboard.press('Escape');
  await page.waitForSelector(catalogPanel, {hidden:true});
  await page.click('#businessFit');
  await page.click(registryCard + ' .bc-reader-toggle');
  await page.waitForFunction(sel => [...document.querySelectorAll(sel + ' dd')].some(el => el.textContent === '29901'), {}, registryCard);
  assert.ok(await page.$eval(registryCard, card => card.textContent.includes('profiles/main')));
  await page.click(registryCard + ' button[data-session="cedar"]');
  await page.waitForFunction(sel => [...document.querySelectorAll(sel + ' dd')].some(el => el.textContent === '29902'), {}, registryCard);
  assert.equal(await page.$(registryCard + ' button[data-session="cedar"]'), null);
  await page.click(registryCard + ' .bc-reader-toggle');
  await page.click('#businessFit');
  const jokePlay = jokeCard + ' .bc-joke-play';
  const jokeHistory = jokeCard + ' .bc-joke-body';
  assert.equal(await page.$$eval('#businessCanvas .bc-joke-play', buttons => buttons.length), 1);
  await page.click(jokeCard + ' .bc-title');
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('还没有运行记录'), {}, jokeHistory);
  assert.equal(jokeRuns.length, 0);
  await page.click(jokeCard + ' .bc-reader-toggle');
  assert.ok(await page.$eval(jokeHistory, el => el.hidden));
  // A drag starting on the play button must never submit.
  const playBox = await (await page.$(jokePlay)).boundingBox();
  await page.mouse.move(playBox.x + playBox.width/2, playBox.y + playBox.height/2);
  await page.mouse.down();
  await page.mouse.move(playBox.x + 55, playBox.y + 25, {steps: 5});
  await page.mouse.up();
  assert.equal(jokeRuns.length, 0);
  await page.focus(jokePlay);
  await page.keyboard.press('Enter');
  await page.waitForSelector(jokePlay + ':disabled');
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('等待 main 返回'), {}, jokeHistory);
  await page.$eval(jokePlay, el => el.click());
  assert.equal(jokeRuns.length, 1);
  Object.assign(jokeRuns[0], {status: 'completed', text: '测试笑话正文'});
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('测试笑话正文'), {}, jokeHistory);
  await page.click(jokePlay);
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('等待 main 返回'), {}, jokeHistory);
  assert.equal(jokeRuns.length, 2);
  Object.assign(jokeRuns[0], {status: 'failed', error: '程序执行失败'});
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('程序执行失败'), {}, jokeHistory);
  await page.click(jokeCard + ' .bc-reader-toggle');
  await page.click('#businessFit');
  const folder = '#businessCanvas [data-node-id="project:chord"]';
  const reader = folder + ' [role="tabpanel"]';
  const sessionToggle = '#businessCanvas [data-node-id="session:main"] .bc-activity-toggle';
  await page.click(sessionToggle);
  await page.waitForSelector('#businessCanvas .bc-conversation-body .message-time:not([hidden])', {visible:true});
  await page.click('#businessFit');
  async function checkCardTheme(bodyText, heading, caption) {
    await page.waitForSelector(reader + ' ' + bodyText);
    const metrics = await page.$eval(folder, (project, bodyText, heading, caption) => {
      const session = document.querySelector('#businessCanvas [data-node-id="session:main"]');
      const size = el => parseFloat(getComputedStyle(el).fontSize) * (el.closest('foreignObject') ?? el).getScreenCTM().a;
      const tabs = card => {
        const strip = card.querySelector('[role="tablist"]'), rect = strip.getBoundingClientRect();
        const active = strip.querySelector('[aria-selected="true"]'), idle = strip.querySelector('[aria-selected="false"]');
        const style = getComputedStyle(active);
        const left = card.querySelector('.bc-shape').getBoundingClientRect().left;
        return [getComputedStyle(strip).gap, rect.height.toFixed(2), (rect.left-left).toFixed(2), style.paddingInlineStart,
          style.fontFamily, size(active).toFixed(2), style.fontWeight, style.color, getComputedStyle(idle).color, style.borderBottomWidth];
      };
      const panel = project.querySelector('[role="tabpanel"]');
      const titleSize = size(session.querySelector('.bc-title')), bodySize = size(session.querySelector('.bc-session-info'));
      const captionSize = size(session.querySelector('.bc-conversation-body .message-time:not([hidden])'));
      return {sessionTabs: tabs(session), projectTabs: tabs(project), body: size(panel.querySelector(bodyText)) - bodySize,
        title: heading ? size(panel.querySelector(heading)) - titleSize : 0,
        caption: caption ? size(panel.querySelector(caption)) - captionSize : 0};
    },bodyText,heading,caption);
    assert.deepEqual(metrics.projectTabs, metrics.sessionTabs);
    for (const field of ['body','title','caption']) assert.ok(Math.abs(metrics[field]) < .03, JSON.stringify(metrics));
  }
  assert.equal(await page.$('#businessCanvas [data-node-id="snapshot:chord"]'), null);
  await page.click('#businessZoomOut');
  const projectScale = () => page.$eval('#businessCanvas .bc-world', world => world.getScreenCTM().a);
  const overviewScale = await projectScale();
  assert.ok(overviewScale < .7);
  async function checkProjectHeader() {
    const offset = await page.$eval(folder, card => {
      const center = selector => {
        const box = card.querySelector(selector).getBoundingClientRect();
        return box.top + box.height / 2;
      };
      return center('.bc-glyph') - center('.queue-chevron');
    });
    assert.ok(Math.abs(offset) < .1, 'Project folder and disclosure centers differ by ' + offset + 'px');
  }
  await checkProjectHeader();
  await page.click(folder + ' .bc-shape');
  assert.equal(await projectScale(), overviewScale);
  await checkProjectHeader();
  await checkCardTheme('.artifact-list strong', null, '.artifact-list span');
  await page.click(folder + ' [role="tab"]:nth-child(2)');
  assert.match(await page.$eval(reader, el => el.textContent), /练习样稿.pdf/);
  await checkCardTheme('.bc-material-list li');
  const materialButton = reader + ' [data-material="exercise"]';
  await page.click(materialButton);
  await page.waitForSelector(reader + ' iframe[title="练习样稿.pdf的资料说明"]', {visible:true});
  const descriptionFrame = await (await page.$(reader + ' iframe')).contentFrame();
  await descriptionFrame.waitForSelector('h1');
  assert.equal(await descriptionFrame.$eval('h1', title => title.textContent), '已核对的原页');
  await page.click(reader + ' button');
  assert.ok(await page.$eval(materialButton, button => button === document.activeElement));
  await page.focus(folder + ' [role="tab"]:nth-child(2)');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector(reader + ' strong', {visible: true});
  assert.equal(await page.$eval(reader + ' strong', el => el.textContent), '平面几何');
  assert.deepEqual(await page.$$eval(reader + ' .bc-snapshot-meta dd', nodes => nodes.slice(0,2).map(el => el.textContent)),
    ['3 条归属对话','cedar #1–1（1 条）、main #1–3（2 条）']);
  await checkCardTheme('strong', 'h2', '.bc-snapshot-meta');
  await page.click('#businessZoomIn');
  await checkCardTheme('strong', 'h2', '.bc-snapshot-meta');
  await page.click('#businessZoomOut');
  assert.ok(await page.$eval(reader, el => { el.scrollTop = 80; return el.scrollTop > 0; }));
  const readingTop = await page.$eval(reader, el => el.scrollTop);
  await page.click('#businessReset');
  assert.equal(await page.$eval(reader, el => el.scrollTop), readingTop);
  assert.equal(await page.$eval(folder + ' [role="tab"][aria-selected="true"]', el => el.textContent), '快照');
  assert.equal(await page.$eval(sessionToggle, el => el.getAttribute('aria-expanded')), 'true');
  assert.equal(await page.$eval('#businessCanvas [data-node-id="session:main"] [role="tab"][aria-selected="true"]', el => el.textContent), '对话');
  await page.focus(reader);
  await page.keyboard.press('Escape');
  await page.waitForSelector(reader, {hidden: true});
  await page.focus(folder + ' .bc-reader-toggle');
  await page.keyboard.press('Enter');
  await page.waitForSelector(reader + ' strong', {visible: true});
  assert.equal(await projectScale(), overviewScale);
  await checkProjectHeader();
  await page.click(folder + ' [role="tab"][aria-selected="true"]');
  await page.waitForSelector(reader, {hidden: true});
  await page.$eval(sessionToggle, button => button.click());
  assert.equal(await page.$('#businessCanvas [data-node-id="snapshot:new-project"]'), null);

  await page.click('#businessFit');
  const before = await positions();
  const miniFrame = () => page.$eval('#businessMinimap .bc-mini-view', rect => {
    const r = rect.getBBox();
    const world = document.querySelector('#businessCanvas .bc-world');
    const actual = world.ownerSVGElement.getBoundingClientRect();
    const matrix = world.getScreenCTM();
    const tl = new DOMPoint(r.x, r.y).matrixTransform(matrix);
    const br = new DOMPoint(r.x + r.width, r.y + r.height).matrixTransform(matrix);
    return {x: r.x, width: r.width, aligned: Math.max(Math.abs(tl.x - actual.left), Math.abs(tl.y - actual.top),
      Math.abs(br.x - actual.right), Math.abs(br.y - actual.bottom)) < 1};
  });
  const miniNodes = () => page.$eval('#businessMinimap .bc-mini-nodes', path => path.getAttribute('d'));
  const fittedFrame = await miniFrame();
  assert.ok(fittedFrame.aligned);
  assert.equal((await miniNodes()).split('M').length - 1, before.length);
  await page.click('#businessZoomIn');
  const zoomedFrame = await miniFrame();
  assert.ok(zoomedFrame.aligned && zoomedFrame.width < fittedFrame.width);
  await page.click('#businessMinimap', {offset: {x: 24, y: 22}});
  const pickedFrame = await miniFrame();
  assert.ok(pickedFrame.aligned && pickedFrame.x < zoomedFrame.x && pickedFrame.width === zoomedFrame.width);
  await page.$eval('#businessMinimap', map => map.focus());
  await page.keyboard.press('ArrowRight');
  assert.ok((await miniFrame()).x > pickedFrame.x);
  await page.click('#businessFit');
  assert.equal(new Set(before.map(node => node.id)).size, before.length, 'Each canvas node needs a unique ID');
  const blank = await page.$eval('#businessCanvas', canvas => {
    const rect = canvas.getBoundingClientRect();
    for (let y = rect.top + 12; y < rect.bottom - 50; y += 20) {
      for (let x = rect.left + 12; x < rect.right - 50; x += 20) {
        if (document.elementFromPoint(x, y) === canvas) return {x, y};
      }
    }
    return null;
  });
  assert.ok(blank, 'The canvas should provide space for panning');
  await page.mouse.move(blank.x, blank.y);
  await page.mouse.down();
  await page.mouse.move(blank.x + 36, blank.y + 32, {steps: 6});
  await page.mouse.up();
  const panned = await positions();
  const pannedFrame = await miniFrame();
  assert.ok(pannedFrame.aligned && pannedFrame.x < fittedFrame.x);
  assert.ok(panned.every((n, i) => Math.abs(n.x - before[i].x - 36) < 1 && Math.abs(n.y - before[i].y - 32) < 1),
    'Dragging the background should pan all nodes together');
  await page.click('#businessFit');
  const target = await page.$$eval(nodes, elements => {
    const canvas = document.querySelector('#businessCanvas').getBoundingClientRect();
    for (const element of elements) {
      const bounds = element.getBoundingClientRect();
      const x = bounds.left + Math.min(24, bounds.width / 2);
      const y = bounds.top + Math.min(20, bounds.height / 2);
      if (x > canvas.left && x + 64 < canvas.right && y > canvas.top && y + 48 < canvas.bottom &&
          document.elementFromPoint(x, y)?.closest('.bc-node[data-node-id]') === element) {
        return {id: element.dataset.nodeId, x, y};
      }
    }
    return null;
  });
  assert.ok(target, 'A canvas node must be visible and reachable for dragging');
  const referenceId = before.find(node => node.id !== target.id).id;
  const original = relativePosition(before, target.id, referenceId);
  const miniatureBeforeDrag = await miniNodes();
  await page.mouse.move(target.x, target.y);
  await page.mouse.down();
  await page.mouse.move(target.x + 64, target.y + 48, {steps: 8});
  await page.mouse.up();
  const dragged = relativePosition(await positions(), target.id, referenceId);
  assert.notEqual(await miniNodes(), miniatureBeforeDrag);
  assert.ok(dragged.x > original.x + .1 && dragged.y > original.y + .1,
    'Dragging must move the selected node relative to the other nodes');

  await page.reload();
  await waitForCanvas();
  assert.equal(new URL(page.url()).hash, '#business');
  assertSamePosition(relativePosition(await positions(), target.id, referenceId), dragged,
    'Reloading must keep the manually positioned node');

  await page.click('#businessFit');
  await page.click('#businessKeyboardButton');
  await page.waitForFunction(() => document.activeElement === document.querySelector('#businessSessionChat textarea'));
  const cedarTab = '#businessChatTabs button[data-id="cedar"]';
  await page.waitForSelector(cedarTab, {visible:true});
  await page.click(cedarTab);
  await page.waitForSelector(cedarTab + '[aria-pressed="true"]');
  const panelField = '#businessSessionChat textarea';
  const cedarDraft = await page.$eval(panelField, input => input.value);
  await page.reload();
  await page.waitForSelector(cedarTab + '[aria-pressed="true"]', {visible:true});
  await page.waitForSelector('.bc-keyboard-button[data-session="cedar"][aria-expanded="true"]');
  assert.equal(await page.$eval(panelField, input => input.value), cedarDraft);
  // Reload during the closing animation: the close intent takes effect immediately.
  await page.click('#businessCloseChat');
  await page.reload();
  await waitForCanvas();
  await page.waitForSelector('.bc-keyboard-button[data-session="cedar"]', {visible:true});
  assert.ok(await page.$eval('#businessSessionChat', el => el.hidden));

  const reloadedSession = '#businessCanvas [data-node-id="session:main"]';
  const reloadedChat = reloadedSession + ' .bc-conversation-body';
  await page.click('#businessFit');
  await page.click(reloadedSession + ' .bc-activity-toggle');
  await page.waitForSelector(reloadedChat + ' [data-id="canvas-live"]', {visible:true});
  const alignment = await page.$eval(reloadedChat + ' .message-scroll', async scroll => {
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const gap = () => scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop;
    await settle();
    const initial = gap();
    const image = document.createElement('img');
    scroll.querySelector('.message-list li:last-child .message-text').append(image);
    image.src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="60" height="240"></svg>';
    await image.decode();
    await settle();
    const afterImage = gap();
    scroll.scrollTop -= 160;
    await settle();
    const readingTop = scroll.scrollTop;
    image.style.height = '360px';
    await settle();
    return {initial, afterImage, readingDrift:Math.abs(scroll.scrollTop - readingTop)};
  });
  assert.ok(Math.abs(alignment.initial) <= 1 && Math.abs(alignment.afterImage) <= 1,
    'An expanded conversation stays at its latest message after reload and delayed layout: ' + JSON.stringify(alignment));
  assert.ok(alignment.readingDrift <= 1, 'Delayed content must preserve the position of a reader who scrolled up');
  await page.click(reloadedSession + ' .bc-activity-toggle');

  await page.click('#businessFit');
  await page.click(jokeCard + ' .bc-reader-toggle');
  await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('测试笑话正文'), {}, jokeHistory);
  assert.match(await page.$eval(jokeHistory, el => el.textContent), /失败.*已完成/);
  assert.equal(jokeRuns.length, 2);
  await page.click(jokeCard + ' .bc-reader-toggle');
  await page.click('#businessFit');
  const fittedZoom = await zoom();
  assert.ok(Number.isFinite(fittedZoom) && fittedZoom > 0, 'The fitted zoom should be displayed');
  await page.click('#businessZoomIn');
  assert.ok(await zoom() > fittedZoom, 'Zoom in must increase the displayed zoom');
  await checkNodeSpacing();
  await page.click('#businessFit');
  assert.equal(await zoom(), fittedZoom, 'Fit restores the zoom for the current node layout');
  await page.click('#businessReset');
  assertSamePosition(relativePosition(await positions(), target.id, referenceId), original,
    'Reset must restore the default node layout');
  await assertCanvasGeometry(page);
  const cedar = '#businessCanvas [data-node-id="session:cedar"]';
  const main = '#businessCanvas [data-node-id="session:main"]';
  await page.$eval(cedar + ' .bc-activity-toggle', button => button.click());
  await assertCanvasGeometry(page);
  await page.$eval(main + ' .bc-activity-toggle', button => button.click());
  await assertCanvasGeometry(page);
  // Drag a sibling that expansion already displaced; it must follow the pointer
  // from its rendered position rather than jumping back to its saved origin.
  await page.click('#businessFit');
  const sibling = '#businessCanvas [data-node-id="session:other"] .bc-title';
  const titleBox = () => page.$eval(sibling, el => el.getBoundingClientRect().toJSON());
  const start = await titleBox();
  const x = start.x + start.width/2, y = start.y + start.height/2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y - 26, {steps: 5});
  await assertCanvasGeometry(page);
  const end = await titleBox();
  assert.ok(Math.abs(end.x-start.x-40) < 2 && Math.abs(end.y-start.y+26) < 2,
    'A displaced card stays under the pointer during drag');
  await page.mouse.up();
  await page.$eval(cedar, node => node.focus());
  await page.keyboard.down('Shift');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  await assertCanvasGeometry(page);
  await page.$eval(cedar + ' .bc-activity-toggle', button => button.click());
  await page.$eval(main + ' .bc-activity-toggle', button => button.click());
  await assertCanvasGeometry(page);
  await page.click('#businessReset');
  await page.reload();
  await waitForCanvas();
  assertSamePosition(relativePosition(await positions(), target.id, referenceId), original,
    'Reset must also clear the saved drag position');

  await page.setViewport({width: 390, height: 844, hasTouch: true, isMobile: true});
  await page.goto(origin + '#chat');
  await page.waitForSelector('#phoneActivityToggle', {visible: true});
  assert.equal(await page.$('#phoneActivityDrawer a[href="#business"]'), null);
  await page.tap('#phoneActivityToggle');
  await page.tap('#phoneBusinessTab');
  async function checkPhoneOverview(host) {
    const selector = host + ' #phoneBusinessCanvas';
    await page.waitForSelector(selector + ' [data-node-id="project:chord"]', {visible: true});
    await page.waitForSelector(selector + ' [data-node-id="session:main"] .bc-code-token', {visible:true});
    assert.equal(await page.$(selector + ' [data-node-id="zhihu"]'), null);
    await page.waitForFunction(selector => {
      const svg = document.querySelector(selector);
      const drawer = svg?.closest('#phoneActivityDrawer');
      return svg?.viewBox.baseVal.height === svg.getBoundingClientRect().height &&
        !drawer?.getAnimations().some(animation => animation.playState === 'running');
    }, {}, selector);
    const stage = await page.$eval(selector, svg => {
      const bounds = svg.getBoundingClientRect();
      const outside = [...svg.querySelectorAll('.bc-node')].filter(node => {
        const rect = node.getBoundingClientRect();
        return rect.left < bounds.left - 1 || rect.right > bounds.right + 1 ||
          rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1;
      });
      return {outside: outside.map(n => n.dataset.nodeId), controls: [...svg.querySelectorAll(
        '[role="button"],button:not(.bc-code-token)')].filter(el => el.checkVisibility()).map(el => el.closest('.bc-node').dataset.nodeId)};
    });
    assert.deepEqual(stage, {outside: [], controls: ['global-reminders', 'project:chord', 'project:new-project', 'programs', 'program:session-browser', 'program:material-index', 'program:mobius-reader']});
    await assertCanvasGeometry(page, selector);
    const mobius = selector + ' [data-node-id="program:mobius-reader"]';
    await page.tap(mobius + ' .bc-reader-toggle');
    await page.waitForSelector(mobius + ' .bc-mobius-reader', {visible:true});
    await page.waitForSelector(mobius + ' .mb-list button');
    await page.tap(mobius + ' .mb-list button');
    await page.waitForFunction(s => document.querySelector(s).textContent.includes('纽瑞优正文'), {}, mobius);
    assert.ok(await page.$eval(mobius + ' .bc-mobius-reader', el => el.textContent.includes('renjiyun') && el.scrollWidth <= el.clientWidth + 1));
    await page.tap(mobius + ' .bc-reader-toggle');
    await page.waitForSelector(mobius + ' .bc-mobius-reader', {hidden:true});
    const reminder = selector + ' [data-node-id="global-reminders"]';
    await page.tap(reminder + ' .bc-reader-toggle');
    await page.waitForSelector(reminder + ' li button:enabled', {visible:true});
    assert.equal(await page.$eval(reminder + ' li span', el => el.textContent), 'Updated elsewhere');
    await page.tap(reminder + ' li button');
    assert.equal(await page.$eval(reminder + ' textarea', el => el.value), 'Updated elsewhere');
    assert.ok(await page.$eval(reminder + ' textarea', el => el.getBoundingClientRect().width > 220));
    await page.tap(reminder + ' form .quiet');
    await page.tap(reminder + ' .bc-reader-toggle');
    const catalogToggle = selector + ' [data-node-id="programs"] .bc-reader-toggle';
    const panel = selector + ' .bc-program-catalog';
    await page.tap(catalogToggle);
    await page.waitForSelector(panel, {visible:true});
    const box = await page.$eval(panel, el => {
      el.scrollTop = 0;
      el.dataset.swiped = '';
      el.addEventListener('scrollend', function end() {
        if (el.scrollTop > 0) {
          el.dataset.swiped = 'yes';
          el.removeEventListener('scrollend', end);
        }
      });
      return el.getBoundingClientRect().toJSON();
    });
    const swipeX = box.x + box.width / 2, swipeY = box.y + box.height * .8;
    const finger = await page.touchscreen.touchStart(swipeX, swipeY);
    for (const dy of [18, 36, 56]) await finger.move(swipeX, swipeY - dy);
    await finger.end();
    await page.waitForSelector(panel + '[data-swiped="yes"]', {timeout:5000});
    await page.tap(catalogToggle);
    await page.waitForSelector(panel, {hidden:true, timeout:3000});
    const indexToggle = selector + ' [data-node-id="program:material-index"] .bc-reader-toggle';
    await page.waitForSelector(selector + ' [data-node-id="program:material-index"][data-state="running"]');
    const scale = () => page.$eval(selector + ' .bc-world', n => n.getScreenCTM().a);
    const beforeIndex = await scale();
    await page.tap(indexToggle);
    assert.equal(await scale(), beforeIndex);
    assert.ok(await page.$eval(indexToggle, el => el.getBoundingClientRect().height >= 32));
    await page.waitForFunction(sel => document.querySelector(sel).textContent.includes('1 个任务正在收录'), {}, selector + ' .bc-material-index');
    const quota = selector + ' .mi-quota';
    await page.waitForSelector(quota + ' dl:not([hidden])', {visible:true});
    assert.ok(await page.$eval(quota, el => {
      const width = el.getBoundingClientRect();
      const typeSize = parseFloat(getComputedStyle(el.querySelector('dt')).fontSize) * el.closest('foreignObject').getScreenCTM().a;
      return width.width > 250 && typeSize >= 11 && [...el.querySelectorAll('dt, dd, small')].every(field => {
        const bounds = field.getBoundingClientRect();
        return bounds.width > 0 && bounds.left >= width.left - 1 && bounds.right <= width.right + 1;
      });
    }), 'Quota labels, balances and update time fit inside the phone card');
    const searchTab = selector + ' [data-node-id="program:material-index"] [role="tab"]:nth-child(3)';
    if (await page.$eval(searchTab, tab => tab.getAttribute('aria-selected') !== 'true')) await page.tap(searchTab);
    assert.ok(await page.$eval(selector + ' .bc-material-index form', el => el.checkVisibility() && el.scrollWidth <= el.clientWidth + 1));
    await page.tap(indexToggle);
    assert.equal(await scale(), beforeIndex);
    const registryToggle = selector + ' [data-node-id="program:session-browser"] .bc-reader-toggle';
    await page.tap(registryToggle);
    await page.waitForFunction(sel => [...document.querySelectorAll(sel + ' .bc-session-browsers')].some(
      el => !el.hidden && [...el.querySelectorAll('dd')].some(value => value.textContent === '29901')), {}, selector);
    await page.tap(registryToggle);
    assert.equal(await page.$(selector + ' [data-node-id="browser"]'), null);
    const geometry = () => page.$eval(selector, svg => [svg.querySelector('.bc-world').getAttribute('transform'),
      ...[...svg.querySelectorAll('.bc-node')].map(n => n.getAttribute('transform'))]);
    const before = await geometry();
    const {x, y} = await page.$eval(selector + ' [data-node-id="channel:mail"]', el => {
      const rect = el.getBoundingClientRect();
      return {x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2)};
    });
    await page.touchscreen.tap(x, y);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 40, y + 30, {steps: 4});
    await page.mouse.up();
    await page.mouse.wheel({deltaY: -140});
    // Exercise the SVG itself even when hit testing routes physical input around it.
    await page.$eval(selector + ' [data-node-id="channel:mail"]', el => {
      el.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true}));
      el.dispatchEvent(new WheelEvent('wheel', {deltaY: -140, bubbles: true}));
    });
    assert.deepEqual(await geometry(), before);
  }
  await checkPhoneOverview('#phoneBusinessPanel');
  assert.equal(new URL(page.url()).hash, '#chat');
  assert.ok(await page.$('#chat > #messageScroll [data-id="canvas-live"]'));
  const sessionSummary = '#phoneBusinessCanvas [data-node-id="session:other"] .bc-subtitle';
  for (const [title, contextPercent] of [['读取活动', 28], ['核对结果', 29]]) {
    await page.evaluate((title, contextPercent) => activityFeed.session({id:'other', state:'running', model:'phone-model',
      effort:'high', fast:false, contextPercent, latestActivity:{title}, recent:[]}), title, contextPercent);
    const info = '#phoneBusinessCanvas [data-node-id="session:other"] .bc-session-info';
    await page.waitForFunction((sel,percent) => document.querySelector(sel)?.textContent.includes(percent + '%'), {}, info, contextPercent);
    assert.match(await page.$eval(sessionSummary, el => el.textContent), /^(运行中|办理中)$/);
    assert.equal(await page.$eval('#phoneBusinessPanel', (el,title) => el.textContent.includes(title), title), false);
    assert.deepEqual(await page.$$eval(info + ' tspan', nodes => nodes.map(node => node.textContent)), ['phone-model', 'High', contextPercent + '%']);
  }
  await page.tap('#phoneActivityTab');
  await page.waitForSelector('#phoneBusinessPanel', {hidden: true});
  await page.tap('#phoneActivityToggle');
  await page.evaluate(() => { location.hash = 'business'; });
  await checkPhoneOverview('#businessPage');
  assert.equal(await page.$('#phoneArtifactProjects'), null);
  const phoneProject = '#phoneBusinessCanvas [data-node-id="project:chord"]';
  await page.tap(phoneProject + ' .bc-reader-toggle');
  await page.tap(phoneProject + ' [role="tab"]:nth-child(2)');
  await page.tap(phoneProject + ' [data-material="exercise"]');
  const phoneDescription = await page.waitForSelector(phoneProject + ' .bc-description-frame', {visible:true});
  assert.ok((await phoneDescription.boundingBox()).width > 250);
  const phoneFrame = await phoneDescription.contentFrame();
  await phoneFrame.waitForSelector('h1');
  await page.tap(phoneProject + ' .bc-description > button');
  await page.tap(phoneProject + ' .bc-reader-toggle');
  // A live desktop disclosure stays on the desktop when crossing the phone breakpoint.
  await page.setViewport({width: 1280, height: 760, hasTouch: false, isMobile: false});
  const toggle = '#businessCanvas [data-node-id="session:main"] .bc-activity-toggle';
  await page.waitForSelector(toggle, {visible: true});
  await page.click(toggle);
  await page.waitForSelector('#businessCanvas [data-node-id="session:main"] .bc-conversation-body .message-scroll', {visible: true});
  await page.setViewport({width: 390, height: 844, hasTouch: true, isMobile: true});
  await checkPhoneOverview('#businessPage');
  assert.ok(await page.$('#chat > #messageScroll'));
  await page.goBack();
  await page.waitForSelector('#chat', {visible: true});
  await page.waitForSelector('#businessPage', {hidden: true});
  assert.equal(new URL(page.url()).hash, '#chat');
  await page.tap('#recordButton');
  await page.waitForSelector('#inlineVoice #recordingStrip #toggleRecording:enabled', {visible: true});
  await page.evaluate(() => { location.hash = 'business'; });
  await page.waitForSelector('#businessPage', {visible:true});
  await page.goBack();
  await page.waitForSelector('#inlineVoice #toggleRecording[aria-label="暂停录音"]', {visible:true});
  await assertWaveformBars(page, '#recordingStrip', 24);
  assert.deepEqual(await visibleRecorderArtwork(page), canvasRecorder.activeArtwork, 'Chat and Business use the same recording symbols');
  await page.tap('#inlineVoice #toggleRecording');
  await page.waitForSelector('#inlineVoice #resumeIcon', {visible: true});
  assert.deepEqual(await visibleRecorderArtwork(page), canvasRecorder.pausedArtwork, 'Chat and Business use the same resume symbol');
  await page.tap('#inlineVoice #cancelRecording');
  await page.waitForSelector('#recordButton', {visible: true});
}

async function verifyCodeToken(page, origin, token) {
  const dialog = '#globalSettingsDialog[open]';
  const trigger = '#codeTokenTarget ~ .picker-field';
  const option = dialog + ' > [role=listbox][aria-label="代码修改权"] [role=option]';
  const marker = id => '[data-node-id="session:' + id + '"] .bc-code-token';
  const active = (id, surface = '#businessCanvas') => page.waitForSelector(surface + ' ' + marker(id), {visible:true});
  const check = id => page.waitForFunction((s, value) =>
    document.querySelector(s)?.textContent === value, {}, trigger, id);
  async function choose(id) {
    await page.waitForSelector(option, {visible:true});
    assert.deepEqual(await page.$$eval(option, nodes => nodes.map(n => n.textContent)), token.eligibleSessionIds);
    await page.click(option + '[data-id="' + token.eligibleSessionIds.indexOf(id) + '"]');
    await check(id);
  }
  await page.goto(origin + '#business');
  await active('main');
  await page.waitForSelector('#businessCanvas [data-node-id="session:main"] .bc-voice-button');
  await assertCanvasGeometry(page);
  assert.ok(await page.$eval(marker('main'), button => {
    const badge = button.getBoundingClientRect();
    const inputs = button.closest('.bc-node').querySelectorAll('.bc-keyboard-button, .bc-voice-button');
    return [...inputs].every(input => input.getBoundingClientRect().top >= badge.bottom - .1);
  }), 'The badge must leave the keyboard and microphone hit areas clear');
  assert.equal(await page.$('#businessCodeToken, #codeTokenDialog, #openCodeToken'), null);
  await page.click(marker('main'));
  await choose('cedar');
  await page.keyboard.press('Escape');
  await page.waitForSelector(dialog, {hidden:true});
  assert.equal(token.revision, 0);
  await page.click('#openGlobalSettings');
  await check('main');
  await page.click(trigger);
  await choose('cedar');
  assert.equal(token.revision, 0);
  await page.click('#saveGlobalSettings');
  await page.waitForSelector(dialog, {hidden:true});
  await active('cedar');
  await assertCanvasGeometry(page);
  assert.equal(await page.$('#businessCanvas ' + marker('main')), null);
  assert.equal(token.revision, 1);
  await page.click(marker('cedar'));
  await choose('main');
  token.revision += 2; // Another window switched away and back.
  const refreshed = page.waitForResponse(response => response.url().endsWith('/api/code-token'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
  await check('main'); // A refresh must not silently accept a newer revision for this draft.
  await page.click('#saveGlobalSettings');
  await page.waitForSelector('#globalSettingsError:not([hidden])', {visible:true});
  assert.equal(token.holder, 'cedar');
  await check('cedar');
  await page.click(trigger);
  await choose('main');
  await page.click('#saveGlobalSettings');
  await active('main');
  assert.equal(token.revision, 4);
  await page.setViewport({width:320, height:760, isMobile:true, hasTouch:true});
  await page.goto(origin + '#chat');
  await page.waitForSelector('#phoneActivityToggle', {visible:true});
  await page.focus('#phoneActivityToggle');
  await page.keyboard.press('ArrowUp');
  await page.waitForSelector('#phoneBusinessTab', {visible:true});
  await page.tap('#phoneBusinessTab');
  await active('main', '#phoneBusinessPanel #phoneBusinessCanvas');
  await assertCanvasGeometry(page, '#phoneBusinessCanvas');
  await page.tap('#phoneBusinessCanvas ' + marker('main'));
  await page.waitForSelector(option, {visible:true});
  assert.ok(await page.$eval(dialog, el => el.scrollWidth <= el.clientWidth));
  await page.tap('#closeGlobalSettings');
  await page.goto(origin + '?phone#business');
  await active('main', '#businessPage #phoneBusinessCanvas');
  await page.tap('#phoneBusinessCanvas ' + marker('main'));
  await page.waitForSelector(option, {visible:true});
  await page.tap(option + '[aria-selected="true"]');
  await page.tap('#saveGlobalSettings');
  await page.waitForSelector(dialog, {hidden:true});
  assert.equal(token.revision, 4);
}

async function run() {
  const errors = [];
  const worldMetricsOnly = process.argv.includes('--world-metrics-only');
  const worldMonitorOnly = process.argv.includes('--world-monitor-only');
  const linksOnly = process.argv.includes('--business-links-only');
  const projectRemindersOnly = process.argv.includes('--project-reminders-only');
  const tokenOnly = process.argv.includes('--code-token-only');
  const businessOnly = linksOnly || worldMetricsOnly || projectRemindersOnly || tokenOnly || process.argv.includes('--business-only');
  const extensionOnly = process.argv.includes('--extension-only');
  const voiceToolsOnly = process.argv.includes('--voice-tools-only');
  const chatOnly = process.argv.includes('--chat-entries-only');
  const feedbackOnly = process.argv.includes('--reply-feedback-only');
  const drawerOnly = process.argv.includes('--phone-drawer-only');
  if (!extensionOnly && !chatOnly && !feedbackOnly && !businessOnly && !voiceToolsOnly && !drawerOnly && !worldMonitorOnly) await verifyActivityCards(errors);
  const shell = await browser.newPage();
  shell.on('pageerror', error => errors.push(error.message));
  await shell.setViewport({width: 1280, height: 760});
  await shell.setRequestInterception(true);
  // Request interception can return a finite response, but live updates need an open stream.
  await shell.evaluateOnNewDocument(() => {
    const clients = new Set(), overviewClients = new Set(), tabClients = new Set();
    const log = [];
    const frame = (event, data, id) => new TextEncoder().encode((id ? 'id: ' + id + '\n' : '') + 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
    function replay(client, cursor) {
      client.enqueue(frame('ready', {}, cursor));
      const [revision, seq] = (cursor || '0-0').split('-').map(Number);
      for (const item of log) {
        if (item.revision > revision || (item.revision === revision && item.seq > seq)) {
          client.enqueue(frame('activity', item, item.revision + '-' + item.seq));
        }
      }
    }
    const feed = window.activityFeed = {clients, overviewClients, initialSessions: [{id:'other', state:'idle', recent:[]}],
      opens: 0, overviewOpens: 0, resumes: [], holdReady: false, send(item) {
      log.push(item);
      if (!this.holdReady) for (const client of clients) client.enqueue(frame('activity', item, item.revision + '-' + item.seq));
    }, session(item) {
      for (const client of overviewClients) client.enqueue(frame('session', item));
    }, pulse(id, item) {
      for (const client of tabClients) client.enqueue(frame('pulse', {id,...item}));
    }, ready() {
      this.holdReady = false;
      for (const client of clients) replay(client, client.cursor);
    }, disconnect() {
      for (const client of clients) client.close();
      clients.clear();
    }};
    const fetch = window.fetch.bind(window);
    window.fetch = (resource, options) => {
      const url = new URL(resource, location.href);
      const chat = url.pathname === '/api/chat-activity/events';
      if (chat && url.searchParams.get('view') === 'tabs') {
        return Promise.resolve(new Response(new ReadableStream({start(controller) {
          tabClients.add(controller);
          options.signal.addEventListener('abort', () => { tabClients.delete(controller); controller.close(); }, {once:true});
        }})));
      }
      if (!chat && url.pathname !== '/api/overview/events') return fetch(resource, options);
      if (chat) {
        feed.opens++;
        feed.resumes.push([url.search, new Headers(options.headers).get('Last-Event-ID')]);
      } else feed.overviewOpens++;
      return Promise.resolve(new Response(new ReadableStream({start(controller) {
        if (chat) {
          clients.add(controller);
          controller.cursor = new Headers(options.headers).get('Last-Event-ID') || url.searchParams.get('after');
          if (!feed.holdReady) replay(controller, controller.cursor);
        } else {
          overviewClients.add(controller);
          controller.enqueue(frame('snapshot', {sessions: feed.initialSessions}));
        }
        options.signal.addEventListener('abort', () => {if ((chat ? clients : overviewClients).delete(controller)) controller.close();}, {once: true});
      }}), {headers: {'Content-Type': 'text/event-stream'}}));
    };
  });
  const assets = new Map([['/', ['index.html', 'text/html']], ['/styles.css', ['styles.css', 'text/css']],
    ['/scrollbars.css', ['scrollbars.css', 'text/css']],
    ['/phone-recommend.css', ['phone-recommend.css', 'text/css']],
    ['/phone-recommend.js', ['phone-recommend.js', 'application/javascript']],
    ['/phone-follow.css', ['phone-follow.css', 'text/css']],
    ['/phone-follow.js', ['phone-follow.js', 'application/javascript']],
    ['/world-monitor-reader.js', ['world-monitor-reader.js', 'application/javascript']],
    ['/business.css', ['business.css', 'text/css']],
    ['/business-page.js', ['business-page.js', 'application/javascript']],
    ['/code-token.js', ['code-token.js', 'application/javascript']],
    ['/material-index-card.js', ['material-index-card.js', 'application/javascript']],
    ['/mobius-card.js', ['mobius-card.js', 'application/javascript']],
    ['/metadata-row.js', ['metadata-row.js', 'application/javascript']],
    ['/business-components.js', ['business-components.js', 'application/javascript']],
    ['/business-canvas.js', ['business-canvas.js', 'application/javascript']],
    ['/business-depth.js', ['business-depth.js', 'application/javascript']],
    ['/business-chat-tabs.js', ['business-chat-tabs.js', 'application/javascript']],
    ['/business-scene.js', ['business-scene.js', 'application/javascript']],
    ['/vendor/three-scene.r180.js', ['vendor/three-scene.r180.js', 'application/javascript']],
    ['/vendor/katex.min.js', ['node_modules/katex/dist/katex.min.js', 'application/javascript']],
    ['/business-playback.js', ['business-playback.js', 'application/javascript']],
    ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
    ['/app.js', ['app.js', 'application/javascript']], ['/voice-player.js', ['voice-player.js', 'application/javascript']],
    ['/voice-recorder.js', ['voice-recorder.js', 'application/javascript']],
    ['/session-activity.js', ['session-activity.js', 'application/javascript']], ['/pickers.js', ['pickers.js', 'application/javascript']],
    ['/call-queue.js', ['call-queue.js', 'application/javascript']]]);
  for (const name of ['chat-board', 'board-diagram', 'board-scene', 'board-writing', 'board-replay',
    'board-web', 'board-regions', 'board-region-samples', 'board-dictation',
    'board-tracks', 'board-ink', 'board-labels', 'board-label-layout', 'board-bodies', 'vendor/rough-4.6.6', 'vendor/chord-geometry']) {
    assets.set('/' + name + '.mjs', [name + '.mjs', 'application/javascript']);
  }
  const messages = Array.from({length: 64}, (_, i) => ({id: 'fixture-' + i, sequence: i + 1,
    role: i % 2 ? 'assistant' : 'user', text: '历史消息 ' + i, createdAt: '2026-12-01T10:30:00Z'}));
  messages[60].audio = {id: 'recorded', state: 'completed', durationSeconds: 3723.2};
  messages[57].text = ['# 标题', '## 小标题', '### 段落标题', '正文和**重点**',
    '| 事项 | 状态 |\n| --- | --- |\n| 字体 | 完成 |'].join('\n\n');
  messages[59].text = ['```text', '0123456789'.repeat(28), '```'].join('\n');
  messages[26].audio = {id: 'legacy', state: 'completed'};
  messages[6].audio = {id: 'playable', state: 'completed', durationSeconds: 8};
  const audioReads = [];
  const cancellable = Object.assign(messages.at(-2), {id: 'target-user', queued: true, cancellable: true});
  const desktopActive = Object.assign(messages.at(-8), {id: 'desktop-user', processing: true, cancellable: true, at: '2026-12-01T10:30:00Z'});
  messages.at(-6).at = desktopActive.at;
  let phoneMessageState;
  let canvasConversation;
  let chatHistoryFixture;
  let cedarReadingFixture, cedarStateGate;
  const firstState = Promise.withResolvers();
  let settingsRead;
  const current = {model: 'gpt-6.2-astra', effort: 'ultra', fast: true};
  const model = {id: current.model, label: 'GPT-6.2-Astra', efforts: ['ultra'], fast: true};
  const alternateModel = {id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol', efforts: ['medium', 'high'], fast: true};
  let usage = {contextPercent: 37, weeklyPercent: 18};
  const activityRequests = [];
  const expectedReads = [];
  const initialRead = '/api/chat-activity?limit=25';
  const range = (first, last) => Array.from({length: last - first + 1}, (_, i) => first + i);
  const chatSequences = () => shell.$$eval('#chatActivityPanel li[data-seq]', nodes => nodes.map(node => Number(node.dataset.seq)));
  let storedLatest = 44;
  let turnPage;
  let delayedHistory;
  function pauseHistory(path) {
    const arrival = Promise.withResolvers();
    const release = Promise.withResolvers();
    const timeout = setTimeout(() => arrival.reject(new Error('Expected a history request at ' + path)), 10000);
    delayedHistory = {path, wait: release.promise, arrived() {clearTimeout(timeout); arrival.resolve();}};
    return {requested: arrival.promise,
      resume() {delayedHistory = undefined; release.resolve();}};
  }
  const item = (seq, values = {}) => ({seq, revision: seq, kind: 'tool', title: 'exec_command', status: 'completed',
    at: '2026-12-01T10:30:00Z', durationMs: 123, ...values});
  const longTool = item(78, {title: 'mcp__project_materials__search_registered_document_sessions_and_list_recent_activity', durationMs: 1200});
  const liveItems = range(45, 73).map(seq => item(seq));
  liveItems.push(item(74, {status: 'interrupted'}), item(75, {durationMs: undefined}),
    item(76, {durationMs: 0}), item(77, {durationMs: 62000}), longTool,
    item(79, {title: 'web_search', status: 'running', durationMs: undefined}),
    item(80, {kind: 'reasoning', title: '思考'}), item(81, {kind: 'compaction', title: '上下文压缩'}),
    item(82, {title: 'runtime_eval', status: 'running', durationMs: 750}));
  let signedIn = true;
  const jokeRuns = [];
  const globalReminders = {revision:1, items:['Previously saved']};
  const projectReminders = new Map([['chord', {revision:1, items:['核对原稿']}], ['new-project', {revision:0, items:[]}]]);
  const sessionBrowsers = [
    {session:'main', profile:'profiles/main', port:29901, running:true, launchable:true},
    {session:'cedar', profile:null, port:null, running:false, launchable:true}
  ];
  let contextResets = 0;
  let sentMessage;
  const a = {id: 'a', title: '回复语音消息', source: '主对话', selector: 'replyTo:usingContext:', summary: '整理会议记录'};
  const b = {id: 'b', title: '拟定邮件回复', source: '邮件', selector: 'replyToMail:usingContext:', summary: '<img data-queue-test>'};
  const c = {id: 'c', title: '核对交付时间', source: '主对话', selector: 'replyTo:usingContext:', summary: '先查交付时间', kind: 'priority'};
  const input = {id: 'input', title: '回复用户消息', summary: '确认草稿', kind: 'pendingInput'};
  const blankQueue = {current: null, waiting: []};
  let queue = {current: a, waiting: [b], next: input, suspended: input, pendingInputs: [input]};
  let queueReads = 0;
  const sessionListReads = [];
  const chatEntryIds = chatOnly ? ['main', 'daily', 'cedar'] : ['main', 'cedar'];
  const codeToken = {holder:'main', revision:0, eligibleSessionIds:chatEntryIds};
  const scopedActivityReads = [];
  const visits = new Map();
  const chatActivity = new Map([['cedar',Date.now()-1000]]);
  const chatModes = {main:[], cedar:[]};
  let modeWriteGate;
  let requestsFixture = createSessionRequestsFixture();
  let sendHandoffs = false;
  const signedOutRequestReads = [];
  let worldReads = 0;
  let briefReads = 0;
  let handleFeedback;
  shell.on('request', async request => {
    const {pathname, search, searchParams} = new URL(request.url());
    if (handleFeedback && pathname.endsWith('/messages/feedback')) return handleFeedback(request, pathname);
    if (!signedIn && pathname.startsWith('/api/session-requests')) signedOutRequestReads.push(pathname);
    if (pathname === '/description-fixture') return request.respond({contentType:'text/html; charset=utf-8',body:'<h1>已核对的原页</h1>'});
    if (pathname === '/empty-fixture') return request.respond({contentType: 'text/html', body: '<meta name="viewport" content="width=device-width, initial-scale=1">'});
    const asset = assets.get(pathname);
    if (pathname === '/api/zhihu/brief') {
      briefReads++;
      return request.respond({contentType:'application/json',body:JSON.stringify({
        items:[{title:'关注作者的新回答', url:'https://www.zhihu.com/question/1/answer/2',
          label:'知乎关注 · 示例作者回答了问题', at:Date.UTC(2026,10,1), note:'回答里的新观点'}], notices:[],
      })});
    }
    if (pathname === '/api/world-monitor/status') return request.respond({contentType:'application/json',body:'{"ready":true}'});
    if (new URL(request.url()).hostname === 'wm.fixture.test') {
      return request.respond({contentType:'text/html',body:'<button id="map">地图</button>'});
    }
    if (pathname === '/api/world-monitor/reader') {
      worldReads++;
      return request.respond({contentType:'application/json',body:'{}'});
    }
    if (asset) {
      const body = fs.readFileSync(path.join(root, 'src/web', asset[0]));
      return request.respond({contentType: asset[1] + '; charset=utf-8',
        body:(drawerOnly || searchParams.has('world-monitor')) && asset[0] === 'index.html' ? body.toString().replace('<html ', '<html data-world-monitor ').replace('http://127.0.0.1:3000/', 'https://wm.fixture.test/') : body});
    }
    if (pathname === '/api/boards' || pathname === '/api/chat/cedar/boards') {
      return request.respond({contentType:'application/json', body:JSON.stringify({id:searchParams.get('id'), revision:1,
        document:{title:'测试画板', geometry:{version:1, nextId:1, nodes:[]}, marks:[]}})});
    }
    if (pathname.startsWith('/api/audio/')) {
      audioReads.push(pathname);
      // Real, seekable mono WAV. Known clips open only after a playback interaction.
      const seconds = pathname === '/api/audio/playable' ? 8 : 2;
      const wav = Buffer.alloc(44 + seconds * 8000);
      wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
      wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
      wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40); wav.fill(128, 44);
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range ?? '');
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(wav.length - 1, Number(range[2])) : wav.length - 1;
      const headers = {'accept-ranges': 'bytes'};
      if (range) headers['content-range'] = `bytes ${start}-${end}/${wav.length}`;
      return request.respond({status: range ? 206 : 200, headers, contentType: 'audio/wav', body: wav.subarray(start, end + 1)});
    }
    if (pathname === '/api/business/recent-chats') {
      if (!signedIn) return request.respond({status:401});
      if (request.method() === 'POST') {
        const data = JSON.parse(request.postData());
        visits.set(data.id, Date.now());
      }
      return request.respond({contentType:'application/json',body:JSON.stringify({limit:6,
        sessions:chatEntryIds.map(id => ({id,activityAt:chatActivity.get(id) || 0,
          at:Math.max(visits.get(id) || 0,chatActivity.get(id) || 0)}))})});
    }
    if (pathname === '/api/chat-entries') return request.respond({contentType: 'application/json',
      body: JSON.stringify({sessions: chatEntryIds})});
    if (pathname === '/api/code-token') {
      if (request.method() === 'POST') {
        const {target, revision} = JSON.parse(request.postData());
        if (revision !== codeToken.revision) return request.respond({status:409, body:'{}'});
        assert.ok(chatEntryIds.includes(target));
        codeToken.holder = target;
        codeToken.revision++;
      }
      return request.respond({contentType:'application/json', body:JSON.stringify(codeToken)});
    }
    if (pathname === '/api/mode' || pathname === '/api/chat/cedar/mode') {
      const owner = pathname.includes('/cedar/') ? 'cedar' : 'main';
      if (request.method() === 'POST') {
        if (modeWriteGate) await modeWriteGate.promise;
        chatModes[owner] = JSON.parse(request.postData()).modes;
      }
      return request.respond({contentType:'application/json', body:JSON.stringify({selectedIds:chatModes[owner],
        conflicts:[{ids:['eli5','sq'], reason:'ELI5 先讲解，SQ 先提问并等待回答。'},
          {ids:['sq','grill-me'], reason:'SQ 每轮只问一个问题，Grill Me 一轮可以问多个。'}],
        modes:[{id:'default', label:'默认模式'}, {id:'humor', label:'搞笑模式'}, {id:'eli5', label:'ELI5'},
          {id:'sq', label:'SQ'}, {id:'grill-me', label:'Grill Me'}, {id:'inquiry', label:'探究'},
          {id:'board-interaction', label:'画板交互'}]})});
    }
    if (pathname === '/api/chat/removed/state') return request.respond({status:404, contentType:'application/json', body:'{}'});
    if (pathname === '/api/chat/daily/state' || pathname === '/api/chat/daily/toolbar') {
      const value = pathname.endsWith('/state') ? {messages:[
        {id:'daily-note', sequence:1, role:'assistant', text:'Daily chat fixture'},
      ], nextBefore:null, busy:false} : {current, modelLabel:model.label, ...usage};
      return request.respond({contentType:'application/json', body:JSON.stringify(value)});
    }
    if (pathname.startsWith('/api/chat/cedar/')) {
      const route = pathname.slice('/api/chat/cedar/'.length);
      if (route === 'state' && cedarStateGate) await cedarStateGate.promise;
      if (route === 'messages') sentMessage = request.postData() ?? await request.fetchPostData();
      const endpoints = {
        state: {messages: [{id: 'cedar-update-assistant', sequence: 1, role: 'assistant', text: [
          'Cedar 独立进展。过 \\(A、B、C\\)，可得 **\\(HQ=HR\\)**，另有 $x^2$。',
          '\\[', '\\frac{1}{2}', '- \\sqrt{x}', '\\]',
          '$$a=b$$', '价格 $5 到 $10。示例 `\\(raw\\)`。无效公式 \\(\\unknownCommand\\)。',
          '```text', '\\(原图\\)', '```',
        ].join('\n')}],
          nextBefore: null, latestReplyId: 'cedar-update', busy: false},
        toolbar: {current: {...current, model: alternateModel.id}, modelLabel: alternateModel.label, ...usage},
        settings: {current: {...current, model: alternateModel.id}, threadId: 'cedar-thread', models: [alternateModel]},
        'call-queue': {current: {id: 'cedar-check', title: 'Cedar 队列检查'}, waiting: []},
        messages: {id: 'cedar-submission'},
      };
      if (route === 'state' && cedarReadingFixture) endpoints.state = cedarReadingFixture;
      if (route === 'state' && sentMessage?.includes('Cedar keyboard draft'))
        endpoints.state.messages.push({id:'cedar-keyboard-reply', sequence:2, role:'assistant', text:'Cedar 已收到'});
      return request.respond({status: route in endpoints ? 200 : 404, contentType: 'application/json', body: JSON.stringify(endpoints[route] ?? {})});
    }
    if (pathname === '/api/session-pause') {
      const {session, paused} = JSON.parse(request.postData());
      assert.equal(session, 'main');
      queue.paused = paused;
      return request.respond({contentType: 'application/json', body: JSON.stringify({paused})});
    }
    if (pathname === '/api/sessions') {
      if (!signedIn) return request.respond({status: 401});
      sessionListReads.push(request.frame()?.url());
      return request.respond({contentType: 'application/json', body: JSON.stringify({sessions: ['main', 'cedar', 'other']})});
    }
    if (pathname === '/api/session-call-queues') return request.respond({contentType: 'application/json', body: JSON.stringify({
      main: queue, cedar: {current: {id: 'cedar-call', title: '核对样稿编号', source: '会话交办'}, waiting: []}, other: blankQueue,
    })});
    if (pathname === '/api/call-queue') {
      queueReads++;
      return request.respond(queue ? {contentType: 'application/json', body: JSON.stringify(queue)} : {status: 503});
    }
    if (pathname === '/api/chat-activity' || pathname === '/api/activity' || pathname === '/api/activity/detail') {
      if (pathname === '/api/chat-activity' && searchParams.has('session') && searchParams.get('session') !== 'main') {
        if (!signedIn) return request.respond({status: 401});
        const session = searchParams.get('session');
        scopedActivityReads.push({session, incremental: searchParams.has('after')});
        if (session === 'daily') return request.respond({contentType:'application/json',
          body:JSON.stringify({items:[], turns:[], context:[], cursor:'0-0', nextBefore:null})});
        if (session === 'cedar') {
          const after = searchParams.get('after');
          const sequences = after === null ? range(1, 25) : after === '25-25' ? [26] : [];
          const items = sequences.map(seq => item(seq, {title: 'cedar 工作 ' + seq}));
          return request.respond({contentType: 'application/json', body: JSON.stringify({items, context: [], turns: [],
            cursor: after === null ? '25-25' : '26-26', nextBefore: null, more: false})});
        }
        assert.equal(session, 'other');
        const other = item(1, {kind: 'message', phase: 'final_answer', text: '**独立会话** 已完成。', turnId: 'other-turn', turnStatus: 'completed'});
        const page = searchParams.has('after') ? {items: [], cursor: '1-1', more: false} :
          {items: [other], turns: [{id: 'other-turn', prompt: '查看结果', status: 'completed'}], context: [], cursor: '1-1', nextBefore: null};
        return request.respond({contentType: 'application/json', body: JSON.stringify(page)});
      }
      activityRequests.push(pathname + search);
      if (!signedIn) return request.respond({status: 401});
      if (pathname !== '/api/chat-activity') return request.respond({status: 403});
      const before = searchParams.get('before');
      const end = before === null ? storedLatest : Number(before) - 1;
      const size = Number(searchParams.get('limit') ?? 40);
      const start = Math.max(1, end - size + 1);
      const items = range(start, end).map(seq => item(seq));
      const page = turnPage ?? {items, context: [], turns: [], cursor: storedLatest + '-' + storedLatest, nextBefore: start > 1 ? start : null};
      if (delayedHistory?.path === pathname + search) {
        delayedHistory.arrived();
        await delayedHistory.wait;
      }
      return request.respond({contentType: 'application/json', body: JSON.stringify(page)});
    }
    if (!signedIn && pathname.startsWith('/api/')) return request.respond({status: 401});
    if (pathname === '/api/business/global-reminders' || pathname === '/api/business/project-reminders') {
      const reminderSettings = pathname === '/api/business/global-reminders' ? globalReminders :
        projectReminders.get(searchParams.get('project'));
      assert.ok(reminderSettings, 'Expected a known reminder scope for ' + request.url());
      if (request.method() === 'POST') {
        const {revision, items} = JSON.parse(request.postData());
        if (revision !== reminderSettings.revision) return request.respond({status:409,
          contentType:'application/json', body:JSON.stringify({error:'提醒已在其他窗口更新。'})});
        Object.assign(reminderSettings, {revision:revision + 1, items});
      }
      return request.respond({contentType:'application/json', body:JSON.stringify(reminderSettings)});
    }
    if (pathname === '/api/business/session-browsers') {
      if (request.method() === 'POST') {
        assert.deepEqual(JSON.parse(request.postData()), {session:'cedar'});
        Object.assign(sessionBrowsers[1], {profile:'profiles/cedar', port:29902, running:true});
        return request.respond({contentType:'application/json', body:JSON.stringify(sessionBrowsers[1])});
      }
      return request.respond({contentType:'application/json', body:JSON.stringify({sessions:sessionBrowsers})});
    }
    if (pathname === '/api/business/joke-runs') {
      if (request.method() === 'POST') {
        const {id} = JSON.parse(request.postData());
        assert.match(id, /^[0-9a-f-]{36}$/);
        const run = {id, startedAt: new Date().toISOString(), status: 'running'};
        jokeRuns.unshift(run);
        return request.respond({status: 202, contentType: 'application/json', body: JSON.stringify({run})});
      }
      return request.respond({contentType: 'application/json', body: JSON.stringify({runs: jokeRuns})});
    }
    const business = businessFixture(pathname, searchParams);
    if (sendHandoffs && pathname === '/api/business/handoffs' && searchParams.has('cursor')) {
      sendHandoffs = false;
      business.events = business.recent[0].events.map(event => ({...event, requestId:'peer-job',
        key:'peer-job/' + event.kind, from:'cedar', to:'main'}));
    }
    if (worldMetricsOnly && pathname === '/api/business/sources') {
      const today = {calls:8,judgments:32,elapsedMs:4000,cost:.000123,failures:0,timeouts:0,unpriced:0};
      const month = {...today,calls:39,cost:.45,unpriced:1,failures:1,timeouts:1};
      const zero = {calls:0,judgments:0,elapsedMs:0,cost:0,failures:0,timeouts:0,unpriced:0};
      business.decisions = {model:'typesafe/jev-1.14',since:Date.now(),today,month,total:month,
        sources:[{id:'board',today,month,total:month}, ...['world-event','world-framing','zhihu-recommend','general'].map(id=>({id,today:zero,month:zero,total:zero}))]};
      business.worldText = {groups:[{id:'luna', model:'gpt-6-luna', desired:2, running:2, queued:12345678,
        calls:1234568992, succeeded:1234568987, failed:2, interrupted:1, elapsedMs:1000, characters:100, workers:[
          {id:'wm-luna-01', state:'running', calls:1234567890, succeeded:1234567889, failed:0, interrupted:0},
          {id:'wm-luna-02', state:'running', calls:1102, succeeded:1098, failed:2, interrupted:1}]}],
        embeddings:{calls:99, running:2, capacity:4, queued:0, succeeded:97, failed:0, interrupted:0, elapsedMs:1000, vectors:97}};
    }
    if (business) return request.respond({contentType: 'application/json', body: JSON.stringify(business)});
    if (['/api/session-requests', '/api/session-requests/topology', '/api/session-requests/detail'].includes(pathname)) {
      return request.respond(requestsFixture.response(pathname, searchParams));
    }
    if (phoneMessageState && pathname === '/api/messages/promote') {
      assert.equal(request.method(), 'POST');
      assert.deepEqual(JSON.parse(request.postData()), {messageId: 'short'});
      return request.respond({status: 409, contentType: 'application/json', body: JSON.stringify({error: '这条消息的队列状态已经发生变化，请稍后再尝试插队。'.repeat(3)})});
    }
    if (pathname === '/api/messages/cancel') {
      assert.equal(request.method(), 'POST');
      assert.deepEqual(JSON.parse(request.postData()), {messageId: phoneMessageState ? 'active' : 'target'});
      const message = phoneMessageState?.messages.find(item => item.id === 'active-user') ?? cancellable;
      Object.assign(message, {queued: false, processing: false, cancellable: false, cancelled: true});
      if (phoneMessageState) phoneMessageState.activeMessageId = null;
      return request.respond({contentType: 'application/json', body: JSON.stringify({ok: true})});
    }
    if (pathname === '/api/messages' && request.method() === 'POST') {
      sentMessage = request.postData() ?? await request.fetchPostData();
      if (canvasConversation && sentMessage?.includes('Business keyboard draft')) {
        canvasConversation.messages.push({id:'keyboard-reply', sequence:66, role:'assistant', text:'已收到画布发来的消息。'});
      }
      return request.respond({contentType: 'application/json', body: '{}'});
    }
    if (pathname === '/api/new-conversation' && request.method() === 'POST') {
      contextResets++;
      return request.respond({contentType: 'application/json', body: JSON.stringify({current, modelLabel: model.label, ...usage})});
    }
    if (pathname === '/api/state') await firstState.promise;
    if (canvasConversation && pathname === '/api/history') {
      const before = Number(searchParams.get('before'));
      return request.respond({contentType: 'application/json', body: JSON.stringify({
        messages: (chatHistoryFixture ?? messages).filter(m => m.sequence < before), nextBefore: null})});
    }
    if (pathname === '/api/settings' && request.method() === 'GET' && settingsRead) {
      const error = await settingsRead.promise;
      if (error) return request.respond({status: 503, contentType: 'application/json', body: JSON.stringify({error})});
    }
    if (pathname === '/api/settings' && request.method() === 'POST') {
      const {threadId, model, effort, fast} = JSON.parse(request.postData());
      assert.equal(threadId, 'fixture-thread');
      Object.assign(current, {model, effort, fast});
    }
    const data = pathname === '/api/state' ? canvasConversation ?? phoneMessageState ?? {messages, activeMessageId: 'desktop', nextBefore: null, busy: false} :
      pathname === '/api/toolbar' ? {current, modelLabel: model.label, paused: queue?.paused ?? false, ...usage} :
      pathname === '/api/settings' ? {current, threadId: 'fixture-thread', models: [model, alternateModel]} : undefined;
    return request.respond(data ? {contentType: 'application/json', body: JSON.stringify(data)} : {status: 404});
  });
  const origin = 'https://loom.fixture.test/';
  async function checkPhoneHeader() {
    await shell.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
    await shell.goto(origin + '#chat');
    const globalSettings = '#phoneChatTools #openGlobalSettings';
    const touch = await shell.createCDPSession();
    const swipe = async (x, y, dx, dy) => {
      const point = (type, x, y) => touch.send('Input.dispatchTouchEvent', {type,
        touchPoints:type === 'touchEnd' ? [] : [{x, y}]});
      await point('touchStart', x, y);
      await point('touchMove', x + dx / 3, y + dy / 3);
      await point('touchMove', x + dx, y + dy);
      await point('touchEnd');
    };
    const logo = '#phoneChatHeader > .workspace-brand img';
    const checkPinned = async () => {
      const bar = await shell.$eval('#phoneChatHeader', header => {
        const bounds = header.getBoundingClientRect();
        const tools = [...header.querySelectorAll('.workspace-link')];
        return {
          height: bounds.height,
          gap: document.getElementById('messageScroll').getBoundingClientRect().top - bounds.bottom,
          tools: tools.map(tool => tool.id),
          reachable: tools.every(tool => {
            const r = tool.getBoundingClientRect();
            return r.width >= 44 && r.height >= 44 &&
              tool.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          }),
        };
      });
      assert.deepEqual(bar, {height:44, gap:0, tools:['navBoards', 'openGlobalSettings', 'repoLink'], reachable:true});
    };
    await shell.waitForSelector(globalSettings, {visible:true});
    await checkPinned();
    assert.ok(await shell.$eval(logo, img => {
      const button = img.parentElement.getBoundingClientRect(), box = img.getBoundingClientRect();
      return img.naturalWidth > 0 && box.width === 28 && button.width >= 44 && button.height >= 44 &&
        button.left < 16 && button.right <= document.querySelector('#phoneChatTools').getBoundingClientRect().left;
    }), 'The phone header keeps the logo to the left of its tools');
    await swipe(120, 22, 1, 47);
    await swipe(120, 35, 1, -29);
    await swipe(110, 180, 0, 55);
    await checkPinned();
    await shell.focus(globalSettings);
    await shell.keyboard.press('Escape');
    await shell.type('#messageInput', '稍后继续');
    await shell.tap('#messageInput');
    await checkPinned();
    await shell.$eval('#messageInput', el => el.blur());
    await swipe(14, 180, 85, 4);
    assert.equal(await shell.$('dialog[open]'), null);
    assert.equal(await shell.$('#phoneChatTools :is([href="#zhihu"], #openSettings, #newConversation)'), null);
    await assertRepositoryLink(shell, true);
    await shell.tap(globalSettings);
    await shell.waitForSelector('#globalSettingsDialog[open]', {visible:true});
    await shell.tap('#closeGlobalSettings');
    await shell.tap('#chatSession');
    await shell.waitForSelector('#chatSessionMenu #openSettings', {visible:true});
    await shell.keyboard.press('Tab');
    assert.equal(await shell.evaluate(() => document.activeElement.id), 'openSettings');
    await shell.tap('#openSettings');
    await shell.waitForSelector('#settingsDialog[open] #saveSettings:enabled', {visible:true});
    assert.equal(await shell.$eval('#chatSession', button => button.ariaExpanded), 'false');
    await shell.tap('#closeSettings');
    await shell.tap('#chatSession');
    await shell.waitForSelector('#chatSessionMenu #newConversation:enabled', {visible:true});
    await shell.tap('#newConversation');
    await shell.waitForSelector('#chatSessionMenu[hidden] #newConversation:enabled');
    assert.equal(contextResets, 1);
    assert.equal(await shell.$eval('#messageInput', input => input.value), '稍后继续');
    await checkPinned();
    await touch.detach();

    const original = chatEntryIds.slice();
    for (const [width, height, ids] of [[320, 700, ['main']],
      [667, 300, ['main', ...Array.from({length:18}, (_, i) => 'research-session-' + i)]]]) {
      chatEntryIds.splice(0, chatEntryIds.length, ...ids);
      await shell.setViewport({width, height, isMobile:true, hasTouch:true});
      await shell.reload();
      await shell.waitForSelector('#chatOptions [data-id="' + ids.at(-1) + '"]');
      await checkPinned();
      await shell.tap('#chatSession');
      await shell.keyboard.press('End');
      assert.ok(await shell.$eval('#chatSessionMenu', menu => {
        const box = menu.getBoundingClientRect();
        const last = menu.querySelector('#chatOptions').lastElementChild;
        const actions = menu.querySelector('.composer-session-actions').getBoundingClientRect();
        return box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight &&
          last === document.activeElement && last.getBoundingClientRect().bottom <= actions.top &&
          [...menu.querySelectorAll('.toolbar-icon')].every(button => {
            const r = button.getBoundingClientRect();
            return r.height >= 44 && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
          });
      }), 'Session actions should stay reachable below the independently scrolling roster');
      await shell.keyboard.press('Escape');
    }
    chatEntryIds.splice(0, chatEntryIds.length, ...original);
  }
  if (feedbackOnly) {
    const turn = {id:'turn-assistant', role:'assistant', sequence:1, text:'提交反馈后，你可以随时修改或清除。', at:'2026-12-14T09:21:00Z', ok:true, feedback:null};
    canvasConversation = {messages:[
      {id:'turn-user', role:'user', sequence:1, text:'反馈会保留吗？'},
      {...turn, id:'update-assistant', replyTo:'turn', text:'我来检查一下。'},
      turn,
      {...turn, id:'later-assistant', replyTo:'turn', text:'已完成检查。'},
      {id:'notice-assistant', role:'assistant', sequence:2, text:'会话通知', ok:true},
      {...turn, id:'error-assistant', sequence:3, text:'执行失败', ok:false},
    ], nextBefore:null, busy:false};
    const cedar = {...turn, feedback:null};
    cedarReadingFixture = {messages:[cedar], nextBefore:null, busy:false};
    const posts = [];
    handleFeedback = (request, pathname) => {
      const target = pathname === '/api/messages/feedback' ? turn : cedar;
      const {messageId, revision, ...patch} = JSON.parse(request.postData());
      posts.push({pathname, messageId, revision, patch});
      const feedback = target.feedback ?? {revision:0, liked:false, text:''};
      if (revision !== feedback.revision) return request.respond({status:409, contentType:'application/json',
        body:JSON.stringify({error:'其他窗口已修改反馈', feedback})});
      target.feedback = {...feedback, ...patch, revision:revision + 1};
      return request.respond({contentType:'application/json', body:JSON.stringify({ok:true, feedback:target.feedback})});
    };
    const visible = selector => shell.waitForSelector(selector, {visible:true, timeout:5000});
    const field = '.reply-feedback-editor textarea';
    const open = async () => { await shell.click('.reply-note'); await visible(field); };
    const save = async () => {
      await shell.click('.reply-feedback-save');
      await shell.waitForSelector(field, {hidden:true, timeout:5000});
    };
    firstState.resolve();
    await shell.goto(origin + '#chat');
    await visible('.reply-like');
    assert.deepEqual(await shell.$$eval('.reply-feedback', nodes => nodes.map(n => n.closest('.message').dataset.id)), [turn.id]);
    await shell.click('.reply-like');
    await visible('.reply-like[aria-pressed="true"]');
    await open();
    await shell.keyboard.type('请补充例子');
    await shell.evaluate(messages => renderMessagePage(messages), canvasConversation.messages.map(m => m === turn ? {...m, feedback:null} : m));
    assert.equal(await shell.$eval(field, n => n.value), '请补充例子');
    assert.ok(await shell.$('.reply-like[aria-pressed="true"]'));
    await save();
    assert.deepEqual(turn.feedback, {revision:2, liked:true, text:'请补充例子'});
    await shell.reload();
    await visible('.reply-note.has-feedback');
    await open();
    assert.equal(await shell.$eval(field, n => n.value), '请补充例子');
    await shell.keyboard.press('End');
    await shell.keyboard.type('。');
    turn.feedback = {revision:3, liked:false, text:'另一窗口的修改'};
    await shell.click('.reply-feedback-save');
    await visible('.reply-feedback .error');
    assert.equal(await shell.$eval(field, n => n.value), '请补充例子。');
    await save();
    assert.deepEqual(turn.feedback, {revision:4, liked:false, text:'请补充例子。'});
    await open();
    await shell.$eval(field, n => n.select());
    await shell.keyboard.press('Backspace');
    assert.equal(await shell.$eval('.reply-feedback-save', n => n.textContent), '清除反馈');
    await save();
    assert.equal(turn.feedback.text, '');
    await shell.click('#chatSession');
    await shell.click('#chatOptions [data-id="cedar"]');
    await shell.waitForFunction(() => chatId === 'cedar' && document.querySelectorAll('.message').length === 1);
    await shell.click('.reply-like');
    await visible('.reply-like[aria-pressed="true"]');
    assert.deepEqual(posts.at(-1), {pathname:'/api/chat/cedar/messages/feedback', messageId:'turn', revision:0, patch:{liked:true}});
    assert.equal(turn.feedback.liked, false);
    await shell.goto(origin + '#business');
    const mainCard = '#businessCanvas [data-node-id="session:main"] ';
    await visible(mainCard + '.bc-activity-toggle');
    await shell.click(mainCard + '.bc-activity-toggle');
    await visible(mainCard + '.reply-note');
    await shell.click(mainCard + '.reply-note');
    await visible(mainCard + field);
    await shell.keyboard.type('画布中的建议');
    assert.ok(await shell.$eval(mainCard + '.reply-feedback-editor', editor => {
      const box = editor.getBoundingClientRect(), area = editor.closest('.message-scroll').getBoundingClientRect();
      return box.top >= area.top - 1 && box.bottom <= area.bottom + 1 && box.width <= area.width;
    }), 'The card must not pin the bottom over the feedback editor');
    await shell.click(mainCard + '.reply-feedback-save');
    await shell.waitForSelector(mainCard + field, {hidden:true, timeout:5000});
    assert.deepEqual(posts.at(-1), {pathname:'/api/messages/feedback', messageId:'turn', revision:5, patch:{text:'画布中的建议'}});
    await shell.click(mainCard + '.bc-activity-toggle');
    await shell.click('#businessKeyboardButton');
    const panel = '#businessSessionChat ';
    await visible(panel + '.reply-note.has-feedback');
    await shell.waitForFunction(() => document.activeElement.id === 'messageInput', {timeout:5000});
    await shell.click(panel + '.reply-note');
    await visible(panel + field);
    assert.equal(await shell.$eval(panel + field, n => n.value), '画布中的建议');
    await shell.keyboard.press('Escape');
    assert.ok(await shell.$eval(panel + '#messageInput', n => n.checkVisibility()));
    await shell.click('#businessCloseChat');
    await shell.goto(origin + '#chat');
    await shell.setViewport({width:390, height:844, isMobile:true, hasTouch:true});
    await visible('#messageList .message');
    assert.equal(await shell.$$eval('.reply-feedback', a => a.some(n => n.checkVisibility())), false);
    await shell.setViewport({width:360, height:720});
    await shell.goto(origin + '?view=extension-chat');
    await visible('.reply-note');
    await open();
    assert.ok(await shell.$eval('#messageScroll', n => n.scrollWidth <= n.clientWidth + 1));
    await shell.keyboard.press('Escape');
    assert.equal(await shell.$(field), null);
    assert.deepEqual(errors, []);
    console.log('Desktop reply feedback, named chat ownership, stale edits, phone exclusion and narrow extension passed.');
    return;
  }
  if (chatOnly) {
    const checkChatMath = async () => {
      const row = await shell.waitForSelector('#chat [data-id="cedar-update-assistant"] .message-text', {visible:true});
      const result = await row.evaluate(node => ({
        formulas: [...node.querySelectorAll('math annotation')].map(source => source.textContent.trim()),
        fraction: !!node.querySelector('math[display="block"] mfrac'),
        root: !!node.querySelector('msqrt'), power: !!node.querySelector('msup'),
        literals: [...node.querySelectorAll('code')].map(code => code.textContent.trim()),
        ordinaryText: node.innerText.includes('价格 $5 到 $10。') && node.innerText.includes('\\(\\unknownCommand\\)'),
      }));
      assert.deepEqual(result, {formulas:['A、B、C','HQ=HR','x^2','\\frac{1}{2}\n- \\sqrt{x}','a=b'],
        fraction:true, root:true, power:true, literals:['\\(raw\\)','\\(原图\\)'], ordinaryText:true});
    };
    const extraChats = ['alder', 'ruichong', 'ruxiayuan', 'chord'];
    chatEntryIds.push(...extraChats);
    const initialOrder = ['cedar', 'main', ...extraChats, 'daily'];
    const start = Date.now();
    initialOrder.slice(0, 6).forEach((id, i) => chatActivity.set(id, start - (i + 1) * 1000));
    firstState.resolve();
    await shell.goto(origin + '#chat');
    await shell.waitForSelector('#composer #chatSession', {visible: true});
    const chooseChat = async id => {
      await shell.click('#chatSession');
      await shell.click('#chatOptions [data-id="' + id + '"]');
    };
    const expectDraft = text => shell.waitForFunction(value => {
      const input = document.querySelector('#messageInput');
      return input.checkVisibility() && input.value === value;
    }, {}, text);
    const verifyPickerPosition = async () => {
      const placement = await shell.evaluate(() => {
        const box = id => document.getElementById(id).getBoundingClientRect();
        return {sessionBox: box('chatSession').toJSON(), modelBox: box('toolbarModel').toJSON(), inside: document.getElementById('composer').contains(document.getElementById('chatSession')),
          leftOfModel: box('chatSession').right <= box('toolbarModel').left,
          sameLine: Math.abs((box('chatSession').top + box('chatSession').bottom - box('toolbarModel').top - box('toolbarModel').bottom) / 2) < 4,
          belowText: box('chatSession').top > box('messageInput').bottom};
      });
      assert.ok(Object.values(placement).every(Boolean), JSON.stringify(placement));
    };
    await verifyPickerPosition();
    await shell.waitForFunction(() => document.querySelector('#toolbarContext').textContent === '37%');
    await assertUsage(shell, ['37%', '82%']);
    await assertModelStatus(shell, model.label, true);
    const railTabs = '#railChatList';
    const railTab = id => railTabs + ' button[data-id="' + id + '"]';
    await shell.waitForSelector(railTab('main') + '[aria-pressed="true"]', {visible:true});
    const railOrder = () => shell.$$eval(railTabs + ' button', buttons => buttons.map(b => b.dataset.id));
    assert.deepEqual(await railOrder(), initialOrder);
    assert.deepEqual(await shell.$$eval(railTabs + ' button', buttons => buttons.map(b => b.lastElementChild.textContent)), initialOrder);
    await shell.setViewport({width:880, height:760});
    assert.ok(await shell.$eval(railTabs, list => {
      const tops = [...list.children].map(button => button.offsetTop);
      return tops.at(-1) > tops[0] && list.scrollWidth <= list.clientWidth + 1;
    }), 'A narrow desktop rail should wrap its session buttons');
    await shell.setViewport({width:1280, height:760});
    assert.ok(await shell.$eval('#railSessions', panel =>
      panel.getBoundingClientRect().bottom <= document.querySelector('#railMonitor').getBoundingClientRect().top + 1));
    const railHeaders = await shell.evaluate(() =>
      [['railSessionsTitle','railChatList'], ['chatActivityToggle','chatActivityPanel'], ['queueToggle','queuePanel']].map(([title, body]) => {
        const header = document.getElementById(title).getBoundingClientRect();
        const content = document.getElementById(body);
        return [header.height, content.getBoundingClientRect().top - header.bottom, getComputedStyle(content).borderBlockStart];
      }));
    assert.match(railHeaders[0][2], /^1px solid /);
    assert.deepEqual(railHeaders[0], railHeaders[1]);
    assert.deepEqual(railHeaders[0], railHeaders[2]);
    await shell.evaluate(() => activityFeed.session({id:'cedar', state:'running', latestActivity:{kind:'thinking'}}));
    await shell.waitForSelector(railTab('cedar') + ' [data-icon="brain"]', {visible:true});
    await shell.evaluate(() => activityFeed.pulse('cedar', {kind:'thinking'}));
    // Hold longer than both the icon roll and the idle grace period.
    await new Promise(resolve => setTimeout(resolve, 1700));
    assert.equal(await shell.$eval(railTab('cedar'), b => b.getAttribute('aria-description')), '工作中，思考');
    assert.equal(await shell.$eval(railTab('cedar'), b => b.firstElementChild.dataset.icon), 'brain');
    await shell.evaluate(() => activityFeed.pulse('cedar', {kind:'command'}));
    await shell.waitForSelector(railTab('cedar') + ' [data-icon="terminal"]', {visible:true});
    await shell.evaluate(() => activityFeed.session({id:'cedar', state:'idle'}));
    await shell.waitForSelector(railTab('cedar') + ' [data-icon="idle"]', {visible:true});
    assert.deepEqual(await railOrder(), initialOrder);
    await shell.click(railTab('daily'));
    await shell.waitForSelector(railTab('daily') + '[aria-pressed="true"]');
    assert.deepEqual(await railOrder(), initialOrder, 'Selecting the seventh session must not move it into the first six');
    await shell.click(railTab('main'));
    await shell.waitForSelector(railTab('main') + '[aria-pressed="true"]');
    assert.deepEqual(await railOrder(), initialOrder);
    await shell.hover(railTab('daily'));
    const nextRanking = shell.waitForResponse(r => r.url().endsWith('/business/recent-chats') && r.request().method() === 'GET');
    chatActivity.set('alder', Date.now());
    await (await nextRanking).json();
    await shell.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await railOrder(), initialOrder, 'Keep the hovered tabs still when activity changes');
    await shell.click('#messageInput');
    await shell.waitForFunction(selector => document.querySelector(selector)?.dataset.id === 'alder', {}, railTabs + ' button');
    assert.deepEqual(await railOrder(), ['alder', 'main', 'cedar', 'ruichong', 'ruxiayuan', 'chord', 'daily']);
    chatActivity.set('daily', Date.now());
    await shell.waitForFunction(selector => document.querySelector(selector)?.dataset.id === 'daily', {}, railTabs + ' button');
    assert.deepEqual(await railOrder(), ['daily', 'main', 'alder', 'cedar', 'ruichong', 'ruxiayuan', 'chord']);
    await shell.click('#railSessionsTitle');
    await shell.waitForSelector(railTabs, {hidden:true});
    chatEntryIds.splice(-extraChats.length);
    await shell.reload();
    await shell.waitForSelector('#railSessionsTitle[aria-expanded="false"]', {visible:true});
    assert.equal(await shell.evaluate(() => activityFeed.overviewClients.size), 0);
    await shell.evaluate(() => activityFeed.initialSessions = [{id:'main', state:'running', latestActivity:{kind:'thinking'}}]);
    await shell.click('#railSessionsTitle');
    await shell.waitForSelector(railTab('main') + ' [data-icon="brain"]', {visible:true});
    await shell.click('#chatSession');
    assert.deepEqual(await shell.$$eval('#chatOptions [role="option"]', options =>
      options.map(option => option.textContent)), ['main', 'daily', 'cedar']);
    assert.equal(await shell.evaluate(() => activityFeed.overviewOpens), 1);
    await shell.keyboard.press('Escape');

    // Let the activity page finish while the destination board index is still pending.
    const fixtureBoard = digit => ({id:digit.repeat(24), messageId:'board-message', sequence:1});
    canvasConversation = {messages, nextBefore:null, boardIndex:[fixtureBoard('a')]};
    cedarReadingFixture = {messages:[], nextBefore:null, boardIndex:[fixtureBoard('b')]};
    await shell.reload();
    await shell.waitForSelector('#railBoardList [data-board-id^="aaaa"]');
    const railHeight = () => shell.$eval('#railMonitor', el => el.clientHeight);
    const monitorHeight = await railHeight();
    cedarStateGate = Promise.withResolvers();
    await shell.click(railTab('cedar'));
    await shell.waitForSelector(railTab('cedar') + '[aria-pressed="true"]');
    assert.equal(await shell.$eval('#chatSessionName', el => el.textContent), 'cedar');
    const railTranscript = '#chatActivityPanel .activity-transcript';
    await shell.waitForSelector(railTranscript + '[aria-label^="cedar"] [data-seq="25"]');
    assert.equal(await railHeight(), monitorHeight);
    assert.equal(await shell.$('#railBoardList [data-board-id]'), null);
    cedarStateGate.resolve();
    cedarStateGate = undefined;
    await shell.waitForSelector('#railBoardList [data-board-id^="bbbb"]');
    assert.equal(await railHeight(), monitorHeight);
    const pinned = () => shell.waitForFunction(selector => {
      const el = document.querySelector(selector);
      return el.scrollHeight > el.clientHeight && Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) <= 1;
    }, {}, railTranscript);
    await pinned();
    await shell.setViewport({width:1280, height:650});
    await pinned();
    const readingTop = await shell.$eval(railTranscript, el => (el.scrollTop = 70));
    await shell.setViewport({width:1280, height:600});
    await shell.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await shell.$eval(railTranscript, el => el.scrollTop), readingTop);

    await chooseChat('main');
    await shell.waitForSelector(railTab('main') + '[aria-pressed="true"]');
    await shell.waitForSelector('#railBoardList [data-board-id^="aaaa"]');
    cedarStateGate = Promise.withResolvers();
    await chooseChat('cedar');
    assert.ok(await shell.$('#railBoardList [data-board-id^="bbbb"]'), 'Restore the destination index while refreshing it');
    cedarReadingFixture = {messages:[], nextBefore:null, boardIndex:[]};
    cedarStateGate.resolve();
    cedarStateGate = undefined;
    await shell.waitForSelector('#railBoards[hidden]');
    await chooseChat('main');
    await shell.waitForSelector('#railBoardList [data-board-id^="aaaa"]');
    await shell.setViewport({width:1280, height:760});
    cedarReadingFixture = undefined;
    // A can finish while B is active. Polls and older pages keep both groups intact.
    const timed = (id, sequence, role, second) => ({id, sequence, role, text: id,
      at: new Date(Date.UTC(2026, 11, 7, 10, 0, second)).toISOString()});
    const question = timed('order-user', 2, 'user', 0), answer = timed('order-assistant', 2, 'assistant', 5);
    const updates = [1, 2, 3].map(i => ({...timed('update-' + i, 2, 'assistant', i), replyTo:'order'}));
    const second = timed('second-user', 3, 'user', 2), secondAnswer = timed('second-assistant', 3, 'assistant', 4);
    const earlier = timed('earlier-user', 1, 'user', 0);
    const assertTimeline = (...ids) => shell.waitForFunction(ids =>
      JSON.stringify(Array.from(document.querySelectorAll('#messageList > [data-id]'), r => r.dataset.id)) === JSON.stringify(ids), {}, ids);
    chatHistoryFixture = [earlier, question, ...updates];
    canvasConversation = {messages:[second], nextBefore:3, busy:true,
      activeMessageId:'order', olderActiveMessages:[{...question, processing:true}, ...updates]};
    await shell.reload();
    await assertTimeline(question.id, ...updates.map(m => m.id), second.id);
    const progressNode = await shell.$('#messageList [data-id="update-2"]');
    const messageType = element => {
      const style = getComputedStyle(element);
      return [style.fontSize, style.lineHeight, style.color];
    };
    const progressType = await shell.$eval('[data-id="update-2"] .message-text', messageType);
    assert.deepEqual(progressType, ['14px', '22.4px', 'rgb(89, 89, 89)']);
    const followUp = {...timed('follow-up', 2, 'assistant', 6), replyTo:'order'};
    const completedTurn = [question, ...updates, answer, followUp];
    const expectedOrder = [...completedTurn, second, secondAnswer].map(message => message.id);
    chatHistoryFixture = [earlier, ...completedTurn];
    canvasConversation = {messages:[second, secondAnswer], nextBefore:3, busy:false, olderLatestReplyMessages:completedTurn};
    await assertTimeline(...expectedOrder);
    for (const id of [question.id, answer.id, followUp.id]) {
      const type = await shell.$eval('[data-id="' + id + '"] .message-text', messageType);
      assert.deepEqual(type, ['14px', '22.4px', 'rgb(41, 41, 41)']);
    }
    assert.ok(await progressNode.evaluate(row => row.isConnected));
    await shell.click('#loadHistory');
    await assertTimeline(earlier.id, ...expectedOrder);
    await shell.reload();
    await shell.waitForSelector('#loadHistory', {visible:true});
    await shell.click('#loadHistory');
    await assertTimeline(earlier.id, ...expectedOrder);
    chatHistoryFixture = undefined;
    // One reader is following the bottom; the other has paged back past the latest batch.
    canvasConversation = {messages: messages.slice(48), nextBefore: 49, busy: false};
    cedarReadingFixture = {messages: messages.map((m, i) => ({
      id: 'cedar-reading-' + i, sequence: i + 1, role: 'assistant', text: 'Cedar 历史 ' + i,
    })), nextBefore: null, busy: false};
    await shell.reload();
    const row = id => '#messageList [data-id="' + id + '"]';
    const atBottom = () => shell.waitForFunction(() => {
      const s = document.querySelector('#messageScroll');
      return s.scrollHeight > s.clientHeight && s.scrollHeight - s.clientHeight - s.scrollTop <= 2;
    });
    const readAt = id => shell.$eval(row(id), el => {
      const s = document.querySelector('#messageScroll');
      s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top + 6;
      return el.getBoundingClientRect().top - s.getBoundingClientRect().top;
    });
    const expectReading = (id, offset) => shell.waitForFunction((sel, offset) => {
      const el = document.querySelector(sel), s = document.querySelector('#messageScroll');
      return el && Math.abs(el.getBoundingClientRect().top - s.getBoundingClientRect().top - offset) <= 2;
    }, {}, row(id), offset);
    await shell.waitForSelector(row('desktop-user'));
    await atBottom();
    // An embedded board can grow after the first bottom scroll is queued but
    // before the browser delivers that scroll event and the next resize callback.
    await readAt('fixture-51');
    const {identifier: resizeOnReload} = await shell.evaluateOnNewDocument(() => {
      document.addEventListener('scroll', function grow(event) {
        const s = event.target;
        if (s.id !== 'messageScroll' || s.scrollTop <= 0 || !s.querySelector('.message')) return;
        document.removeEventListener('scroll', grow, true);
        document.querySelector('#messageList').lastElementChild.style.minHeight = '960px';
        requestAnimationFrame(() => requestAnimationFrame(() => { window.reloadLayoutSettled = true; }));
      }, true);
    });
    await shell.reload();
    await shell.waitForFunction(() => window.reloadLayoutSettled);
    assert.ok(await shell.$eval('#messageScroll', s => s.scrollHeight - s.scrollTop - s.clientHeight <= 2),
      'Reload should stay at the latest message when the first page grows');
    await shell.removeScriptToEvaluateOnNewDocument(resizeOnReload);
    await chooseChat('cedar');
    await shell.waitForSelector(row('cedar-reading-63'));
    await atBottom();
    const cedarOffset = await readAt('cedar-reading-12');
    await chooseChat('main');
    await shell.waitForSelector(row('desktop-user'));
    await atBottom();
    await shell.$eval('#loadHistory', b => b.click());
    await shell.waitForSelector(row('fixture-12'));
    const mainOffset = await readAt('fixture-12');
    await chooseChat('cedar');
    await expectReading('cedar-reading-12', cedarOffset);
    canvasConversation.messages.push({id: 'unseen-main', sequence: 65, role: 'assistant', text: '新回复'});
    await chooseChat('main');
    await shell.waitForSelector(row('unseen-main'));
    await expectReading('fixture-12', mainOffset);
    await shell.$eval(row('fixture-2'), el => { el.style.minHeight = '320px'; });
    await expectReading('fixture-12', mainOffset);
    await shell.evaluate(() => {
      document.querySelector('#chatSession').click();
      document.querySelector('#chatOptions [data-id="cedar"]').click();
      document.querySelector('#chatSession').click();
      document.querySelector('#chatOptions [data-id="main"]').click();
    });
    await expectReading('fixture-12', mainOffset);
    await shell.click('#jumpButton');
    await atBottom();
    await chooseChat('cedar');
    await expectReading('cedar-reading-12', cedarOffset);
    canvasConversation.messages.push({id: 'latest-main', sequence: 66, role: 'assistant', text: '又一条回复'});
    await chooseChat('main');
    await shell.waitForSelector(row('latest-main'));
    await atBottom();
    const neighborReads = [];
    const trackNeighbor = request => {
      if (new URL(request.url()).pathname === '/api/chat/daily/state') neighborReads.push(request.url());
    };
    shell.on('request', trackNeighbor);
    await shell.setViewport({width: 390, height: 844});
    await shell.waitForSelector('#chatSessionMenu .composer-session-actions');
    await assertPhoneStatusLayout(shell);
    await assertUsage(shell, ['37%', '82%']);
    const swipes = await shell.createCDPSession();
    // Keep Chromium's back gesture from leaving the fixture for about:blank on a short chat.
    await swipes.send('Page.resetNavigationHistory');
    await swipes.send('Emulation.setTouchEmulationEnabled', {enabled:true});
    const savedMainDraft = await shell.$eval('#messageInput', input => input.value);
    const readerState = () => shell.evaluate(() => ({
      session: document.querySelector('#chatSessionName').textContent,
      left: document.querySelector('#messageScroll').getBoundingClientRect().left,
      readers: document.querySelectorAll('#chat > .message-scroll').length,
    }));
    const swipeChat = async (dx, dy = 0) => {
      const before = await readerState();
      const {x, y} = await shell.$eval('#messageScroll', (scroll, dx) => {
        const r = scroll.getBoundingClientRect(), x = Math.round(r.left + r.width * (dx < 0 ? .77 : .23));
        for (let y = r.top + r.height * .35; y < r.bottom - 70; y += 6) {
          const el = document.elementFromPoint(x, y);
          if (scroll.contains(el) && !el.closest('button, a, pre, .message-table, .message-voice, loom-chat-board')) return {x, y};
        }
        throw Error('No plain chat surface for touch');
      }, dx);
      const send = (type, points) => swipes.send('Input.dispatchTouchEvent', {type, touchPoints:points});
      await send('touchStart', [{x,y}]);
      for (const t of [.25, .6, 1]) {
        await send('touchMove', [{x:x+dx*t,y:y+dy*t}]);
        assert.deepEqual(await readerState(), before, 'Dragging must not move the reader or reveal another chat');
      }
      await send('touchEnd', []);
      await shell.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.deepEqual(await readerState(), before, 'Releasing must keep the same chat');
    };
    await swipeChat(-210, 3);
    await expectDraft(savedMainDraft);
    shell.off('request', trackNeighbor);
    assert.deepEqual(neighborReads, [], 'A phone should not prefetch adjacent conversations');
    const tapChat = async id => {
      await shell.tap('#chatSession');
      await shell.tap('#chatOptions [data-id="' + id + '"]');
      await shell.waitForFunction(id => document.querySelector('#chatSessionName').textContent === id, {}, id);
    };
    await tapChat('daily');
    await shell.waitForSelector(row('daily-note'));
    // Both directions used to switch from this middle entry.
    await swipeChat(210, 3);
    await swipeChat(-210, 3);
    await tapChat('main');
    await expectDraft(savedMainDraft);
    await shell.waitForSelector(row('latest-main'));
    await atBottom();
    // A phone switch opens the latest page, even if we left this chat reading
    // history on desktop or on the phone. Don't flash the jump button on the way.
    const openCedarOnPhone = async () => {
      const jumpShown = await shell.evaluateHandle(() => {
        const button = document.querySelector('#jumpButton');
        let shown = !button.hidden;
        const observer = new MutationObserver(() => { if (!button.hidden) shown = true; });
        observer.observe(button, {attributeFilter:['hidden']});
        return () => { observer.disconnect(); return shown; };
      });
      await tapChat('cedar');
      await shell.waitForSelector(row('cedar-reading-63'));
      assert.equal(await jumpShown.evaluate(read => read()), false, 'Switching chats on a phone must not flash the jump button');
      await jumpShown.dispose();
      await atBottom();
    };
    const readOlderOnPhone = async () => {
      await swipeChat(0, 160);
      await shell.waitForSelector('#jumpButton:not([hidden])');
      // A tap while the swipe is coasting would only stop the scroll.
      await shell.waitForFunction(async () => {
        const s = document.querySelector('#messageScroll'), top = s.scrollTop;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return top === s.scrollTop;
      });
    };
    await openCedarOnPhone();
    await readOlderOnPhone();
    await tapChat('main');
    await shell.waitForSelector(row('latest-main'));
    await atBottom();
    await openCedarOnPhone();
    await assertPhoneChatStaysAtBottom(shell);
    await shell.$eval(row('cedar-reading-63'), el => { el.style.minHeight = '960px'; });
    await atBottom();
    await readOlderOnPhone();
    await shell.tap('#jumpButton');
    await atBottom();
    await readAt('cedar-reading-12');
    await shell.waitForSelector('#jumpButton:not([hidden])');
    const initialTop = await shell.$eval('#messageScroll', s => s.scrollTop);
    await swipeChat(6, -75);
    await shell.waitForFunction(top => document.querySelector('#messageScroll').scrollTop > top, {}, initialTop);
    await swipes.send('Emulation.setTouchEmulationEnabled', {enabled:false});
    await swipes.detach();
    await shell.reload();
    await shell.waitForSelector(row('cedar-reading-63'));
    await atBottom();
    await chooseChat('main');
    await shell.setViewport({width: 1280, height: 760});
    cedarReadingFixture = canvasConversation = undefined;
    // A tab saved before a chat was removed must still open normally.
    await shell.evaluate(() => history.replaceState({...history.state, chatId:'removed-chat'}, ''));
    await shell.reload();
    await shell.waitForSelector(row('desktop-user'));
    assert.equal(await shell.evaluate(() => history.state.chatId), 'main');
    const chooseMode = async id => {
      if (await shell.$eval('#modeOptions', list => list.hidden)) await shell.click('#conversationMode');
      await shell.click('#modeOptions [data-id="' + id + '"]');
    };
    const checkMode = async (current, change, expected = change) => {
      await shell.waitForSelector('#composer #conversationMode:enabled', {visible:true});
      assert.equal(await shell.$('#settingsDialog #conversationMode'), null);
      assert.ok(await shell.$eval('#conversationMode', field => {
        const mode = field.getBoundingClientRect(), pause = document.querySelector('#sessionPause').getBoundingClientRect();
        const send = document.querySelector('#sendButton').getBoundingClientRect();
        return mode.right <= pause.left && pause.right <= send.left && Math.abs((mode.top + mode.bottom - pause.top - pause.bottom) / 2) < 2 &&
          field.contains(document.elementFromPoint(mode.x + mode.width / 2, mode.y + mode.height / 2));
      }), 'The current mode is visible and reachable beside pause');
      assert.equal(await shell.$eval('#conversationMode', field => field.value), current);
      if (change) {
        await chooseMode(change);
        await shell.waitForFunction(id => {
          const field = document.querySelector('#conversationMode');
          return !field.disabled && field.value === id;
        }, {}, expected);
      }
    };
    await checkMode('default');
    await shell.focus('#conversationMode');
    await shell.keyboard.press('ArrowDown');
    await shell.waitForFunction(() => document.activeElement.matches('#modeOptions [data-id="default"][aria-selected="true"]'));
    await shell.keyboard.press('End');
    await shell.waitForFunction(() => document.activeElement.matches('#modeOptions [data-id="board-interaction"]'));
    await shell.keyboard.press('Escape');
    assert.ok(await shell.$eval('#conversationMode', button => document.activeElement === button && button.getAttribute('aria-expanded') === 'false'));
    modeWriteGate = Promise.withResolvers();
    await shell.type('#messageInput', '草稿');
    await chooseMode('humor');
    await chooseMode('inquiry');
    assert.deepEqual(await shell.$$eval('#modeOptions [aria-selected="true"]', rows => rows.map(r => r.dataset.id)), ['humor','inquiry']);
    assert.ok(await shell.$eval('#sendButton', button => button.disabled));
    await chooseChat('cedar');
    await checkMode('default');
    modeWriteGate.resolve();
    modeWriteGate = undefined;
    await chooseChat('main');
    await checkMode('humor,inquiry');
    await shell.$eval('#messageInput', input => { input.value = ''; input.dispatchEvent(new Event('input', {bubbles:true})); });
    await chooseChat('cedar');
    await checkMode('default');
    await chooseChat('main');
    await checkMode('humor,inquiry', 'default');
    await shell.keyboard.press('Escape');
    assert.deepEqual(await shell.$$eval('#chatOptions [role="option"]', opts => opts.map(o => o.dataset.id)), ['main', 'daily', 'cedar']);
    await shell.focus('#chatSession');
    await shell.keyboard.press('ArrowDown');
    await shell.keyboard.press('End');
    await shell.waitForFunction(() => document.activeElement.dataset.id === 'cedar' &&
      getComputedStyle(document.activeElement).outlineStyle === 'none');
    await shell.keyboard.press('Escape');
    assert.equal(await shell.$eval('#chatSession', el => document.activeElement === el && el.getAttribute('aria-expanded') === 'false'), true);
    await shell.type('#messageInput', '主会话草');
    await chooseChat('cedar');
    await shell.waitForFunction(() => document.querySelector('#messageList').textContent === 'Cedar 独立进展' ||
      document.querySelector('[data-id="cedar-update-assistant"]')?.textContent.includes('Cedar 独立进展'));
    await checkChatMath();
    await shell.waitForFunction(() => document.querySelector('#queueCalls').textContent.includes('Cedar 队列检查') &&
      document.querySelector('#chatActivityPanel').textContent.includes('cedar 工作') &&
      document.querySelector('#toolbarModel').textContent === 'GPT-6.2-Sol');
    assert.equal(await shell.$eval('#messageInput', el => el.value), '');
    assert.ok(await shell.evaluate(() => activityFeed.resumes.some(([search]) => search === '?session=cedar')));
    await shell.type('#messageInput', '给 Cedar 的消息');
    await shell.reload();
    await expectDraft('给 Cedar 的消息');
    await shell.waitForFunction(() => !document.querySelector('#sendButton').disabled);
    await shell.evaluate(() => {
      const fetch = window.fetch;
      window.fetch = (url, options) => {
        if (options?.method !== 'POST' || !String(url).endsWith('/chat/cedar/messages')) return fetch(url, options);
        window.fetch = fetch;
        return Promise.resolve(new Response(JSON.stringify({error:'草稿发送失败测试'}), {status:503}));
      };
    });
    await shell.click('#sendButton');
    await shell.waitForFunction(() => document.querySelector('#composerError').textContent.includes('草稿发送失败测试'));
    await shell.reload();
    await expectDraft('给 Cedar 的消息');
    const sent = shell.waitForRequest(req => new URL(req.url()).pathname === '/api/chat/cedar/messages' && req.method() === 'POST');
    await shell.click('#sendButton');
    await sent;
    await shell.waitForFunction(() => !document.querySelector('#chatSession').disabled);
    assert.ok(sentMessage.includes('给 Cedar 的消息'));
    await shell.reload();
    await expectDraft('');
    await shell.type('#messageInput', 'Cedar 草稿');
    await shell.click('#navBusiness');
    const toolbarMic = '#businessTools #recordButton';
    await shell.waitForSelector(toolbarMic, {visible: true});
    const mainKeyboard = '#businessCanvas .bc-keyboard-button[data-session="main"]';
    await shell.waitForSelector(mainKeyboard, {visible:true});
    await shell.click(mainKeyboard);
    await expectDraft('主会话草');
    await shell.focus('#messageInput');
    await shell.keyboard.press('End');
    await shell.type('#messageInput', '稿');
    await shell.reload();
    await shell.waitForSelector(mainKeyboard + '[aria-expanded="true"]');
    await expectDraft('主会话草稿');
    await shell.click('#businessCloseChat');
    await shell.waitForSelector('#businessSessionChat', {hidden:true});
    await shell.waitForSelector(toolbarMic, {visible: true});
    assert.equal(await shell.$eval(toolbarMic, el => el.getAttribute('aria-label')), '开始main录音');
    await shell.click(toolbarMic);
    await waitForWaveSignal(shell, '#inlineVoice');
    const mainAudio = shell.waitForRequest(req => new URL(req.url()).pathname === '/api/messages' &&
      req.method() === 'POST' && req.headers()['content-type']?.startsWith('multipart/form-data'));
    await shell.click('#inlineVoice #confirmRecording');
    await mainAudio;
    await shell.waitForSelector('#inlineVoice', {hidden: true});
    const card = id => '#businessCanvas [data-node-id="session:' + id + '"]';
    for (const id of ['main', 'cedar']) {
      await shell.waitForSelector(card(id) + ' .bc-activity-toggle', {visible:true});
      await shell.click(card(id) + ' .bc-activity-toggle');
    }
    await shell.waitForSelector(card('main') + ' [data-id="desktop-user"]', {visible:true});
    await shell.waitForSelector(card('cedar') + ' [data-id="cedar-update-assistant"]', {visible:true});
    assert.equal(await shell.$(card('main') + ' [data-id="cedar-update-assistant"]'), null);
    assert.equal(await shell.$(card('cedar') + ' [data-id="desktop-user"]'), null);
    await shell.click(card('other') + ' .bc-activity-toggle');
    await shell.waitForFunction(sel => document.querySelector(sel)?.textContent.includes('尚未接入'), {},
      card('other') + ' .bc-conversation-body [role="status"]');
    assert.equal(await shell.$(card('other') + ' .message'), null);
    await shell.click('#navChat');
    await shell.waitForSelector('#chat [data-id="cedar-update-assistant"]');
    assert.equal(await shell.$eval('#messageInput', el => el.value), 'Cedar 草稿');
    await chooseChat('main');
    await shell.waitForSelector('#chat [data-id="desktop-user"]');
    assert.equal(await shell.$eval('#messageInput', el => el.value), '主会话草稿');
    assert.equal(await shell.$('#chat [data-id="cedar-update-assistant"]'), null);
    await shell.setViewport({width: 390, height: 844});
    await shell.waitForSelector('#phoneChatTools #navBoards', {visible:true});
    await shell.waitForSelector('#composer #chatIdentity #chatSession', {visible:true});
    await checkMode('default', 'eli5');
    await verifyPickerPosition();
    await shell.setViewport({width:320, height:700});
    await shell.waitForFunction(() => parseFloat(document.documentElement.style.getPropertyValue('--visible-height')) === visualViewport.height);
    await checkMode('eli5');
    await shell.click('#chatSession');
    assert.ok(await shell.$eval('#chatOptions', list => {
      const bounds = list.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && [...list.children].every(button => button.innerText.trim());
    }));
    await shell.keyboard.press('ArrowDown');
    assert.equal(await shell.evaluate(() => document.activeElement.dataset.id), 'daily');
    await shell.keyboard.press('Escape');
    assert.equal(await shell.$eval('#modeName', label => label.innerText), 'ELI5');
    await shell.click('#conversationMode');
    assert.ok(await shell.$eval('#modeOptions [data-id="sq"]', option => option.disabled && option.innerText.includes('先讲解')));
    assert.ok(await shell.$eval('#modeOptions', list => {
      const rect = list.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    }), 'The conflict explanation fits on a narrow phone');
    await checkMode('eli5', 'eli5', 'default');
    await checkMode('default', 'sq');
    assert.equal(await shell.$eval('#modeName', label => label.innerText), 'SQ');
    assert.ok(await shell.$eval('#modeOptions [data-id="grill-me"]', option => option.disabled));
    assert.ok(await shell.$eval('#modeOptions [data-id="eli5"]', option => option.disabled));
    await checkMode('sq', 'default');
    await checkMode('default', 'grill-me');
    await checkMode('grill-me');
    assert.equal(await shell.$eval('#modeName', label => label.innerText), 'Grill Me');
    await checkMode('grill-me', 'default');
    await checkMode('default', 'inquiry');
    assert.equal(await shell.$eval('#modeName', label => label.innerText), '探究');
    await checkMode('inquiry', 'board-interaction', 'inquiry,board-interaction');
    assert.equal(await shell.$eval('#modeName', label => label.innerText), '2 个模式');
    await shell.keyboard.press('Escape');
    await shell.setViewport({width:390, height:844});
    await chooseChat('cedar');
    assert.equal(await shell.$eval('#messageInput', el => el.value), 'Cedar 草稿');
    await shell.focus('#messageInput');
    await shell.keyboard.press('End');
    await shell.keyboard.down('Control');
    await shell.keyboard.press('Enter');
    await shell.keyboard.up('Control');
    await shell.type('#messageInput', '第二行  ');
    await shell.reload();
    await expectDraft('Cedar 草稿\n第二行  ');
    await shell.focus('#messageInput');
    await shell.keyboard.down('Control');
    await shell.keyboard.press('a');
    await shell.keyboard.up('Control');
    await shell.keyboard.press('Backspace');
    await shell.reload();
    await expectDraft('');
    await checkChatMath();
    await shell.click('#phoneActivityToggle');
    await waitForPhoneTranscript('cedar');
    await shell.waitForFunction(() => document.querySelector('#phoneActivityView').innerText.includes('cedar 工作'));
    await chooseChat('main');
    await waitForPhoneTranscript('main');
    assert.doesNotMatch(await shell.$eval('#phoneActivityView', view => view.innerText), /cedar 工作/);
    await chooseChat('cedar');
    await waitForPhoneTranscript('cedar');
    await shell.click('#phoneQueueTab');
    await shell.waitForFunction(() => document.querySelector('#phoneQueuePanel #queueCalls')?.textContent.includes('Cedar 队列检查'));
    await chooseChat('main');
    await expectDraft('主会话草稿');
    await shell.waitForFunction(() => document.querySelector('#phoneQueuePanel #queueCalls')?.textContent.includes('整理会议记录'));
    await shell.setViewport({width:960, height:720});
    await shell.waitForSelector('#chatActivityRail > #railMonitor:has(> #callQueue)', {visible:true});
    chatEntryIds.push(...Array.from({length:18}, (_, i) => 'research-session-' + (i + 1)));
    await shell.reload();
    await shell.waitForSelector('#chatSession', {visible:true});
    await shell.click('#chatSession');
    await shell.keyboard.press('End');
    assert.ok(await shell.$eval('#chatOptions', list => {
      const option = document.activeElement, bounds = list.getBoundingClientRect();
      const row = option.getBoundingClientRect();
      return option.textContent === 'research-session-18' && list.scrollTop > 0 &&
        row.top >= bounds.top && row.bottom <= bounds.bottom;
    }));
    await shell.keyboard.press('Escape');
    await shell.setViewport({width:1440, height:720});
    const divider = '#chatWidthSeparator';
    const chatWidths = () => shell.evaluate(() => {
      const width = id => document.getElementById(id).getBoundingClientRect().width;
      return [width('messageScroll'), width('chatActivityRail')];
    });
    const [left, right] = await chatWidths();
    assert.ok(Math.abs(left / (left + right) - .55) < .001);
    const handle = await shell.$eval(divider, node => {
      const box = node.getBoundingClientRect();
      const points = [.05, .5, .95].map(f => [box.left + 2, box.top + box.height * f]);
      return {point: points[1], fullHeight: points.every(p => document.elementFromPoint(...p) === node)};
    });
    assert.ok(handle.fullHeight);
    const [x, y] = handle.point;
    await shell.mouse.move(x, y);
    await shell.mouse.down();
    await shell.mouse.move(x - (left + right) / 10, y, {steps: 6});
    await shell.mouse.up();
    const resized = await chatWidths();
    assert.ok(resized[0] < left && resized[1] > right);
    assert.equal(await shell.$eval(divider, node => node.ariaValueNow), '45');
    assert.equal(await shell.$eval('#chatRailSeparator', node => node.ariaValueNow), '60');
    await shell.reload();
    await shell.waitForSelector(divider, {visible:true});
    assert.deepEqual(await chatWidths(), resized);
    await shell.focus(divider);
    await shell.keyboard.press('ArrowRight');
    assert.equal(await shell.$eval(divider, node => node.ariaValueNow), '50');
    await shell.setViewport({width:390, height:780});
    await shell.waitForSelector(divider, {hidden:true});
    await shell.waitForFunction(() => document.getElementById('messageScroll').clientWidth === innerWidth);
    await shell.setViewport({width:960, height:720});
    await shell.waitForSelector(divider, {visible:true});
    const [restoredLeft, restoredRight] = await chatWidths();
    assert.ok(Math.abs(restoredLeft - restoredRight) <= 1);
    // A home-screen launch creates a fresh document at the manifest start URL.
    await shell.goto(origin + 'empty-fixture');
    await shell.setViewport({width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 3});
    const filename = 'long-attachment-name-'.repeat(5) + '.pdf';
    canvasConversation = {messages: [...messages,
      {id:'long-file', sequence:65, role:'user', text:'查看附件', attachments:[{id:'report', name:filename}]},
      {id:'wide-table', sequence:66, role:'assistant', text:'| 一 | 二 | 三 | 四 | 五 | 六 |\n|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 |'},
    ]};
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src/web/manifest.webmanifest'), 'utf8'));
    await shell.goto(new URL(manifest.start_url, origin).href);
    await shell.waitForSelector(row('wide-table') + ' .message-table');
    await atBottom();
    await assertPhoneChatStaysAtBottom(shell);
    // A long attachment in an earlier row must not widen the entire conversation.
    const widthCheck = await shell.$eval('#messageScroll', scroll => {
      const file = scroll.querySelector('[data-id="long-file"] .attachment-name');
      const table = scroll.querySelector('[data-id="wide-table"] .message-table');
      scroll.scrollLeft = table.scrollLeft = 50;
      return {
        overflow: scroll.scrollWidth - scroll.clientWidth, left: scroll.scrollLeft,
        tablePans: table.scrollLeft > 0, truncated: file.scrollWidth > file.clientWidth,
        download: file.closest('a').download,
      };
    });
    assert.deepEqual(widthCheck, {overflow:0, left:0, tablePans:true, truncated:true, download:filename});
    // An explicit notification target still takes priority over opening at the bottom.
    canvasConversation = {messages: messages.map((m, i) => i === 11 ? {...m, id:'early-assistant'} : m)};
    await shell.goto(origin + '?replyChat=main&replyId=early#chat');
    await shell.waitForSelector('#jumpButton:not([hidden])');
    assert.ok(await shell.$eval(row('early-assistant'), el => {
      const target = el.getBoundingClientRect(), view = document.querySelector('#messageScroll').getBoundingClientRect();
      return target.top >= view.top - 1 && target.bottom <= view.bottom + 1;
    }), 'Opening a reply on the phone should reveal the requested message');
    assert.deepEqual(errors, []);
    console.log('Composer switching, separate drafts and submission, activity streams and desktop/mobile queues passed.');
    return;
  }
  async function checkBusiness() {
    const turn = {turnId: 'canvas-task', turnStatus: 'running'};
    const commentary = range(2, 24).map(seq => item(seq, {...turn, kind: 'message', phase: 'commentary',
      text: (seq === 2 ? '# 核对进展\n\n' : '') + '**画布核对** 第 ' + seq + ' 步'}));
    turnPage = {items: [item(1, {...turn, kind: 'request', text: '核对业务数据'}), ...commentary,
      item(25, {...turn, title: '检查会话资料', status: 'running'})], turns: [{id: turn.turnId, status: 'running'}],
      context: [], nextBefore: null, cursor: '25-25'};
    queue = {current: a, waiting: [b]};
    canvasConversation = {messages: messages.slice(48), nextBefore: 49, busy: false};
    try {
      await verifyBusinessPage(shell, origin, () => canvasConversation.messages.push({
        id: 'canvas-live', sequence: 65, role: 'assistant', text: '# 回复标题\n\n**画布里的新回复**',
        attachments: [{id: 'handout', name: '讲义.pdf'}]}), jokeRuns, id => {
          if (!chatEntryIds.includes(id)) chatEntryIds.push(id);
          chatActivity.set(id,Date.now());
        });
      chatEntryIds.splice(2);
      await verifyWorkspaceVoice(shell, origin);
      await verifyExtensionChat(shell, origin, () => canvasConversation.messages.push(
        {id:'floating-progress',sequence:67,role:'assistant',replyTo:'floating',text:'正在处理。'}, {
        id:'floating-reply', sequence:67, role:'assistant', text:'主会话收到语音。'}));
    } finally { canvasConversation = undefined; }
  }
  if (extensionOnly) {
    firstState.resolve();
    canvasConversation = {messages:messages.slice(48), nextBefore:49, busy:false};
    await verifyExtensionChat(shell,origin,() => canvasConversation.messages.push(
      {id:'floating-progress',sequence:67,role:'assistant',replyTo:'floating',text:'正在处理。'},
      {id:'floating-reply',sequence:67,role:'assistant',text:'主会话收到回复。'}));
    chatEntryIds.push('chord', 'daily', 'alder', 'ruichong', 'ruxiayuan');
    chatActivity.set('chord', Date.now());
    await verifySessionIds(shell, origin);
    assert.deepEqual(errors,[]);
    console.log('Extension chat tabs, activity, drafts, sending, refresh and static logo passed.');
    return;
  }
  if (worldMonitorOnly) {
    firstState.resolve();
    await verifyWorldMonitorNavigation(shell, origin, () => { signedIn = false; });
    assert.deepEqual(errors, []);
    console.log('World Monitor preserves its live dashboard across workspace navigation and unloads on sign-out.');
    return;
  }
  if (voiceToolsOnly) {
    firstState.resolve();
    await verifyWorkspaceVoice(shell, origin);
    assert.deepEqual(errors, []);
    console.log('Business-only corner microphone, chat recording, navigation, retry and focus recovery passed.');
    return;
  }
  if (tokenOnly) {
    firstState.resolve();
    await verifyCodeToken(shell, origin, codeToken);
    assert.deepEqual(errors, []);
    console.log('Code token passed on Business, Global Settings, the phone page and drawer.');
    return;
  }
  if (projectRemindersOnly) {
    firstState.resolve();
    await verifyProjectReminders(shell, origin);
    assert.deepEqual(globalReminders, {revision:1, items:['Previously saved']});
    assert.deepEqual(errors, []);
    console.log('Project reminders passed on desktop and phone, including isolated edits, retained drafts and conflicts.');
    return;
  }
  if (linksOnly) {
    firstState.resolve();
    await verifyDelegationLinks(shell, origin, () => { sendHandoffs = true; });
    assert.deepEqual(errors, []);
    console.log('Two-way delegation links and peer-initiated playback verified on the Business canvas.');
    return;
  }
  if (worldMetricsOnly) {
    firstState.resolve();
    await verifyWorldCallMetrics(shell, origin);
    assert.deepEqual(errors, []);
    console.log('World Monitor and semantic decision metrics fit desktop and phone cards and expanded panels.');
    return;
  }
  if (businessOnly) {
    firstState.resolve();
    await checkBusiness();
    assert.deepEqual(errors, []);
    console.log('Business canvas session activity, grouped call queue, voice input, saved layouts and read-only phone overview passed.');
    return;
  }
  async function checkDrawerTabs() {
    const ids = ['phoneActivityTab', 'phoneQueueTab', 'phoneBusinessTab', 'phoneArtifactsTab', 'phoneBriefTab', 'phoneRecommendTab', 'phoneGithubTab'];
    const tabs = await shell.$$eval('.phone-drawer-tabs button', buttons => buttons.map(button => {
      const box = button.getBoundingClientRect();
      const label = button.querySelector('span').getBoundingClientRect();
      return {id:button.id, left:box.left, right:box.right, labelLeft:label.left, labelRight:label.right};
    }));
    assert.deepEqual(tabs.map(tab => tab.id), ids);
    assert.equal(await shell.$('#phoneWorldPanel, #phoneArtifactProjects'), null);
    assert.equal(worldReads, 0);
    const gaps = tabs.slice(1).map((tab, index) => tab.labelLeft - tabs[index].labelRight);
    assert.ok(Math.min(...gaps) > 0 && Math.max(...gaps) - Math.min(...gaps) < 1,
      'Adjacent labels should have the same visible gap: ' + gaps.join(', '));
    assert.ok(Math.abs(tabs[0].labelLeft - tabs[0].left - (tabs.at(-1).right - tabs.at(-1).labelRight)) < 1);
    for (const [index, tab] of tabs.entries()) {
      assert.ok(tab.right - tab.left >= 44, tab.id + ' should be easy to tap');
      if (index) assert.ok(Math.abs(tab.left - tabs[index - 1].right) < 1, 'Touch targets should meet');
    }
  }
  if (drawerOnly) {
    firstState.resolve();
    await checkPhoneHeader();
    for (const width of [320, 390, 414]) {
      await shell.setViewport({width,height:844,isMobile:true,hasTouch:true,deviceScaleFactor:1});
      await shell.goto(origin + '#chat');
      await shell.waitForSelector('#phoneActivityToggle',{visible:true});
      await assertScrollbars(shell);
      await shell.focus('#phoneActivityToggle');
      await shell.keyboard.press('ArrowUp');
      await shell.waitForSelector('#phoneBusinessTab',{visible:true});
      await checkDrawerTabs();
      const readsBefore = briefReads;
      for (const tab of ['phoneBusinessTab','phoneQueueTab','phoneBriefTab','phoneArtifactsTab','phoneActivityTab']) {
        await shell.tap('#' + tab);
        await shell.waitForSelector('#' + tab + '[aria-pressed="true"]');
        await checkDrawerTabs();
        await shell.waitForFunction(active => activityFeed.clients.size === (active ? 1 : 0), {}, tab === 'phoneActivityTab');
        assert.deepEqual(await shell.$$eval('#phoneActivityContent > :not([hidden])',els=>els.map(el=>el.id)),
          [await shell.$eval('#' + tab, el=>el.getAttribute('aria-controls'))]);
        if (tab === 'phoneBriefTab') {
          await shell.waitForSelector('#phoneBriefPanel a', {visible:true});
          assert.equal(await shell.$eval('#phoneBriefPanel a', el => el.getAttribute('href')), 'https://www.zhihu.com/question/1/answer/2');
          assert.match(await shell.$eval('#phoneBriefPanel', el => el.innerText), /回答里的新观点/);
          await shell.tap('#phoneBriefPanel [data-action=refresh]');
          await shell.waitForSelector('#phoneBriefPanel [data-action=refresh]:enabled');
        }
      }
      assert.equal(briefReads, readsBefore + 2);
      assert.equal(worldReads, 0);
    }
    assert.deepEqual(errors,[]);
    console.log('Drawer label spacing, continuous tap targets and existing panels passed at 320, 390 and 414 pixels.');
    return;
  }
  async function expectInitialPage(navigate) {
    expectedReads.push(initialRead);
    await navigate();
    await shell.waitForSelector('#chatActivityPanel li[data-seq="' + storedLatest + '"]');
    assert.deepEqual(await chatSequences(), range(storedLatest - 24, storedLatest));
    assert.ok(await shell.$eval('#chatActivityPanel .activity-transcript', scroll =>
      scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 2), 'The initial page should reveal the latest stored activity');
    assert.deepEqual(activityRequests, expectedReads, 'Each authenticated page load should fetch just the latest 25 activities');
  }
  await expectInitialPage(async () => {
    await shell.goto(origin, {waitUntil: 'domcontentloaded'});
    await shell.waitForSelector('#entryStatus .loom-loading-spinner', {visible: true});
    assert.equal(await shell.$eval('#entryStatus', node => node.textContent), '正在连接…');
    await assertSpinnerGeometry(shell, '#entryStatus');
    firstState.resolve();
  });
  assert.equal(await shell.$('#entryStatus .loom-loading-spinner'), null);
  await assertScrollbars(shell);
  await shell.waitForFunction(() => document.querySelectorAll('#messageList > li').length === 64);
  await shell.waitForSelector('#sessionPause:enabled');
  await shell.click('#sessionPause');
  await shell.waitForSelector('#sessionPause[aria-label="继续main 会话"]');
  assert.equal(sentMessage, undefined);
  await shell.click('#sessionPause');
  await shell.waitForSelector('#sessionPause[aria-label="暂停main 会话"]');
  const recorded = '[data-id="fixture-60"] .message-voice';
  const legacy = '[data-id="fixture-26"] .message-voice';
  const playable = '[data-id="fixture-6"] .message-voice';
  await assertVoiceClock(shell, recorded, '0:00 / 1:02:03');
  assert.deepEqual(await shell.$eval(recorded + ' audio', audio => [audio.paused, audio.preload, audio.readyState]), [true, 'none', 0]);
  assert.deepEqual(audioReads, [], 'Known and offscreen legacy recordings should not fetch their media on page load');
  await shell.$eval(playable, voice => voice.scrollIntoView({block: 'center'}));
  await assertVoiceClock(shell, playable, '0:00 / 0:08');
  assert.equal(await shell.$eval(playable + ' audio', audio => audio.preload), 'none');
  await shell.$eval(legacy, voice => voice.scrollIntoView({block: 'center'}));
  const waitForClock = (selector, value) => shell.waitForFunction((s, text) =>
    document.querySelector(s + ' .message-voice-time').innerText.trim() === text, {}, selector, value);
  await waitForClock(legacy, '0:00 / 0:02');
  await assertVoiceClock(shell, legacy, '0:00 / 0:02');
  assert.ok(await shell.$eval(legacy + ' audio', audio => audio.paused && audio.currentTime === 0));
  assert.ok(audioReads.length > 0 && audioReads.every(path => path === '/api/audio/legacy'));
  const slider = playable + ' .voice-seek[type="range"][aria-label="播放进度"]';
  const waitForPausedMidpoint = () => shell.waitForFunction(sel => {
    const audio = document.querySelector(sel + ' audio');
    return audio.paused && audio.currentTime >= 3 && audio.currentTime <= 5 && /^0:0[345] \/ 0:08$/.test(document.querySelector(sel + ' .message-voice-time').innerText.trim());
  }, {}, playable);
  assert.ok(await shell.$eval(playable + ' audio', audio => audio.paused && audio.readyState === 0));
  await shell.click(slider);
  await waitForPausedMidpoint();
  await shell.focus(slider);
  await shell.keyboard.press('Home');
  await waitForClock(playable, '0:00 / 0:08');
  await shell.click(playable + ' .voice-play[aria-label="播放原始录音"]');
  await shell.waitForFunction(sel => {
    const audio = document.querySelector(sel + ' audio');
    return !audio.paused && audio.currentTime >= 1 && /^0:0[1-7] \/ 0:08$/.test(document.querySelector(sel + ' .message-voice-time').innerText.trim());
  }, {}, playable);
  await shell.click(playable + ' .voice-play[aria-label="暂停播放"]');
  const pausedAt = await shell.$eval(playable + ' audio', audio => audio.paused && audio.currentTime);
  assert.ok(pausedAt > 0 && pausedAt < 8);
  await shell.focus(slider);
  await shell.keyboard.press('Home');
  await waitForClock(playable, '0:00 / 0:08');
  assert.ok(await shell.$eval(playable + ' audio', audio => audio.paused && audio.currentTime === 0));
  await shell.click(slider);
  await waitForPausedMidpoint();
  assert.ok(audioReads.includes('/api/audio/playable'));
  await shell.focus('#messageInput');
  const inputFocusColor = await shell.$eval('#composer', node => getComputedStyle(node).borderColor);
  async function assertFieldFocus(selector) {
    await shell.focus(selector);
    const paint = await shell.$eval(selector, field => {
      const style = getComputedStyle(field);
      return [document.activeElement === field, style.borderColor, style.borderWidth, style.outlineStyle];
    });
    assert.deepEqual(paint, [true, inputFocusColor, '1px', 'none'], selector);
  }
  await shell.click(playable + ' .voice-options-toggle');
  await shell.waitForSelector(playable + ' .voice-speed ~ .picker-field', {visible: true});
  const speedBorder = await shell.$eval(playable + ' .voice-speed ~ .picker-field', select => {
    const style = getComputedStyle(select);
    return {width: style.borderWidth, style: style.borderStyle, color: style.borderColor,
      panelColor: getComputedStyle(select.closest('.voice-options')).borderColor,
      corners: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomLeftRadius, style.borderBottomRightRadius]};
  });
  assert.equal(speedBorder.width, '1px');
  assert.equal(speedBorder.style, 'solid');
  assert.equal(speedBorder.color, speedBorder.panelColor);
  await assertFieldFocus(playable + ' .voice-speed ~ .picker-field');
  assert.ok(speedBorder.corners.every(radius => parseFloat(radius) > 0), 'The playback speed select should have four rounded corners');
  const textDecoration = selector => shell.$eval(playable + ' ' + selector, node => getComputedStyle(node).textDecorationLine);
  assert.equal(await textDecoration('.voice-mute[aria-pressed="false"]'), 'none');
  assert.equal(await textDecoration('.voice-download'), 'none');
  await assertMouseFeedback(shell, playable + ' .voice-mute');
  await shell.click(playable + ' .voice-speed ~ .picker-field');
  await shell.click('.field-options:not([hidden]) [data-id="4"]');
  assert.equal(await shell.$eval(playable + ' audio', audio => audio.playbackRate), 1.5);
  await shell.click(playable + ' .voice-volume');
  assert.ok(await shell.$eval(playable + ' audio', audio => audio.volume > .2 && audio.volume < .8));
  await shell.click(playable + ' .voice-mute');
  assert.ok(await shell.$eval(playable + ' audio', audio => audio.muted || audio.volume === 0));
  await shell.waitForSelector(playable + ' .voice-mute[aria-pressed="true"]');
  assert.equal(await textDecoration('.voice-mute[aria-pressed="true"]'), 'none');
  await shell.click(playable + ' .voice-mute');
  assert.ok(await shell.$eval(playable + ' audio', audio => !audio.muted && audio.volume > .2 && audio.volume < .8));
  const downloadPath = () => shell.$eval(playable + ' .voice-download', link => link.hasAttribute('download') && new URL(link.href).pathname);
  assert.equal(await downloadPath(), '/api/audio/playable');
  await shell.click(playable + ' .voice-options-toggle');
  await shell.focus(slider);
  await shell.keyboard.press('End');
  await shell.keyboard.press('ArrowLeft');
  await shell.click(playable + ' .voice-play');
  await shell.waitForFunction(sel => document.querySelector(sel + ' audio').ended, {}, playable);
  await waitForClock(playable, '0:08 / 0:08');
  assert.equal(await shell.$eval(playable + ' .voice-play', button => button.getAttribute('aria-label')), '播放原始录音');
  messages[6].audio = {id: 'replacement', durationSeconds: 61, state: 'completed'};
  await waitForClock(playable, '0:00 / 1:01');
  await shell.click(playable + ' .voice-options-toggle');
  assert.equal(await downloadPath(), '/api/audio/replacement');
  await shell.click(playable + ' .voice-options-toggle');
  assert.ok(await shell.$eval(playable + ' audio', audio => audio.paused && audio.currentTime === 0 && audio.preload === 'none'));
  assert.ok(audioReads.every(path => path === '/api/audio/playable' || path === '/api/audio/legacy'));
  await assertMouseFeedback(shell, playable + ' .voice-options-toggle');
  await shell.$eval('#messageScroll', scroll => {scroll.scrollTop = scroll.scrollHeight;});
  const target = '[data-id="target-user"]';
  const desktopFooter = await shell.evaluate(referenceId => {
    const active = document.querySelector('[data-id="desktop-user"]');
    const reference = document.querySelector('[data-id="' + referenceId + '"]');
    function textGap(row, selector) {
      const range = document.createRange();
      range.selectNodeContents(row.querySelector(selector));
      return range.getBoundingClientRect().top - row.querySelector('.message-body').getBoundingClientRect().bottom;
    }
    const dots = active.querySelector('.processing-dots');
    return {animation: getComputedStyle(dots).animation, animationName: getComputedStyle(dots).animationName, dots: dots.textContent,
      spinner: active.querySelector('.loom-loading-spinner')?.checkVisibility() || false,
      time: textGap(active, '.message-time'), reference: textGap(reference, '.message-time'),
      status: textGap(active, '.message-state-label > span'), action: textGap(active, '.message-cancel'),
      decorations: [...document.querySelectorAll('[data-id="target-user"] .message-action')].map(button => getComputedStyle(button).textDecorationLine)};
  }, messages.at(-6).id);
  assert.equal(desktopFooter.animationName, 'processing-dots');
  assert.equal(desktopFooter.dots, '...');
  assert.equal(desktopFooter.spinner, false);
  assert.deepEqual(desktopFooter.decorations, ['none', 'none']);
  for (const gap of [desktopFooter.time, desktopFooter.status, desktopFooter.action]) {
    assert.ok(Math.abs(gap - desktopFooter.reference) <= 1, 'Desktop footer spacing: ' + JSON.stringify(desktopFooter));
  }
  await shell.click(target + ' .message-cancel');
  await shell.waitForFunction(selector => {
    const row = document.querySelector(selector);
    return row.querySelector('.message-state-label').textContent === '已取消' &&
      row.querySelector('.message-cancel').hidden && row.querySelector('.message-promote').hidden;
  }, {}, target);
  await shell.waitForFunction(label => document.querySelector('#toolbarModel').textContent === label, {}, model.label);
  assert.ok(await shell.$('::-p-aria(main[role="link"])'));
  assert.ok(await shell.$('::-p-aria(会话活动[role="link"])'));
  assert.ok(await shell.$('::-p-aria(业务组件[role="link"])'));
  assert.equal(await shell.$eval('#navWorldMonitor', link => link.checkVisibility()), false,
    'Hide the dashboard navigation on installations without World Monitor');
  assert.equal(await shell.$('#navSessionRequests, #sessionRequestsPage'), null);
  const rail = await shell.$eval('.workspace-nav', nav => ({width: nav.getBoundingClientRect().width, text: nav.innerText.trim(),
    logo: nav.querySelector('img')?.naturalWidth,
    icons: [...nav.querySelectorAll('a')].filter(link => link.checkVisibility())
      .map(link => link.querySelector('svg')?.getBoundingClientRect().width)}));
  assert.ok(rail.width > 0 && rail.width <= 64, JSON.stringify(rail));
  assert.equal(rail.text, '');
  assert.ok(rail.logo > 0);
  assert.ok(rail.icons.length === 4 && rail.icons.every(width => width > 0));
  const logoFilters = await shell.$$eval('.app-logo', logos => logos.flatMap(logo => {
    const filters = [];
    for (let node = logo; node; node = node.parentElement) filters.push(getComputedStyle(node).filter);
    return filters;
  }));
  assert.ok(logoFilters.every(filter => filter === 'none'), 'The original logo should render in color');
  await assertWhiteSurfaces(shell);
  assert.deepEqual(await shell.$$eval('#toolbarContext, #toolbarWeekly', nodes => nodes.map(node => node.id)),
    ['toolbarContext', 'toolbarWeekly']);
  await assertUsage(shell, ['37%', '82%']);
  const pointSeparators = await shell.$$eval('.composer-session *', nodes => nodes.flatMap(node =>
    ['::before', '::after'].map(side => getComputedStyle(node, side)).filter(style =>
      style.content.includes('·') || style.content.includes('•') ||
      (style.content === '""' && style.width === style.height && parseFloat(style.width) > 0 && parseFloat(style.width) <= 4)
    ).map(() => node.className || node.tagName)));
  assert.deepEqual(pointSeparators, [], 'Model information should use spacing rather than dot separators');
  for (const selector of ['#navChat', '#navActivity', '#navBusiness', '#openGlobalSettings', '#repoLink', '#openSettings']) {
    await assertMouseFeedback(shell, selector);
  }
  // A touchscreen laptop still reports a hover-capable mouse. Keep the mouse
  // over the link while switching input to reproduce a sticky browser :hover.
  const linkRest = await controlPaint(shell, '#repoLink');
  await shell.hover('#repoLink');
  await shell.$eval('#repoLink', link => link.dispatchEvent(new PointerEvent('pointerover', {pointerType: 'touch'})));
  assert.deepEqual(await controlPaint(shell, '#repoLink'), linkRest);
  await shell.mouse.move(0, 0);
  await assertMouseFeedback(shell, '#repoLink');
  await assertNeutralChrome(shell, '.workspace-nav, .workspace-link, #composer, #openSettings, #newConversation');
  await assertNoTooltips(shell);
  await assertComposerLayout(shell);
  await assertModelStatus(shell, model.label, true);
  assert.ok(await shell.$('::-p-aria(重置模型上下文[role="button"])'));
  async function openSettings(error) {
    await openPhoneSessionMenu(shell);
    const bounds = () => shell.$$eval('#settingsDialog, #settingsModel ~ .picker-field, #saveSettings', nodes =>
      nodes.map(node => {
        const {x, y, width, height} = node.getBoundingClientRect();
        return {id: node.id, edges: [x, y, width, height]};
      }));
    settingsRead = Promise.withResolvers();
    await shell.click('#openSettings');
    await shell.waitForSelector('#settingsNote .loom-loading-spinner', {visible: true});
    assert.equal(await shell.$eval('#settingsNote', node => node.textContent), '正在读取设置…');
    assert.deepEqual(await shell.$eval('#settingsFields', fields => ({
      disabled: fields.disabled, model: fields.querySelector('#settingsModel').value,
      effort: fields.querySelector('#settingsEffort').value, fast: fields.querySelector('#settingsFast').checked,
    })), {disabled: true, model: current.model, effort: current.effort, fast: current.fast === true});
    const opening = await bounds();
    settingsRead.resolve(error);
    if (error) {
      await shell.waitForSelector('#settingsError', {visible: true});
      assert.equal(await shell.$eval('#settingsError', node => node.textContent), error);
    } else {
      await shell.waitForSelector('#settingsFields:not([disabled]) #settingsModel option');
      const ready = await bounds();
      assert.equal(opening.length, 3);
      for (const [i, {id, edges}] of opening.entries()) {
        assert.equal(ready[i].id, id);
        assert.ok(edges.every((value, j) => Math.abs(value - ready[i].edges[j]) <= 1),
          id + ' moved while reading model options: ' + JSON.stringify({opening: edges, ready: ready[i].edges}));
      }
    }
    settingsRead = undefined;
    assert.equal(await shell.$('#settingsDialog .loom-loading-spinner'), null);
  }
  await openSettings();
  const settingsLayout = id => shell.$eval(id, dialog => {
    const bounds = dialog.getBoundingClientRect();
    return ['select', '[role=switch]', 'button[type=submit]'].map(selector => {
      const control = dialog.querySelector(selector), rect = control.getBoundingClientRect();
      const style = getComputedStyle(control);
      return [rect.left - bounds.left, rect.width, rect.height, style.fontFamily, style.fontSize,
        style.fontWeight, style.borderRadius, style.borderWidth, style.borderStyle];
    });
  });
  const sessionLayout = await settingsLayout('#settingsDialog');
  await shell.keyboard.press('Escape');
  assert.ok(await shell.$eval('#openSettings', button => document.activeElement === button));
  await shell.click('#openGlobalSettings');
  assert.deepEqual(await settingsLayout('#globalSettingsDialog'), sessionLayout);
  await shell.keyboard.press('Escape');
  assert.ok(await shell.$eval('#openGlobalSettings', button => document.activeElement === button));
  await openSettings('设置读取失败');
  await shell.click('#closeSettings');
  await openSettings();
  assert.ok(await shell.$eval('#settingsFast', input => input.checked));
  await assertFieldFocus('#settingsModel ~ .picker-field');
  await assertFieldFocus('#settingsEffort ~ .picker-field');
  assert.equal(await shell.$eval('#settingsModel', n => n.value), current.model);
  await shell.click('#settingsFast');
  await shell.click('#saveSettings');
  await shell.waitForFunction(() => !document.querySelector('#settingsDialog').open && document.querySelector('#toolbarFast').hidden);
  assert.equal(current.fast, false);
  await assertModelStatus(shell, model.label, false);
  await assertUsage(shell, ['37%', '82%']);
  const restingComposerBorder = await shell.$eval('#composer', node => getComputedStyle(node).borderColor);
  await shell.type('#messageInput', '普通草稿');
  assert.notEqual(await shell.$eval('#composer', node => getComputedStyle(node).borderColor), restingComposerBorder,
    'Focusing the editable draft should still identify the active input');
  await Promise.all([
    shell.waitForResponse(response => new URL(response.url()).pathname === '/api/new-conversation'),
    shell.click('#newConversation'),
  ]);
  await shell.waitForFunction(() => !document.querySelector('#newConversation').disabled);
  assert.equal(contextResets, 1);
  assert.equal(await shell.$eval('#messageInput', n => n.value), '普通草稿');
  // The temporary reset confirmation changes history height independently of the rail.
  await shell.waitForSelector('#toolbarNotice', {hidden: true});
  await shell.$eval('#messageScroll', node => {node.scrollTop = 350;});
  await shell.waitForSelector('#jumpButton:not([hidden])');
  const top = await shell.$eval('#messageScroll', node => node.scrollTop);
  assert.ok(top > 0);
  const ax = await shell.createCDPSession();
  async function assertRailHeader(selector, expanded, ...labels) {
    const button = await shell.$(selector);
    const visible = await button.evaluate(node => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const parts = [];
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const parent = text.parentElement;
        if (!parent.closest('.sr-only, svg, [aria-hidden="true"]') && parent.checkVisibility()) parts.push(text.textContent);
      }
      return parts.join(' ').replace(/\s+/g, ' ').trim();
    });
    const {nodes} = await ax.send('Accessibility.getPartialAXTree', {backendNodeId: await button.backendNodeId(), fetchRelatives: false});
    const accessible = nodes[0].name.value;
    assert.equal(await button.evaluate(node => node.getAttribute('aria-expanded')), String(expanded));
    if (expanded) {
      assert.equal(visible, labels[0]);
      assert.ok([labels[0], '收起' + labels[0]].includes(accessible), accessible);
    } else {
      assert.equal(visible, labels.join(' '));
      for (const label of labels) assert.ok(visible.includes(label) && accessible.includes(label), JSON.stringify({visible, accessible, label}));
    }
    return accessible;
  }
  const push = (...items) => shell.evaluate(rows => rows.forEach(row => activityFeed.send(row)), items);
  const running = {title: 'runtime_eval', state: 'running', statusLabel: '运行中', duration: ''};
  const finished = {title: 'runtime_eval', state: 'completed', statusLabel: '成功', duration: '1.2 秒'};
  const failed = {title: 'web_search', state: 'failed', statusLabel: '失败', duration: ''};
  const chatPanel = '#chatActivityPanel';
  const transcript = chatPanel + ' .activity-transcript';
  const row = seq => chatPanel + ' [data-seq="' + seq + '"]';
  const rowView = seq => row(seq) + ' .chat-summary-row';
  const chatPreview = '#chatActivityToggle .chat-activity-current .chat-summary-row';
  const separator = '#chatRailSeparator';
  const panelSizes = () => shell.evaluate(() =>
    ['chatActivityPanel', 'queuePanel'].map(id => document.getElementById(id).getBoundingClientRect().width));
  const splitValue = () => shell.$eval(separator, node => Number(node.getAttribute('aria-valuenow')));
  async function queueLeftEdge() {
    const edge = await shell.$eval(separator, handle => {
      const panel = document.getElementById('queuePanel').getBoundingClientRect();
      const activity = document.getElementById('chatActivityPanel').getBoundingClientRect();
      const box = handle.getBoundingClientRect();
      const positions = [.05, .5, .95].map(fraction => box.top + box.height * fraction);
      return {positions, x: panel.left, gap: panel.left - activity.right,
        hits: positions.map(y => handle.contains(document.elementFromPoint(panel.left, y)))};
    });
    assert.ok(Math.abs(edge.gap) <= 1);
    assert.deepEqual(edge.hits, [true, true, true], 'The entire vertical divider should accept a drag');
    return edge;
  }
  async function assertBothExpanded() {
    await shell.waitForSelector(separator, {visible: true});
    await assertRailHeader('#chatActivityToggle', true, '活动记录');
    await assertRailHeader('#queueToggle', true, '调用队列');
    assert.ok((await panelSizes()).every(height => height > 0), 'Both panes should have room for their content');
  }
  async function assertActivityView(selector, expected) {
    await shell.waitForFunction((selector, expected) => {
      const node = document.querySelector(selector);
      return node?.querySelector('.chat-summary-title')?.textContent === expected.title &&
        node.querySelector('.chat-summary-status')?.dataset.state === expected.state;
    }, {}, selector, expected);
    if (expected.state === 'running') await assertSpinnerGeometry(shell, selector + runningStatus);
    // Measure the resting text and type icon after their intentional roll.
    await shell.$eval(selector, node => Promise.allSettled(node.getAnimations({subtree: true})
      .filter(animation => animation.effect.getTiming().iterations !== Infinity).map(animation => animation.finished)));
    const view = await shell.$eval(selector, node => {
      const kind = node.querySelector('.activity-icon');
      const title = node.querySelector('.chat-summary-title');
      const status = node.querySelector('.chat-summary-status');
      const duration = node.querySelector('.chat-summary-duration');
      const label = status.matches('.sr-only') ? status : status.querySelector('.sr-only');
      const icon = status.querySelector('svg');
      const cells = [kind, title];
      if (!status.matches('.sr-only')) cells.push(status);
      if (duration?.checkVisibility()) cells.push(duration);
      const boxes = cells.map(child => child.getBoundingClientRect());
      const bounds = node.getBoundingClientRect();
      const oneLine = Math.max(...boxes.map(box => box.top)) < Math.min(...boxes.map(box => box.bottom)) &&
        boxes.every((box, i) => box.width > 0 && box.right <= bounds.right + 1 && box.left >= (i ? boxes[i - 1].right : bounds.left) - 1);
      const metaWidth = node.querySelector('.chat-summary-meta').getBoundingClientRect().width;
      return {oneLine, hasTime: !!node.querySelector('time') || /\d{1,2}:\d{2}/.test(node.textContent),
        extraWidth: metaWidth - (duration?.getBoundingClientRect().width || 0), hasDuration: !!duration,
        color: getComputedStyle(status).color, hiddenLabel: label?.getBoundingClientRect().width <= 1,
        decorative: [kind.querySelector('svg'), ...(icon ? [icon] : [])].every(svg =>
          svg?.closest('[aria-hidden="true"]') && svg.getBoundingClientRect().width > 0),
        signature: {kindIcon: kind.dataset.icon, statusIcon: icon?.innerHTML, title: title.textContent,
          state: status.dataset.state, statusLabel: label?.textContent ?? status.innerText, duration: duration?.checkVisibility() ? duration.textContent : ''}};
    });
    assert.ok(view.oneLine && view.decorative && !view.hasTime, JSON.stringify(view));
    const {kindIcon, statusIcon, ...values} = view.signature;
    assert.ok(kindIcon, 'Every activity should keep its type icon');
    assert.equal(view.hasDuration, !!expected.duration);
    if (expected.state === 'completed') {
      assert.equal(statusIcon, undefined);
      assert.ok(view.hiddenLabel, 'Success should remain available to screen readers');
      assert.ok(Math.abs(view.extraWidth) <= 1, 'A successful activity must reserve no space beside its duration');
    } else if (expected.state === 'failed') {
      assert.equal(statusIcon, undefined);
      assert.equal(view.hiddenLabel, false, 'Failure should have a visible text label');
      const [red, green, blue] = view.color.match(/\d+/g).map(Number);
      assert.ok(red > green + 45 && red > blue + 45, 'Failure text should be red: ' + view.color);
    } else {
      assert.ok(statusIcon && view.hiddenLabel, 'The status icon needs a screen-reader label');
    }
    assert.deepEqual(values, expected);
    return view.signature;
  }
  async function assertActivityPreview(expected) {
    const view = await assertActivityView(chatPreview, expected);
    const labels = [expected.title];
    if (expected.state === 'failed') labels.push(expected.statusLabel);
    if (expected.duration) labels.push(expected.duration);
    const name = await assertRailHeader('#chatActivityToggle', false, ...labels);
    assert.ok(name.includes(expected.statusLabel), name);
    return view;
  }
  await shell.waitForFunction(() => activityFeed.clients.size === 1);
  await assertBothExpanded();
  assert.equal(await splitValue(), 60, 'A fresh browser starts with the default split');
  await shell.click('#queueToggle');
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  assert.deepEqual(await chatSequences(), range(20, 44), 'Stored activity should already be visible without any live frame');
  await shell.click('#chatActivityToggle');
  await push(...liveItems);
  const runningPreview = await assertActivityPreview(running);
  assert.deepEqual(activityRequests, expectedReads, 'Collapsing the activity rail must not repeat the initial page');
  const chatGeometry = () => shell.evaluate(() => {
    const rect = id => document.getElementById(id).getBoundingClientRect().toJSON();
    return [rect('messageScroll'), rect('composer'), document.getElementById('messageScroll').scrollTop];
  });
  const compactChat = await chatGeometry();
  assert.ok(await shell.$eval('#chatActivityToggle', toggle =>
    toggle.getBoundingClientRect().left >= document.getElementById('messageScroll').getBoundingClientRect().right - 1));
  const railWidth = await shell.$eval('#chatActivityRail', rail => rail.clientWidth);
  assert.ok(railWidth > 320 && railWidth < compactChat[0].width, 'Keep a readable desktop activity column beside the wider chat');
  await shell.focus('#chatActivityToggle');
  await shell.keyboard.press('Enter');
  await shell.waitForSelector(row(82));
  await assertSingleLineActivities(shell, longTool);
  assert.deepEqual(await assertActivityView(rowView(82), running), runningPreview);
  await assertActivityView(rowView(74), {title: 'exec_command', state: 'interrupted', statusLabel: '已中断', duration: '0.123 秒'});
  await assertActivityView(rowView(75), {...finished, title: 'exec_command', duration: ''});
  assert.deepEqual(await shell.$$eval([20, 76, 77, 78].map(seq => rowView(seq) + ' .chat-summary-duration').join(','),
    nodes => nodes.map(node => node.innerText)), ['0.123 秒', '0 秒', '62 秒', '1.2 秒']);
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  assert.match(await shell.$eval(row(80), node => node.innerText), /思考/);
  assert.match(await shell.$eval(row(81), node => node.innerText), /上下文压缩/);
  assert.match(await shell.$eval(row(82), node => node.innerText), /runtime_eval/);
  assert.equal(await shell.$(chatPanel + ' :is(details, [data-seq] button, [data-seq] a)'), null);
  assert.deepEqual(await chatGeometry(), compactChat, 'Opening activity shifted the chat');
  assert.ok(await shell.$eval(transcript, node => node.scrollHeight - node.clientHeight - node.scrollTop < 4),
    'Opening the panel should reveal the newest activity');
  await shell.click(row(82));
  const failedTool = item(79, {revision: 83, title: 'web_search', status: 'failed', durationMs: 90});
  await push(failedTool);
  await assertActivityView(rowView(79), failed);
  assert.equal(await shell.$$eval(row(79), nodes => nodes.length), 1);
  await assertActivityScrollContained(shell);
  const readingTop = await shell.$eval(transcript, node => {node.scrollTop = 100; return node.scrollTop;});
  assert.ok(readingTop > 0);
  await push(item(82, {revision: 84, title: 'runtime_eval', durationMs: 1200}),
    item(82, {revision: 82, title: 'runtime_eval', status: 'running', durationMs: undefined}));
  const jump = chatPanel + ' .activity-live';
  await shell.waitForSelector(jump, {visible: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  assert.ok(Math.abs((await shell.$eval(transcript, node => node.scrollTop)) - readingTop) < 2,
    'A live activity interrupted reading older entries');
  await shell.click(jump);
  const completedView = await assertActivityView(rowView(82), finished);
  assert.equal(await shell.$$eval(row(82), nodes => nodes.length), 1, 'Tool lifecycle updates must update the same row');
  assert.ok(await shell.$eval(transcript, node => node.scrollHeight - node.scrollTop - node.clientHeight < 4));
  await shell.click('#chatActivityToggle');
  assert.deepEqual(await assertActivityPreview(finished), completedView, 'A revision of the latest tool must appear immediately on collapse');
  await shell.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  const planRunning = {...running, title: '更新计划'};
  const planFailed = {...failed, title: '更新计划'};
  await push(item(83, {revision: 85, kind: 'plan', title: planRunning.title, status: 'running'}));
  await assertActivityPreview(planRunning);
  assert.deepEqual(await shell.$eval('#chatActivityToggle', node => node.getAnimations({subtree: true}).map(a => a.playState)), [],
    'Reduced motion should keep the running indicator and rolling preview still');
  await push(item(83, {revision: 86, kind: 'plan', title: planFailed.title, status: 'failed', durationMs: 0}));
  const failedPreview = await assertActivityPreview(planFailed);
  await shell.evaluate(() => {activityFeed.holdReady = true; activityFeed.disconnect();});
  await shell.waitForFunction(() => activityFeed.opens >= 2 && activityFeed.clients.size === 1);
  assert.deepEqual(await shell.evaluate(() => activityFeed.resumes), [['', '44-44'], ['', '86-83']]);
  assert.deepEqual(await assertActivityPreview(planFailed), failedPreview, 'Disconnection should preserve the latest activity');
  await shell.emulateMediaFeatures([]);
  await shell.click('#chatActivityToggle');
  assert.deepEqual(await assertActivityView(rowView(83), planFailed), failedPreview);
  const connectionNotice = chatPanel + ' > .activity-message[role="status"]';
  assert.match(await shell.$eval(connectionNotice, node => node.checkVisibility() ? node.innerText : ''), /重连/,
    'An expanded panel should report the disconnected stream separately from its rows');
  await push(item(84, {revision: 87}));
  await shell.evaluate(() => activityFeed.ready());
  await shell.waitForSelector(connectionNotice, {hidden: true});
  assert.deepEqual(await assertActivityView(rowView(83), planFailed), failedPreview);
  await push(item(85, {revision: 88, title: 'runtime_eval', durationMs: 1200}));
  await shell.waitForSelector(row(85));
  const latest = await assertActivityView(rowView(85), finished);
  assert.deepEqual(activityRequests, expectedReads, 'Receiving, opening, clicking rows and reconnecting must not request extra history or details');
  assert.equal(await shell.$$eval(row(84), nodes => nodes.length), 1, 'A disconnected activity should be replayed once');
  await shell.click(chatPanel + ' .activity-more');
  await shell.waitForSelector(row(1));
  assert.deepEqual(await chatSequences(), range(1, 85));
  await shell.waitForSelector(chatPanel + ' .activity-more', {hidden: true});
  expectedReads.push('/api/chat-activity?before=20');
  assert.deepEqual(activityRequests, expectedReads);
  await assertActivityScrollContained(shell);
  await shell.click('#chatActivityToggle');
  assert.deepEqual(await assertActivityPreview(finished), latest, 'Loading earlier pages should preserve the collapsed latest activity');
  assert.deepEqual(await chatGeometry(), compactChat, 'Closing activity shifted the chat');
  const queueRows = () => shell.$$eval('#queueCalls > li', rows => rows.map(row => row.dataset.id));
  const rowLabels = () => shell.$$eval('#queueCalls .queue-row-state', nodes => nodes.map(n => n.textContent));
  const waitQueueRows = ids => shell.waitForFunction(expected => {
    const rows = Array.from(document.querySelectorAll('#queueCalls > li'), n => n.dataset.id);
    return rows.join(',') === expected.join(',');
  }, {}, ids);
  const waitQueueTitle = label => shell.waitForFunction(text =>
    document.querySelector('#queueToggle').getClientRects().length > 0 &&
    document.querySelector('#queueHeadlines').innerText.includes(text), {}, label);
  await waitQueueTitle(a.title);
  await assertCompactRail(shell);
  await assertRailHeader('#queueToggle', false, '进行中', a.title, '等待 1 项');
  await assertMouseFeedback(shell, '#queueToggle');
  assert.equal(await shell.$eval('#queueCount', n => n.textContent), '等待 1 项');
  await shell.focus('#queueToggle');
  await shell.keyboard.press('Enter');
  await shell.waitForSelector('#queuePanel:not([hidden])');
  await assertRailHeader('#queueToggle', true, '调用队列');
  await assertActivityPreview(finished);
  assert.equal(await shell.$eval(chatPanel, node => node.hidden), true);
  await shell.waitForSelector(separator, {hidden: true});
  await shell.click('#chatActivityToggle');
  await shell.waitForSelector(row(82));
  await shell.waitForSelector(separator, {visible: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  await assertRailHeader('#queueToggle', true, '调用队列');
  assert.equal(await shell.$eval(separator, node => node.getAttribute('role')), 'separator');
  assert.equal(await splitValue(), 60);
  const initialSizes = await panelSizes();
  assert.ok(initialSizes[0] > initialSizes[1] && initialSizes[1] > 0);
  await shell.focus(separator);
  assert.equal(await shell.$eval(separator, node => node.ariaOrientation), 'vertical');
  await shell.keyboard.press('ArrowLeft');
  assert.equal(await splitValue(), 55);
  const afterKey = await panelSizes();
  assert.ok(afterKey[0] < initialSizes[0] && afterKey[1] > initialSizes[1]);
  await shell.keyboard.press('End');
  assert.equal(await splitValue(), 85);
  await shell.keyboard.press('Home');
  assert.equal(await splitValue(), 15);
  const desktopEdge = await queueLeftEdge();
  const y = desktopEdge.positions[0];
  await shell.mouse.move(desktopEdge.x, y);
  await shell.mouse.down();
  await shell.mouse.move(desktopEdge.x + 130, y, {steps: 6});
  await shell.mouse.up();
  const dragged = await splitValue();
  assert.ok(dragged > 15 && dragged < 85, 'Dragging must change the ratio');
  const splitSizes = await panelSizes();
  await assertActivityScrollContained(shell);
  await shell.click('#queueToggle');
  await shell.waitForSelector(separator, {hidden: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  await assertRailHeader('#queueToggle', false, '进行中', a.title, '等待 1 项');
  const onlyActivity = await panelSizes();
  assert.ok(onlyActivity[0] > splitSizes[0] && onlyActivity[1] === 0);
  await shell.click('#queueToggle');
  await shell.waitForSelector(separator, {visible: true});
  assert.equal(await splitValue(), dragged);
  assert.deepEqual(await panelSizes(), splitSizes);
  await shell.click('#chatActivityToggle');
  await shell.waitForSelector(separator, {hidden: true});
  const onlyQueue = await panelSizes();
  assert.ok(onlyQueue[0] === 0 && onlyQueue[1] > splitSizes[1]);
  assert.deepEqual(await chatGeometry(), compactChat);
  assert.deepEqual(await queueRows(), ['a', 'b']);
  assert.ok(!(await shell.$eval('#callQueue', n => n.innerText)).includes(input.title));
  const mailSummary = '#queueCalls [data-id="b"] summary';
  await shell.click(mailSummary);
  assert.equal(await shell.$eval('#queueCalls [data-id="b"] details', node => node.open), true);
  assert.match(await shell.$eval('#queueCalls [data-id="b"] dl', node => node.innerText), /replyToMail:usingContext:/);
  assert.equal(await shell.$('[data-queue-test]'), null);
  queue = {current: a, waiting: [c, b]};
  await waitQueueRows(['a', 'c', 'b']);
  await assertRailHeader('#queueToggle', true, '调用队列');
  assert.deepEqual(await rowLabels(), ['当前', '等待 1', '等待 2']);
  queue = {current: c, waiting: [b], suspended: a, next: a};
  await waitQueueRows(['c', 'b']);
  assert.deepEqual(await rowLabels(), ['当前', '等待 1']);
  assert.ok(await shell.$eval('#queueCalls [data-id="b"] details', node => node.open));
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);
  queue = {current: null, waiting: [a]};
  await waitQueueRows(['a']);
  await assertRailHeader('#queueToggle', true, '调用队列');
  assert.deepEqual(await rowLabels(), ['等待 1']);
  await shell.click('#queueToggle');
  await waitQueueTitle(a.title);
  await assertRailHeader('#queueToggle', false, a.title, '等待 1 项');

  queue = {current: c, waiting: []};
  await waitQueueTitle(c.title);
  await assertRailHeader('#queueToggle', false, '进行中', c.title);
  await shell.click('#queueToggle');
  assert.deepEqual(await queueRows(), [c.id]);
  assert.equal(await shell.$eval('#queueCount', n => n.hidden), true);
  await shell.click('#chatActivityToggle');
  await shell.waitForSelector(separator, {visible: true});
  const chatBeforeIdle = await chatGeometry();
  const panesBeforeIdle = await panelSizes();
  queue = {...blankQueue, next: input, suspended: c, pendingInputs: [input]};
  await waitQueueRows([]);
  await assertBothExpanded();
  assert.equal(await shell.$eval('#queuePanel', panel => panel.innerText.trim()), '', 'An idle queue should reserve a blank pane');
  assert.deepEqual(await panelSizes(), panesBeforeIdle, 'The divider must stay in place when the queue empties');
  assert.deepEqual(await chatGeometry(), chatBeforeIdle, 'An idle queue should not resize desktop chat');
  await shell.click('#queueToggle');
  await shell.waitForSelector(separator, {hidden: true});
  await assertRailHeader('#chatActivityToggle', true, '活动记录');
  queue = {...blankQueue, current: b};
  await waitQueueTitle(b.title);
  assert.equal(await shell.$eval('#queueToggle', n => n.disabled), false);
  assert.equal(await shell.$eval('#queueToggle', n => n.getAttribute('aria-expanded')), 'false');
  await shell.click('#chatActivityToggle');

  const unavailable = shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.status() === 503);
  queue = null;
  await unavailable;
  await shell.waitForFunction(stale => !document.getElementById('queueHeadlines').textContent.includes(stale), {}, b.title);
  await assertCompactRail(shell);
  assert.equal(await shell.$eval('#queuePanel', n => n.hidden), true);
  queue = blankQueue;
  await shell.click('#navActivity');
  await shell.waitForSelector('#activityPage:not([hidden])');
  await assertRepositoryLink(shell);
  assert.equal(await shell.$eval('#navActivity', n => n.getAttribute('aria-current')), 'page');
  const otherCard = '.activity-card[data-session="other"]';
  await shell.waitForSelector(otherCard);
  await shell.click(otherCard + ' .activity-card-section-toggle');
  const formatted = await shell.waitForSelector(otherCard + ' [data-turn-id="other-turn"] [data-phase="final_answer"] strong');
  assert.equal(await formatted.evaluate(node => node.textContent), '独立会话');
  await shell.click(otherCard + ' .activity-card-section-toggle');
  assert.equal(await shell.$eval('#chatActivityRail', node => node.getClientRects().length), 0);
  await Promise.all([shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.ok()),
    shell.click('#navChat')]);
  await shell.waitForSelector('#chat:not([hidden])');
  await shell.waitForSelector('#queueToggle', {visible: true});
  await assertCompactRail(shell);
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);

  await shell.evaluate(() => {
    window.testToolbar = document.querySelector('.composer-session-actions');
    window.testActivityPanel = document.querySelector('#chatActivityPanel');
  });
  await shell.waitForFunction(() => activityFeed.clients.size === 1);
  const desktopStreams = await shell.evaluate(() => activityFeed.opens);
  assert.deepEqual(requestsFixture.reads, [], 'The desktop chat should not read the delegation topology');
  await shell.setViewport({width: 720, height: 760});
  await shell.waitForSelector('#chatSessionMenu .composer-session-actions');
  await shell.waitForSelector('#phoneActivitySummary .chat-summary-title', {visible: true});
  await assertPhoneActivityCollapsed(shell);
  await assertPhoneStatusLayout(shell);
  assert.ok(await shell.$eval('#chatSessionMenu .composer-session-actions', group => group === window.testToolbar));
  assert.equal(await shell.$eval('#messageInput', node => node.value), '普通草稿');
  await shell.click('#phoneActivityToggle');
  await waitForPhoneDrawer(true);
  assert.ok(await shell.$eval('#phoneActivityContent #chatActivityPanel', panel => panel === window.testActivityPanel));
  await Promise.all([shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.ok()),
    shell.setViewport({width: 1280, height: 760})]);
  await shell.waitForSelector('#composer .composer-session-actions');
  requestsFixture = createSessionRequestsFixture();
  assert.deepEqual(await shell.evaluate(() => [activityFeed.opens, activityFeed.clients.size]), [desktopStreams, 1], 'Resizing must preserve the activity feed');
  assert.ok(await shell.$eval('#chatActivityRail #chatActivityPanel', panel => panel === window.testActivityPanel));
  assert.equal(await shell.$eval('#phoneActivityToggle', toggle => toggle.checkVisibility()), false);
  await assertCompactRail(shell);
  assert.ok(await shell.$eval('#composer .composer-session-actions', group => group === window.testToolbar));
  assert.deepEqual(await shell.evaluate(() => [document.querySelector('#messageInput').value,
    document.querySelector('#messageScroll').scrollTop]), ['普通草稿', top]);
  await assertComposerLayout(shell);
  const notice = {id: 'notice-assistant', role: 'assistant', sequence: messages.at(-1).sequence + 1,
    text: '**独立任务** 已完成。', at: '2026-12-02T10:30:00Z', ok: true};
  async function assertStandaloneNotice() {
    const selector = '#messageList > li[data-sequence="' + notice.sequence + '"]';
    await shell.waitForSelector(selector + '[data-id="notice-assistant"]');
    assert.deepEqual(await shell.$$eval(selector, rows => rows.map(row => ({
      role: row.dataset.role, emphasis: row.querySelector('.message-text strong')?.textContent,
      text: row.querySelector('.message-text').textContent, at: row.querySelector('time').dateTime,
      controls: [...row.querySelectorAll('button, [role="status"]')].filter(node => node.checkVisibility()).length,
    }))), [{role: 'assistant', emphasis: '独立任务', text: '独立任务 已完成。', at: new Date(notice.at).toISOString(), controls: 0}]);
  }
  messages.push(notice);
  await assertStandaloneNotice();
  await Promise.all([shell.waitForResponse(response => new URL(response.url()).pathname === '/api/call-queue' && response.ok()),
    expectInitialPage(() => shell.reload())]);
  await assertStandaloneNotice();
  await assertCompactRail(shell);
  await shell.click('#queueToggle');
  await shell.click('#chatActivityToggle');
  await assertBothExpanded();
  assert.equal(await splitValue(), dragged, 'Reloading the desktop should restore the dragged split');
  assert.equal(await shell.$eval('#queuePanel', panel => panel.innerText.trim()), '');
  assert.deepEqual(await panelSizes(), splitSizes, 'The empty queue should get the same width after reload');
  const reloadedDivider = await shell.$(separator);
  const reloadedEdge = await queueLeftEdge();
  const dividerX = reloadedEdge.x, dividerY = reloadedEdge.positions[2];
  const dividerLine = () => reloadedDivider.evaluate(node => getComputedStyle(node, '::before').content);
  const restingLine = await dividerLine();
  await shell.mouse.move(dividerX, dividerY);
  assert.equal(await dividerLine(), restingLine);
  await shell.mouse.down();
  assert.equal(await dividerLine(), restingLine);
  await shell.mouse.move(dividerX + (splitSizes[0] + splitSizes[1]) * .05, dividerY, {steps: 4});
  await shell.mouse.up();
  assert.equal(await splitValue(), dragged + 5);
  assert.equal(await reloadedDivider.evaluate(node => getComputedStyle(node).outlineStyle), 'none',
    'The first mouse drag after reload should not leave a keyboard focus ring');
  await shell.keyboard.press('Tab');
  await shell.keyboard.down('Shift');
  await shell.keyboard.press('Tab');
  await shell.keyboard.up('Shift');
  const dividerFocus = await reloadedDivider.evaluate(node => {
    const style = getComputedStyle(node);
    return [node.matches(':focus-visible'), style.outlineWidth, style.outlineStyle, style.outlineColor];
  });
  assert.deepEqual(dividerFocus, [true, '1px', 'solid', inputFocusColor], 'Keyboard focus should match the input border');
  await shell.keyboard.press('ArrowLeft');
  assert.equal(await splitValue(), dragged);
  await reloadedDivider.dispose();
  const many = Array.from({length: 20}, (_, i) => ({...b, id: 'queued-' + i, summary: '邮件主题 ' + i}));
  queue = {current: a, waiting: many};
  requestsFixture = createSessionRequestsFixture({secondRequest: true});
  async function openPhone(url) {
    expectedReads.push(initialRead);
    await shell.goto(url);
    await shell.waitForFunction(() => activityFeed.clients.size === 1 && !!document.querySelector('#phoneActivitySummary .chat-summary-title'));
  }
  async function waitForPhoneDrawer(open) {
    await shell.waitForFunction(open => {
      const content = document.querySelector('#phoneActivityContent');
      return document.querySelector('#phoneActivityToggle').getAttribute('aria-expanded') === String(open) &&
        content.inert !== open && (open ? content.clientHeight > 48 : content.clientHeight === 0) &&
        !content.parentElement.getAnimations().some(animation => animation.playState === 'running');
    }, {}, open);
    const controls = await shell.evaluate(() => ['phoneActivitySummary', 'phoneActivityTab', 'phoneBusinessTab'].map(id =>
      document.getElementById(id).checkVisibility()));
    assert.deepEqual(controls, [!open, open, open], 'Only the main activity summary should show while the drawer is collapsed');
  }
  const touch = (type, x, y) => ax.send('Input.dispatchTouchEvent', {
    type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{x: Math.round(x), y: Math.round(y), id: 1}],
  });
  async function checkPhoneComposerFold() {
    const button = '#phoneActivityToggle';
    const historyHeight = () => shell.$eval('#messageScroll', node => node.clientHeight);
    const waitForInput = expanded => shell.waitForFunction(expanded =>
      document.querySelector('#phoneComposerSlot').inert !== expanded &&
      document.querySelector('#messageInput').checkVisibility({visibilityProperty: true}) === expanded &&
      (document.querySelector('#phoneComposerSlot').clientHeight > 0) === expanded, {}, expanded);
    async function dragComposer(distance, cancel = false) {
      const start = await drawerPosition();
      await touch('touchStart', start.x, start.y);
      const preview = 20 * Math.sign(distance);
      await touch('touchMove', start.x, start.y + preview);
      await shell.waitForFunction(({top, preview}) =>
        Math.abs(document.querySelector('#phoneActivityDrawer').getBoundingClientRect().top - top - preview) <= 2,
        {timeout: 3000}, {top: start.top, preview});
      await touch('touchMove', start.x, start.y + distance);
      await touch(cancel ? 'touchCancel' : 'touchEnd');
    }
    const previous = await shell.$eval('#messageInput', field => field.value);
    await shell.type('#messageInput', '草稿');
    await shell.$eval('#fileInput', field => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['draft'], 'fold.txt'));
      field.files = transfer.files;
      field.dispatchEvent(new Event('change', {bubbles: true}));
    });
    const originalHeight = await historyHeight();
    assert.equal(await shell.$('#phoneComposerToggle'), null);
    await dragComposer(56, true);
    await waitForInput(true);
    await dragComposer(60);
    await waitForInput(false);
    assert.ok(await historyHeight() > originalHeight + 40, 'Folding the composer should free space for messages');
    await waitForPhoneDrawer(false);
    assert.ok(await shell.$eval(button, node => node === document.activeElement && node.innerText.includes('展开输入框')));
    // Even a long upward swipe from the bottom should stop at the input.
    await dragComposer(-240);
    await waitForInput(true);
    await waitForPhoneDrawer(false);
    assert.equal(await shell.$eval('#messageInput', field => field.value), previous + '草稿');
    assert.ok(await shell.$eval('#draftFiles .attachment-name', file => file.checkVisibility() && file.textContent === 'fold.txt'));
    await dragPhoneDrawer(true);
    await waitForInput(true);
    await dragPhoneDrawer(false);
    await waitForInput(true);
    await shell.focus(button);
    await shell.keyboard.press('ArrowDown');
    await waitForInput(false);
    await shell.tap(button);
    await waitForInput(true);
    await waitForPhoneDrawer(false);
    await shell.click('#draftFiles .attachment-remove');
    await shell.$eval('#messageInput', (field, value) => {
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles: true}));
    }, previous);
  }
  async function swipeCodeBlock(selector = '[data-id="fixture-59"] pre') {
    await shell.$eval(selector, block => {
      block.scrollIntoView({block: 'center', behavior: 'instant'});
      block.scrollLeft = 0;
    });
    // Incoming activity can move the code beneath the finger between scrollIntoView and touchStart.
    const point = await shell.waitForFunction(async selector => {
      const block = document.querySelector(selector), previousTop = block.getBoundingClientRect().top;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const box = block.getBoundingClientRect();
      const x = box.left + box.width * .65, y = box.top + box.height / 2;
      if (Math.abs(box.top - previousTop) > 1) return false;
      if (!block.contains(document.elementFromPoint(x, y))) {
        block.scrollIntoView({block: 'center', behavior: 'instant'});
        return false;
      }
      return {x, y, range: block.scrollWidth - block.clientWidth};
    }, {timeout: 4000}, selector);
    const start = await point.jsonValue();
    await point.dispose();
    assert.ok(start.range > 64, 'The code fixture should overflow horizontally');
    await touch('touchStart', start.x, start.y);
    for (const delta of [16, 32, 64]) await touch('touchMove', start.x - delta, start.y);
    await touch('touchEnd');
    await shell.waitForFunction(selector => document.querySelector(selector).scrollLeft > 8, {}, selector);
  }
  async function drawerPosition() {
    return shell.evaluate(() => {
      const box = id => document.getElementById(id).getBoundingClientRect();
      const drawer = box('phoneActivityDrawer'), grip = box('phoneActivityToggle'), content = box('phoneActivityContent'), input = box('messageInput');
      const open = document.getElementById('phoneActivityToggle').getAttribute('aria-expanded') === 'true';
      return {x: open ? drawer.left + drawer.width / 2 : grip.left + grip.width / 2, y: open ? drawer.top + 1 : grip.top + grip.height / 2,
        top: drawer.top, height: drawer.height, open, contentTop: content.top, bottom: drawer.bottom,
        summaryVisible: document.getElementById('phoneActivitySummary').checkVisibility(),
        inputTop: input.top, headerBottom: box('phoneChatHeader').bottom,
        inputReachable: document.elementFromPoint(input.left + input.width / 2, input.top + input.height / 2)?.id === 'messageInput',
        modal: !!document.querySelector(':modal')};
    });
  }
  async function dragPhoneDrawer(open) {
    const start = await drawerPosition();
    const sign = open ? -1 : 1;
    const distance = open ? (start.top - start.headerBottom) * .35 : start.height * .65;
    await touch('touchStart', start.x, start.y);
    for (const delta of [24, Math.round(distance)]) {
      await touch('touchMove', start.x, start.y + sign * delta);
      // Chromium may coalesce the touch event until the next rendered frame.
      await shell.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const during = await drawerPosition();
      assert.ok(Math.abs(during.top - start.top - sign * delta) <= 3 &&
        Math.abs(during.height - start.height + sign * delta) <= 3,
        'The drawer edge should track the finger before release: ' + JSON.stringify({open, delta, start, during}));
      assert.ok(Math.abs(during.bottom - start.bottom) <= 2 &&
        Math.abs(start.inputTop - during.inputTop) <= 2, 'The drawer must stay anchored just above the composer');
      assert.ok(during.open && !during.summaryVisible && Math.abs(during.contentTop - during.top) <= 1,
        'The drawer content should track the moving top edge');
    }
    await touch('touchEnd');
    await waitForPhoneDrawer(open);
    const end = await drawerPosition();
    assert.ok(end.inputReachable && !end.modal && Math.abs(end.bottom - start.bottom) <= 2 &&
      end.top >= end.headerBottom - 1, 'Opening or closing should leave the input and chat header reachable: ' + JSON.stringify(end));
  }
  async function scrollPhoneDrawer(viewport = transcript) {
    const start = await shell.$eval(viewport, pane => {
      pane.scrollTop = Math.floor((pane.scrollHeight - pane.clientHeight) / 2);
      const box = pane.getBoundingClientRect();
      return {top: pane.scrollTop, x: box.left + box.width / 2, y: box.top + box.height / 2};
    });
    const before = await drawerPosition();
    await touch('touchStart', start.x, start.y);
    for (const delta of [12, 28, 48]) await touch('touchMove', start.x, start.y - delta);
    await touch('touchEnd');
    await shell.waitForFunction((sel, prior) => document.querySelector(sel).scrollTop > prior + 8, {}, viewport, start.top);
    assert.equal((await drawerPosition()).height, before.height, 'Swiping on the activity list should only scroll its contents');
  }
  function waitForPhoneTranscript(session) {
    return shell.waitForSelector('#phoneActivityView > #chatActivityPanel .activity-transcript[aria-label="' + session + '的活动记录"]', {visible: true});
  }
  async function assertPhoneHistory(width) {
    const panel = '#phoneActivityContent #chatActivityPanel';
    const newest = '#phoneActivitySummary .chat-activity-current .chat-summary-title';
    const summary = '#phoneActivitySummary .chat-activity-current .chat-summary-row';
    async function advanceRunning(selector, next) {
      const before = await shell.evaluateHandle(sel => {
        const svg = document.querySelector(sel + ' .chat-summary-status svg');
        return {svg, spin: svg.getAnimations({subtree: true})[0]};
      }, selector);
      await push(next);
      await shell.waitForFunction((sel, title) => document.querySelector(sel + ' .chat-summary-title')?.textContent === title, {}, selector, next.title);
      assert.ok(await before.evaluate(({svg, spin}, sel) => svg === document.querySelector(sel + ' .chat-summary-status svg') &&
        !!spin && svg.getAnimations({subtree: true})[0] === spin, selector), 'Updates should keep the same running circle and animation: ' + selector);
      await before.dispose();
    }
    if (width === 390) await shell.type('#messageInput', '未发送');
    const namesBefore = sessionListReads.length;
    const scopedStart = scopedActivityReads.length;
    await push({...longTool, seq: 79, revision: 79, status: 'running'});
    await shell.waitForFunction((sel, text) => document.querySelector(sel)?.textContent === text, {}, newest, longTool.title);
    if (width === 320) assert.ok(await shell.$eval(newest, node => node.scrollWidth > node.clientWidth &&
      getComputedStyle(node).textOverflow === 'ellipsis'), 'The latest activity should stay on one line even with a long tool name');
    const live = item(80, {title: 'runtime_eval', status: 'running'});
    await advanceRunning(summary, live);
    const preview = await assertActivityView(summary, running);
    if (width === 390) {
      await shell.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
      await assertSpinnerGeometry(shell, summary + runningStatus);
      await shell.emulateMediaFeatures([]);
    }
    await dragPhoneDrawer(true);
    await shell.waitForSelector(panel, {visible: true});
    await waitForPhoneTranscript('main');
    assert.ok(await shell.$eval('#phoneActivityView', view => {
      const bounds = view.getBoundingClientRect(), panel = view.firstElementChild.getBoundingClientRect();
      return view.children.length === 1 && Math.abs(bounds.top - panel.top) <= 1 && Math.abs(bounds.bottom - panel.bottom) <= 1;
    }), 'The current activity panel should fill the view without a session switcher');
    assert.equal(await shell.$eval('::-p-aria(收起活动记录[role="button"])', node => node.id), 'phoneActivityToggle');
    assert.ok(await shell.$eval('#phoneActivityToggle', grip => {
      const walker = document.createTreeWalker(grip, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        if (text.textContent.trim() && !text.parentElement.closest('.sr-only') && text.parentElement.checkVisibility()) return false;
      }
      const drawer = grip.closest('#phoneActivityDrawer').getBoundingClientRect();
      const content = document.getElementById('phoneActivityContent');
      const center = drawer.left + drawer.width / 2;
      const mark = getComputedStyle(grip, '::before');
      const width = parseFloat(mark.width), height = parseFloat(mark.height);
      const target = grip.getBoundingClientRect();
      const offset = (length, extent) => length.endsWith('%') ? parseFloat(length) * extent / 100 : parseFloat(length);
      const shift = new DOMMatrixReadOnly(mark.transform);
      const markX = target.left + offset(mark.left, target.width) + shift.e + width / 2;
      const markY = target.top + offset(mark.top, target.height) + shift.f + height / 2;
      return !grip.querySelector('.queue-chevron')?.checkVisibility() && mark.content !== 'none' &&
        mark.backgroundColor !== 'rgba(0, 0, 0, 0)' && width >= 12 && width <= 48 && height > 0 && height <= 5 &&
        Math.abs(markX - center) <= 1 && Math.abs(markY - drawer.top) <= 1 &&
        Math.abs(drawer.top - content.getBoundingClientRect().top) <= 1 &&
        grip.contains(document.elementFromPoint(center, drawer.top + 1)) &&
        [drawer.left + drawer.width / 4, drawer.right - drawer.width / 4].every(x =>
          content.contains(document.elementFromPoint(x, drawer.top + 2)));
    }), 'Only the small centered grip should overlay the top edge; either side should hit the activity panel');
    assert.deepEqual(await assertActivityView(rowView(80), running), preview);
    await advanceRunning(rowView(80), {...live, revision: 81, title: '正在核对'});
    if (width === 390) {
      await shell.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
      await assertSpinnerGeometry(shell, rowView(80) + runningStatus);
      await shell.emulateMediaFeatures([]);
      await shell.tap('#messageInput');
      await shell.keyboard.type('的草稿');
      assert.ok(await shell.$eval('#messageInput', node => node === document.activeElement));
      await waitForPhoneDrawer(true);
    }
    assert.equal(await shell.$eval('#queueToggle', node => node.checkVisibility()), false);
    await shell.waitForSelector(row(20));
    await scrollPhoneDrawer();
    await waitForPhoneTranscript('main');
    if (width === 320) {
      expectedReads.push('/api/chat-activity?before=20');
      await shell.click(panel + ' .activity-more');
      await shell.waitForSelector(row(1));
      assert.deepEqual(await chatSequences(), [...range(1, 44), 79, 80]);
    }
    await push({...live, revision: 82, status: 'completed', durationMs: 1250});
    await assertActivityView(rowView(80), {...finished, duration: '1.25 秒'});
    const turn = {turnId: 'phone-real-turn', turnStatus: 'running'};
    await push(item(82, {...turn, kind: 'request', text: '核对录音'}),
      item(83, {...turn, kind: 'message', phase: 'commentary', text: '正在核对音频。'}));
    const group = panel + ' .chat-turn[data-turn-id="phone-real-turn"]';
    await shell.waitForSelector(group + ' [data-side="incoming"]:not([hidden])');
    assert.equal(await shell.$eval(group + ' [data-phase="commentary"]', node => node.textContent.trim()), '正在核对音频。');
    const liveTitle = panel + ' .chat-turn-live .chat-summary-title';
    for (const [seq, title] of [[84, 'audio_probe'], [85, 'audio_decode']]) {
      await push(item(seq, {...turn, kind: 'tool', title, status: 'running'}));
      await shell.waitForFunction((sel, title) => document.querySelector(sel)?.textContent === title, {}, liveTitle, title);
      const locations = await shell.$$eval('#phoneActivityDrawer .chat-summary-title', (nodes, title) => nodes
        .filter(node => node.textContent === title && node.checkVisibility()).map(node => !!node.closest('.chat-turn-live')), title);
      assert.deepEqual(locations, [true], 'A live activity should appear once, in the drawer footer: ' + title);
    }
    const finalText = '**录音已核对**\n\n```\n' + '0123456789'.repeat(18) + '\n```';
    await push(item(86, {...turn, kind: 'message', phase: 'final_answer', text: finalText, title: '完成核对', turnStatus: 'completed'}));
    await shell.waitForSelector(group + ' [data-phase="final_answer"] strong');
    assert.equal(await shell.$eval(group + ' [data-phase="final_answer"] strong', node => node.textContent), '录音已核对');
    let expectedLatest = '完成核对';
    if (width === 390) {
      await swipeCodeBlock(group + ' [data-phase="final_answer"] pre');
      const point = await shell.$eval(transcript, el => {
        const box = el.getBoundingClientRect();
        return {x: box.left + box.width * .75, y: box.top + box.height / 2, width: box.width};
      });
      await touch('touchStart', point.x, point.y);
      for (const distance of [.12, .28, .48]) await touch('touchMove', point.x - point.width * distance, point.y);
      await touch('touchEnd');
      await waitForPhoneTranscript('main');
      assert.equal(await shell.$eval('#messageInput', input => input.value), '未发送的草稿');
      expectedLatest = '主会话最新进度';
      await push(item(87, {title: expectedLatest}));
      await shell.waitForFunction((sel, title) => document.querySelector(sel)?.textContent === title, {}, newest, expectedLatest);
    }
    assert.equal(sessionListReads.length, namesBefore, 'Activity should not request a session roster');
    assert.equal(scopedActivityReads.length, scopedStart, 'Activity should only read the current conversation');
    await dragPhoneDrawer(false);
    await shell.waitForFunction((sel, title) => document.querySelector(sel)?.textContent === title, {}, newest, expectedLatest);
    await assertPhoneActivityCollapsed(shell);
    const grip = await shell.$('#phoneActivityToggle');
    const {nodes} = await ax.send('Accessibility.getPartialAXTree', {backendNodeId: await grip.backendNodeId(), fetchRelatives: false});
    assert.ok(nodes[0].name.value.startsWith('展开活动记录') && nodes[0].name.value.includes(expectedLatest));
    await grip.dispose();
    if (width === 390) await shell.focus('#messageInput');
    await shell.tap('#phoneActivityToggle');
    await waitForPhoneDrawer(true);
    await waitForPhoneTranscript('main');
    if (width === 390) assert.ok(await shell.$eval('#messageInput', input => input === document.activeElement),
      'Touching the activity grip while composing should keep the draft focused');
    await shell.waitForSelector(group + ' [data-phase="final_answer"] strong', {visible: true});
    const mark = await drawerPosition();
    await shell.touchscreen.tap(mark.x, mark.y);
    await waitForPhoneDrawer(false);
    await shell.focus('#phoneActivityToggle');
    await shell.keyboard.press('Enter');
    await waitForPhoneDrawer(true);
    await shell.keyboard.press('Escape');
    await waitForPhoneDrawer(false);
    assert.ok(await shell.$eval('#phoneActivityToggle', toggle => toggle === document.activeElement));
    if (width === 390) assert.equal(await shell.$eval('#messageInput', node => node.value), '未发送的草稿');
  }
  async function assertPhoneBusiness() {
    const panel = '#phoneBusinessPanel';
    async function assertTabs(selected) {
      const tabs = await shell.$$eval('.phone-drawer-tabs button', nodes => nodes.map(tab => {
        const box = tab.getBoundingClientRect(), drawer = tab.closest('#phoneActivityDrawer').getBoundingClientRect();
        return {id: tab.id, pressed: tab.getAttribute('aria-pressed') === 'true',
          atDrawerBottom: Math.abs(box.bottom - drawer.bottom) <= 2,
          decoration: [tab, tab.querySelector('span')].map(node => getComputedStyle(node).textDecorationLine)};
      }));
      assert.deepEqual(tabs.filter(tab => tab.pressed).map(tab => tab.id), [selected]);
      for (const tab of tabs) {
        assert.ok(tab.atDrawerBottom, tab.id + ' should align with the bottom of the expanded drawer');
        assert.deepEqual(tab.decoration, ['none', 'none']);
      }
    }
    const readsStart = requestsFixture.reads.length;
    await dragPhoneDrawer(true);
    await assertTabs('phoneActivityTab');
    await waitForPhoneTranscript('main');
    await checkDrawerTabs();
    assert.equal(requestsFixture.reads.length, readsStart);
    await shell.tap('#phoneBusinessTab');
    await assertTabs('phoneBusinessTab');
    await shell.waitForSelector(panel + ' [data-node-id="session:main"]', {visible: true});
    const bounds = await shell.$eval(panel + ' svg.business-canvas', canvas => {
      const graph = canvas.getBoundingClientRect(), chat = document.getElementById('messageScroll').getBoundingClientRect();
      return {height: graph.height / innerHeight, width: graph.width / innerWidth, chat: chat.height};
    });
    assert.ok(bounds.height > .30 && bounds.height < .65 && bounds.width > .85 && bounds.chat > 80, JSON.stringify(bounds));
    assert.equal(new URL(shell.url()).hash, '#chat');
    await shell.tap('#phoneActivityTab');
    await assertTabs('phoneActivityTab');
    await shell.waitForSelector('#phoneActivityContent #chatActivityPanel', {visible: true});
    await shell.tap('#phoneBusinessTab');
    await shell.waitForSelector(panel + ' #phoneBusinessCanvas', {visible: true});
    await dragPhoneDrawer(false);
    await assertPhoneActivityCollapsed(shell);
    const readsAtClose = requestsFixture.reads.length;
    const title = '从架构图返回后的主会话进度';
    await push(item(88, {title, status: 'running'}));
    await shell.waitForFunction(title => document.querySelector('#phoneActivitySummary .chat-summary-title')?.textContent === title, {}, title);
    const draft = await shell.$eval('#messageInput', input => input.value);
    assert.equal(draft, '未发送的草稿');
    await shell.tap('#messageInput');
    await shell.keyboard.type('。');
    assert.equal(await shell.$eval('#messageInput', input => input.value), draft + '。');
    await assert.rejects(shell.waitForRequest(request => new URL(request.url()).pathname === '/api/session-requests/topology', {timeout: 3000}),
      {name: 'TimeoutError'}, 'The collapsed drawer should stop topology polling');
    assert.equal(requestsFixture.reads.length, readsAtClose);
    await dragPhoneDrawer(true);
    await assertTabs('phoneActivityTab');
    await dragPhoneDrawer(false);
  }
  for (const [width, height, fast, contextPercent, weeklyPercent, expected] of [
    [320, 640, true, 100, 0, ['100%', '100%']],
    [390, 844, false, null, null, ['—', '—']],
    [414, 896, true, 0, 100, ['0%', '0%']],
    [932, 430, undefined, 100, 0, ['100%', '100%']],
  ]) {
    current.fast = fast;
    usage = {contextPercent, weeklyPercent};
    if (width === 390) model.label = 'Fixture Model / Long Display Name';
    // Resizing the previous portrait fixture can briefly activate its desktop queue before navigating.
    await shell.goto(origin + 'empty-fixture');
    const phoneQueueReads = queueReads;
    const phoneRequestReads = requestsFixture.reads.length;
    const rosterReads = sessionListReads.length;
    const otherReads = scopedActivityReads.length;
    await shell.setViewport({width, height, hasTouch: true, isMobile: true});
    await openPhone(origin + '?width=' + width + '#activity');
    await shell.waitForFunction(() => !document.querySelector('#shell').hidden && location.hash === '#chat');
    await shell.waitForFunction(label => document.querySelector('#toolbarModel').textContent === label, {}, model.label);
    await shell.waitForFunction(expected => document.querySelectorAll('#messageList > li').length === expected, {}, messages.length);
    await assertPhoneActivityCollapsed(shell);
    assert.equal(requestsFixture.reads.length, phoneRequestReads, 'Entering a collapsed phone chat should not read delegation data');
    assert.equal(sessionListReads.length, rosterReads, 'A collapsed drawer should not fetch the session list');
    assert.equal(scopedActivityReads.length, otherReads, 'A collapsed drawer should not prefetch another session');
    if (width === 390) await checkPhoneComposerFold();
    await assertScrollbars(shell);
    if (width === 390 || width === 932) await swipeCodeBlock();
    if (width === 390) {
      const highlighted = await shell.$$eval(':is(button, a, summary, [role="button"]), :is(button, a, summary, [role="button"]) *', nodes =>
        nodes.filter(node => node.checkVisibility() && getComputedStyle(node).webkitTapHighlightColor !== 'rgba(0, 0, 0, 0)')
          .map(node => node.id || node.localName));
      assert.deepEqual(highlighted, [], 'Tapping a control or its nested icon or label must not flash a background');
      const button = '#openGlobalSettings';
      const rest = await controlPaint(shell, button);
      const {x, y} = await shell.$eval(button, node => {
        const rect = node.getBoundingClientRect();
        return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
      });
      await touch('touchStart', x, y);
      assert.deepEqual(await controlPaint(shell, button), rest, 'A touch-down should not change the settings button');
      await ax.send('Input.dispatchTouchEvent', {type: 'touchCancel', touchPoints: []});
      assert.deepEqual(await controlPaint(shell, button), rest);
      await shell.tap(button);
      await shell.waitForSelector('#globalSettingsDialog[open]');
      await shell.tap('#closeGlobalSettings');
      await shell.waitForSelector('#globalSettingsDialog', {hidden: true});
      assert.deepEqual(await controlPaint(shell, button), rest, 'Tapping settings must not leave a mouse highlight');
    }
    if (width === 320 || width === 390) await assertPhoneHistory(width);
    if (width === 390) await assertPhoneBusiness();
    if (width === 932) {
      await dragPhoneDrawer(true);
      await assertPhoneMessagesReachable(shell, touch);
      await dragPhoneDrawer(false);
    }
    await assertPhoneStatusLayout(shell);
    await assertVoiceClock(shell, recorded, '0:00 / 1:02:03');
    if (width === 320) {
      await shell.tap(recorded + ' .voice-options-toggle');
      await shell.waitForSelector(recorded + ' .voice-download', {visible: true});
      const fits = await shell.$$eval(recorded + ' :is(.voice-mute, .voice-volume, .picker-field, .voice-download)', nodes => nodes.every(node => {
        const rect = node.getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth + 1;
      }));
      assert.ok(fits, 'Phone recording options should fit the viewport');
      await shell.tap(recorded + ' .voice-options-toggle');
      assert.ok(!audioReads.includes('/api/audio/recorded'), 'Opening options should not fetch an unplayed recording');
    }
    await assertPhoneMessagesReachable(shell, touch);
    await assertComposerLayout(shell, true);
    // The 390px case visits Business twice. Activity disconnects there and
    // reconnects on each return, always leaving exactly one active stream.
    const businessVisits = width === 390 ? 2 : 0;
    assert.deepEqual(await shell.evaluate(() => [activityFeed.opens, activityFeed.clients.size, activityFeed.overviewOpens]),
      [1 + businessVisits, 1, businessVisits]);
    await assertUsage(shell, expected);
    await assertModelStatus(shell, model.label, fast === true, true);
    await assertNoTooltips(shell);
    if (width === 320) {
      assert.equal(await shell.$eval('#messageInput', input => input.value), '普通草稿');
      await shell.$eval('#messageInput', input => input.select());
      await shell.type('#messageInput', '从手机发送');
      await openSettings();
      await shell.click('#settingsFast');
      await shell.click('#saveSettings');
      await shell.waitForFunction(() => !document.querySelector('#settingsDialog').open && document.querySelector('#toolbarFast').hidden);
      await assertPhoneStatusLayout(shell);
      await openPhoneSessionMenu(shell);
      await shell.click('#newConversation');
      await shell.waitForFunction(() => !document.querySelector('#newConversation').disabled);
      assert.equal(contextResets, 2);
      assert.equal(await shell.$eval('#messageInput', n => n.value), '从手机发送');
      await shell.click('#sendButton');
      await shell.waitForFunction(() => document.querySelector('#messageInput').value === '');
      assert.match(sentMessage, /从手机发送/);
    }
    if (width === 932) {
      await shell.setViewport({width: 667, height: 300, hasTouch: true, isMobile: true});
      await openSettings();
      await shell.click('#closeSettings');
    }
    if (width === 320 || width === 390) {
      const pending = {queued: true, cancellable: true};
      phoneMessageState = {nextBefore: null, busy: true, activeMessageId: 'active', suspendedMessageId: 'suspended',
        messages: [['complete', {}], ['active', {processing: true, cancellable: true}], ['suspended', {waitingToResume: true, cancellable: true}],
          ['queued', pending], ['priority', {...pending, priority: true}], ['short', pending]].map(([id, state], index) =>
          ({id: id + '-user', sequence: index + 1, role: 'user', text: id === 'short' ? '好' : '核对手机消息日期和状态的显示位置。',
            at: '2026-12-01T10:30:00Z', ...state}))};
      await openPhone(origin + '?message-status=' + width);
      await shell.waitForSelector('[data-id="short-user"]');
      await assertPhoneMessageMetadata(shell, phoneMessageState.messages.find(message => message.id === 'active-user'), desktopFooter.animation);
      if (width === 390) {
        const previous = {...current};
        assert.ok(await shell.$eval('#newConversation', button => button.disabled));
        await openSettings();
        for (const [id, value] of [['settingsModel', alternateModel.id], ['settingsEffort', 'high']]) {
          const index = await shell.$eval('#' + id, (s, v) => [...s.options].find(o => o.value === v).index, value);
          await shell.tap('#' + id + ' ~ .picker-field');
          await shell.tap('.field-options:not([hidden]) [data-id="' + index + '"]');
        }
        assert.ok(await shell.$eval('#saveSettings', button => !button.disabled));
        await shell.click('#saveSettings');
        await shell.waitForFunction(() => !document.querySelector('#settingsDialog').open);
        await openSettings();
        assert.equal(await shell.$eval('#settingsModel', node => node.value), alternateModel.id);
        assert.equal(await shell.$eval('#settingsEffort', node => node.value), 'high');
        await shell.click('#closeSettings');
        Object.assign(current, previous);
      }
      phoneMessageState = undefined;
    }
    assert.deepEqual(activityRequests, expectedReads, 'Phone uses one recent page per navigation and only explicitly requested older pages');
    assert.equal(queueReads, phoneQueueReads, 'Phone navigation and composer controls should not read the call queue');
  }
  await shell.goto(origin + 'empty-fixture');
  await shell.setViewport({width: 1280, height: 760, hasTouch: false, isMobile: false});
  // Activities written after the snapshot must be replayed from its cursor, even if the response was delayed.
  storedLatest = 150;
  const initial = pauseHistory(initialRead);
  expectedReads.push(initialRead);
  await shell.goto(origin);
  await initial.requested;
  await shell.waitForSelector(chatPanel + ' .activity-message .loom-loading-spinner', {visible: true});
  await assertScrollbars(shell);
  await assertBothExpanded();
  await shell.click('#chatActivityToggle');
  await shell.click('#chatActivityToggle');
  assert.ok(await shell.$eval(chatPanel + ' .activity-more', button => button.disabled && !button.getClientRects().length),
    'The unavailable paging button should take no space while the initial request is pending');
  const revised = {title: '实时工具', state: 'failed', statusLabel: '失败', duration: ''};
  await push(item(150, {revision: 200, title: revised.title, status: 'failed'}), ...range(151, 185).map(seq => item(seq, {revision: seq + 50})));
  initial.resume();
  await shell.waitForSelector(row(185));
  assert.equal(await shell.$(chatPanel + ' .activity-message .loom-loading-spinner'), null);
  assert.deepEqual(await chatSequences(), range(126, 185), 'The snapshot and queued events should form one chronological list');
  await assertActivityView(rowView(150), revised);
  const rowTop = seq => shell.$eval(row(seq), node => node.getBoundingClientRect().top);
  async function readRow(seq) {
    const position = await shell.$eval(row(seq), node => {
      const scroll = node.closest('.activity-transcript'), viewport = scroll.getBoundingClientRect();
      scroll.scrollTop += node.getBoundingClientRect().top - viewport.top - 3;
      const bounds = node.getBoundingClientRect();
      return {top: bounds.top, visible: Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top)};
    });
    assert.ok(position.visible >= 8, 'The reading anchor must actually be visible');
    return position.top;
  }
  assert.deepEqual(activityRequests, expectedReads);

  for (const before of [126, 86]) {
    await shell.$eval(transcript, node => {node.scrollTop = 0;});
    const path = '/api/chat-activity?before=' + before;
    const older = pauseHistory(path);
    await shell.click(chatPanel + ' .activity-more');
    await older.requested;
    await shell.waitForSelector(chatPanel + ' .activity-more .loom-loading-spinner', {visible: true});
    const readingOldest = await readRow(before);
    older.resume();
    await shell.waitForSelector(row(before - 40));
    assert.equal(await shell.$(chatPanel + ' .activity-more .loom-loading-spinner'), null);
    expectedReads.push(path);
    assert.deepEqual(activityRequests, expectedReads, 'Manual paging should continue before the previous oldest row at the default page size');
    assert.deepEqual(await chatSequences(), range(before - 40, 185));
    const afterPage = await rowTop(before);
    assert.ok(Math.abs(afterPage - readingOldest) <= 2, `Loading before ${before} moved the oldest row from ${readingOldest} to ${afterPage}`);
  }
  await assertActivityPreviewRevisions(shell);
  const turnId = 'request-200';
  const prompt = 'Loom 调用了你';
  const commentary = '先核对调用记录。\n再检查工具状态。';
  const finalText = '已核对。<img data-unsafe-test> 是消息正文。';
  const turnItem = (seq, values) => item(seq, {turnId, turnStatus: 'running', ...values});
  turnPage = {
    items: range(250, 273).map(seq => turnItem(seq, {title: 'exec_command', status: seq === 273 ? 'running' : 'completed'})),
    context: [
      turnItem(200, {kind: 'request', title: '调用消息', text: prompt}),
      turnItem(201, {kind: 'message', title: '中间回复', phase: 'commentary', text: commentary}),
    ],
    turns: [{id: turnId, prompt, status: 'running'}], nextBefore: 250, cursor: '273-273',
  };
  await shell.setViewport({width: 1280, height: 760});
  expectedReads.push(initialRead);
  await shell.goto(origin);
  const turn = '.chat-turn[data-turn-id="request-200"]';
  const call = turn + ' .chat-turn-message[data-side="incoming"]:not([hidden])';
  const reply = turn + ' .chat-turn-message[data-side="outgoing"]';
  const footer = chatPanel + ' .chat-turn-live';
  await shell.click('#chatActivityToggle[aria-expanded="false"]');
  await shell.waitForSelector(call, {visible: true});
  assert.equal((await shell.$eval(call, node => node.textContent)).trim(), prompt);
  assert.equal((await shell.$eval(reply + '[data-phase="commentary"]', node => node.textContent)).trim(), commentary);
  const edges = await shell.evaluate((first, second) => [first, second].map(selector => {
    const box = document.querySelector(selector).getBoundingClientRect();
    return {left: box.left, right: box.right};
  }), call, reply);
  assert.ok(edges[0].left > edges[1].left && edges[0].right > edges[1].right, 'Invocation should sit on the right, replies on the left');
  const liveLine = footer + ' > .chat-summary-row';
  await shell.waitForSelector(liveLine, {visible: true});
  const liveLayout = await shell.$eval(footer, async (bar, revision, nextTool) => {
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const hasScrollbar = () => ['auto', 'scroll'].includes(getComputedStyle(bar).overflowY) &&
      bar.scrollHeight > bar.clientHeight;
    const spinner = () => bar.querySelector('.chat-summary-status[data-state="running"] svg');
    const rotation = () => spinner().getAnimations({subtree: true}).find(a => a.effect.getTiming().iterations === Infinity);
    const center = () => {
      const icon = spinner().getBoundingClientRect(), box = bar.getBoundingClientRect();
      return {x: icon.left + icon.width / 2 - box.left, y: icon.top + icon.height / 2 - box.top};
    };
    const origin = center(), spin = rotation();
    let maxDrift = 0;
    function sampleCenter() {
      const {x, y} = center();
      maxDrift = Math.max(maxDrift, Math.hypot(x - origin.x, y - origin.y));
    }
    spin.pause();
    for (const fraction of [0, .25, .5, .75]) {
      spin.currentTime = spin.effect.getTiming().duration * fraction;
      sampleCenter();
    }
    spin.play();
    const initialOverflow = hasScrollbar();
    activityFeed.send(revision);
    await nextFrame();
    sampleCenter();
    const continuedOnRevision = rotation() === spin;
    activityFeed.send(nextTool);
    await nextFrame();
    const title = bar.querySelector('.chat-summary-title');
    const titleRolls = bar.getAnimations({subtree: true}).some(a =>
      a.effect.getTiming().iterations !== Infinity && a.effect.target.contains(title));
    let overflowDuringUpdate = false;
    const started = performance.now();
    do {
      sampleCenter();
      overflowDuringUpdate ||= hasScrollbar();
      await nextFrame();
    } while (performance.now() - started < 220);
    const style = getComputedStyle(bar);
    return {maxDrift, continuedOnRevision, continuedOnNextTool: rotation() === spin, titleRolls,
      initialOverflow, overflowDuringUpdate, borderVisible: parseFloat(style.borderTopWidth) > 0 &&
      style.borderTopStyle !== 'none' && style.borderTopColor !== 'rgba(0, 0, 0, 0)',
      title: title.textContent};
  }, turnItem(273, {revision: 274, title: 'exec_command', status: 'running'}),
    turnItem(274, {revision: 275, title: 'runtime_eval', status: 'running', durationMs: undefined}));
  const {maxDrift, ...liveState} = liveLayout;
  assert.ok(maxDrift < .5, 'Spinner center moved ' + maxDrift + 'px during rotation or a tool update');
  assert.deepEqual(liveState, {continuedOnRevision: true, continuedOnNextTool: true, titleRolls: true,
    initialOverflow: false, overflowDuringUpdate: false, borderVisible: true, title: 'runtime_eval'});
  await assertActivityView(liveLine, running);
  await shell.emulateMediaFeatures([{name: 'prefers-reduced-motion', value: 'reduce'}]);
  assert.equal(await shell.$eval(liveLine, line => line.getAnimations({subtree: true}).length), 0,
    'Reduced motion should leave the live running status visible and still');
  await shell.emulateMediaFeatures([]);
  await shell.click(liveLine);
  assert.equal(await shell.$(footer + ' :is(details, summary, button, ol, [aria-expanded])'), null,
    'The live tool status is a single line without a dropdown');
  assert.equal(await shell.$$eval(footer + ' .chat-summary-row', nodes => nodes.length), 1);
  await shell.evaluate(() => {activityFeed.holdReady = true; activityFeed.disconnect();});
  await push(turnItem(275, {revision: 276, kind: 'reasoning', title: '思考'}),
    turnItem(276, {revision: 277, title: 'web_search', durationMs: 1200}));
  await shell.waitForFunction(() => activityFeed.opens >= 2 && activityFeed.clients.size === 1);
  assert.deepEqual(await shell.evaluate(() => activityFeed.resumes.at(-1)), ['', '275-274']);
  await shell.evaluate(() => activityFeed.ready());
  await assertActivityView(liveLine, {...finished, title: 'web_search'});
  // A later reply confirms both recovered tools have been applied before checking the live line.
  await push(turnItem(277, {title: '查看图片', beforeSeq: 251, snapshotOrder: 4}),
    turnItem(278, {title: '子代理活动', beforeSeq: 251, snapshotOrder: 3}),
    turnItem(279, {kind: 'message', phase: 'commentary', text: '继续核对。'}));
  await shell.waitForSelector(turn + ' [data-seq="279"]', {visible: true});
  assert.equal(await shell.$eval(liveLine + ' .chat-summary-title', node => node.textContent), 'web_search',
    'A backfilled tool should not replace a newer tool in the status line');
  const finalItem = turnItem(280, {kind: 'message', title: '最终回复', phase: 'final_answer', text: finalText, turnStatus: 'completed'});
  await push(finalItem);
  await shell.waitForSelector(reply + '[data-phase="final_answer"]', {visible: true});
  assert.equal((await shell.$eval(reply + '[data-phase="final_answer"]', node => node.textContent)).trim(), finalText);
  assert.equal(await shell.$(turn + ' img[data-unsafe-test]'), null);
  async function assertTurnEnded(selector, status) {
    await shell.waitForSelector(selector + '[data-status="' + status + '"]');
    await shell.waitForSelector(footer, {hidden: true});
    assert.equal(await shell.$$eval(selector + ' .chat-turn-history', nodes => nodes.some(node => node.checkVisibility())), false);
    assert.doesNotMatch(await shell.$eval(selector, node => node.innerText), /\d+\s*条活动记录/);
  }
  await assertTurnEnded(turn, 'completed');
  assert.equal((await shell.$eval(reply + '[data-phase="commentary"]', node => node.textContent)).trim(), commentary);
  assert.equal(await shell.$$eval(call, nodes => nodes.length), 1, 'A contextual request and its turn prompt must render only once');
  // A refreshed page must render stored terminal turns without bringing back the count.
  turnPage.turns[0].status = 'completed';
  turnPage.items = [...turnPage.items.slice(1), finalItem].map(item => ({...item, turnStatus: 'completed'}));
  turnPage.cursor = '280-280';
  expectedReads.push(initialRead);
  await shell.reload();
  await assertTurnEnded(turn, 'completed');
  await shell.waitForSelector(reply + '[data-phase="final_answer"]', {visible: true});
  for (const [seq, status] of [[300, 'failed'], [310, 'interrupted']]) {
    const id = 'request-' + seq;
    const selector = '.chat-turn[data-turn-id="' + id + '"]';
    const progress = turnItem(seq + 1, {turnId: id, title: 'runtime_eval'});
    await push(turnItem(seq, {turnId: id, kind: 'request', text: prompt}), progress);
    await shell.waitForSelector(liveLine, {visible: true});
    await push({...progress, revision: seq + 2, turnStatus: status, status});
    await assertTurnEnded(selector, status);
    assert.equal(await shell.$eval(selector + ' [data-seq="' + seq + '"]', node => node.innerText), prompt);
  }
  signedIn = false;
  await shell.goto(origin);
  await shell.waitForSelector('#loginForm', {visible: true});
  assert.deepEqual(activityRequests, expectedReads, 'A signed-out page must not request chat activity history');
  assert.equal(await shell.$eval('#chatActivityRail', node => node.getClientRects().length), 0);
  assert.equal(await shell.evaluate(() => activityFeed.opens), 0);
  await shell.setViewport({width: 390, height: 844, hasTouch: true, isMobile: true});
  await shell.goto(origin);
  await shell.waitForSelector('#loginForm', {visible: true});
  assert.equal(await shell.$eval('#phoneActivityDrawer', drawer => drawer.checkVisibility()), false);
  assert.deepEqual(signedOutRequestReads, [], 'Signed-out desktop and phone clients must not poll delegation data');
  assert.ok(queueReads >= 6);
  signedIn = true;
  await checkBusiness();
  assert.deepEqual(errors, []);
  console.log('Session activity, chat activity rail, main call queue, composer controls, chat reading position, business canvas and phone layouts passed.');
}
try {
  await run();
} finally {
  await browser.close();
}
