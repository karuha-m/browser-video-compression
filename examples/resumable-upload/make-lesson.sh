#!/usr/bin/env bash
# Builds the synthetic lesson used in the measurements: 120 s, 1920x1080 @ 30 fps, H.264 ~7.1 Mbps + AAC 128 kbps (~109 MB).
# Small slide text on the left, scrolling code on the right, synthetic narration (ffmpeg flite),
# light temporal noise (camera-like), and a sync marker every 10 s from t=5: a white 160x160 square
# in the bottom-right corner plus a 100 ms 6 kHz beep. avcheck.py uses the markers to measure A/V offset.
# Needs ffmpeg built with libflite and libfreetype (Debian/Ubuntu ffmpeg packages are).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p media && cd media
FONT="${FONT:-$(fc-match -f '%{file}' 'DejaVu Sans Mono')}"
D=120
python3 - <<'PY'
open('slide.txt', 'w').write('\n'.join(
    f"{i:02d}. Lesson 7 - Upload pipeline notes: chunk size 8 MiB, retry 0/1/3/5/10 s, checksum sha256, offset via HEAD, line {i}"
    for i in range(1, 23)))
open('scroll.txt', 'w').write('\n'.join(
    f"{i:04d}  const offset = await head(url); patch(url, file.slice(offset)); // step {i}" for i in range(1, 400)))
open('narr.txt', 'w').write(
    "Welcome to lesson seven. In this lesson we upload a long screen recording over a slow connection. "
    "The browser compresses the recording first, then sends it with the tus protocol. If the network drops, "
    "the upload resumes from the last byte the server confirmed. Watch the small text on the left and the "
    "scrolling code on the right; both must stay readable after compression. ")
PY
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "flite=textfile=narr.txt:voice=slt" -ar 48000 -ac 1 narr1.wav
BEEP="0.5*sin(2*PI*6000*t)*between(mod(t-5\,10)\,0\,0.1)*gte(t\,5)"
ffmpeg -hide_banner -loglevel error -y -stream_loop 6 -i narr1.wav -f lavfi -i "aevalsrc=${BEEP}:s=48000:d=$D" \
  -filter_complex "[0:a]atrim=0:$D,asetpts=N/SR/TB,volume=0.8[n];[n][1:a]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo[a]" \
  -map "[a]" -t $D audio.wav
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "color=c=0xf4f6fa:s=1920x1080:r=30:d=$D" -i audio.wav -filter_complex "\
[0:v]drawbox=x=960:y=0:w=960:h=1080:color=0x1e293b:t=fill,\
drawtext=fontfile=$FONT:text='Lesson 7 · Resumable upload':fontsize=44:fontcolor=0x0f172a:x=60:y=40,\
drawtext=fontfile=$FONT:textfile=slide.txt:fontsize=15:line_spacing=14:fontcolor=0x334155:x=60:y=130,\
drawtext=fontfile=$FONT:textfile=scroll.txt:fontsize=16:line_spacing=10:fontcolor=0xe2e8f0:x=990:y=1080-t*70,\
drawtext=fontfile=$FONT:text='%{pts\:hms}':fontsize=28:fontcolor=0x0f172a:x=60:y=1010,\
drawbox=x=1740:y=900:w=160:h=160:color=black:t=fill,\
drawbox=x=1740:y=900:w=160:h=160:color=white:t=fill:enable='gte(t,5)*lt(mod(t-5,10),0.1)',\
noise=alls=6:allf=t+u,format=yuv420p[v]" -map "[v]" -map 1:a \
  -c:v libx264 -preset medium -b:v 8M -maxrate 8M -bufsize 16M -g 60 -profile:v high \
  -c:a aac -b:a 128k -movflags +faststart -t $D lesson-1080p.mp4
rm -f narr1.wav audio.wav slide.txt scroll.txt narr.txt
ls -l lesson-1080p.mp4
