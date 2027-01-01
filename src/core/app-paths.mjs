import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NATIVE_DIR = path.resolve(__dirname, '..', 'native');

/**
 * In a packaged Electron build, source files live inside `resources/app.asar`.
 * Node (via Electron's fs patch) can read them there, but external programs
 * such as powershell.exe cannot, so the build unpacks `src/native/**` to
 * `resources/app.asar.unpacked`. This maps a path to that real on-disk copy.
 */
export function toUnpackedPath(p) {
  return String(p).replace(/([\\/])app\.asar([\\/])/, '$1app.asar.unpacked$2');
}

/** Absolute, on-disk path of a script in src/native (asar-safe). */
export function nativeScriptPath(name) {
  return toUnpackedPath(path.join(NATIVE_DIR, name));
}
