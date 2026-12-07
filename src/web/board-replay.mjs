import {BoardScene} from './board-scene.mjs';

const playbackRate = 1.25;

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
  start(surface, snapshot, finish, focusControls) {
    this.surface = surface;
    this.snapshot = snapshot;
    this.finish = finish;
    this.setAttribute('role', 'group');
    this.setAttribute('aria-label', '画板第一版回放');
    const controls = document.createElement('div');
    controls.hidden = true;
    const reveal = document.createElement('button');
    reveal.type = 'button';
    reveal.className = 'board-replay-surface';
    reveal.setAttribute('aria-label', '回放控制');
    reveal.setAttribute('aria-expanded', 'false');
    reveal.onclick = () => {
      controls.hidden = !controls.hidden;
      reveal.setAttribute('aria-expanded', String(!controls.hidden));
    };
    this.previous = button('上一步', 'chevron-left', () => this.seek(this.index - 1));
    this.toggle = button('暂停', 'pause', () => this.togglePlaying());
    this.next = button('下一步', 'chevron-right', () => this.seek(this.index + 1));
    const exit = button('返回最新版', 'x', finish);
    controls.append(this.previous, this.toggle, this.next, exit);
    this.append(reveal, controls);
    this.index = 0;
    this.elapsed = 0;
    this.playing = true;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.redraw();
    this.observer = new ResizeObserver(() => this.redraw());
    this.observer.observe(this.surface);
    this.schedule();
    if (focusControls) reveal.focus({preventScroll: true});
  }

  disconnectedCallback() {
    cancelAnimationFrame(this.frame);
    this.observer?.disconnect();
    this.playing = false;
  }

  redraw() {
    if (!this.isConnected || !this.surface.clientWidth || !this.surface.clientHeight) return;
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
    const focused = document.activeElement;
    this.previous.disabled = this.index === 0;
    this.next.disabled = this.index === this.groups.length - 1;
    if ((focused === this.previous || focused === this.next) && focused.disabled)
      this.toggle.focus({preventScroll: true});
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
    this.elapsed = this.duration - 700;
    this.showStep();
  }

  labelToggle() {
    const label = this.playing ? '暂停' : '继续播放';
    this.toggle.title = label;
    this.toggle.setAttribute('aria-label', label);
    this.toggle.replaceChildren(LoomIcons.create(this.playing ? 'pause' : 'play'));
  }

  togglePlaying() {
    cancelAnimationFrame(this.frame);
    this.playing = !this.playing;
    if (this.playing) this.schedule();
    this.labelToggle();
  }

  schedule() {
    let last = performance.now();
    const tick = now => {
      if (!this.playing || !this.isConnected) return;
      if (!this.groups) {
        last = now;
        this.frame = requestAnimationFrame(tick);
        return;
      }
      this.elapsed += Math.min(100, now - last) * playbackRate;
      last = now;
      this.paint();
      if (this.elapsed >= this.duration) {
        if (this.index === this.groups.length - 1) {
          this.finish();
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
