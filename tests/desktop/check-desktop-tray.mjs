// Exercise genuine Windows close messages against a disposable Loom desktop.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {configuration, root} from '../../src/tools/paths.mjs';
import {evaluate} from '../../src/tools/runtime-client.mjs';

assert.equal(process.platform, 'win32');
const temporary = fs.realpathSync(os.tmpdir());
const fixture = fs.mkdtempSync(path.join(temporary, 'loom-desktop-tray-'));
const ipc = path.join(fixture, 'ipc');
const statusFile = path.join(ipc, 'runtime-status.json');
const readyFile = path.join(ipc, 'desktop-tray-ready.txt');
const runtime = path.join(fixture, 'runtime');
const configDirectory = path.join(fixture, 'config');
const codexHome = path.join(fixture, 'app-server-home');
const supervisor = path.join(runtime, 'LoomSupervisor.exe');
const tray = path.join(runtime, 'desktop-tray/LoomDesktopTray.exe');
const probe = path.join(fixture, 'FixtureWindow.exe');
const system = process.env.SystemRoot;
const compiler = path.join(system, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const powerShell = path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const processOptions = {cwd: fixture, windowsHide: true, encoding: 'utf8', timeout: 30000};
const junctions = [];
let child;

function readJSON(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function until(description, check, timeout = 45000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(`${description} timed out: ${JSON.stringify(readJSON(statusFile))}`);
}

async function gt(code, label) {
  const result = await evaluate(code, label, 10000, ipc);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

function link(name) {
  const target = path.join(fixture, name);
  fs.symlinkSync(path.join(root, name), target, 'junction');
  junctions.push(target);
}

function inspectWindow(action, hwnd, enginePid) {
  return execFileSync(probe, [action, String(hwnd), String(enginePid)], processOptions).trim();
}

const probeSource = `
using System;
using System.Runtime.InteropServices;

public static class FixtureWindow {
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessageW(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    public static int Main(string[] args) {
        var window = new IntPtr(long.Parse(args[1]));
        uint owner;
        if (GetWindowThreadProcessId(window, out owner) == 0 || owner != uint.Parse(args[2])) {
            Console.Error.WriteLine("Window is not owned by the isolated GT process");
            return 1;
        }
        switch (args[0]) {
            case "inspect":
                Console.WriteLine(IsWindowVisible(window) ? IsIconic(window) ? "minimized" : "visible" : "hidden");
                return 0;
            case "close":
                return PostMessageW(window, 0x0010, IntPtr.Zero, IntPtr.Zero) ? 0 : 1;
            case "show":
                return ShowWindowAsync(window, IsIconic(window) ? 9 : 5) ? 0 : 1;
            default:
                return 2;
        }
    }
}`;

const worldState = `| world host contents |
 world := Smalltalk globals at: #LoomDesktopWorld ifAbsent: [ ^ nil ].
 host := world hostSpace.
 (host isNil or: [ host window isNil or: [ host window isValid not ] ]) ifTrue: [ ^ nil ].
 contents := world instVarNamed: #worldElement.
 { host window hwnd asInteger. world isOpened.
   contents childWithId: GtWorldShutdownPromptId ifFound: [ :prompt | true ] ifNone: [ false ].
   world == (Smalltalk globals at: #LoomTrayFixtureWorld ifAbsent: [ nil ]) }`;

try {
  fs.cpSync(path.join(root, 'src'), path.join(fixture, 'src'), {recursive: true});
  for (const directory of [runtime, configDirectory, codexHome, path.join(fixture, 'workspace')]) {
    fs.mkdirSync(directory);
  }
  link('assets');
  for (const name of ['gtoolkit', 'audio', 'media', 'windows-ime']) link(path.join('runtime', name));
  fs.copyFileSync(path.join(root, 'runtime/supervisor/LoomSupervisor.exe'), supervisor);
  fs.copyFileSync(path.join(root, 'config/codex.json'), path.join(configDirectory, 'codex.json'));
  const config = {...configuration, gui: true, paths: {...configuration.paths, codexExecutable: 'runtime/fake-codex.exe'}};
  fs.writeFileSync(path.join(configDirectory, 'runtime.json'), JSON.stringify(config));
  execFileSync(compiler, ['/nologo', '/target:exe', '/r:System.Web.Extensions.dll', '/out:' + path.join(fixture, config.paths.codexExecutable),
    path.join(root, 'tests/desktop/FakeCodexAppServer.cs')], processOptions);
  const probeFile = path.join(fixture, 'FixtureWindow.cs');
  fs.writeFileSync(probeFile, probeSource);
  execFileSync(compiler, ['/nologo', '/target:exe', '/out:' + probe, probeFile], processOptions);
  execFileSync(powerShell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    path.join(fixture, 'src/desktop-tray/build.ps1'), '-OutputPath', tray], processOptions);

  child = spawn(supervisor, [fixture], {cwd: fixture, windowsHide: true,
    env: {...process.env, CODEX_HOME: codexHome, CODEX_SQLITE_HOME: codexHome}});
  const initial = await until('isolated runtime readiness', () => {
    assert.equal(child.exitCode, null, 'Fixture supervisor exited unexpectedly');
    const status = readJSON(statusFile);
    if (status?.status === 'failed') throw Error(status.error);
    return status?.status === 'ready' && status;
  });
  assert.equal(initial.supervisorPid, child.pid);
  const identity = await until('desktop tray and native window', async () => {
    const status = readJSON(statusFile);
    if (status?.status === 'failed') throw Error(status.error);
    if (!fs.existsSync(readyFile)) return;
    const token = fs.readFileSync(readyFile, 'utf8').trim();
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(token)) return;
    const state = await gt(worldState, 'tray-fixture-window');
    return state && inspectWindow('inspect', state[0], initial.enginePid) === 'visible' && state;
  }, 60000);
  const [hwnd] = identity;
  assert.deepEqual(identity.slice(1), [true, false, false]);
  assert.equal(await gt('Smalltalk globals at: #LoomTrayFixtureWorld put: LoomDesktopWorld. true', 'anchor-fixture-world'), true);

  async function hideFromClose() {
    inspectWindow('close', hwnd, initial.enginePid);
    await until('WM_CLOSE hiding the original native window', () =>
      inspectWindow('inspect', hwnd, initial.enginePid) === 'hidden', 10000);
    assert.deepEqual(await gt(worldState, 'closed-fixture-window'), [hwnd, true, false, true]);
    const status = readJSON(statusFile);
    assert.equal(status.status, 'ready');
    assert.equal(status.enginePid, initial.enginePid);
    assert.equal(status.sessionControl, initial.sessionControl);
    assert.equal(status.codexPid, initial.codexPid);
  }

  await hideFromClose();
  const openModule = path.join(fixture, 'src/runtime/open-desktop.mjs');
  const reopened = JSON.parse(execFileSync(process.execPath, [openModule], processOptions));
  assert.equal(reopened.ok, true);
  assert.equal(reopened.hwnd, hwnd);
  inspectWindow('show', hwnd, initial.enginePid);
  await until('showing the original window', () => inspectWindow('inspect', hwnd, initial.enginePid) === 'visible');
  assert.deepEqual(await gt(worldState, 'reopened-fixture-window'), [hwnd, true, false, true]);
  await hideFromClose();

  fs.writeFileSync(path.join(ipc, 'stop.json'), '{}');
  const stopped = await until('saved shutdown while window is hidden', () => {
    const status = readJSON(statusFile);
    if (status?.status === 'failed') throw Error(status.error);
    return status?.status === 'stopped' && status;
  }, 100000);
  assert.equal(stopped.saved, true);
  assert.equal(stopped.enginePid, initial.enginePid);
  await until('isolated supervisor exit', () => child.exitCode !== null || child.signalCode !== null);
  assert.equal(child.exitCode, 0);
  const checkpoint = readJSON(path.join(fixture, 'state/runtime/current-image.json'));
  assert.match(checkpoint.sha256, /^[0-9a-f]{64}$/);
  assert.match(checkpoint.changesSha256, /^[0-9a-f]{64}$/);
  assert.equal(fs.existsSync(path.join(fixture, checkpoint.image)), true);
  console.log('Windows close, same-window reopen and saved shutdown passed in the isolated tray fixture.');
} catch (error) {
  for (const name of ['logs/supervisor.log', 'logs/runtime.stderr.log', 'logs/runtime.stdout.log', 'PharoDebug.log']) {
    const file = path.join(fixture, name);
    if (fs.existsSync(file)) console.error(fs.readFileSync(file, 'utf8').split(/\r?\n/).slice(-14).join('\n'));
  }
  throw error;
} finally {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await until('isolated supervisor cleanup', () => child.exitCode !== null || child.signalCode !== null, 10000);
  }
  assert.equal(path.dirname(fs.realpathSync(fixture)), temporary);
  const gtResources = path.join(fixture, 'state/runtime/working/gt-extra');
  if (fs.existsSync(gtResources)) junctions.push(gtResources);
  for (const directory of junctions.reverse()) {
    assert.equal(fs.lstatSync(directory).isSymbolicLink(), true);
    fs.unlinkSync(directory);
  }
  fs.rmSync(fixture, {recursive: true, force: true, maxRetries: 4});
}
