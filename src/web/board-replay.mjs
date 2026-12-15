import {BoardScene, geometryBounds, attachedExtent} from './board-scene.mjs';
import {bodyPose, markOwners} from './board-bodies.mjs';
import {Geometry} from './vendor/chord-geometry.mjs';
import {inkBounds, coincide} from './board-ink.mjs';
import {svg} from './board-diagram.mjs';
import {prepareWriting, paintWriting} from './board-writing.mjs';
import {onset, pacedProgress, motionFrame, applyGeometryFrame, footFrame, defaultStepDuration, orderedDrawingDuration, trackIntervals} from './board-tracks.mjs';

function motionSampleTimes(actions, transition) {
  const times = new Set([0]);
  for (const action of actions) {
    const start = action.startMs ?? 0, end = action.endMs ?? transition;
    for (let i = 0; i <= 8; i++) times.add(start + (end - start) * onset(i / 8, action.pace));
  }
  const ordered = [...times].sort((a, b) => a - b);
  if (ordered.length <= 33) return ordered;
  return Array.from({length: 33}, (_, i) => ordered[Math.round(i * (ordered.length - 1) / 32)]);
}

function effectFrame(effect = {}) {
  return {
    transform: 'rotate(' + (effect.rotate ?? 0) + 'deg) scale(' + (effect.scale ?? 1) + ')',
    opacity: effect.opacity ?? 1,
    filter: effect.highlight ? 'drop-shadow(0 0 3px #bd7900)' : 'none',
  };
}

function revealTimes(step, duration) {
  const tracks = step.tracks ?? [{objects: step.objects, startMs: 0,
    endMs: step.ink?.drawingMs ?? orderedDrawingDuration(duration)}];
  const times = new Map();
  for (const track of tracks) for (const {id, startMs} of trackIntervals(track)) {
    const rule = step.ink?.rules[id];
    times.set(id, rule?.startMs ?? rule?.atMs ?? (startMs + (rule?.delayMs ?? 0)));
  }
  return times;
}

// Moving a label can change the SVG fill box. Keep decorative transforms centred on
// the annotated geometry even when its name moves to a free spot or into the key.
function anchorEffect(layer, shape) {
  const label = shape?.querySelector('text[data-label-ax]');
  if (!label) return;
  layer.style.transformBox = 'view-box';
  layer.style.transformOrigin = label.dataset.labelAx + 'px ' + label.dataset.labelAy + 'px';
}

function button(label, icon, action) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'board-icon';
  control.setAttribute('aria-label', label);
  control.append(LoomIcons.create(icon));
  control.onclick = action;
  return control;
}

// Keep a single media element so native pitch correction and the user's playback
// permission carry across steps. Blob URLs also work for authenticated public sessions.
class StepNarration {
  constructor(load, update, rate) {
    this.load = load;
    this.update = update;
    this.rate = rate;
    this.playing = true;
    this.index = 0;
  }

