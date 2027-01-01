import fs from 'node:fs';
import path from 'node:path';

/**
 * Crash-safe JSON persistence. Writes go to a temp file that is flushed and then renamed over
 * the target (atomic on NTFS and POSIX), and the previous good copy is kept as `<file>.bak`.
 * A crash or power loss mid-write can therefore never leave a truncated settings file.
 */
export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`); } catch { /* backup is best-effort */ }
  fs.renameSync(tmp, file);
}

/** Same as writeJsonAtomic but never throws (for non-critical state). Returns true on success. */
export function saveJson(file, data) {
  try {
    writeJsonAtomic(file, data);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read JSON, falling back to the `.bak` copy if the main file is missing or damaged.
 * A damaged main file is kept as `<file>.corrupt` so nothing is silently thrown away.
 */
export function readJsonSafe(file, fallback) {
  for (const f of [file, `${file}.bak`]) {
    let raw;
    try {
      raw = fs.readFileSync(f, 'utf8');
    } catch {
      continue; // missing
    }
    try {
      return JSON.parse(raw);
    } catch {
      if (f === file) {
        try { fs.copyFileSync(file, `${file}.corrupt`); } catch { /* best-effort */ }
      }
    }
  }
  return fallback;
}
