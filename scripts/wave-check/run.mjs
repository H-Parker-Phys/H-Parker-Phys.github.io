#!/usr/bin/env node
// Runs the wave-tank physics checks in headless Chrome against the shipped
// solver. Bundles scripts/wave-check/harness.ts with rolldown (already in
// node_modules via Vite), writes a self-contained page to .tmp/, opens it in
// headless Chrome and calls window.__run(name) over the DevTools protocol.
//
// Usage: node scripts/wave-check/run.mjs [test ...]
//   tests: info dispersion sponge mass shoaling stability timing cpu
// Results go to stdout and to .tmp/wave-check/<test>.json.
// Exit code: 0 if every requested test ran; checks are judged in the notes.
import { build } from 'rolldown';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, '.tmp', 'wave-check');
mkdirSync(out, { recursive: true });
const tests = process.argv.slice(2).length ? process.argv.slice(2) : ['info', 'dispersion', 'sponge', 'mass', 'shoaling', 'timing', 'cpu', 'stability'];

const bundle = await build({ input: join(root, 'scripts/wave-check/harness.ts'), write: false, output: { format: 'iife' } });
const code = bundle.output[0].code;
const page = join(out, 'harness.html');
writeFileSync(page, `<!doctype html><meta charset="utf-8"><title>wave check</title><script>${code.replace(/<\/script/g, '<\\/script')}</script>`);

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const port = 9300 + Math.floor(Math.random() * 500);
const profile = join(out, 'profile');
rmSync(profile, { recursive: true, force: true });
const proc = spawn(chrome, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--enable-gpu', '--ignore-gpu-blocklist', '--disable-background-timer-throttling',
  pathToFileURL(page).href,
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) {
  await sleep(200);
  try {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((t) => t.type === 'page');
  } catch { /* not up yet */ }
}
if (!target) { proc.kill(); console.error('Chrome did not start'); process.exit(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let id = 0;
const pending = new Map();
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
};
const send = (method, params = {}) => new Promise((r) => { const k = ++id; pending.set(k, r); ws.send(JSON.stringify({ id: k, method, params })); });
const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, timeout: 1_800_000 });
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? JSON.stringify(r.result.exceptionDetails));
  return r.result?.result?.value;
};

let failed = 0;
try {
  for (let i = 0; i < 50 && !(await evaluate('window.__ready === true')); i++) await sleep(100);
  for (const t of tests) {
    try {
      const r = await evaluate(`window.__run(${JSON.stringify(t)})`);
      writeFileSync(join(out, `${t}.json`), JSON.stringify(r, null, 1));
      console.log(`== ${t} (${r.wall_ms} ms)`);
      console.log(JSON.stringify(r.result, (k, v) => (typeof v === 'number' ? +v.toPrecision(5) : v)));
    } catch (e) {
      failed++;
      console.log(`== ${t} FAILED: ${e.message}`);
    }
  }
} finally {
  ws.close();
  proc.kill();
}
process.exit(failed ? 1 : 0);
