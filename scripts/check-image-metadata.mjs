#!/usr/bin/env node
// Image- and video-metadata check. Fails if any image in the repo (tracked plus
// untracked-but-not-ignored), or in the extra paths given, carries GPS or
// camera EXIF/XMP, or is in a format this check can't verify.
// If exiftool is on PATH (it is in CI) it is run as a second opinion.
//
// Usage: node scripts/check-image-metadata.mjs [extra files or dirs]
import { readFileSync, statSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, extname, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspect } from './image-metadata.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.tif', '.tiff', '.heic', '.heif', '.avif', '.dng']);

function repoFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root });
  return out.toString().split('\0').filter(Boolean).map((f) => join(root, f));
}
function walk(p, acc) {
  const st = statSync(p);
  if (st.isDirectory()) for (const e of readdirSync(p)) walk(join(p, e), acc);
  else acc.push(p);
  return acc;
}

const files = new Set(repoFiles());
for (const a of process.argv.slice(2)) if (existsSync(a)) walk(a, []).forEach((f) => files.add(f));
const images = [...files].filter((f) => existsSync(f) && IMAGE_EXT.has(extname(f).toLowerCase()));

let failed = 0;
for (const f of images) {
  const r = inspect(readFileSync(f));
  const name = relative(process.cwd(), f) || f;
  const problems = [];
  if (r.gps.length) problems.push(`GPS: ${r.gps.join(', ')}`);
  if (r.camera.length) problems.push(`camera: ${r.camera.join(', ')}`);
  if (r.unverifiable) problems.push(`format not verifiable (${extname(f)}); convert to PNG/JPEG/WebP and strip`);
  if (problems.length) {
    failed++;
    console.error(`image-metadata: FAIL ${name}: ${problems.join('; ')}`);
  }
}

// Second opinion from exiftool when available.
let exiftool = false;
try { execFileSync('exiftool', ['-ver'], { stdio: 'ignore' }); exiftool = true; } catch { /* not installed */ }
if (exiftool && images.length) {
  const json = execFileSync('exiftool', ['-j', '-n', '-q', '-GPS:all', '-XMP:GPS*', '-Make', '-Model', '-LensModel', '-SerialNumber', '-BodySerialNumber', ...images]).toString();
  for (const rec of JSON.parse(json || '[]')) {
    const keys = Object.keys(rec).filter((k) => k !== 'SourceFile');
    if (keys.length) {
      failed++;
      console.error(`image-metadata: FAIL (exiftool) ${relative(process.cwd(), rec.SourceFile)}: ${keys.join(', ')}`);
    }
  }
}

// ── Video: container and stream tags via ffprobe ────────────────────────
// Only encoder/container bookkeeping tags are allowed; anything else
// (creation_time, location, com.apple.*, device make/model, title…) fails.
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v']);
const ALLOWED_TAGS = new Set(['encoder', 'duration', 'handler_name', 'language', 'major_brand', 'minor_version', 'compatible_brands', 'vendor_id']);
const videos = [...files].filter((f) => existsSync(f) && VIDEO_EXT.has(extname(f).toLowerCase()));
let ffprobe = false;
try { execFileSync('ffprobe', ['-version'], { stdio: 'ignore' }); ffprobe = true; } catch { /* not installed */ }
if (videos.length && !ffprobe) {
  failed++;
  console.error(`image-metadata: FAIL ${videos.length} video file(s) found but ffprobe is not installed, so they can't be checked`);
} else {
  for (const f of videos) {
    const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags:stream_tags', '-of', 'json', f]).toString();
    const j = JSON.parse(out);
    const tags = [j.format?.tags ?? {}, ...(j.streams ?? []).map((st) => st.tags ?? {})].flatMap((t) => Object.keys(t));
    const bad = [...new Set(tags.filter((k) => !ALLOWED_TAGS.has(k.toLowerCase())))];
    if (bad.length) {
      failed++;
      console.error(`image-metadata: FAIL (video) ${relative(process.cwd(), f)}: ${bad.join(', ')}`);
    }
  }
}

if (failed) {
  console.error(`image-metadata: ${failed} problem(s). Strip with: exiftool -all= -overwrite_original <file>  (or node scripts/strip-image-metadata.mjs <file>)`);
  process.exit(1);
}
console.log(`image-metadata: OK (${images.length} image(s), ${videos.length} video(s) checked${exiftool ? ', exiftool cross-check on' : ', exiftool not installed: built-in parser only'}${videos.length ? ', ffprobe tag check on' : ''})`);
