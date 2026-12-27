import fs from 'node:fs';
import path from 'node:path';
import { InputError } from './errors.mjs';

/** Image types the Photo Frame widget can show, mapped to their MIME types. */
export const PHOTO_MIME = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
});

export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_PHOTOS = 300;

/** Turns any user-supplied name into a safe, flat file name (no folders, no dot-files). */
export function safePhotoName(raw) {
  const base = path.basename(String(raw || '')).trim();
  const ext = path.extname(base).toLowerCase();
  if (!PHOTO_MIME[ext]) return null;
  const stem = base.slice(0, base.length - ext.length)
    .replace(/[^\w-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|-+$/g, '')
    .slice(0, 60);
  return `${stem || 'photo'}${ext}`;
}

/** True when the bytes start with a JPEG, PNG, GIF, or WebP file signature. */
export function looksLikeImage(buf) {
  if (!buf || buf.length < 12) return false;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true; // JPEG
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true; // PNG
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return true;
  return buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP';
}

/**
 * A plain folder of pictures (`<dataDir>/photos`). Drop images there or upload
 * them from Control Center; the Photo Frame widget cycles through them.
 */
export class PhotoLibrary {
  constructor({ dataDir } = {}) {
    this.dir = dataDir ? path.join(dataDir, 'photos') : null;
  }

  list() {
    if (!this.dir || !fs.existsSync(this.dir)) return [];
    try {
      return fs.readdirSync(this.dir, { withFileTypes: true })
        .filter((d) => d.isFile() && PHOTO_MIME[path.extname(d.name).toLowerCase()] && !d.name.startsWith('.'))
        .map((d) => {
          const st = fs.statSync(path.join(this.dir, d.name));
          return { name: d.name, bytes: st.size, modified: st.mtime.toISOString() };
        })
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, MAX_PHOTOS);
    } catch {
      return [];
    }
  }

  /** Returns `{ file, mime }` for an existing photo, or null. Never escapes the photos folder. */
  resolve(name) {
    if (!this.dir) return null;
    const clean = path.basename(String(name || ''));
    if (!clean || clean !== String(name) || clean.startsWith('.')) return null;
    const mime = PHOTO_MIME[path.extname(clean).toLowerCase()];
    if (!mime) return null;
    const file = path.join(this.dir, clean);
    if (!file.startsWith(this.dir + path.sep) || !fs.existsSync(file)) return null;
    return { file, mime };
  }

  /** Saves an uploaded `data:image/...;base64,` URL. Returns the stored file name. */
  add({ name, dataUrl } = {}) {
    if (!this.dir) throw new Error('No data folder configured');
    const fileName = safePhotoName(name);
    if (!fileName) throw new InputError('Photos must be .jpg, .png, .webp, or .gif');
    const m = /^data:image\/(jpeg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
    if (!m) throw new InputError('Upload was not a supported image');
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) throw new InputError('Empty image');
    if (buf.length > MAX_PHOTO_BYTES) throw new InputError('Photo is larger than 8 MB');
    if (!looksLikeImage(buf)) throw new InputError('File is not a valid JPG, PNG, WebP, or GIF image');
    if (this.list().length >= MAX_PHOTOS) throw new InputError(`Photo limit reached (${MAX_PHOTOS})`);
    fs.mkdirSync(this.dir, { recursive: true });
    let finalName = fileName;
    const ext = path.extname(fileName);
    for (let i = 2; fs.existsSync(path.join(this.dir, finalName)); i++) {
      finalName = `${fileName.slice(0, -ext.length)}-${i}${ext}`;
    }
    fs.writeFileSync(path.join(this.dir, finalName), buf);
    return finalName;
  }

  remove(name) {
    const hit = this.resolve(name);
    if (!hit) throw new InputError('Photo not found', 404);
    fs.unlinkSync(hit.file);
    return true;
  }
}
