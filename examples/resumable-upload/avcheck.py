"""Receiver-side acceptance checks for one uploaded file.
Usage: python3 -I avcheck.py <file> [--reference <source>]
Prints JSON: sha256, streams, audio present, durations, sync markers offset (audio - video) per marker.
Markers: white 160x160 square at bottom-right corner (last 1/12 width, last 5/27 height region) and a 6 kHz beep, every 10 s from t=5.
"""
import hashlib, json, re, subprocess, sys

def sha256(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''):
            h.update(b)
    return h.hexdigest()

def probe(p):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries',
        'stream=index,codec_type,codec_name,width,height,duration,start_time,nb_frames:format=duration',
        '-of', 'json', p], capture_output=True, text=True, check=True).stdout
    return json.loads(out)

def video_onsets(p, w, h):
    # marker square: x 1740..1900, y 900..1060 on 1920x1080 -> scale to actual size
    sx, sy = w / 1920, h / 1080
    cx, cy, cw, ch = int(1760 * sx), int(920 * sy), max(8, int(120 * sx)), max(8, int(120 * sy))
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', p, '-map', '0:v:0', '-vf',
        f'crop={cw}:{ch}:{cx}:{cy},signalstats,metadata=print:key=lavfi.signalstats.YAVG', '-f', 'null', '-'],
        capture_output=True, text=True)
    times, cur = [], None
    for line in r.stderr.splitlines():
        m = re.search(r'pts_time:([\d.]+)', line)
        if m: cur = float(m.group(1)); continue
        m = re.search(r'YAVG=([\d.]+)', line)
        if m and cur is not None:
            if float(m.group(1)) > 128 and (not times or cur - times[-1] > 1.0):
                times.append(cur)
    return times

def audio_onsets(p):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', p, '-map', '0:a:0', '-af',
        'bandpass=f=6000:width_type=q:w=30,bandpass=f=6000:width_type=q:w=30,silencedetect=n=-30dB:d=0.03', '-f', 'null', '-'],
        capture_output=True, text=True)
    return [float(x) for x in re.findall(r'silence_end: ([\d.]+)', r.stderr)]

def check(p):
    info = probe(p)
    v = next((s for s in info['streams'] if s['codec_type'] == 'video'), None)
    a = next((s for s in info['streams'] if s['codec_type'] == 'audio'), None)
    res = {'file': p, 'sha256': sha256(p), 'video': v and {k: v.get(k) for k in ('codec_name', 'width', 'height', 'duration', 'start_time', 'nb_frames')},
           'audio': a and {k: a.get(k) for k in ('codec_name', 'duration', 'start_time')}, 'format_duration': float(info['format']['duration'])}
    if v and a:
        vt = video_onsets(p, v['width'], v['height'])
        at = audio_onsets(p)
        pairs = []
        for t in vt:
            near = [x for x in at if abs(x - t) < 0.5]
            if near: pairs.append([round(t), round((near[0] - t) * 1000, 1)])
        res['markers_video'] = len(vt); res['markers_audio'] = len(at); res['av_offsets_ms'] = pairs
    return res

if __name__ == '__main__':
    args = sys.argv[1:]
    out = check(args[0])
    if '--reference' in args:
        ref = check(args[args.index('--reference') + 1])
        out['reference_offsets_ms'] = ref.get('av_offsets_ms')
        checks = {}
        checks['audio_present'] = out['audio'] is not None
        checks['duration_delta_s'] = round(abs(out['format_duration'] - ref['format_duration']), 3)
        got = dict((k, v) for k, v in (out.get('av_offsets_ms') or []))
        want = dict((k, v) for k, v in (ref.get('av_offsets_ms') or []))
        if want and all(k in got for k in want):
            drift = [round(got[k] - want[k], 1) for k in sorted(want)]
            checks['sync_drift_ms'] = drift
            checks['sync_max_abs_drift_ms'] = max(abs(d) for d in drift)
        else:
            checks['sync_markers_match'] = False
        checks['pass'] = bool(checks['audio_present'] and checks['duration_delta_s'] <= 0.1 and checks.get('sync_max_abs_drift_ms', 1e9) <= 45)
        out['checks'] = checks
    print(json.dumps(out, ensure_ascii=False))