  get waiting() {
    return this.enabled && this.playing && !this.blocked && !this.done;
  }
  enable() {
    try {
      if (!this.media) {
        this.media = new Audio();
        this.media.preservesPitch = true;
        this.media.onended = () => {
          if (this.source && this.media.currentSrc === this.source) this.done = true;
        };
        // A short silent WAV lets a tap unlock playback before the API supplies the first clip.
        const silence = atob('UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YRAAAACAgICAgICAgICAgICAgICA');
        this.primer = URL.createObjectURL(new Blob([Uint8Array.from(silence, c => c.charCodeAt(0))], {type: 'audio/wav'}));
      }
      this.failed = false;
      this.enabled = true;
      if (this.playing) this.resume();
    } catch { this.fail(); }
    this.update();
  }
  resume() {
    if (this.done) return;
    this.blocked = false;
    if (!this.source) this.media.src = this.primer;
    this.playMedia();
    if (!this.request) this.loadStep();
  }
  playMedia() {
    const src = this.media.src;
    this.setRate(this.rate);
    this.media.play().then(() => {
      if (this.source === src) this.started = true;
    }).catch(error => {
      if (!this.enabled || !this.playing || this.media.src !== src || error.name === 'AbortError') return;
      if (error.name === 'NotAllowedError') {
        this.blocked = true;
        this.update();
      } else this.fail();
    });
  }
  setRate(rate) {
    this.rate = rate;
    if (this.media) {
      this.media.defaultPlaybackRate = rate;
      this.media.playbackRate = rate;
    }
  }
  setPlaying(playing) {
    this.playing = playing;
    if (!this.enabled) return;
    if (playing) this.resume();
    else this.media.pause();
    this.update();
  }
  step(index) {
    this.clearStep();
    this.index = index;
    if (this.enabled && this.playing && !this.blocked) this.loadStep();
  }
  async loadStep() {
    const request = this.request = new AbortController();
    try {
      const blob = await this.load(this.index, request.signal);
      if (request.signal.aborted) return;
      this.source = URL.createObjectURL(blob);
      this.media.src = this.source;
      if (this.playing && !this.blocked) this.playMedia();
    } catch {
      if (!request.signal.aborted) this.fail();
    }
  }
  clearStep() {
    this.request?.abort();
    this.request = null;
    if (this.media) {
      this.media.pause();
      this.media.removeAttribute('src');
      this.media.load();
    }
    if (this.source) URL.revokeObjectURL(this.source);
    this.source = null;
    this.started = false;
    this.done = false;
  }
  disable() {
    this.enabled = false;
    this.blocked = false;
    this.clearStep();
    this.update();
  }
  fail() {
    this.failed = true;
    this.disable();
  }
  close() {
    this.enabled = false;
    this.clearStep();
    if (this.primer) URL.revokeObjectURL(this.primer);
  }
}

class BoardReplay extends BoardScene {
  start(surface, snapshot, finish, focusControls, startWithSound, loadAudio, scenePlayer) {
    this.surface = surface;
    this.snapshot = snapshot;
    this.scenePlayer = scenePlayer;
    if (!scenePlayer) this.prepareDrawing(snapshot);
    this.animations = [];
    this.finish = finish;
    this.setAttribute('role', 'group');
    this.setAttribute('aria-label', '画板绘制过程回放');
    const controls = document.createElement('div');
    controls.className = 'board-strip';
    this.progress = document.createElement('div');
    this.progress.className = 'board-step-progress';
    this.position = document.createElement('span');
    this.position.className = 'board-step-count';
    this.caption = document.createElement('output');
    this.caption.className = 'board-replay-caption';
    this.caption.hidden = true;
    this.previous = button('上一步', 'chevron-left', () => this.seek(this.index - 1));
    this.toggle = button('暂停', 'pause', () => this.togglePlaying());
    this.toggle.classList.add('board-play');
    this.next = button('下一步', 'chevron-right', () => this.seek(this.index + 1));
    const exit = button('返回最新版', 'x', finish);
    exit.classList.add('board-replay-exit');
    const options = document.createElement('div');
    options.className = 'board-replay-options';
    const more = button('更多播放设置', 'ellipsis-vertical', () => {
      more.setAttribute('aria-expanded', String(controls.toggleAttribute('data-more')));
    });
    more.classList.add('board-replay-more');
    more.setAttribute('aria-expanded', 'false');
    this.onkeydown = event => {
      if (event.key !== 'Escape' || !controls.hasAttribute('data-more') || !more.checkVisibility()) return;
      event.preventDefault();
      event.stopPropagation();
      more.click();
      more.focus({preventScroll: true});
    };
    this.rate = Number(document.documentElement.dataset.boardPlaybackRate ?? 1);
    const narrated = snapshot.steps.some(step => step.caption?.trim());
    this.narration = new StepNarration(loadAudio, () => this.updateSound(), this.rate);
    // Cycle in place so no menu can open over the drawing.
    const rates = [1, 1.25, 1.5, 2];
    const speed = document.createElement('button');
    speed.type = 'button';
    speed.className = 'board-speed';
    const showRate = () => {
      speed.textContent = this.rate + '×';
      speed.setAttribute('aria-label', '本次回放速度 ' + speed.textContent + '，点击切换倍速');
    };
    showRate();
    speed.onclick = () => {
      this.rate = rates[(rates.indexOf(this.rate) + 1) % rates.length];
      this.narration.setRate(this.rate);
      showRate();
    };
    this.soundButton = button('听讲解', 'volume-off', () => {
      if (this.narration.enabled && !this.narration.blocked) this.narration.disable();
      else this.narration.enable();
    });
    this.soundButton.classList.add('board-sound-toggle');
    this.soundButton.hidden = !narrated;
    const captions = button('显示字幕', 'message-square-text', () => {
      this.caption.hidden = !this.caption.hidden;
      captions.setAttribute('aria-pressed', String(!this.caption.hidden));
      captions.setAttribute('aria-label', this.caption.hidden ? '显示字幕' : '收起字幕');
    });
    captions.classList.add('board-caption-toggle');
    captions.setAttribute('aria-pressed', 'false');
    captions.hidden = !narrated;
    options.append(speed, this.soundButton, captions);
    // The last slot is also where the editor puts Play, even when the settings fold away.
    controls.append(this.progress, exit, more, options, this.previous, this.position, this.next, this.toggle);
    this.append(controls, this.caption);
    this.index = 0;
    this.elapsed = 0;
    this.playing = true;
    if (scenePlayer) this.showStep();
    else this.startDrawing(snapshot);
    if (narrated && startWithSound) this.narration.enable();
    else this.updateSound();
    this.schedule();
    if (focusControls) this.toggle.focus({preventScroll: true});
  }

