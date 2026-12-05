import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from '../tools/paths.mjs';
import {chromiumPath} from '../tools/chromium.mjs';
import {openBrowserNetwork} from './browser-network.mjs';

// Keep layout and pointer input in CSS pixels. Capture at 1.5x so small text survives encoding.
export const viewport = {width: 1024, height: 576, deviceScaleFactor: 1.5};
const captureSize = {
  width: viewport.width * viewport.deviceScaleFactor,
  height: viewport.height * viewport.deviceScaleFactor
};
export const mediaType = 'video/webm;codecs=vp8,opus';
const require = createRequire(path.join(root, 'runtime/mermaid/package.json'));

async function configurePeerOrigin(profile, origin) {
  const directory = path.join(profile, 'Default');
  await fs.mkdir(directory, {recursive: true});
  const file = path.join(directory, 'Preferences');
  const prefs = JSON.parse(await fs.readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '{}';
    throw error;
  }));
  // Only the private capture document may establish a direct LAN connection.
  prefs.webrtc = {...prefs.webrtc, ip_handling_policy: 'disable_non_proxied_udp',
    ip_handling_url: [{url: origin, handling: 'default'}], local_ips_allowed_urls: [origin]};
  const temporary = file + '.' + randomUUID();
  try {
    await fs.writeFile(temporary, JSON.stringify(prefs), {flag: 'wx'});
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, {force:true});
  }
}

