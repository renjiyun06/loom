// Regenerate the web sprite from the same offline Lucide catalog used by the native app.
import assert from 'node:assert/strict';
import {readFile, writeFile} from 'node:fs/promises';

const catalog = new URL('../../assets/icons/lucide/', import.meta.url);
const page = new URL('../web/index.html', import.meta.url);
const names = [
  'activity', 'archive', 'arrow-down', 'arrow-left', 'arrow-right', 'brain', 'check', 'chevron-down', 'chevron-left', 'chevron-right', 'chevron-up',
  'circle', 'circle-alert', 'circle-question-mark', 'clock', 'code-xml', 'component', 'database',
  'ellipsis-vertical', 'eye', 'eye-off', 'file', 'file-pen-line', 'file-text', 'folder', 'globe', 'image', 'inbox', 'keyboard',
  'layers', 'list-checks', 'lock', 'lock-open', 'mail', 'message-square', 'message-square-reply', 'message-square-text', 'mic', 'minus',
  'network', 'panel-left', 'panel-right', 'paperclip', 'pause', 'picture-in-picture-2', 'play', 'plus', 'radar', 'rotate-ccw', 'rotate-cw', 'scan', 'search', 'send', 'settings',
  'shrink', 'square-plus', 'terminal', 'thumbs-up', 'volume-2', 'volume-off', 'wrench', 'x',
  'diamond', 'dot', 'drafting-compass', 'ellipse', 'equal', 'git-commit-horizontal', 'line-squiggle',
  'maximize-2', 'minimize-2', 'fullscreen', 'minimize', 'hand', 'mouse-pointer-2', 'move-diagonal', 'move-up-right', 'pen-line',
  'pencil-ruler', 'rectangle-horizontal', 'shapes', 'slash', 'trash-2', 'type',
];
const html = await readFile(page, 'utf8');
const eol = html.includes('\r\n') ? '\r\n' : '\n';
const license = (await readFile(new URL('LICENSE', catalog), 'utf8')).trim()
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;');
const groups = await Promise.all(names.map(async name => {
  const source = await readFile(new URL('icons/' + name + '.svg', catalog), 'utf8');
  const svg = source.match(/<svg\b([^>]+)>([\s\S]+?)<\/svg>/);
  assert.ok(svg && svg[1].includes('viewBox="0 0 24 24"'), name);
  return '        <g id="lucide-' + name + '">' + svg[2].trim().replace(/>\s+</g, '><') + '</g>';
}));
const start = '    <!-- BEGIN generated Lucide sprite -->';
const end = '    <!-- END generated Lucide sprite -->';
const block = [
  start, '    <svg class="icon-library" width="0" height="0" aria-hidden="true" focusable="false">',
  '      <metadata>' + license + '</metadata>', '      <defs>', ...groups, '      </defs>', '    </svg>', end,
].join('\n').replace(/\r?\n/g, eol);
const from = html.indexOf(start), to = html.indexOf(end, from);
assert.ok(from >= 0 && to > from, 'Missing web sprite markers');
const output = html.slice(0, from) + block + html.slice(to + end.length);
if (process.argv.includes('--check')) assert.ok(output === html, 'Run src/assets/update-web-icons.mjs to refresh the sprite');
else if (output !== html) await writeFile(page, output);
