import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {narrationAudio} from '../src/tools/board-narration.mjs';

test('cloud board speech fixes streaming WAV lengths and shares cached audio', {skip: process.platform !== 'win32'}, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loom-cloud-voice-'));
  t.after(() => fs.rm(directory, {recursive: true, force: true}));
  await fs.mkdir(path.join(directory, 'config'));
  const protectedKey = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "ConvertFrom-SecureString (ConvertTo-SecureString 'fixture-token' -AsPlainText -Force)"],
  {encoding: 'utf8', windowsHide: true}).trim();
  await fs.writeFile(path.join(directory, 'config', 'aliyun-board-voice.local.json'),
    JSON.stringify({workspaceId: 'fixture', protectedKey}));

  // Tiny PCM file with the placeholder chunk lengths returned by the service.
  const wav = Buffer.from('52494646bfffff7f57415645666d74201000000001000100c05d000080bb000002001000646174619bffff7f0200', 'hex');
  let syntheses = 0;
  let downloads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.method === 'POST') {
      syntheses++;
      assert.equal(new URL(url).host, 'fixture.cn-beijing.maas.aliyuncs.com');
      assert.equal(options.headers.Authorization, 'Bearer fixture-token');
      const {model, input} = JSON.parse(options.body);
      assert.equal(model, 'qwen-audio-3.0-tts-flash');
      assert.equal(input.voice, 'longanfengyue');
      assert.match(input.text, /角 A O B\s*等于20度/);
      assert.ok(input.instruction);
      return Response.json({output: {audio: {url: 'http://storage.example.test/audio.wav'}}});
    }
    downloads++;
    assert.equal(String(url), 'https://storage.example.test/audio.wav');
    assert.equal(options.headers, undefined);
    return new Response(wav);
  });

  const caption = '∠AOB=20°';
  const [a, b] = await Promise.all([narrationAudio(directory, caption), narrationAudio(directory, caption)]);
  assert.deepEqual(a, b);
  assert.equal(a.readUInt32LE(4), a.length - 8);
  assert.equal(a.readUInt32LE(40), a.length - 44);
  assert.deepEqual(await narrationAudio(directory, caption), a);
  assert.equal(syntheses, 1);
  assert.equal(downloads, 1);
});
