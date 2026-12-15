// Default footprint shared with board covers, measured in screen pixels at paste time.
export const boardCardSize = {width: 284, height: 208};

// The document validator and the browser accept the same single, absolute address.
export function boardWebURL(value) {
  if (typeof value !== 'string' || value.length > 8192 || !/^https?:\/\/[^/\\]/i.test(value) ||
      /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password || url.href.length > 8192 ? null : url;
  } catch {
    return null;
  }
}

function pageCard(id, url, loadNow) {
  const card = document.createElement('div');
  card.className = 'board-web-card';
  card.dataset.object = id;
  const bar = document.createElement('div'), name = document.createElement('span');
  bar.className = 'board-web-bar';
  bar.title = '拖动移动网页';
  name.textContent = url.host + (url.pathname === '/' ? '' : url.pathname);
  const open = document.createElement('a');
  open.href = url.href;
  open.target = '_blank';
  open.rel = 'noopener noreferrer';
  open.draggable = false;
  open.title = '无法在画板内浏览？在新标签页打开原网址';
  open.setAttribute('aria-label', '在新标签页打开 ' + url.host);
  open.append(LoomIcons.create('move-up-right'));
  bar.append(name, open);

  const grip = document.createElement('div');
  grip.dataset.resize = '';
  grip.title = '拖动调整网页大小';
  const action = document.createElement('button');
  action.type = 'button';
  card.append(bar, action, grip);
  // Restoring a saved board must not initiate arbitrary third-party requests.
  // The external link stays available even when a site declines framing.
  if (url.protocol === 'https:' && url.origin !== location.origin) {
    action.textContent = '在画板内加载网页';
    action.onclick = () => {
      const frame = document.createElement('iframe');
      frame.title = url.host;
      frame.setAttribute('sandbox', 'allow-scripts allow-forms');
      frame.referrerPolicy = 'no-referrer';
      frame.credentialless = true;
      frame.src = url.href;
      action.replaceWith(frame);
    };
    if (loadNow) action.click();
  } else {
    const link = open.cloneNode();
    link.textContent = link.title = '在新标签页打开';
    action.replaceWith(link);
  }
  return card;
}

// Keep live browsing contexts outside the SVG that is rebuilt on every drawing gesture.
export class BoardWebPages {
  constructor(board, markId) {
    this.board = board;
    this.markId = markId;
    this.cards = new Map();
    this.layer = document.createElement('div');
    this.layer.className = 'board-web-layer';
    board.surface.after(this.layer);
    const track = ({clientX, clientY}) => {
      this.pointer = {clientX, clientY};
      // Paste events inside a cross-origin frame cannot bubble into the drawing surface.
      if (document.activeElement?.matches('.board-web-card > iframe'))
        board.surface.focus({preventScroll: true});
    };
    board.surface.addEventListener('pointermove', track);
    board.surface.addEventListener('pointerover', track);
    board.surface.addEventListener('pointerleave', () => { this.pointer = null; });
    this.layer.onpointerdown = event => {
      if (!event.target.closest('.board-web-bar, [data-resize]') || event.target.closest('a')) return;
      event.preventDefault();
      if (event.button === 0 && board.mode !== 'select' && !board.viewOnly) board.setMode('select');
      // Reuse the drawing surface's pointer capture, group drag, undo and autosave.
      board.surface.onpointerdown(event);
    };
  }

  connect() {
    document.addEventListener('paste', this.paste);
  }
  disconnect() {
    document.removeEventListener('paste', this.paste);
    this.pointer = null;
    this.cards.clear();
    this.layer.replaceChildren();
  }

  paste = event => {
    const {board, pointer} = this, {record, surface} = board;
    if (!pointer || event.defaultPrevented || !event.clipboardData || board.viewOnly || board.replay ||
        board.drag || record.preview || record.conflict || !record.doc || record.doc.spatial || !record.revision ||
        !board.noteForm.hidden || event.target.isContentEditable || event.target.closest?.('input, textarea') ||
        !surface.contains(document.elementFromPoint(pointer.clientX, pointer.clientY))) return;
    const data = event.clipboardData;
    const url = boardWebURL(data.getData('text/plain').trim()) || boardWebURL(data.getData('text/uri-list').trim());
    if (!url) return;
    const matrix = surface.getScreenCTM(), bounds = surface.getBoundingClientRect();
    if (!matrix || matrix.a <= 0 || matrix.d <= 0 || !bounds.width || !bounds.height) return;
    const [left, top] = board.world(board.location(pointer));
    const {width: w, height: h} = boardCardSize;
    const factor = Math.min(1, bounds.width / (2*w), bounds.height / (2*h)) / board.scale;
    const width = w * factor / matrix.a, height = h * factor / matrix.d;
    const mark = {id: this.markId(), type: 'web', url: url.href,
      x: left + width/2, y: top - height/2, width, height};
    event.preventDefault();
    if (record.doc.marks.length >= 500) {
      board.tip = '画板对象数量已达上限。';
      board.status();
      return;
    }
    if (!['hand', 'select'].includes(board.mode)) board.setMode('hand');
    surface.focus({preventScroll: true});
    this.pasted = mark.id;
    board.rememberView();
    board.commit({...record.doc, marks: [...record.doc.marks, mark]}, mark.id);
  };

  draw(marks, selected) {
    const {board, cards} = this;
    const pages = new Map(marks.filter(m => m.type === 'web').map(m => [m.id, m]));
    for (const [id, card] of cards) {
      if (pages.get(id)?.url === card.querySelector('a').href) continue;
      card.remove();
      cards.delete(id);
    }
    for (const [id, mark] of pages) {
      let card = cards.get(id);
      if (!card) {
        const url = boardWebURL(mark.url);
        if (!url) continue;
        card = pageCard(id, url, id === this.pasted);
        if (id === this.pasted) this.pasted = null;
        this.layer.append(card);
        cards.set(id, card);
      }
      const [x,y] = board.screen([mark.x - mark.width/2, mark.y + mark.height/2]);
      const w = mark.width * board.scale, h = mark.height * board.scale;
      // Keep very small headers legible and avoid enormous iframe layout sizes at extreme zoom.
      const scale = Math.max(w/4096, h/4096, Math.min(1, w/168, h/112));
      card.style.width = w/scale + 'px';
      card.style.height = h/scale + 'px';
      card.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
      card.classList.toggle('selected', selected.has(id));
    }
  }
}
