import fs from 'node:fs/promises';
import path from 'node:path';

export function createSyncDiagnostics(directory) {
  const filename = path.join(directory, 'web-sync.jsonl');
  const maxBytes = 256 * 1024;
  let pending = 0;
  let tail = Promise.resolve();

  return entry => {
    if (pending >= 64) return;
    pending++;
    const line = JSON.stringify({at: new Date().toISOString(), ...entry}) + '\n';
    tail = tail.then(async () => {
      await fs.mkdir(directory, {recursive: true});
      const size = await fs.stat(filename).then(stat => stat.size, error => {
        if (error.code === 'ENOENT') return 0;
        throw error;
      });
      if (size + Buffer.byteLength(line) > maxBytes) await fs.rename(filename, `${filename}.1`);
      await fs.appendFile(filename, line);
    }).catch(() => {}).finally(() => { pending--; });
  };
}
