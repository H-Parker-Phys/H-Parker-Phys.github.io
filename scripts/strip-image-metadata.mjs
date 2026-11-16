#!/usr/bin/env node
// Strip EXIF/XMP/text metadata from JPEG and PNG files in place, without
// exiftool. JPEG keeps JFIF and the ICC colour profile; PNG drops eXIf,
// tEXt, iTXt, zTXt and tIME. Prefer `exiftool -all= -overwrite_original`
// when it is installed; this is the dependency-free fallback.
//
// Usage: node scripts/strip-image-metadata.mjs <file> [file...]
import { readFileSync, writeFileSync } from 'node:fs';
import { strip } from './image-metadata.mjs';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: strip-image-metadata.mjs <file> [file...]');
  process.exit(2);
}
let bad = 0;
for (const f of files) {
  const before = readFileSync(f);
  const after = strip(before);
  if (!after) { console.error(`strip: unsupported format, use exiftool: ${f}`); bad++; continue; }
  writeFileSync(f, after);
  console.log(`strip: ${f} (${before.length} -> ${after.length} bytes)`);
}
process.exit(bad ? 1 : 0);
