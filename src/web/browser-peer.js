// Keep the signaling response open so revocation, tab closure and navigation also end the direct connection.
export async function playBrowserPeer({id, video, signal, fetchApi, onReady, onAutoplayBlocked}) {
  const peer = new RTCPeerConnection({iceServers: [], bundlePolicy: 'max-bundle'});
  const media = new MediaStream();
  const channel = peer.createDataChannel('input', {ordered: true});
  const lifetime = new AbortController();
  const stop = () => lifetime.abort(signal.reason);
  const fail = () => lifetime.abort(Error('WebRTC 直连已中断。'));
  let timer;
  function deadline(ms) {
    clearTimeout(timer);
    timer = setTimeout(fail, ms);
  }
  signal.addEventListener('abort', stop, {once: true});
  if (signal.aborted) stop();
  try {
    deadline(35000);
    for (const kind of ['video', 'audio']) peer.addTransceiver(kind, {direction: 'recvonly'});
    peer.ontrack = ({track, receiver}) => {
      if (lifetime.signal.aborted) return;
      if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0;
      media.addTrack(track);
      if (video.srcObject !== media) {
        video.srcObject = media;
        video.playbackRate = 1;
        video.play().catch(() => { if (!lifetime.signal.aborted) onAutoplayBlocked(); });
      }
    };
    channel.onopen = () => { clearTimeout(timer); onReady(channel); };
    channel.onclose = fail;
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'failed') fail();
      else if (peer.connectionState === 'disconnected') deadline(3000);
      else if (peer.connectionState === 'connected' && channel.readyState === 'open') clearTimeout(timer);
    };
    const offer = await peer.createOffer();
    await peer.setLocalDescription(offer);
    const response = await fetchApi('business/browser/peer', {
      method: 'POST', signal: lifetime.signal, headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({id, sdp: offer.sdp})
    });
    if (!response.ok) throw Object.assign(Error('WebRTC 连接失败。'), {status: response.status});
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let header = '';
    while (!header.includes('\n')) {
      const {done, value} = await reader.read();
      if (done) throw Error('WebRTC 连接已结束。');
      header += decoder.decode(value, {stream: true});
      if (header.length > 128000) throw Error('WebRTC 应答过长。');
    }
    deadline(6500);
    await peer.setRemoteDescription(JSON.parse(header.slice(0, header.indexOf('\n'))));
    while (!(await reader.read()).done) { /* Signaling heartbeat. */ }
    throw Error('WebRTC 连接已结束。');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    lifetime.abort();
    channel.onclose = channel.onopen = peer.onconnectionstatechange = peer.ontrack = null;
    peer.close();
    if (video.srcObject === media) video.srcObject = null;
  }
}