  prepareDrawing(snapshot) {
    this.geometry = new Geometry().load(snapshot.document.geometry);
    this.measureKinds = new Map(snapshot.document.geometry.nodes.filter(n =>
      ['angle','rightAngle','equalAngles','length','ratio','ticks','arrows'].includes(n.type)).map(n => [n.id,n.type]));
    this.inkBounds = snapshot.steps.some(s => s.ink) ? inkBounds(snapshot.document, snapshot.steps) : null;
    this.armRules = new Map(snapshot.steps.flatMap(s => Object.entries(s.ink?.rules ?? {}).filter(([, rule]) => rule.arms)));
    this.stillValues = this.geometry.evaluate();
    this.coincidences = new Map(snapshot.steps.flatMap(s => Object.entries(s.coincidences ?? {})));
    const geometricIds = new Set(snapshot.document.geometry.nodes.map(n => n.id));
    this.requiredGeometry = new Map();
    if (this.inkBounds) {
      for (const mark of snapshot.document.marks) if (mark.references?.length) this.requiredGeometry.set(mark.id, mark.references);
      for (const step of snapshot.steps) for (const [id, items] of Object.entries(step.requires ?? {})) {
        const required = items.map(item => item.contact ?? item).filter(key => geometricIds.has(key));
        this.requiredGeometry.set(id, [...(this.requiredGeometry.get(id) ?? []), ...required]);
      }
    }
    const geometryById = new Map(snapshot.document.geometry.nodes.map(node => [node.id, node]));
    const terms = new Map(snapshot.document.marks.filter(m => m.references).map(m => [m.id, m.references]));
    this.guideIds = snapshot.document.geometry.nodes.filter(n => n.auxiliary).map(n => n.id);
    this.effectSteps = snapshot.steps.map(step => {
      const states = new Map();
      for (const effect of step.effects ?? [])
        for (const id of effect.targets) states.set(id, effect);
      for (const [id, effect] of [...states]) if (effect.highlight)
        for (const target of terms.get(id) ?? [])
          states.set(target, {...states.get(target), highlight: true});
      // Length and ratio values annotate segments that already have their own drawing layers.
      for (const [id, effect] of [...states]) {
        const measurement = geometryById.get(id);
        if (!effect.highlight || effect.emphasis === 'value' || !['length','ratio'].includes(measurement?.type)) continue;
        for (const segment of measurement.parents)
          states.set(segment, {...states.get(segment), highlight: true});
      }
      return states;
    });
    this.prepareMotionAndFraming(snapshot, geometryById);
  }

