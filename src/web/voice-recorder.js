"use strict";

// Chat and board notes share the input devices, volume display and pause
// semantics. The caller alone decides where a confirmed recording goes.
globalThis.LoomVoiceRecorder = (() => {
  const template = document.getElementById("recordingStrip").cloneNode(true);
  function controls() {
    const strip = template.cloneNode(true);
    const [cancel, toggle, confirm] = strip.querySelectorAll("button");
    const [pause, resume] = toggle.querySelectorAll("svg");
    strip.removeAttribute("id");
    strip.querySelectorAll("[id]").forEach(node => node.removeAttribute("id"));
    strip.hidden = false;
    return {strip, cancel, toggle, confirm, pause, resume};
  }

  function prepare(draft) {
    // Resume Web Audio while the click can still grant permission to use it on iOS.
    const AudioContext = window.AudioContext ?? window.webkitAudioContext;
    if (AudioContext) {
      try {
        draft.audioContext = new AudioContext();
        draft.audioContext.resume().catch(() => {});
      } catch {}
    }
  }

  function create(stream) {
    const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"]
      .find((type) => MediaRecorder.isTypeSupported?.(type));
    return new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  }

  function togglePause(recording) {
    if (recording.phase === "paused") {
      recording.recorder.resume();
      recording.phase = "recording";
    } else {
      recording.recorder.pause();
      recording.phase = "paused";
    }
  }

  function releaseStream(stream) {
    stream?.getTracks().forEach((track) => track.stop());
  }

  function releaseRecordingDevices(draft) {
    window.clearInterval(draft.meterTimer);
    releaseStream(draft.stream);
    if (draft.audioContext && draft.audioContext.state !== "closed") draft.audioContext.close().catch(() => {});
    draft.stream = undefined;
    draft.audioContext = undefined;
  }

  function drawWaveform(waveBars, waveHistory) {
    const dense = waveBars.length > waveHistory.length;
    for (const [index, bar] of waveBars.entries()) {
      // Interpolate the same volume history across the available desktop columns.
      const position = index * (waveHistory.length - 1) / (waveBars.length - 1);
      const left = Math.floor(position), right = Math.ceil(position);
      const level = waveHistory[left] + (waveHistory[right] - waveHistory[left]) * (position - left);
      const height = Math.round(3 + (dense ? 1.7 * Math.sqrt(level) : .17 * level));
      const transform = `scaleY(${height / 20})`;
      if (bar.style.transform !== transform) bar.style.transform = transform;
    }
  }

  function startMeter(draft, waveHistory, drawWaveform) {
    const context = draft.audioContext;
    if (!context) return;
    try {
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(draft.stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      draft.meterTimer = window.setInterval(() => {
        if (draft.phase !== "recording" || context.state !== "running") return;
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        waveHistory.copyWithin(0, 1);
        waveHistory[waveHistory.length - 1] = Math.min(100, Math.round(300 * Math.sqrt(energy / samples.length)));
        drawWaveform();
      }, 25);
    } catch {
      context.close().catch(() => {});
      draft.audioContext = undefined;
    }
  }

  return {controls, prepare, create, togglePause, releaseStream, release: releaseRecordingDevices,
    drawWaveform, startMeter};
})();
