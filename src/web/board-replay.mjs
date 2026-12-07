import {BoardScene} from './board-scene.mjs';
import {svg} from './board-diagram.mjs';

function button(label, icon, action) {
  const control = document.createElement('button');
  control.type = 'button';
  control.title = label;
  control.setAttribute('aria-label', label);
  control.append(LoomIcons.create(icon));
  control.onclick = action;
  return control;
}

class BoardReplay extends BoardScene {
  init(load) {
    this.load = load;
    this.openButton = button('回看绘制过程', 'play', () => this.open());
    this.openButton.className = 'board-replay-open';
    this.openButton.setAttribute('aria-haspopup', 'dialog');
    this.openButton.append('回看绘制过程');
    this.append(this.openButton);
  }

  async open() {
    this.openButton.disabled = true;
    try {
      this.snapshot ??= await this.load();
    } catch {
      this.openButton.lastChild.textContent = '重新加载绘制过程';
      return;
    } finally {
      this.openButton.disabled = false;
    }
    if (!this.isConnected || this.dialog) return;
    this.openButton.lastChild.textContent = '回看绘制过程';
    const {document: doc, revision} = this.snapshot;
    const dialog = this.dialog = document.createElement('dialog');
    dialog.className = 'board-replay-dialog';
    dialog.setAttribute('aria-label', doc.title + '的绘制过程');
    const header = document.createElement('header'), title = document.createElement('strong');
    title.textContent = doc.title;
    const version = document.createElement('small');
    version.textContent = '原回复 · 第 ' + revision + ' 版';
    header.append(title, version, button('关闭回放', 'x', () => dialog.close()));
    this.surface = svg('svg', {class: 'board-surface', role: 'img', 'aria-label': doc.title});
    this.caption = document.createElement('p');
    this.caption.setAttribute('aria-live', 'polite');
    this.counter = document.createElement('span');
    const controls = document.createElement('footer');
    this.previous = button('上一步', 'chevron-left', () => this.seek(this.index - 1));
    this.toggle = button('暂停', 'pause', () => this.togglePlaying());
    this.next = button('下一步', 'chevron-right', () => this.seek(this.index + 1));
    controls.append(this.counter, this.previous, this.toggle, this.next);
    dialog.append(header, this.surface, this.caption, controls);
    this.append(dialog);
    dialog.addEventListener('close', () => this.cleanup(), {once: true});
    dialog.showModal();
    this.index = 0;
    this.elapsed = 0;
    this.playing = true;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.redraw();
    this.observer = new ResizeObserver(() => this.redraw());
    this.observer.observe(this.surface);
    this.schedule();
  }

  disconnectedCallback() {
    this.cleanup();
  }

  cleanup() {
    if (!this.dialog) return;
    cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    this.dialog.remove();
    this.dialog = this.groups = null;
    this.playing = false;
    if (this.isConnected) this.openButton.focus({preventScroll: true});
  }

  redraw() {
    if (!this.dialog?.open || !this.surface.clientWidth) return;
    this.fitDocument(this.snapshot.document);
    this.renderDocument(this.snapshot.document);
    const nodes = new Map([...this.surface.children].map(node => [node.dataset.object, node]));
    this.groups = this.snapshot.steps.map(step => step.objects.map(id => nodes.get(id)).filter(Boolean));
    for (const path of this.surface.querySelectorAll('.diagram-ink, .board-curve > :nth-child(2), .board-stroke')) {
      path.style.setProperty('--ink-length', path.getTotalLength() + 'px');
    }
    this.showStep();
  }

  get duration() {
    const step = this.snapshot.steps[this.index];
    return Math.max(2200, Math.min(6500, step.caption.length * 90), step.objects.length * 550 + 1000);
  }

  showStep() {
    this.groups.forEach((group, index) => {
      for (const node of group) {
        node.style.visibility = index > this.index ? 'hidden' : '';
        node.removeAttribute('data-tracing');
      }
    });
    this.counter.textContent = (this.index + 1) + ' / ' + this.groups.length;
    this.caption.textContent = this.snapshot.steps[this.index].caption;
    this.previous.disabled = this.index === 0;
    this.next.disabled = this.index === this.groups.length - 1;
    this.paint();
    this.labelToggle();
  }

  paint() {
    const group = this.groups[this.index];
    const fraction = Math.min(1, this.elapsed / (this.duration - 700));
    group.forEach((node, order) => {
      let ink = Math.max(0, Math.min(1, fraction * group.length - order));
      if (this.reducedMotion && ink > 0) ink = 1;
      node.style.visibility = ink === 0 ? 'hidden' : '';
      node.toggleAttribute('data-tracing', ink > 0 && ink < 1);
      if (ink > 0 && ink < 1) {
        node.style.setProperty('--remaining', 1 - ink);
        node.style.setProperty('--point-opacity', Math.min(1, ink * 3));
        node.style.setProperty('--detail-opacity', Math.max(0, (ink - 0.7) / 0.3));
      }
    });
  }

  seek(index) {
    cancelAnimationFrame(this.frame);
    this.playing = false;
    this.index = index;
    this.elapsed = this.duration;
    this.showStep();
  }

  get ended() {
    return this.index === this.groups.length - 1 && this.elapsed >= this.duration;
  }

  labelToggle() {
    const label = this.playing ? '暂停' : this.ended ? '重新播放' : '继续播放';
    this.toggle.title = label;
    this.toggle.setAttribute('aria-label', label);
    this.toggle.replaceChildren(LoomIcons.create(this.playing ? 'pause' : this.ended ? 'rotate-ccw' : 'play'));
  }

  togglePlaying() {
    cancelAnimationFrame(this.frame);
    this.playing = !this.playing;
    if (this.playing) {
      if (this.ended) {
        this.index = this.elapsed = 0;
        this.showStep();
      }
      this.schedule();
    }
    this.labelToggle();
  }

  schedule() {
    let last = performance.now();
    const tick = now => {
      if (!this.playing || !this.dialog?.open) return;
      this.elapsed += Math.min(100, now - last);
      last = now;
      this.paint();
      if (this.elapsed >= this.duration) {
        if (this.ended) {
          this.playing = false;
          this.labelToggle();
          return;
        }
        this.index++;
        this.elapsed = 0;
        this.showStep();
      }
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}

customElements.define('loom-board-replay', BoardReplay);
