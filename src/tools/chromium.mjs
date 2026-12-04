import {existsSync} from 'node:fs';
import path from 'node:path';

export function chromiumPath() {
  const roots = [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA];
  const candidates = roots.filter(Boolean).flatMap(base => [
    path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]);
  const executable = candidates.find(existsSync);
  if (!executable) throw new Error('未找到 Chrome 或 Edge。');
  return executable;
}