  startDrawing(snapshot) {
    const fonts = new Set(snapshot.document.marks.filter(m => m.writing).map(m => m.writing.font));
    if (fonts.size) {
      this.loadingWriting = true;
      Promise.all([...fonts].map(prepareWriting)).then(results => { this.penData = results[0][0]; })
        .catch(() => {}).finally(() => { this.loadingWriting = false; });
    }
    this.reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.redraw();
    this.observer = new ResizeObserver(() => this.redraw());
    this.observer.observe(this.surface);
    this.fontsChanged = () => { this.labelFrame = null; this.paint(); };
    document.fonts.addEventListener('loadingdone', this.fontsChanged);
  }

  prepareMotionAndFraming(snapshot, geometryById) {
    this.frameBounds = [];
    const introduced = new Set(), framedMarks = new Set();
    const owners = markOwners(snapshot.document.bodies);
    let frameValues = this.stillValues;
    const state = new Map();
    this.foldSteps = snapshot.steps.map(step => {
      const folds = new Map();
      for (const fold of step.folds ?? []) for (const id of fold.targets) folds.set(id, fold);
      return folds;
    });
    this.motionSteps = snapshot.steps.map((step, index) => {
      const changes = (step.motion ?? []).map(({id, startMs, endMs, pace, ...to}) =>
        ({id, startMs, endMs, pace, to, from: state.get(id) ?? geometryById.get(id)}));
      const folds = this.foldSteps[index];
      const moving = changes.length || folds.size;
      const duration = step.durationMs ?? defaultStepDuration(step);
      const transition = Math.min(step.transitionMs ?? 320, duration);
      const guides = new Set(step.guides), starts = revealTimes(step, duration);
      const effects = this.effectSteps[index], previous = this.effectSteps[index - 1];
      for (const id of step.objects) introduced.add(id);
      // Use one stable camera for the replay. Only reserve space for a pose
      // while its object is on screen, including the visible part of a fade.
      const times = new Set(moving ? motionSampleTimes([...changes, ...(step.folds ?? [])], transition) : []);
      times.add(duration);
      if (moving) times.add(transition);
      for (const time of [...times].sort((a, b) => a - b)) {
        if (moving) {
          applyGeometryFrame(changes, folds, time, transition, state);
          frameValues = this.geometry.evaluate(state);
        }
        const visible = id => {
          if (!introduced.has(id) || time < (starts.get(id) ?? 0)) return false;
          if (geometryById.get(id)?.auxiliary && (!guides.has(id) || time < (step.ink?.guideAt?.[id] ?? 0))) return false;
          if (effects.get(id)?.opacity === 0 && (time >= transition || previous?.get(id)?.opacity === 0)) return false;
          if (this.requiredGeometry.get(id)?.some(key => !frameValues.get(key))) return false;
          const pair = this.coincidences.get(id);
          return !pair || coincide(frameValues.get(pair[0]), frameValues.get(pair[1]), this.inkBounds);
        };
        this.frameBounds.push(...geometryBounds(frameValues, visible));
        for (const mark of snapshot.document.marks) if (!framedMarks.has(mark.id) && visible(mark.id)) {
          if (owners.has(mark.id)) {
            this.frameBounds.push(...attachedExtent(mark, bodyPose(owners.get(mark.id), frameValues)));
            continue;
          }
          framedMarks.add(mark.id);
          if (mark.type === 'connector') { framedMarks.add(mark.from); framedMarks.add(mark.to); }
        }
      }
      return changes;
    });
    this.frameMarks = snapshot.document.marks.filter(mark => framedMarks.has(mark.id));
    const moving = new Set(state.keys());
    this.movingNodes = snapshot.document.geometry.nodes.filter(node => {
      if (!moving.has(node.id) && !node.parents.some(id => moving.has(id))) return false;
      moving.add(node.id);
      return true;
    });
  }

