// Shared by the editor, renderer and document validator. All authored lengths
// are CSS pixels at 100% or board units. Never pass a camera scale here.
export const paperUnit = 50;
export const paperLength = pixels => pixels / paperUnit;
export const shapeSize = {width: 120, height: 58};
export const linkSize = {width: 240, height: 60};

function pasteSize(width, height, panel, fraction) {
  const factor = Math.min(1, panel.width * fraction / width, panel.height * fraction / height);
  return {width: paperLength(width * factor), height: paperLength(height * factor)};
}

// Board covers belong to the overview, outside the document.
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

// Older web objects described the whole browsing area. Keep their original
// upper left, including in thumbnails and selection bounds, without editing the draft.
export function linkBounds(mark) {
  const ratio = linkSize.width / linkSize.height;
  if (Math.abs(mark.width / mark.height - ratio) < .001) return mark;
  const width = Math.min(mark.width, paperLength(linkSize.width)), height = width / ratio;
  return {x: mark.x + (width - mark.width)/2, y: mark.y + (mark.height - height)/2, width, height};
}

function pageCard(id, url, metadata) {
  const card = document.createElement('a');
  card.className = 'board-web-card';
  card.dataset.object = id;
  card.href = url.href;
  card.target = '_blank';
  card.rel = 'noopener noreferrer';
  card.draggable = false;
  const icon = document.createElement('span'), text = document.createElement('span');
  icon.className = 'board-web-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = (url.hostname.replace(/^www\./, '')[0] || 'W').toUpperCase();
  const name = document.createElement('strong'), host = document.createElement('small');
  text.className = 'board-web-text';
  name.dir = 'auto';
  text.append(name, host);
  const grip = document.createElement('span');
  grip.dataset.resize = '';
  grip.title = '拖动调整卡片大小';
  card.append(icon, text, grip);

  function label(title) {
    name.textContent = title || url.host;
    host.textContent = title ? url.host : url.pathname === '/' ? '在新标签页打开' : url.pathname;
    card.title = name.textContent + '\n' + url.href;
    card.setAttribute('aria-label', '在新标签页打开 ' + name.textContent + '（' + url.host + '）');
  }
  label();
  metadata.then(({title, image}) => {
    if (title) label(title);
    if (image?.startsWith('data:image/png;base64,')) {
      const img = new Image();
      img.alt = '';
      img.draggable = false;
      img.onload = () => icon.replaceChildren(img);
      img.src = image;
    }
  }).catch(() => {}); // The link works immediately, even offline.
  return card;
}

export class BoardWebPages {
  constructor(board, markId) {
    this.board = board;
    this.markId = markId;
    this.cards = new Map();
    this.layer = document.createElement('div');
    this.layer.className = 'board-web-layer';
    board.surface.after(this.layer);
    this.feedback = document.createElement('div');
    this.feedback.className = 'board-paste-feedback';
    this.feedback.setAttribute('role', 'status');
    this.layer.after(this.feedback);
    const track = ({clientX, clientY}) => { this.pointer = {clientX, clientY}; };
    for (const area of [board.surface, this.layer]) {
      area.addEventListener('pointermove', track);
      area.addEventListener('pointerover', track);
      area.addEventListener('pointerleave', () => { this.pointer = null; });
    }
    const handlesPointer = event => !board.viewOnly && !board.record.conflict &&
      event.button === 0 && !event.ctrlKey && !event.metaKey;
    this.layer.onclick = event => {
      // Touch can synthesize a second click on the original target after capture.
      // Let keyboard activation and the single click dispatched by up() through.
      if (event.detail && handlesPointer(event)) event.preventDefault();
    };
    this.layer.onpointerdown = event => {
      const link = event.target.closest('a');
      if (!link || !handlesPointer(event)) return;
      event.preventDefault();
      if (board.mode !== 'select') board.setMode('select');
      // Capture on the drawing surface for the usual touch, drag and multi-select gestures.
      board.surface.onpointerdown(event);
      const drag = board.drag;
      if (drag?.pointer === event.pointerId && !event.altKey && !event.target.closest('[data-resize]'))
        drag.link = link;
    };
  }

  connect() {
    document.addEventListener('paste', this.paste);
  }
  disconnect() {
    document.removeEventListener('paste', this.paste);
    this.pointer = null;
    this.pasting = null;
    this.report('');
    this.cards.clear();
    this.layer.replaceChildren();
  }

  // A footer would resize the canvas and displace the world point under the pointer.
  report(text, temporary = false) {
    clearTimeout(this.dismiss);
    this.feedback.textContent = text;
    if (temporary) this.dismiss = setTimeout(() => this.report(''), 4500);
  }

