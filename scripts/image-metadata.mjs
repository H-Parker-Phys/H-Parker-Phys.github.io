// Shared, dependency-free image metadata reader/stripper used by
// check-image-metadata.mjs and strip-image-metadata.mjs.
// Handles JPEG (EXIF APP1 + XMP), PNG (eXIf + text chunks), WebP (EXIF/XMP
// chunks) and TIFF. Other formats are reported as unverifiable.

const CAMERA_TAGS = new Map([
  [0x010f, 'Make'],
  [0x0110, 'Model'],
  [0xa431, 'BodySerialNumber'],
  [0xa432, 'LensSpecification'],
  [0xa433, 'LensMake'],
  [0xa434, 'LensModel'],
  [0xc62f, 'CameraSerialNumber'],
]);
const GPS_POINTER = 0x8825;
const EXIF_POINTER = 0x8769;
const XMP_PATTERNS = [
  [/exif:GPS[A-Za-z]+/i, 'XMP GPS'],
  [/GPSLatitude|GPSLongitude/i, 'XMP GPS'],
  [/tiff:Make|tiff:Model/i, 'XMP camera'],
  [/aux:SerialNumber|aux:Lens|exifEX:LensModel|exifEX:BodySerialNumber/i, 'XMP camera'],
];

/** Parse a TIFF/EXIF block. Returns { gps: string[], camera: string[] }. */
export function parseTiff(buf) {
  const out = { gps: [], camera: [] };
  if (buf.length < 8) return out;
  const order = buf.toString('latin1', 0, 2);
  const le = order === 'II';
  if (!le && order !== 'MM') return out;
  const u16 = (o) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
  const u32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
  if (u16(2) !== 42) return out;

  const seen = new Set();
  const walk = (offset, kind) => {
    if (!offset || offset + 2 > buf.length || seen.has(offset)) return;
    seen.add(offset);
    const n = u16(offset);
    for (let i = 0; i < n; i++) {
      const e = offset + 2 + i * 12;
      if (e + 12 > buf.length) break;
      const tag = u16(e);
      if (kind === 'gps') {
        out.gps.push(`GPS tag 0x${tag.toString(16).padStart(4, '0')}`);
        continue;
      }
      if (CAMERA_TAGS.has(tag)) out.camera.push(CAMERA_TAGS.get(tag));
      if (tag === GPS_POINTER) walk(u32(e + 8), 'gps');
      if (tag === EXIF_POINTER) walk(u32(e + 8), 'exif');
    }
    if (kind === 'ifd0') {
      const next = offset + 2 + n * 12;
      if (next + 4 <= buf.length) walk(u32(next), 'ifd0');
    }
  };
  walk(u32(4), 'ifd0');
  return out;
}

function scanXmp(text, out) {
  for (const [re, label] of XMP_PATTERNS) {
    if (re.test(text)) (label.includes('GPS') ? out.gps : out.camera).push(label);
  }
}

function jpegSegments(buf) {
  const segs = [];
  let o = 2;
  while (o + 4 <= buf.length) {
    if (buf[o] !== 0xff) break;
    const marker = buf[o + 1];
    if (marker === 0xd9 || marker === 0xda) { segs.push({ marker, start: o, end: buf.length, rest: true }); break; }
    if (marker >= 0xd0 && marker <= 0xd7) { o += 2; continue; }
    const len = buf.readUInt16BE(o + 2);
    segs.push({ marker, start: o, end: o + 2 + len, dataStart: o + 4 });
    o += 2 + len;
  }
  return segs;
}

function pngChunks(buf) {
  const chunks = [];
  let o = 8;
  while (o + 12 <= buf.length) {
    const len = buf.readUInt32BE(o);
    const type = buf.toString('latin1', o + 4, o + 8);
    chunks.push({ type, start: o, end: o + 12 + len, dataStart: o + 8, dataEnd: o + 8 + len });
    o += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}

export function detectFormat(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.toString('latin1', 1, 4) === 'PNG') return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 4 && (buf.toString('latin1', 0, 4) === 'II*\0' || buf.toString('latin1', 0, 4) === 'MM\0*')) return 'tiff';
  if (buf.length >= 6 && buf.toString('latin1', 0, 3) === 'GIF') return 'gif';
  return 'unknown';
}

/** Inspect an image buffer. Returns { format, gps: [], camera: [], unverifiable: bool }. */
export function inspect(buf) {
  const format = detectFormat(buf);
  const out = { format, gps: [], camera: [], unverifiable: false };
  const merge = (r) => { out.gps.push(...r.gps); out.camera.push(...r.camera); };

  if (format === 'jpeg') {
    for (const s of jpegSegments(buf)) {
      if (s.rest || s.marker !== 0xe1) continue;
      const data = buf.subarray(s.dataStart, s.end);
      if (data.toString('latin1', 0, 6) === 'Exif\0\0') merge(parseTiff(data.subarray(6)));
      else scanXmp(data.toString('latin1'), out);
    }
  } else if (format === 'png') {
    for (const c of pngChunks(buf)) {
      const data = buf.subarray(c.dataStart, c.dataEnd);
      if (c.type === 'eXIf') merge(parseTiff(data));
      if (c.type === 'tEXt' || c.type === 'iTXt') scanXmp(data.toString('latin1'), out);
      if (c.type === 'zTXt') out.camera.push('zTXt (compressed text, strip it)');
    }
  } else if (format === 'webp') {
    let o = 12;
    while (o + 8 <= buf.length) {
      const type = buf.toString('latin1', o, o + 4);
      const len = buf.readUInt32LE(o + 4);
      const data = buf.subarray(o + 8, o + 8 + len);
      if (type === 'EXIF') {
        const d = data.toString('latin1', 0, 6) === 'Exif\0\0' ? data.subarray(6) : data;
        merge(parseTiff(d));
      }
      if (type === 'XMP ') scanXmp(data.toString('latin1'), out);
      o += 8 + len + (len % 2);
    }
  } else if (format === 'tiff') {
    merge(parseTiff(buf));
  } else if (format === 'gif') {
    // GIF has no EXIF; XMP can ride in an application extension.
    scanXmp(buf.toString('latin1'), out);
  } else {
    out.unverifiable = true;
  }
  out.gps = [...new Set(out.gps)];
  out.camera = [...new Set(out.camera)];
  return out;
}

/** Return a copy with metadata removed (JPEG and PNG only), or null if unsupported. */
export function strip(buf) {
  const format = detectFormat(buf);
  if (format === 'jpeg') {
    const parts = [buf.subarray(0, 2)];
    for (const s of jpegSegments(buf)) {
      const keep =
        s.rest ||
        !(s.marker === 0xfe || (s.marker >= 0xe1 && s.marker <= 0xef && !isIcc(buf, s)));
      if (keep) parts.push(buf.subarray(s.start, s.end));
    }
    return Buffer.concat(parts);
  }
  if (format === 'png') {
    const drop = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);
    const parts = [buf.subarray(0, 8)];
    for (const c of pngChunks(buf)) if (!drop.has(c.type)) parts.push(buf.subarray(c.start, c.end));
    return Buffer.concat(parts);
  }
  return null;
}

function isIcc(buf, s) {
  return s.marker === 0xe2 && buf.toString('latin1', s.dataStart, s.dataStart + 11) === 'ICC_PROFILE';
}
