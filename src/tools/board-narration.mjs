import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';

const run = promisify(execFile);
const voice = 'Microsoft Huihui Desktop';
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

// Captions come from the authorized, immutable replay. Never interpolate them into a command.
export async function narrationAudio(directory, caption) {
  const key = createHash('sha256').update(JSON.stringify([voice, caption])).digest('hex');
  const cache = path.join(directory, 'state', 'chat-boards', 'narration');
  const file = path.join(cache, key + '.wav');
  try { return await fs.readFile(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (pending.has(file)) return pending.get(file);
  const job = lastJob.then(async () => {
    await fs.mkdir(cache, {recursive: true});
    const temp = path.join(cache, randomUUID() + '.wav');
    try {
      await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', synthesize], {
        windowsHide: true, timeout: 30000,
        env: {...process.env, LOOM_BOARD_VOICE: voice, LOOM_BOARD_CAPTION: caption, LOOM_BOARD_WAVE: temp},
      });
      const data = await fs.readFile(temp);
      if (data.length <= 44 || data.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Invalid narration audio');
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
