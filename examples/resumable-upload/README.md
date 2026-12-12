# Compress before a resumable upload: Uppy + tusd lab

A reproducible measurement of one question: **for a course recording, is it faster end to end to compress in the browser and then upload with tus, or to upload the original?** Every number below was measured on 2026-12-12 with the scripts in this folder; the raw rows are in [`results/2026-12-12.jsonl`](./results/2026-12-12.jsonl) (the last row was re-run from this folder as published).

Each case opens a fresh Chrome profile, picks the file through a real `<input type="file">`, optionally runs `compressVideo()`, uploads the result with Uppy + `@uppy/tus` to a local tusd, and then checks the stored file on the receiving side.

## Environment

| | |
|---|---|
| Machine | AMD Ryzen 7 5800H (16 threads), Linux, shared CI runner |
| Browser | Google Chrome 159, headless, driven by Playwright 1.66 (`launchPersistentContext`, so OPFS is on disk) |
| Uploader | `@uppy/core` 6.3.2 + `@uppy/tus` 6.0.1, `retryDelays: [0, 1000, 3000, 5000, 10000, 20000]`, single PATCH (no `chunkSize`) |
| Receiver | tusd v2.10.4, file store, `post-finish` HTTP hook |
| Compression | `browser-video-compression` 0.2.0, `maxWidthOrHeight: 1280` (720p) unless noted, default quality, output to OPFS |
| Link | `lab.mjs`: a TCP proxy in front of tusd that limits the uplink (browser → tusd) to 10 or 3 Mbit/s; responses are not limited |
| Network drop | when 40% of the file has crossed the link, the proxy closes every connection and resets new ones for 8 s |
| Sample | `make-lesson.sh`: 120 s, 1920×1080 @ 30 fps, H.264 7.1 Mbit/s + AAC 128 kbit/s, **109,001,390 bytes** (sha256 `1fd71801…7777b9863`); 15 px slide text, scrolling code, synthetic narration, light camera-like noise, and an A/V sync marker every 10 s |

## Results

"Select → receiver confirmed" runs from the `change` event of the file input to tusd's `post-finish` hook (the client's `upload-success` fired within 1 ms of it in every run). "Repeated bytes" is what crossed the link beyond the file size, minus the same mode's request overhead without a drop (about 2.5 KB); it includes the headers of the extra HEAD and PATCH after reconnecting.

| Case | Uplink | Drop | Uploaded | Compress | Upload | Select → receiver confirmed | Repeated bytes |
|---|---|---|---|---|---|---|---|
| Original | 10 Mbit/s | – | 109.0 MB | – | 87.5 s | **87.5 s** | – |
| Compressed 720p | 10 Mbit/s | – | 24.3 MB | 31.8 s | 19.5 s | **51.3 s** | – |
| Original | 10 Mbit/s | once | 109.0 MB | – | 96.5 s / 96.5 s | **96.5 s** (2 runs) | 66,835 B |
| Compressed 720p | 10 Mbit/s | once | 24.3 MB | 30.8 s / 30.4 s / 30.5 s | 28.6 s / 28.6 s / 28.6 s | **59.4 s / 59.0 s / 59.1 s** (3 runs) | 66,834 B |
| Compressed, kept 1080p (`maxWidthOrHeight: 1920`) | 10 Mbit/s | once | 50.0 MB | 15.1 s | 49.2 s | **64.2 s** | 66,835 B |
| Original | 3 Mbit/s | once | 109.0 MB | – | 300.2 s | **300.2 s** | 66,835 B |
| Compressed 720p | 3 Mbit/s | once | 24.3 MB | 32.1 s | 74.0 s | **106.1 s** | 58,642 B |
| Encoder throws after 90 frames (injected) | 10 Mbit/s | – | 109.0 MB (original) | 0.9 s, then fallback | 87.5 s | **88.4 s** | – |
| Encoder stops producing output after 90 frames (injected) | 10 Mbit/s | – | 109.0 MB (original) | 125.1 s, then fallback | 87.5 s | **212.5 s** | – |

What this shows, and only for this machine and this sample:

