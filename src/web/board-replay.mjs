import {BoardScene} from './board-scene.mjs';
import {svg} from './board-diagram.mjs';

const playbackRate = 1.25;

function effectFrame(effect = {}) {
  return {
    transform: 'rotate(' + (effect.rotate ?? 0) + 'deg) scale(' + (effect.scale ?? 1) + ')',
    opacity: effect.opacity ?? 1,
    filter: effect.highlight ? 'drop-shadow(0 0 3px #bd7900)' : 'none',
  };
}

function button(label, icon, action) {
  const control = document.createElement('button');
  control.type = 'button';
  control.title = label;
  control.setAttribute('aria-label', label);
  control.append(LoomIcons.create(icon));
  control.onclick = action;
  return control;
}

// Keep one audio clock per player. A user gesture can unlock it before the authenticated
// audio request completes, and suspending the clock preserves the position within a sentence.
class StepNarration {
  constructor(load, update) {
    this.load = load;
    this.update = update;
    this.playing = true;
    this.index = 0;
  }

  get blocked() {
    return this.enabled && this.playing && this.context?.state !== 'running';
  }
  get waiting() {
    return this.enabled && !this.blocked && !this.done;
  }
  enable() {
    try {
      this.context ??= new AudioContext();
      this.context.onstatechange = this.update;
      this.failed = false;
      this.enabled = true;
      if (this.playing) {
        this.resume();
        if (!this.request) this.loadStep();
      }
    } catch { this.fail(); }
    this.update();
  }
  resume() {
    // A blocked resume can remain pending until the next gesture.
    this.context.resume().catch(() => this.update());
  }
  setPlaying(playing) {
    this.playing = playing;
    if (!this.enabled) return;
    if (playing) {
      this.resume();
      if (!this.request) this.loadStep();
    } else this.context.suspend().catch(() => {});
    this.update();
  }
  step(index) {
    this.clearStep();
    this.index = index;
    if (this.enabled && this.playing) this.loadStep();
  }
  async loadStep() {
    const request = this.request = new AbortController();
    this.done = false;
    try {
      const blob = await this.load(this.index, request.signal);
      if (request.signal.aborted) return;
      const buffer = await this.context.decodeAudioData(await blob.arrayBuffer());
      if (request.signal.aborted) return;
      const source = this.source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      source.onended = () => { this.done = true; };
      source.start();
    } catch {
      if (!request.signal.aborted) this.fail();
    }
  }
  clearStep() {
    this.request?.abort();
    this.request = null;
    if (this.source) {
      this.source.onended = null;
      this.source.stop();
      this.source.disconnect();
      this.source = null;
    }
    this.done = false;
  }
  disable() {
    this.enabled = false;
    this.clearStep();
    this.update();
  }
  fail() {
    this.failed = true;
    this.disable();
  }
  close() {
    this.clearStep();
    if (this.context) {
      this.context.onstatechange = null;
      this.context.close().catch(() => {});
    }
  }
}

