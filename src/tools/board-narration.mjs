import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const voice = 'Microsoft Huihui Desktop';
const cloudModel = 'qwen-audio-3.0-tts-flash';
const cloudVoice = 'longanfengyue';
const instruction = '请用自然亲切的普通话，像老师在学生身旁看着画板讲解。上下句连贯，提问后稍作停顿，给学生看图的时间，关键结论稍放慢。';
const synthesize = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $speaker.SelectVoice($env:LOOM_BOARD_VOICE)
  $speaker.SetOutputToWaveFile($env:LOOM_BOARD_WAVE)
  $speaker.Speak($env:LOOM_BOARD_CAPTION)
} finally { $speaker.Dispose() }
`;

const pending = new Map();
let lastJob = Promise.resolve();

async function cloudSettings(directory) {
  const file = path.join(directory, 'config', 'aliyun-board-voice.local.json');
  let source;
  try { source = await fs.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const settings = JSON.parse(source);
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(settings.workspaceId ?? '') ||
      typeof settings.protectedKey !== 'string' || !/^[a-f0-9]+$/i.test(settings.protectedKey))
    throw new Error('Invalid board voice configuration');
  return settings;
}

function cloudInput(caption) {
  // Spell out common geometric notation while leaving the visible board caption intact.
  const text = caption.replace(/∠\s*([A-Z]{1,3})(?![A-Za-z])/g, (_, labels) => '角 ' + [...labels].join(' ') + ' ')
    .replace(/([0-9])\s*°(?![CF])/g, '$1度')
    .replace(/(?<![=!<>])=(?![=>])/g, '等于');
  return {text, voice: cloudVoice, format: 'wav', sample_rate: 24000, language_hints: ['zh'], instruction};
}

async function cloudAudio(settings, input) {
  const {stdout} = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; $key=ConvertTo-SecureString $env:LOOM_PROTECTED_VOICE_KEY; " +
    "[Console]::Write([Net.NetworkCredential]::new('', $key).Password)"], {
    windowsHide: true, timeout: 10000, env: {...process.env, LOOM_PROTECTED_VOICE_KEY: settings.protectedKey},
  });
  const endpoint = 'https://' + settings.workspaceId + '.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
  const response = await fetch(endpoint, {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: {Authorization: 'Bearer ' + stdout.trim(), 'Content-Type': 'application/json'},
    body: JSON.stringify({model: cloudModel, input}),
  });
  if (!response.ok) throw new Error('Board speech service returned HTTP ' + response.status);
  const result = await response.json();
  const url = new URL(result.output?.audio?.url);
  // The service can return an HTTP OSS link. Download the same signed object over TLS.
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:') throw new Error('Invalid speech download URL');
  const download = await fetch(url, {signal: AbortSignal.timeout(30000)});
  if (!download.ok) throw new Error('Board speech download returned HTTP ' + download.status);
  const audio = Buffer.from(await download.arrayBuffer());
  // A streaming WAV header may still contain placeholder sizes in the downloaded file.
  // The replay audio clock needs the duration of the actual PCM samples.
  if (audio.length >= 44 && audio.readUInt32LE(4) >= 0x7fff0000) {
    for (let offset = 12; offset + 8 <= audio.length;) {
      const size = audio.readUInt32LE(offset + 4);
      if (audio.toString('ascii', offset, offset + 4) === 'data' && size >= 0x7fff0000) {
        audio.writeUInt32LE(audio.length - offset - 8, offset + 4);
        audio.writeUInt32LE(audio.length - 8, 4);
        break;
      }
      offset += 8 + size + size % 2;
    }
  }
  return audio;
}

// Captions come from the authorized, immutable replay. Never interpolate them into a command.
export async function narrationAudio(directory, caption) {
  const settings = await cloudSettings(directory);
  const input = settings ? cloudInput(caption) : null;
  const key = createHash('sha256').update(JSON.stringify(settings ? [cloudModel, input, 'wav-1'] : [voice, caption])).digest('hex');
  const cache = path.join(directory, 'state', 'chat-boards', 'narration');
  const file = path.join(cache, key + '.wav');
  try { return await fs.readFile(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (pending.has(file)) return pending.get(file);
  const job = lastJob.then(async () => {
    await fs.mkdir(cache, {recursive: true});
    const temp = path.join(cache, randomUUID() + '.wav');
    try {
      if (settings) {
        await fs.writeFile(temp, await cloudAudio(settings, input));
      } else {
        await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', synthesize], {
          windowsHide: true, timeout: 30000,
          env: {...process.env, LOOM_BOARD_VOICE: voice, LOOM_BOARD_CAPTION: caption, LOOM_BOARD_WAVE: temp},
        });
      }
      const data = await fs.readFile(temp);
      if (data.length <= 44 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE')
        throw new Error('Invalid narration audio');
      await fs.rename(temp, file);
      return data;
    } finally {
      await fs.rm(temp, {force: true});
    }
  }).finally(() => pending.delete(file));
  pending.set(file, job);
  lastJob = job.then(() => {}, () => {});
  return job;
}