  paste = event => {
    const {board, pointer} = this, {record, surface} = board;
    if (!pointer || event.defaultPrevented || !event.clipboardData || board.viewOnly || board.replay ||
        board.drag || record.preview || record.conflict || !record.doc || record.doc.spatial || !record.revision ||
        !board.noteForm.hidden || event.target.isContentEditable || event.target.closest?.('input, textarea')) return;
    const hit = document.elementFromPoint(pointer.clientX, pointer.clientY);
    if (!surface.contains(hit) && !this.layer.contains(hit)) return;
    const data = event.clipboardData;
    // Browsers often put both the pixels and the source URL on the clipboard.
    const file = [...data.files].find(file => file.type.startsWith('image/')) ??
      [...data.items].find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
    const url = !file && (boardWebURL(data.getData('text/plain').trim()) || boardWebURL(data.getData('text/uri-list').trim()));
    if (!file && !url) return;
    const matrix = board.surfaceScreenMatrix();
    if (!matrix || !(matrix.a * matrix.d - matrix.b * matrix.c) || !surface.clientWidth || !surface.clientHeight) return;
    // location() already removes the overview's zoom and any portrait rotation.
    // Use the editor's untransformed size for the large-paste cap.
    const point = board.location(pointer), [left, top] = board.world(point);
    const bounds = {width: surface.clientWidth, height: surface.clientHeight, x: point[0], y: point[1]};
    event.preventDefault();
    if (this.pasting) return;
    if (record.doc.marks.length >= 500) return this.report('画板对象数量已达上限。', true);
    this.report('');
    surface.focus({preventScroll: true});
    if (file) {
      void this.pasteImage(file, left, top, bounds);
      return;
    }
    const {width, height} = pasteSize(linkSize.width, linkSize.height, bounds, .5);
    const mark = {id: this.markId(), type: 'web', url: url.href,
      x: left + width/2, y: top - height/2, width, height};
    if (!['hand', 'select'].includes(board.mode)) board.setMode('hand');
    this.pasted = mark.id;
    board.rememberView();
    board.commit({...record.doc, marks: [...record.doc.marks, mark]}, mark.id);
  };

  async pasteImage(file, left, top, bounds) {
    const {board} = this, {record, scale, images} = board;
    this.report('正在粘贴图片…');
    const pending = this.pasting = images.upload(file);
    try {
      const {asset, width: w, height: h, png} = await pending;
      if (this.pasting !== pending || !board.isConnected) return;
      if (board.viewOnly || board.replay || board.drag || record.preview || record.conflict ||
          record.doc.spatial || !board.noteForm.hidden || record.doc.marks.length >= 500)
        throw new Error('画板正在编辑或已更新，请重新粘贴。');
      const {width, height} = pasteSize(w, h, bounds, .6);
      // Keep the resize handle within reach even when pasting at the lower right.
      left -= Math.max(0, bounds.x + width * scale + 10 - bounds.width) / scale;
      top += Math.max(0, bounds.y + height * scale + 10 - bounds.height) / scale;
      const mark = {id: this.markId(), type: 'image', asset,
        x: left + width/2, y: top - height/2, width, height};
      board.setMode('select');
      board.rememberView();
      images.remember(asset, png);
      board.commit({...record.doc, marks: [...record.doc.marks, mark]}, mark.id);
      this.report('');
    } catch (error) {
      if (this.pasting !== pending) return;
      this.report(error.message || '图片粘贴失败，请重试。', true);
    } finally {
      if (this.pasting === pending) this.pasting = null;
    }
  }

  draw(marks, selected) {
    const {board, cards} = this;
    const pages = new Map(marks.filter(m => m.type === 'web').map(m => [m.id, m]));
    for (const [id, card] of cards) {
      if (pages.get(id)?.url === card.href) continue;
      card.remove();
      cards.delete(id);
    }
    for (const [id, mark] of pages) {
      let card = cards.get(id);
      if (!card) {
        const url = boardWebURL(mark.url);
        if (!url) continue;
        card = pageCard(id, url, board.record.linkMetadata(url.href, id === this.pasted));
        if (id === this.pasted) this.pasted = null;
        this.layer.append(card);
        cards.set(id, card);
      }
      const bounds = linkBounds(mark);
      const [x,y] = board.screen([bounds.x - bounds.width/2, bounds.y + bounds.height/2]);
      const scale = bounds.width * board.scale / linkSize.width;
      card.style.width = linkSize.width + 'px';
      card.style.height = linkSize.height + 'px';
      card.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')';
      card.classList.toggle('selected', selected.has(id));
    }
  }
}
