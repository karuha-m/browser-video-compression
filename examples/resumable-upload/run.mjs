// One measured case. Needs tusd on :1080 and `node lab.mjs` running.
// Usage: node run.mjs <mode original|compress> <inject none|fail|stall> <mbps> <cut 0|1> [label]
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const HERE = path.dirname(new URL(import.meta.url).pathname);

const [mode, inject, mbps, cut, label = `${mode}-${inject}-${mbps}m-cut${cut}`] = process.argv.slice(2);
const SRC = process.env.LESSON ?? path.join(HERE, 'media/lesson-1080p.mp4');
const RESULTS = process.env.RESULTS ?? path.join(HERE, 'results/local.jsonl');
const ctl = async (p) => (await fetch(`http://127.0.0.1:1082${p}`)).json();
const metric = async () => {
  const txt = await (await fetch(`http://127.0.0.1:${process.env.TUSD_PORT ?? 1080}/metrics`)).text();
  return Number(txt.match(/^tusd_bytes_received (\S+)/m)?.[1] ?? NaN);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await ctl(`/reset?mbps=${mbps}`);
const recv0 = await metric();
const profile = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'bvc-lab-'));
const ctx = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
await page.goto(`http://127.0.0.1:1083/?mode=${mode}&inject=${inject}&max=${process.env.MAX_SIDE ?? 1280}`);
await page.setInputFiles('#file', SRC);

let didCut = false;
const deadline = Date.now() + 30 * 60e3;
let st;
while (Date.now() < deadline) {
  st = await page.evaluate(() => ({ ...window.__lab, events: undefined }));
  if (st.finished || st.failed) break;
  if (cut === '1' && !didCut && st.tPrepared) {
    const link = await ctl('/');
    if (link.fromClient >= 0.4 * st.sendSize) { await ctl('/cut?ms=8000'); didCut = true; }
  }
  await sleep(200);
}
const full = await page.evaluate(() => window.__lab);
await ctx.close();
fs.rmSync(profile, { recursive: true, force: true });
await sleep(300);
const link = await ctl('/');
const recv1 = await metric();
const fin = link.finished.at(-1);
const out = {
  label, mode, inject, maxSide: Number(process.env.MAX_SIDE ?? 1280), mbps: Number(mbps), cut: cut === '1',
  originalSize: full.originalSize, sendSize: full.sendSize, compressed: full.compressed ?? false,
  skipReason: full.skipReason ?? null, skipError: full.skipError ?? null, storage: full.storage ?? null,
  prepareS: full.tPrepared && (full.tPrepared - full.t0) / 1000,
  uploadS: full.tDone && (full.tDone - full.tPrepared) / 1000,
  clientTotalS: full.tDone && (full.tDone - full.t0) / 1000,
  receiverConfirmS: fin && (fin.t - full.t0) / 1000,
  linkBytesFromClient: link.fromClient, linkOverheadBytes: link.fromClient - full.sendSize,
  tusdBytesReceived: recv1 - recv0, cuts: link.cuts.map((c) => ({ atBytes: c.fromClient, ms: c.ms })),
  retries: full.events.filter((e) => e.type === 'upload-retry').length,
  errors: full.events.filter((e) => e.type === 'upload-error' || e.type === 'error').map((e) => e.message),
  failed: !!full.failed, sentSha256: full.sentSha256,
};
if (fin?.path) {
  const chk = JSON.parse(execFileSync('python3', ['-I', path.join(HERE, 'avcheck.py'), fin.path, '--reference', SRC], { encoding: 'utf8' }));
  out.receiver = { size: fs.statSync(fin.path).size, sha256: chk.sha256, shaMatchesSent: chk.sha256 === full.sentSha256, video: chk.video, audio: chk.audio, checks: chk.checks };
}
fs.mkdirSync(path.dirname(RESULTS), { recursive: true });
fs.appendFileSync(RESULTS, JSON.stringify(out) + '\n');
console.log(JSON.stringify(out, null, 1));
