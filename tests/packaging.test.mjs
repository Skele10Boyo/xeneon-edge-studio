import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { toUnpackedPath, nativeScriptPath } from '../src/core/app-paths.mjs';
import { defaultLauncher } from '../src/core/autostart.mjs';
import { createXeneonServer } from '../src/server/api-server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('asar paths map to the unpacked copy PowerShell can read', () => {
  assert.equal(
    toUnpackedPath('C:\\Program Files\\Edge Studio\\resources\\app.asar\\src\\native\\x.ps1'),
    'C:\\Program Files\\Edge Studio\\resources\\app.asar.unpacked\\src\\native\\x.ps1',
  );
  assert.equal(toUnpackedPath('/opt/edge/resources/app.asar/src/native/x.ps1'), '/opt/edge/resources/app.asar.unpacked/src/native/x.ps1');
  // Source checkouts are untouched, and an already-unpacked path is not doubled
  assert.equal(toUnpackedPath('/repo/src/native/x.ps1'), '/repo/src/native/x.ps1');
  assert.equal(toUnpackedPath('/r/app.asar.unpacked/src/x.ps1'), '/r/app.asar.unpacked/src/x.ps1');
  assert.ok(fs.existsSync(nativeScriptPath('win-xeneon-daemon.ps1')));
  assert.ok(fs.existsSync(nativeScriptPath('repair-win11-touch-mapping.ps1')));
});

test('Start with Windows points at the real portable .exe, not its temp extraction', () => {
  assert.equal(defaultLauncher({ PORTABLE_EXECUTABLE_FILE: 'D:\\Apps\\Edge-Studio-Portable.exe' }), 'D:\\Apps\\Edge-Studio-Portable.exe');
  assert.match(defaultLauncher({}), /Launch-Edge-Studio\.bat$/);
});

test('a busy port gives a clear EADDRINUSE error instead of crashing', async () => {
  const first = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: tmp('edge-port-a-'), forceVirtual: true, keySpacingMs: 0, backgroundJobs: false });
  try {
    await assert.rejects(
      createXeneonServer({ port: first.port, host: '127.0.0.1', dataDir: tmp('edge-port-b-'), forceVirtual: true, keySpacingMs: 0, backgroundJobs: false }),
      (err) => err.code === 'EADDRINUSE' && /already in use/.test(err.message),
    );
  } finally {
    await first.close();
  }
});

test('status reports the data folder and touch-repair script path', async () => {
  const dir = tmp('edge-paths-');
  const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: dir, forceVirtual: true, keySpacingMs: 0, backgroundJobs: false });
  try {
    const res = await fetch(`${srv.url}/api/status`).then((r) => r.json());
    assert.equal(res.data.app.paths.dataDir, path.resolve(dir));
    assert.match(res.data.app.paths.touchRepairScript, /repair-win11-touch-mapping\.ps1$/);
    assert.equal(srv.dataDir, path.resolve(dir));
  } finally {
    await srv.close();
  }
});

test('XENEON_DATA_DIR overrides the default data folder', async () => {
  const dir = tmp('edge-envdata-');
  const prev = process.env.XENEON_DATA_DIR;
  process.env.XENEON_DATA_DIR = dir;
  try {
    const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', forceVirtual: true, keySpacingMs: 0, backgroundJobs: false });
    assert.equal(srv.dataDir, path.resolve(dir));
    await srv.close();
  } finally {
    if (prev === undefined) delete process.env.XENEON_DATA_DIR;
    else process.env.XENEON_DATA_DIR = prev;
  }
});

test('Windows build never needs winCodeSign and ships native scripts unpacked', () => {
  const b = PKG.build;
  // signAndEditExecutable:false skips rcedit/signtool, which is what downloads the
  // winCodeSign archive whose macOS symlinks fail to extract without admin rights.
  assert.equal(b.win.signAndEditExecutable, false);
  assert.ok(b.asarUnpack.includes('src/native/**'));
  const targets = b.win.target.map((t) => t.target).sort();
  assert.deepEqual(targets, ['nsis', 'portable']);
  assert.equal(b.nsis.perMachine, false, 'installer must not need admin rights');
  assert.equal(b.electronFuses.runAsNode, false, 'electronFuses should disable runAsNode');
  assert.ok(!b.files.includes('docs/**/*'), 'unused docs should not ship inside app.asar');
  assert.ok(!b.files.includes('bin/**/*'), 'unused CLI should not ship inside app.asar');
  assert.equal(Object.keys(PKG.dependencies || {}).length, 0, 'runtime stays dependency-free');
});

test('Windows scripts are plain ASCII with CRLF line endings', () => {
  const files = ['Build-Windows-Portable.bat', 'Launch-Edge-Studio.bat', 'xeneon-ctl.cmd', 'build/installer.nsh', 'src/native/win-xeneon-daemon.ps1', 'src/native/repair-win11-touch-mapping.ps1'];
  for (const f of files) {
    const buf = fs.readFileSync(path.join(ROOT, f));
    assert.ok(!buf.some((byte) => byte > 0x7f), `${f} has non-ASCII bytes (garbled in cmd / PowerShell 5.1)`);
    const text = buf.toString('latin1');
    const lf = (text.match(/\n/g) || []).length;
    const crlf = (text.match(/\r\n/g) || []).length;
    assert.equal(crlf, lf, `${f} must use CRLF line endings`);
  }
});