  disconnectedCallback() {
    cancelAnimationFrame(this.frame);
    for (const animation of this.animations ?? []) animation.cancel();
    this.scenePlayer?.close();
    this.observer?.disconnect();
    if (this.fontsChanged) document.fonts.removeEventListener('loadingdone', this.fontsChanged);
    this.labelKey?.remove();
    this.narration?.close();
    this.playing = false;
  }

  updateSound() {
    const {enabled, blocked, failed} = this.narration;
    const audible = Boolean(enabled && !blocked);
    const label = failed ? '讲解加载失败，点击重试' : audible ? '关闭讲解' : '听讲解';
    this.soundButton.setAttribute('aria-label', label);
    this.soundButton.setAttribute('aria-pressed', String(audible));
    this.soundButton.replaceChildren(LoomIcons.create(audible ? 'volume-2' : 'volume-off'));
    this.toggleAttribute('data-sound-prompt', Boolean(blocked || failed));
  }

  geometryShape(node, value, selected) {
    const shape = super.geometryShape(node, value, selected), rule = this.armRules.get(node.id);
    if (!shape || !rule) return shape;
    const result = svg('g', {class: 'angle-result'});
    result.append(...shape.children);
    for (const [a, b] of rule.arms) {
      const values = this.frameValues ?? this.stillValues, start = values.get(a), tip = values.get(b);
      if (!start || !tip) continue;
      const [x1, y1] = this.screen([start.x, start.y]), [x2, y2] = this.screen([tip.x, tip.y]);
      shape.append(svg('line', {class: 'angle-support', x1, y1, x2, y2, pathLength: 1}));
    }
    shape.append(result);
    return shape;
  }

  redraw() {
    if (!this.isConnected || !this.surface.clientWidth || !this.surface.clientHeight) return;
    // Reserve space for the toolbar and point labels. On short boards move the
    // drawing down instead of spending more than half its height on margins.
    const toolbar = this.closest('.board-command-items'), height = this.surface.clientHeight;
    const top = toolbar ? Math.min(height / 3, toolbar.offsetHeight + 44) : 31;
    const margin = Math.min(top, height / 4);
    this.fitDocument(this.snapshot.document, this.frameBounds, this.frameMarks, margin);
    this.center[1] += (top - margin) / this.scale;
    this.frameValues = this.stillValues;
    this.renderDocument(this.snapshot.document, undefined, null, true, !!this.movingNodes.length);
    this.labelFrame = null;
    const nodes = new Map([...this.surface.children].map(node => [node.dataset.object, node]));
    this.nodes = nodes;
    this.groups = this.snapshot.steps.map(step => step.objects.map(id => nodes.get(id)).filter(Boolean));
    this.timelines = this.snapshot.steps.map(step => step.tracks?.map(track =>
      ({...track, nodes: track.objects.map(id => nodes.get(id))})));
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
    const written = this.groups?.[this.index]?.filter(node => node.writing);
    if (step.durationMs === undefined && written?.length) {
      const longest = Math.max(...written.map(node => node.writing.count));
      return Math.max(2200, Math.min(120000, longest * step.objects.length * 1150 + 700));
    }
    return step.durationMs ?? defaultStepDuration(step);
  }

  get drawingDuration() {
    const step = this.snapshot.steps[this.index];
    if (step.ink) return step.ink.endMs;
    const tracks = step.tracks;
    if (tracks) return Math.max(...tracks.map(track => track.endMs));
    return orderedDrawingDuration(this.duration);
  }

