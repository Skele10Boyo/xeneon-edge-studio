import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const ENTRY_NAME = 'Edge Studio.cmd';

/**
 * "Start with Windows" via a small .cmd in the per-user Startup folder.
 * No registry writes and no admin rights; deleting the file fully undoes it.
 */
export function defaultStartupDir() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
}

export function defaultLauncher(env = process.env) {
  // Portable build → the portable .exe the user double-clicked (execPath is a temp extraction).
  if (env.PORTABLE_EXECUTABLE_FILE) return env.PORTABLE_EXECUTABLE_FILE;
  // Installed Electron build → the .exe itself; source checkout → the launcher batch file.
  if (process.versions.electron && !process.defaultApp) return process.execPath;
  return path.join(REPO_ROOT, 'Launch-Edge-Studio.bat');
}

export class AutostartManager {
  constructor(opts = {}) {
    this.startupDir = opts.startupDir || defaultStartupDir();
    this.launcher = opts.launcher || defaultLauncher();
    this.supported = opts.supported ?? (process.platform === 'win32');
    this.loginItemAdapter = opts.loginItemAdapter || null;
  }

  get entryPath() {
    return path.join(this.startupDir, ENTRY_NAME);
  }

  status() {
    const enabled = this.supported && (
      this.loginItemAdapter
        ? Boolean(this.loginItemAdapter.get() || fs.existsSync(this.entryPath))
        : fs.existsSync(this.entryPath)
    );
    return {
      supported: this.supported,
      enabled,
      entryPath: this.entryPath,
      launcher: this.launcher,
    };
  }

  setEnabled(enabled) {
    if (!this.supported) throw new Error('Start with Windows is only available on Windows');
    if (this.loginItemAdapter) {
      this.loginItemAdapter.set(Boolean(enabled));
      // Remove any legacy Startup .cmd so we don't keep two entries around.
      if (fs.existsSync(this.entryPath)) {
        try { fs.unlinkSync(this.entryPath); } catch {}
      }
      return this.status();
    }
    if (enabled) {
      if (/["\r\n%]/.test(this.launcher)) throw new Error('Launcher path contains unsupported characters');
      fs.mkdirSync(this.startupDir, { recursive: true });
      const body = [
        '@echo off',
        'chcp 65001 >nul',
        'rem Created by Edge Studio (Settings > Start with Windows). Delete this file to disable.',
        `cd /d "${path.dirname(this.launcher)}"`,
        `start "" /min "${this.launcher}" --hidden`,
        '',
      ].join('\r\n');
      fs.writeFileSync(this.entryPath, body);
    } else if (fs.existsSync(this.entryPath)) {
      fs.unlinkSync(this.entryPath);
    }
    return this.status();
  }
}
