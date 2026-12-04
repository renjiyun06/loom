import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import path from 'node:path';
import {root} from '../tools/paths.mjs';
import {chromiumPath} from '../tools/chromium.mjs';
import {openBrowserNetwork} from './browser-network.mjs';

export const viewport = {width: 1024, height: 576, deviceScaleFactor: 1};
export const mediaType = 'video/webm;codecs=vp8,opus';
const require = createRequire(path.join(root, 'runtime/mermaid/package.json'));

// This function runs only in the private capture page. Each source is selected
// while it is still our named blank tab, before navigating to the user's URL.
function setupCapture() {
  const sources = new Map(),
    recorders = new Map();
  const audio = new AudioContext({sampleRate: 48000});
  const mix = audio.createMediaStreamDestination();
  window.captureHost = {
    async attach(id) {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {displaySurface: 'browser', width: {ideal: 1024}, height: {ideal: 576}, frameRate: {ideal: 30, max: 30}},
        audio: {
          channelCount: 2,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: true
        },
        selfBrowserSurface: 'exclude',
        systemAudio: 'exclude',
        surfaceSwitching: 'exclude'
      });
      const track = stream.getVideoTracks()[0];
      if (track?.getSettings().displaySurface !== 'browser' || !stream.getAudioTracks().length) {
        stream.getTracks().forEach((t) => t.stop());
        throw Error('无法取得标签页的画面和声音。');
      }
      // Static documents need regular frames as well, or the audio and video
      // buffered ranges can stop overlapping and a viewer never gets its first frame.
      await track.applyConstraints({frameRate:{min:24,ideal:30,max:30}});
      const source = audio.createMediaStreamSource(stream);
      source.connect(mix);
      await audio.resume();
      sources.set(id, {stream, source});
    },
    detach(id) {
      const item = sources.get(id);
      if (!item) return;
      item.source.disconnect();
      item.stream.getTracks().forEach((t) => t.stop());
      sources.delete(id);
    },
    start(id, subscriber, mimeType) {
      const input = new MediaStream([...sources.get(id).stream.getVideoTracks(), ...mix.stream.getAudioTracks()]);
      const recorder = new MediaRecorder(input, {
        mimeType,
        videoBitsPerSecond: 2500000,
        audioBitsPerSecond: 128000,
        videoKeyFrameIntervalDuration: 800
      });
      let pending = Promise.resolve();
      let queued = 0;
      recorder.ondataavailable = ({data}) => {
        if (!data.size || !recorders.has(subscriber)) return;
        if (++queued > 32) {
          window.captureHost.stop(subscriber);
          window.sendChunk(subscriber, null);
          return;
        }
        pending = pending
          .then(async () => {
            if (!recorders.has(subscriber)) return;
            const encoded = await new Promise((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result.slice(reader.result.lastIndexOf(',') + 1));
              reader.onerror = reject;
              reader.readAsDataURL(data);
            });
            await window.sendChunk(subscriber, encoded);
          })
          .catch(() => window.captureHost.stop(subscriber))
          .finally(() => queued--);
      };
      recorder.onerror = () => window.sendChunk(subscriber, null);
      recorders.set(subscriber, recorder);
      recorder.start(100);
    },
    stop(subscriber) {
      const recorder = recorders.get(subscriber);
      recorders.delete(subscriber);
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    }
  };
}

export async function openBrowserCapture(profile, onLost, openNetwork = openBrowserNetwork) {
  const network = await openNetwork();
  const marker = 'Loom-' + randomUUID();
  const origin = 'https://' + randomUUID() + '.invalid';
  const subscribers = new Map();
  let browser;
  try {
    browser = await require('puppeteer-core').launch({
      executablePath: chromiumPath(),
      userDataDir: profile,
      headless: true,
      pipe: true,
      defaultViewport: viewport,
      ignoreDefaultArgs: ['--mute-audio'],
      timeout: 20000,
      protocolTimeout: 20000,
      args: [
        '--auto-select-tab-capture-source-by-title=' + marker,
        '--autoplay-policy=no-user-gesture-required',
        '--proxy-server=' + network.url,
        '--proxy-bypass-list=<-loopback>',
        '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-session-crashed-bubble'
      ]
    });
    browser.once('disconnected', () => {
      network.close();
      for (const {response} of subscribers.values()) response.destroy();
      subscribers.clear();
      onLost();
    });
    // A new blank target never inherits a restored site's handlers or bindings.
    const previous = await browser.pages(),
      host = await browser.newPage();
    await Promise.all(previous.map((page) => page.close()));
    await host.setRequestInterception(true);
    host.on('request', (request) => {
      const action =
        request.url() === origin + '/' && request.frame() === host.mainFrame()
          ? request.respond({contentType: 'text/html', body: '<!doctype html><title>Loom media</title>'})
          : request.abort();
      action.catch(() => {});
    });
    await host.goto(origin);
    const cdp = await host.createCDPSession();
    for (const name of ['display-capture', 'microphone', 'camera', 'geolocation', 'notifications', 'clipboard-read']) {
      await cdp.send('Browser.setPermission', {permission: {name}, setting: 'denied'}).catch((error) => {
        if (name === 'display-capture') throw error;
      });
    }
    await cdp.send('Browser.setPermission', {permission: {name: 'display-capture'}, origin, setting: 'granted'});
    await cdp.send('Browser.setDownloadBehavior', {behavior: 'deny'});
    await host.exposeFunction('sendChunk', (subscriber, encoded) => {
      const delivery = subscribers.get(subscriber);
      if (!delivery) return;
      const response = delivery.response;
      if (encoded === null || response.writableLength > 4 * 1024 * 1024) response.destroy();
      else if (!response.destroyed) response.write(Buffer.from(encoded, 'base64'));
    });
    await host.evaluate(setupCapture);
    return {
      async tab(id) {
        const page = await browser.newPage();
        try {
          await page.evaluate((title) => {
            document.title = title;
          }, marker);
          await host.evaluate((id) => window.captureHost.attach(id), id);
          await page.evaluate(() => {
            document.title = '新标签页';
          });
          await page.bringToFront();
          const client = await page.createCDPSession();
          await client.send('Page.setInterceptFileChooserDialog', {enabled: true});
          page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
          page.once('close', () => {
            for (const entry of subscribers.values()) if (entry.id === id) entry.response.destroy();
            host.evaluate((id) => window.captureHost.detach(id), id).catch(() => {});
          });
          return page;
        } catch (error) {
          await page.close().catch(() => {});
          throw error;
        }
      },
      async stream(id, response) {
        if (response.destroyed) return;
        if (subscribers.size >= 4) throw Error('同时观看的窗口已达上限。');
        const key = randomUUID();
        subscribers.set(key, {id, response});
        response.once('close', () => {
          subscribers.delete(key);
          host.evaluate((key) => window.captureHost.stop(key), key).catch(() => {});
        });
        response.setHeader('Content-Type', mediaType);
        response.setHeader('X-Accel-Buffering', 'no');
        try {
          await host.evaluate((id, key, type) => window.captureHost.start(id, key, type), id, key, mediaType);
        } catch (error) {
          subscribers.delete(key);
          throw error;
        }
        if (!response.destroyed) response.flushHeaders();
      },
      close: () => browser.close()
    };
  } catch (error) {
    if (browser) await browser.close().catch(() => {});
    network.close();
    throw error;
  }
}