// This function runs only in the private capture page. Each source is selected
// while it is still our named blank tab, before navigating to the user's URL.
function setupCapture(size) {
  const sources = new Map(),
    recorders = new Map(), peers = new Map();
  const audio = new AudioContext({sampleRate: 48000});
  const mix = audio.createMediaStreamDestination();
  const dimensions = {width: {ideal: size.width, max: size.width}, height: {ideal: size.height, max: size.height}};
  window.captureHost = {
    async attach(id) {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {displaySurface: 'browser', ...dimensions, frameRate: {ideal: 30, max: 30}},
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
      await track.applyConstraints({...dimensions, frameRate: {min: 24, ideal: 30, max: 30}});
      track.contentHint = 'detail';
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
    async answer(id, key, offer) {
      const pc = new RTCPeerConnection({iceServers: [], bundlePolicy: 'max-bundle'});
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      const cancelled = new Promise((_, reject) => controller.signal.addEventListener('abort',
        () => reject(Error('WebRTC 协商已结束。')), {once:true}));
      peers.set(key, {pc, controller});
      async function negotiate() {
        const input = new MediaStream([...sources.get(id).stream.getVideoTracks(), ...mix.stream.getAudioTracks()]);
        for (const track of input.getTracks()) pc.addTrack(track, input);
        pc.ondatachannel = ({channel}) => {
          if (channel.label !== 'input' || channel.id == null) return channel.close();
          channel.onmessage = ({data}) => {
            if (typeof data !== 'string' || data.length > 96000) return channel.close();
            window.peerInput(key, data).catch(() => channel.close());
          };
        };
        await pc.setRemoteDescription({type: 'offer', sdp: offer});
        await pc.setLocalDescription(await pc.createAnswer());
        const videoSender = pc.getSenders().find(sender => sender.track?.kind === 'video');
        const parameters = videoSender.getParameters();
        parameters.encodings[0].maxBitrate = 12_000_000;
        await videoSender.setParameters(parameters);
        if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
          const timer = setTimeout(resolve, 2000);
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
          };
        });
        const answer = pc.localDescription?.sdp;
        if (!answer?.includes('a=candidate:')) throw Error('没有可用的 WebRTC 直连地址。');
        return answer;
      }
      try {
        return await Promise.race([negotiate(), cancelled]);
      } catch (error) {
        window.captureHost.stop(key);
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    },
    start(id, subscriber, mimeType) {
      const input = new MediaStream([...sources.get(id).stream.getVideoTracks(), ...mix.stream.getAudioTracks()]);
      const recorder = new MediaRecorder(input, {
        mimeType,
        videoBitsPerSecond: 8_000_000,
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
      const peer = peers.get(subscriber);
      peer?.controller.abort();
      peer?.pc.close();
      peers.delete(subscriber);
      const recorder = recorders.get(subscriber);
      recorders.delete(subscriber);
      if (recorder && recorder.state !== 'inactive') recorder.stop();
    }
  };
}

export async function openBrowserCapture(profile, onLost, openNetwork = openBrowserNetwork, debuggingPort = 19222) {
  const network = await openNetwork();
  const marker = 'Loom-' + randomUUID();
  const origin = 'https://' + randomUUID() + '.invalid';
  const subscribers = new Map();
  let browser;
  try {
    await configurePeerOrigin(profile, origin);
    browser = await require('puppeteer-core').launch({
      executablePath: chromiumPath(),
      userDataDir: profile,
      headless: false,
      pipe: true,
      defaultViewport: viewport,
      ignoreDefaultArgs: ['--mute-audio', '--enable-automation'],
      timeout: 20000,
      protocolTimeout: 20000,
      args: [
        // Keep Loom's lifetime pipe, and allow the local agent to attach separately.
        '--remote-debugging-pipe',
        '--remote-debugging-port=' + debuggingPort,
        '--remote-debugging-address=127.0.0.1',
        `--window-size=${viewport.width},${viewport.height + 128}`,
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
    // Chrome's history origin can read the favicon selected and decoded by Chrome itself.
    const icons = await browser.newPage();
    await icons.setJavaScriptEnabled(false);
    await icons.goto('chrome://history/');
    await host.setRequestInterception(true);
    host.on('request', (request) => {
      const action =
        request.url() === origin + '/' && request.frame() === host.mainFrame()
          ? request.respond({contentType: 'text/html', body: '<!doctype html><title>Loom media</title>'})
          : request.abort();
      action.catch(() => {});
    });
    await host.goto(origin);
    // A fixed port may belong to another process. Only share the endpoint that
    // lists the private capture page created by this launch.
    const debugHost = '127.0.0.1:' + debuggingPort;
    const readDebugInfo = async route => {
      const response = await fetch('http://' + debugHost + route, {redirect: 'error', signal: AbortSignal.timeout(3000)});
      if (!response.ok) throw Error('无法读取后台 Chrome 调试端口 ' + debuggingPort + '。');
      return response.json();
    };
    const [version, targets] = await Promise.all([readDebugInfo('/json/version'), readDebugInfo('/json/list')]);
    const endpoint = new URL(version.webSocketDebuggerUrl);
    if (endpoint.origin !== 'ws://' + debugHost || !/^\/devtools\/browser\/[\da-f-]+$/i.test(endpoint.pathname) ||
        !targets.some(target => target.type === 'page' && target.url === origin + '/'))
      throw Error('本机调试端口 ' + debuggingPort + ' 未连接到本次启动的 Business 浏览器。');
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
    await host.exposeFunction('peerInput', (key, json) => {
      const entry = subscribers.get(key);
      if (!entry?.input || entry.response.destroyed || entry.pending >= 128) throw Error('输入通道忙或已关闭。');
      const events = JSON.parse(json);
      entry.pending++;
      const next = entry.tail.then(() => {
        if (!entry.response.destroyed) return entry.input({id: entry.id, events});
      });
      entry.tail = next.catch(() => {}).finally(() => { entry.pending--; });
      return next;
    });
    await host.evaluate(setupCapture, captureSize);
    return {
      favicon(url) {
        return icons.evaluate(async address => {
          const image = new Image();
          // Chrome can replace the icon while the document URL stays the same.
          image.src = 'chrome://favicon2/?size=32&scaleFactor=1x&pageUrl=' + encodeURIComponent(address) + '&t=' + Date.now();
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 32;
          canvas.getContext('2d').drawImage(image, 0, 0, 32, 32);
          return canvas.toDataURL('image/png');
        }, url);
      },
      async agentTarget(page) {
        const session = await page.createCDPSession();
        try {
          const {targetInfo} = await session.send('Target.getTargetInfo');
          return {endpoint: endpoint.href, targetId: targetInfo.targetId};
        } finally {
          await session.detach();
        }
      },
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
      async stream(id, response, offer, input) {
        if (response.destroyed) return;
        if (subscribers.size >= 4) throw Error('同时观看的窗口已达上限。');
        const key = randomUUID();
        subscribers.set(key, {id, response, input, pending: 0, tail: Promise.resolve()});
        let heartbeat;
        response.once('close', () => {
          clearInterval(heartbeat);
          subscribers.delete(key);
          host.evaluate((key) => window.captureHost.stop(key), key).catch(() => {});
        });
        response.setHeader('Content-Type', offer ? 'application/x-ndjson' : mediaType);
        response.setHeader('X-Accel-Buffering', 'no');
        try {
          if (offer) {
            const sdp = await host.evaluate((id, key, offer) => window.captureHost.answer(id, key, offer), id, key, offer);
            if (response.destroyed) return;
            // The authenticated HTTP response owns the peer for its entire lifetime.
            response.write(JSON.stringify({type:'answer', sdp}) + '\n');
            heartbeat = setInterval(() => response.write('\n'), 15000);
            heartbeat.unref();
          } else await host.evaluate((id, key, type) => window.captureHost.start(id, key, type), id, key, mediaType);
        } catch (error) {
          subscribers.delete(key);
          if (response.destroyed) return;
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
