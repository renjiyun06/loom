"use strict";

globalThis.LoomVoicePlayer = (() => {
  const legacyMedia = new Map();
  const visible = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      const media = legacyMedia.get(target);
      if (media && isIntersecting) {
        visible.unobserve(target);
        legacyMedia.delete(target);
        media.preload = "metadata";
      }
    }
  });

  function clock(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = String(Math.floor(seconds / 60) % 60);
    const tail = String(seconds % 60).padStart(2, "0");
    return (hours ? hours + ":" + minutes.padStart(2, "0") : minutes) + ":" + tail;
  }

  function create() {
    const element = document.getElementById("voicePlayerTemplate").content.firstElementChild.cloneNode(true);
    const find = selector => element.querySelector(selector);
    const media = find("audio");
    const play = find(".voice-play");
    const seek = find(".voice-seek");
    const time = find(".message-voice-time");
    const toggle = find(".voice-options-toggle");
    const options = find(".voice-options");
    const volume = find(".voice-volume");
    const mute = find(".voice-mute");
    const speed = find(".voice-speed");
    const download = find(".voice-download");
    const error = find(".voice-error");
    let latestSource = "";
    let savedDuration = 0;
    let mediaDuration = 0;
    let pendingSeek = null;
    let disposed = false;

    function syncClock() {
      const duration = savedDuration || mediaDuration;
      const end = Math.max(1, Math.round(duration));
      const elapsed = pendingSeek ?? media.currentTime;
      const seconds = duration ? Math.min(end, Math.floor(elapsed)) : Math.floor(elapsed);
      const display = clock(media.ended && duration && pendingSeek === null ? end : seconds) + " / " + (duration ? clock(end) : "—");
      if (time.textContent !== display) time.textContent = display;
      seek.disabled = !duration || !latestSource;
      seek.max = String(duration);
      seek.value = String(elapsed);
      seek.style.setProperty("--range-fill", (duration ? 100 * seek.valueAsNumber / duration : 0) + "%");
      seek.setAttribute("aria-valuetext", display);
      const playing = !media.paused && !media.ended;
      element.dataset.playing = String(playing);
      play.setAttribute("aria-label", playing ? "暂停播放" : "播放原始录音");
    }

    function applySeek() {
      if (pendingSeek === null || media.readyState < media.HAVE_METADATA || media.currentSrc !== media.src) return;
      const position = pendingSeek;
      pendingSeek = null;
      media.currentTime = Number.isFinite(media.duration) ? Math.min(position, media.duration) : position;
    }

    function readMetadata() {
      if (disposed || !latestSource || media.currentSrc !== media.src) return;
      if (Number.isFinite(media.duration) && media.duration > 0) mediaDuration = media.duration;
      applySeek();
      syncClock();
    }

    function useLatestSource() {
      if ((media.getAttribute("src") || "") === latestSource) return;
      const position = pendingSeek ?? (media.ended ? 0 : media.currentTime);
      pendingSeek = latestSource && position > 0 ? position : null;
      media.preload = "none";
      error.hidden = true;
      if (latestSource) media.src = latestSource;
      else {
        media.removeAttribute("src");
        media.load();
      }
    }

    function setOptions(open) {
      options.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
    }

    function showError() {
      if (disposed || !latestSource) return;
      error.textContent = "无法播放录音，请重试。";
      error.hidden = false;
      syncClock();
    }

    play.addEventListener("click", async () => {
      if (!media.paused) {
        media.pause();
        return;
      }
      useLatestSource();
      error.hidden = true;
      if (media.error) media.load();
      try {
        await media.play();
      } catch (reason) {
        if (reason.name !== "AbortError") showError();
      }
    });
    seek.addEventListener("input", () => {
      pendingSeek = Number(seek.value);
      if (media.readyState < media.HAVE_METADATA) {
        if (media.preload === "none") media.preload = "metadata";
      } else applySeek();
      syncClock();
    });
    for (const event of ["timeupdate", "play", "pause", "ended", "seeking", "seeked", "emptied"]) {
      media.addEventListener(event, syncClock);
    }
    media.addEventListener("loadedmetadata", readMetadata);
    media.addEventListener("durationchange", readMetadata);
    media.addEventListener("error", () => { if (media.error) showError(); });
    toggle.addEventListener("click", () => setOptions(options.hidden));
    element.addEventListener("keydown", event => {
      if (event.key === "Escape" && !options.hidden) {
        setOptions(false);
        toggle.focus();
        event.stopPropagation();
      }
    });
    volume.addEventListener("input", () => {
      media.volume = Number(volume.value);
      media.muted = false;
    });
    mute.addEventListener("click", () => { media.muted = !media.muted; });
    media.addEventListener("volumechange", () => {
      volume.value = String(media.muted ? 0 : media.volume);
      volume.style.setProperty("--range-fill", (100 * volume.valueAsNumber) + "%");
      mute.setAttribute("aria-pressed", String(media.muted));
    });
    speed.addEventListener("change", () => {
      media.defaultPlaybackRate = media.playbackRate = Number(speed.value);
    });

    function stopObserving() {
      if (legacyMedia.delete(element)) visible.unobserve(element);
    }

    function update(source, duration) {
      latestSource = source;
      savedDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
      // Public links rotate. An active stream can finish using the link it opened.
      if (!source || (media.paused && !media.ended) || media.error) useLatestSource();
      if (source) download.setAttribute("href", source);
      else download.removeAttribute("href");
      play.disabled = toggle.disabled = !source;
      if (!source) setOptions(false);
      if (source && !savedDuration && !mediaDuration && media.preload === "none") {
        legacyMedia.set(element, media);
        visible.observe(element);
      } else stopObserving();
      syncClock();
    }

    function dispose() {
      disposed = true;
      stopObserving();
      media.pause();
      if (media.hasAttribute("src")) {
        media.removeAttribute("src");
        media.load();
      }
      element.remove();
    }
    return {element, update, dispose};
  }

  return {create};
})();