- **Compressing first was faster end to end in every healthy case**: 41% less time at 10 Mbit/s without a drop (51.3 s vs 87.5 s), 38% less with one drop (59.4 s vs 96.5 s), and 65% less at 3 Mbit/s with one drop (106.1 s vs 300.2 s). The slower the uplink, the larger the gain, because the 31 s of encoding is a fixed cost.
- **A drop cost about 9 s either way** (8 s outage plus reconnect delays) and **about 59–67 KB of repeated data**: tusd keeps the bytes it received before the connection broke, so the client resumes from the offset tusd reports (`HEAD`), not from zero.
- **The compressed copy survives the drop.** It is stored in OPFS until `result.dispose()`, so the resumed PATCH reads the same bytes and nothing is re-encoded. The receiver's sha256 matched the bytes the browser sent in all 12 runs.
- **A hard encoder failure costs almost nothing** (0.9 s, then the original is uploaded with `skipReason: 'failed'`).
- **A silent encoder stall is expensive**: the watchdog (`stallTimeoutMs`, default 90 s) fired after 95 s without progress, and the whole run took 212.5 s, 125 s more than uploading the original directly. If your users' devices stall, lower `stallTimeoutMs`.
- **720p blurs 15 px slide text.** Digits stay readable but 0 and 8 become easy to confuse; keeping 1080p (`maxWidthOrHeight: 1920`) kept the text sharp, still halved the file (50.0 MB) and finished in 64.2 s vs 96.5 s for the original. [Crop comparison: original / 1080p re-encode / 720p](https://storage2.maoertech.cn/videokit-fixtures/tus-lab-2026-12-12/small-text-compare.png). Ten-second clips to play side by side: [original 1080p](https://storage2.maoertech.cn/videokit-fixtures/tus-lab-2026-12-12/clip-original-1080p.mp4), [compressed 1080p](https://storage2.maoertech.cn/videokit-fixtures/tus-lab-2026-12-12/clip-compressed-1080p.mp4), [compressed 720p](https://storage2.maoertech.cn/videokit-fixtures/tus-lab-2026-12-12/clip-compressed-720p.mp4).

Not measured: phones or low-end laptops (encoding there can take several times longer and eat the saving on fast links), real mobile networks (the drop here is a connection reset, not a timeout), and uploads larger than 109 MB.

## Receiver-side acceptance checks

`avcheck.py <stored file> --reference <source>` runs on the receiving side and fails the upload when any of these is off:

| Check | How | Threshold |
|---|---|---|
| Bytes intact | sha256 of the stored file vs the sha256 the browser computed over the exact bytes it sent | equal |
| Audio track lost | ffprobe: the stored file must have an audio stream | present |
| Truncated or padded | container duration vs the source | ≤ 0.1 s |
| A/V out of sync | the sample has a white square and a 6 kHz beep every 10 s; the audio–video offset of each of the 12 markers is measured with ffmpeg (signalstats / silencedetect) and compared with the source | ≤ 45 ms per marker |

All 12 uploads passed: 12 of 12 markers found, 0 ms drift, duration within 0.021 s (the AAC encoder delay). The checks were also run against two broken files to make sure they fail: a copy with the audio delayed by 120 ms (reported 119.3 ms drift on every marker) and a copy without audio (reported missing audio).

The two injected encoder faults (`?inject=fail`, `?inject=stall` in `src/page.js`) are the acceptance cases for the fallback path: the run passes when the original is uploaded and its sha256 matches the source.

## Run it

Needs Node 20+, ffmpeg with libflite and libfreetype, Python 3, Google Chrome, and a [tusd binary](https://github.com/tus/tusd/releases).

```bash
cd examples/resumable-upload
npm install && npm run build
./make-lesson.sh                         # writes media/lesson-1080p.mp4

tusd -host 127.0.0.1 -port 1080 -upload-dir ./uploads \
  -hooks-http http://127.0.0.1:1090/ -hooks-enabled-events post-finish \
  -cors-allow-origin '.*' &
node lab.mjs &                           # page :1083, throttled link :1081, control :1082, hook :1090

node run.mjs compress none 10 1          # one case: mode, injected fault, uplink Mbit/s, drop once
./matrix.sh                              # the cases in the table; rows go to results/local.jsonl
```

Use your own recording with `LESSON=/path/to/file.mp4`; the sync check needs the markers, the other checks work on any file. Encoder builds differ, so your compressed sizes and times will not match byte for byte.

## Using it in your uploader

```js
import Uppy from '@uppy/core';
import Tus from '@uppy/tus';
import { compressVideo } from 'browser-video-compression';

const uppy = new Uppy().use(Tus, {
  endpoint: '/files/',
  retryDelays: [0, 1000, 3000, 5000, 10000, 20000],
});

input.addEventListener('change', async () => {
  const original = input.files[0];
  // Slides with small text: keep 1080p and only lower the bitrate.
  const result = await compressVideo(original, { maxWidthOrHeight: 1920 });
  uppy.addFile({ name: original.name, type: 'video/mp4', data: result.file });
  uppy.once('complete', () => result.dispose()); // keep the copy until the upload settles
  await uppy.upload();
});
```

Integrating this into a specific upload entry point (your uploader, your receiver, your acceptance date)? Describe it in the form on [videokit.cc/en/browser-video-compression/tus-resumable-upload](https://www.videokit.cc/en/browser-video-compression/tus-resumable-upload#contact).