  get transitionDuration() {
    return Math.min(this.snapshot.steps[this.index].transitionMs ?? 320, this.duration);
  }

  get motionDuration() {
    const step = this.snapshot.steps[this.index];
    return Math.max(this.transitionDuration, ...(step.motion ?? []).map(a => a.endMs ?? 0),
      ...(step.folds ?? []).map(a => a.endMs ?? 0));
  }

  prepareEffects() {
    for (const animation of this.animations) animation.cancel();
    this.animations = [];
    for (const layer of this.effectLayers.values()) {
      layer.removeAttribute('style');
      delete layer.dataset.measureEmphasis;
    }
    const before = this.effectSteps[this.index - 1] ?? new Map();
    const after = this.effectSteps[this.index];
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      const layer = this.effectLayers.get(id);
      if (!layer) continue;
      const kind = this.measureKinds.get(id);
      anchorEffect(layer, this.nodes.get(id));
      const effect = state => {
        const frame = effectFrame(state);
        if (kind) frame.filter = 'none';
        if (['angle','rightAngle','equalAngles'].includes(kind)) frame.transform = 'none';
        return frame;
      };
      if (kind && after.get(id)?.highlight) layer.dataset.measureEmphasis = after.get(id).emphasis ?? 'geometry';
      else delete layer.dataset.measureEmphasis;
      const end = effect(after.get(id));
      if (after.has(id)) Object.assign(layer.style, end);
      const animation = layer.animate([effect(before.get(id)), end], {
        duration: Math.max(1, this.transitionDuration), easing: 'ease-in-out',
      });
      // Only the replay clock advances these animations, including after a pause, seek or resize.
      animation.pause();
      this.animations.push(animation);
    }
  }

  showStep() {
    if (!this.scenePlayer) this.showDrawingStep();
    const steps = this.snapshot.steps;
    const caption = steps[this.index].caption;
    this.position.textContent = (this.index + 1) + ' / ' + steps.length;
    this.caption.textContent = caption ?? '';
    this.caption.scrollTop = 0;
    const focused = document.activeElement;
    this.previous.disabled = this.index === 0;
    this.next.disabled = this.index === this.snapshot.steps.length - 1;
    if ((focused === this.previous || focused === this.next) && focused.disabled)
      this.toggle.focus({preventScroll: true});
    this.paint();
    this.labelToggle();
  }

  showDrawingStep() {
    this.prepareEffects();
    const guides = this.snapshot.steps[this.index].guides ?? [];
    for (const id of this.guideIds) {
      const node = this.nodes.get(id);
      if (node) node.style.display = guides.includes(id) ? '' : 'none';
    }
    this.motionState = new Map();
    for (let n = 0; n < this.index && this.movingNodes.length; n++)
      for (const change of this.motionSteps[n]) motionFrame(change, 1, this.motionState);
    this.labelFrame = null;
    this.layoutTransition = [...(this.snapshot.steps[this.index-1]?.effects ?? []), ...(this.snapshot.steps[this.index].effects ?? [])]
      .some(e => e.scale !== undefined || e.rotate !== undefined || e.opacity !== undefined);
    this.motionEnd = this.motionDuration;
    this.motionProgress = null;
    this.groups.forEach((group, index) => {
      for (const node of group) {
        node.style.visibility = index > this.index ? 'hidden' : '';
        node.style.removeProperty('opacity');
        node.removeAttribute('data-tracing');
        if (node.writing && index !== this.index) paintWriting(node, index < this.index ? 1 : 0, this.penData);
        if (index < this.index && this.armRules.has(node.dataset.object)) this.paintArms(node, 1, true);
        if (index < this.index && node.matches('.board-foot-construction')) this.paintFoot(node, {extension: 1, perpendicular: 1, showPoint: true});
      }
    });
  }

  paint() {
    const fraction = Math.min(1, this.elapsed / this.duration);
    this.progress.style.transform = 'scaleX(' + ((this.index + fraction) / this.snapshot.steps.length) + ')';
    if (this.scenePlayer) return this.scenePlayer.paint(this.snapshot.steps[this.index], this.elapsed);
    if (this.movingNodes.length) this.paintGeometry();
    const frame = this.frameValues ?? this.stillValues;
    for (const [id, deps] of this.requiredGeometry) this.nodes.get(id)?.toggleAttribute('data-missing-geometry', deps.some(key => !frame.get(key)));
    for (const [id, [a, b]] of this.coincidences) {
      const layer = this.nodes.get(id);
      if (!layer) continue;
      const show = coincide(frame.get(a), frame.get(b), this.inkBounds);
      layer.toggleAttribute('data-apart', !show);
    }
    for (const animation of this.animations) {
      const time = this.reducedMotion || !this.transitionDuration ? Math.max(1, this.transitionDuration) :
        Math.min(this.elapsed, this.transitionDuration);
      if (animation.currentTime !== time) animation.currentTime = time;
    }
    const step = this.snapshot.steps[this.index];
    for (const [id, at] of Object.entries(step.ink?.guideAt ?? {})) {
      const node = this.nodes.get(id);
      if (node) node.style.visibility = this.elapsed >= at ? '' : 'hidden';
    }
    const draw = (node, progressAt, fade) => {
      const rule = step.ink?.rules[node.dataset.object];
      if (rule?.arms) {
        const p = Math.max(0, Math.min(1, (this.elapsed - rule.startMs) / (rule.atMs - rule.startMs)));
        node.style.visibility = this.elapsed < rule.startMs ? 'hidden' : '';
        this.paintArms(node, p, this.elapsed >= rule.atMs);
      } else if (rule?.atMs !== undefined) this.paintObject(node, this.elapsed >= rule.atMs ? 1 : 0, false);
      else this.paintObject(node, progressAt(this.elapsed - (rule?.delayMs ?? 0)), fade);
    };
    const timeline = this.timelines[this.index];
    if (timeline) {
      for (const {nodes, startMs, endMs, pace, reveal, construction} of timeline) {
        if (construction) {
          const node = nodes[0];
          if (node) this.paintFoot(node, footFrame(construction, this.elapsed, !!node.querySelector('.foot-extension')));
          continue;
        }
        const fade = reveal === 'fade';
        nodes.forEach((node, i) => {
          if (node) draw(node, time => {
            const progress = pacedProgress((time - startMs) / (endMs - startMs), pace);
            return fade ? progress : progress * nodes.length - i;
          }, fade);
        });
      }
    } else {
      const group = this.groups[this.index];
      const duration = step.ink?.drawingMs ?? this.drawingDuration;
      if (step.ink) step.objects.forEach((id, i) => {
        const node = this.nodes.get(id);
        if (node) draw(node, t => t / duration * step.objects.length - i, false);
      });
      else group.forEach((node, i) => draw(node, t => t / duration * group.length - i, false));
    }
    if (this.labelNodes.size) {
      // Reserve each stroke as soon as it starts. On stationary holds the placement stays put.
      const visible = this.groups[this.index].map(n => [n.style.visibility,n.style.opacity === '0',
        n.getAttribute('data-apart'),n.querySelector('.board-point')?.style.display,
        n.querySelector('.foot-extension')?.style.display, n.querySelector('.foot-perpendicular')?.style.display,
        n.querySelector('.angle-support')?.style.visibility, n.querySelector('.angle-result')?.style.visibility].join('/')).join('|');
      const guideVisibility = Object.values(step.ink?.guideAt ?? {}).map(at => this.elapsed >= at).join('/');
      const stamp = [this.motionProgress, this.layoutTransition ? Math.min(this.elapsed,this.transitionDuration) : 0,
        guideVisibility, visible].join(':');
      if (this.labelFrame !== stamp) { this.layoutLabels(); this.labelFrame = stamp; }
    }
  }

  paintArms(node, progress, finished) {
    for (const line of node.querySelectorAll('.angle-support')) {
      line.style.visibility = progress === 0 ? 'hidden' : '';
      line.style.strokeDasharray = progress < 1 ? '1 2' : '';
      line.style.strokeDashoffset = progress < 1 ? String(1 - progress) : '';
    }
    const result = node.querySelector('.angle-result');
    if (result) result.style.visibility = finished ? '' : 'hidden';
  }

  paintFoot(node, frame) {
    node.style.visibility = '';
    for (const role of ['extension', 'perpendicular']) {
      const line = node.querySelector('.foot-' + role);
      if (!line) continue;
      const progress = frame[role];
      // In reduced motion each pen appears complete at contact, on the same clock as D.
      line.style.display = (this.reducedMotion ? progress < 1 : progress === 0) ? 'none' : '';
      line.style.strokeDasharray = progress < 1 ? '1 2' : '';
      line.style.strokeDashoffset = progress < 1 ? String(1 - progress) : '';
    }
    const result = node.querySelector('.board-point');
    if (result) result.style.display = frame.showPoint ? '' : 'none';
  }

  paintObject(node, progress, fade) {
    const ink = this.reducedMotion && progress > 0 ? 1 : Math.max(0, Math.min(1, progress));
    const partial = ink > 0 && ink < 1;
    node.style.visibility = ink === 0 ? 'hidden' : '';
    node.toggleAttribute('data-tracing', partial && !fade);
    if (fade) node.style.opacity = partial ? String(ink) : '';
    if (node.writing) paintWriting(node, fade && ink > 0 ? 1 : ink, this.penData);
    if (partial && !fade) {
      node.style.setProperty('--remaining', 1 - ink);
      node.style.setProperty('--point-opacity', Math.min(1, ink * 3));
      node.style.setProperty('--detail-opacity', Math.max(0, (ink - 0.7) / 0.3));
    }
  }

  paintGeometry() {
    const changes = this.motionSteps[this.index];
    const folds = this.foldSteps[this.index];
    const time = changes.length || folds.size ? Math.min(this.elapsed, this.motionEnd) : 0;
    if (time === this.motionProgress) return;
    this.motionProgress = time;
    applyGeometryFrame(changes, folds, time, this.transitionDuration, this.motionState, this.reducedMotion);
    const values = this.frameValues = this.geometry.evaluate(this.motionState);
    for (const node of this.movingNodes) {
      const layer = this.nodes.get(node.id);
      const shape = this.geometryShape(node, values.get(node.id));
      layer.setAttribute('class', shape?.getAttribute('class') ?? '');
      layer.replaceChildren(...(shape ? [...shape.children] : []));
      if (this.effectLayers.has(node.id)) anchorEffect(this.effectLayers.get(node.id), layer);
      const ink = layer.querySelector('.board-curve > :nth-child(2)');
      if (ink && layer.style.display !== 'none') ink.style.setProperty('--ink-length', ink.getTotalLength() + 'px');
    }
    this.poseBodies(this.snapshot.document, values);
  }

  seek(index) {
    cancelAnimationFrame(this.frame);
    this.playing = false;
    this.narration.setPlaying(false);
    this.narration.step(index);
    this.labelPlacements?.clear();
    this.index = index;
    this.elapsed = this.scenePlayer ? this.duration : Math.max(this.drawingDuration, this.motionDuration);
    this.showStep();
  }

  labelToggle() {
    const label = this.playing ? '暂停' : '继续播放';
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
      if ((!this.scenePlayer && !this.groups) || this.loadingWriting || (this.narration.waiting && !this.narration.started)) {
        last = now;
        this.frame = requestAnimationFrame(tick);
        return;
      }
      this.elapsed += Math.min(100, now - last) * this.rate;
      last = now;
      this.paint();
      if (this.elapsed >= this.duration && !this.narration.waiting) {
        if (this.index === this.snapshot.steps.length - 1) {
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
