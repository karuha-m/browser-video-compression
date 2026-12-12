// Browser side of the lab: choose a file -> (optionally) compress -> Uppy + tus upload.
import Uppy from '@uppy/core';
import Tus from '@uppy/tus';
import { compressVideo } from 'browser-video-compression';

const params = new URLSearchParams(location.search);
const MODE = params.get('mode') ?? 'original'; // original | compress
const INJECT = params.get('inject') ?? 'none'; // none | fail | stall
const ENDPOINT = params.get('endpoint') ?? 'http://127.0.0.1:1081/files/';
const STALL_MS = Number(params.get('stallMs') ?? 90000);
const MAX_SIDE = Number(params.get('max') ?? 1280);

const state = (window.__lab = { mode: MODE, inject: INJECT, events: [] });
const log = (type, data = {}) => state.events.push({ t: Date.now(), type, ...data });

function injectEncoderFault() {
  if (INJECT === 'none') return;
  const proto = VideoEncoder.prototype;
  const encode = proto.encode;
  let frames = 0;
  if (INJECT === 'fail') {
    // Hard failure: the encoder throws after 90 frames (3 s of video).
    proto.encode = function (frame, opts) {
      if (++frames > 90) throw new DOMException('injected encoder failure', 'EncodingError');
      return encode.call(this, frame, opts);
    };
  } else if (INJECT === 'stall') {
    // Silent stall: after 90 frames the encoder accepts frames but never outputs, and flush never settles.
    const flush = proto.flush;
    proto.encode = function (frame, opts) {
      if (++frames > 90) return;
      return encode.call(this, frame, opts);
    };
    proto.flush = function () {
      return frames > 90 ? new Promise(() => {}) : flush.call(this);
    };
  }
  log('inject', { kind: INJECT });
}

document.getElementById('file').addEventListener('change', async (e) => {
  const original = e.target.files[0];
  state.t0 = Date.now();
  state.originalSize = original.size;
  log('selected', { size: original.size });
  let file = original;
  let result = null;
  if (MODE === 'compress') {
    injectEncoderFault();
    result = await compressVideo(original, {
      maxWidthOrHeight: MAX_SIDE,
      stallTimeoutMs: STALL_MS,
      onProgress: (p) => { state.encodeProgress = p; },
    });
    file = result.file;
    state.compressed = result.compressed;
    state.skipReason = result.skipReason ?? null;
    state.skipError = result.error ? String(result.error?.message ?? result.error) : null;
    state.storage = result.storage ?? null;
    log('prepared', { compressed: result.compressed, size: file.size, skipReason: state.skipReason });
  }
  state.tPrepared = Date.now();
  state.sendSize = file.size;

  const uppy = new Uppy({ autoProceed: false });
  uppy.use(Tus, {
    endpoint: ENDPOINT,
    retryDelays: [0, 1000, 3000, 5000, 10000, 20000],
    removeFingerprintOnSuccess: true,
  });
  uppy.on('upload-error', (_f, err) => log('upload-error', { message: String(err?.message ?? err) }));
  uppy.on('upload-retry', () => log('upload-retry'));
  uppy.on('upload-progress', (_f, p) => { state.bytesUploaded = p.bytesUploaded; });
  uppy.on('upload-success', async (_f, res) => {
    state.tDone = Date.now();
    state.uploadURL = res.uploadURL;
    log('upload-success', { url: res.uploadURL });
    // Hash the exact bytes that were sent (after timing) so the receiver can compare.
    const buf = await file.arrayBuffer();
    const h = await crypto.subtle.digest('SHA-256', buf);
    state.sentSha256 = [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
    await result?.dispose();
    state.finished = true;
  });
  uppy.on('error', (err) => { log('error', { message: String(err?.message ?? err) }); state.failed = true; });
  uppy.addFile({ name: MODE === 'compress' && result?.compressed ? 'lesson-720p.mp4' : original.name, type: file.type || 'video/mp4', data: file, source: 'local' });
  state.tUploadStart = Date.now();
  log('upload-start');
  const out = await uppy.upload();
  if (out?.failed?.length) { state.failed = true; log('failed', { n: out.failed.length }); }
});