class BoardReplay extends BoardScene {
  start(surface, snapshot, finish, focusControls, firstSound, loadAudio) {
    this.surface = surface;
    this.snapshot = snapshot;
    this.effectSteps = snapshot.steps.map(step => {
      const states = new Map();
      for (const effect of step.effects ?? [])
        for (const id of effect.targets) states.set(id, effect);
      return states;
    });
    this.animations = [];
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
      this.updateSound();
    };
    this.previous = button('上一步', 'chevron-left', () => this.seek(this.index - 1));
    this.toggle = button('暂停', 'pause', () => this.togglePlaying());
    this.next = button('下一步', 'chevron-right', () => this.seek(this.index + 1));
    const exit = button('返回最新版', 'x', finish);
    this.narration = new StepNarration(loadAudio, () => this.updateSound());
    this.soundButton = button('听讲解', 'volume-off', () => {
      if (this.narration.enabled && !this.narration.blocked) this.narration.disable();
      else this.narration.enable();
    });
    this.soundPrompt = button('点按开启讲解', 'volume-2', () => this.narration.enable());
    this.soundPrompt.className = 'board-sound-prompt';
    controls.append(this.previous, this.toggle, this.next, this.soundButton, exit);
    this.append(reveal, controls, this.soundPrompt);
    this.index = 0;
    this.elapsed = 0;
    this.playing = true;
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.redraw();
    this.observer = new ResizeObserver(() => this.redraw());
    this.observer.observe(this.surface);
    if (firstSound) this.narration.enable();
    else this.updateSound();
    this.schedule();
    if (focusControls) reveal.focus({preventScroll: true});
  }

  disconnectedCallback() {
    cancelAnimationFrame(this.frame);
    for (const animation of this.animations) animation.cancel();
    this.observer?.disconnect();
    this.narration?.close();
    this.playing = false;
  }

  updateSound() {
    const {enabled, blocked, failed} = this.narration;
    const audible = Boolean(enabled && !blocked);
    const label = failed ? '讲解加载失败，点击重试' : audible ? '关闭讲解' : '听讲解';
    this.soundButton.title = label;
    this.soundButton.setAttribute('aria-label', label);
    this.soundButton.setAttribute('aria-pressed', String(audible));
    this.soundButton.replaceChildren(LoomIcons.create(audible ? 'volume-2' : 'volume-off'));
    this.soundPrompt.hidden = !(blocked || failed) || !this.soundButton.parentElement.hidden;
    this.soundPrompt.title = failed ? label : '点按开启讲解';
    this.soundPrompt.setAttribute('aria-label', this.soundPrompt.title);
  }

  redraw() {
    if (!this.isConnected || !this.surface.clientWidth || !this.surface.clientHeight) return;
    this.fitDocument(this.snapshot.document);
    this.renderDocument(this.snapshot.document);
    const nodes = new Map([...this.surface.children].map(node => [node.dataset.object, node]));
    this.groups = this.snapshot.steps.map(step => step.objects.map(id => nodes.get(id)).filter(Boolean));
    // The inner SVG keeps its drawing coordinates. Playback transforms act around its rendered centre.
    this.effectLayers = new Map();
    for (const id of new Set(this.effectSteps.flatMap(step => [...step.keys()]))) {
      const node = nodes.get(id);
      if (!node) continue;
      const layer = svg('g', {class: 'board-replay-effect'});
      node.replaceWith(layer);
      layer.append(node);
      this.effectLayers.set(id, layer);
    }
    for (const path of this.surface.querySelectorAll('.diagram-ink, .board-curve > :nth-child(2), .board-stroke')) {
      path.style.setProperty('--ink-length', path.getTotalLength() + 'px');
    }
    this.showStep();
  }

  get duration() {
    const step = this.snapshot.steps[this.index];
    return step.durationMs ?? Math.max(2200, Math.min(6500, step.caption.length * 90), step.objects.length * 550 + 1000) / playbackRate;
  }

  get drawingDuration() {
    return Math.max(this.duration / 2, this.duration - 700 / playbackRate);
  }

  get transitionDuration() {
    return Math.min(this.snapshot.steps[this.index].transitionMs ?? 320, this.duration);
  }

  prepareEffects() {
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
    for (const layer of this.effectLayers.values()) layer.removeAttribute('style');
    const before = this.effectSteps[this.index - 1] ?? new Map();
    const after = this.effectSteps[this.index];
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const layer = this.effectLayers.get(id);
      if (!layer) continue;
      const end = effectFrame(after.get(id));
      if (after.has(id)) Object.assign(layer.style, end);
      const animation = layer.animate([effectFrame(before.get(id)), end], {
        duration: Math.max(1, this.transitionDuration), easing: 'ease-in-out',
      });
      // Only the replay clock advances these animations, including after a pause, seek or resize.
      animation.pause();
      this.animations.push(animation);
    }
  }

  showStep() {
    this.prepareEffects();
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
    for (const animation of this.animations) {
      const time = this.reducedMotion || !this.transitionDuration ? Math.max(1, this.transitionDuration) :
        Math.min(this.elapsed, this.transitionDuration);
      if (animation.currentTime !== time) animation.currentTime = time;
    }
    const group = this.groups[this.index];
    const fraction = Math.min(1, this.elapsed / this.drawingDuration);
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
    this.narration.setPlaying(false);
    this.narration.step(index);
    this.index = index;
    this.elapsed = Math.max(this.drawingDuration, this.transitionDuration);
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
    this.narration.setPlaying(this.playing);
    if (this.playing) this.schedule();
    this.labelToggle();
  }

  schedule() {
    let last = performance.now();
    const tick = now => {
      if (!this.playing || !this.isConnected) return;
      if (!this.groups || (this.narration.waiting && !this.narration.source)) {
        last = now;
        this.frame = requestAnimationFrame(tick);
        return;
      }
      this.elapsed += Math.min(100, now - last);
      last = now;
      this.paint();
      if (this.elapsed >= this.duration && !this.narration.waiting) {
        if (this.index === this.groups.length - 1) {
          this.finish();
          return;
        }
        this.index++;
        this.narration.step(this.index);
        this.elapsed = 0;
        this.showStep();
      }
      this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }
}

customElements.define('loom-board-replay', BoardReplay);
