#!/usr/bin/env python3
"""Make note charts for the rhythm game from MP3s, with numpy + ffmpeg only.

    python tools/make_charts.py            # all songs in SONGS
    python tools/make_charts.py angel      # one song

Pipeline per song: decode to mono 22.05 kHz -> STFT -> log-band spectral flux (onset strength),
chroma, RMS, centroid -> tempo (autocorrelation, refined on a long lag) -> beat grid (DP beat
tracker, replaced by a straight least-squares grid when the tempo is steady) -> 16th-note grid
candidates scored by onset strength -> per difficulty: greedy pick with a density target and a
minimum gap -> lanes follow melodic motion (chroma) -> chords on strong low-end hits -> sustains
where the sound holds -> "surge" phrases. Output: charts/<id>.json.
"""
import json
import os
import subprocess
import sys

import numpy as np

SR = 22050
HOP = 512
NFFT = 2048
FPS = SR / HOP
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# id, title, artist (in menu order)
SONGS = [
    ('my-life-my-rules', 'My Life My Rules', 'BOULEVARD DEPO & 161 & Лауд'),
    ('forest-clouds', 'Forest Clouds', 'Windhand'),
    ('angel', 'Angel (Original Mix)', 'Wisdy, Cinta Ramlan'),
    ('your-love', 'Your Love', 'She Wants Revenge'),
    ('terror', 'Terror', 'KMFDM'),
    ('bait-and-switch', 'Bait And Switch', 'KMFDM'),
    ('fuck-me', 'Fuck Me', 'PIG, KMFDM'),
    ('destiny', 'Destiny', 'John Talabot, Pional'),
    ('impulsive', 'IMPULSIVE', 'Thekidszn'),
    ('baby-i-need-your-love', 'Baby, I Need Your Love', 'SebaLazi'),
    ('feel-what-you-want', 'Feel What You Want (Slowed Down Extended)', 'Phonique feat. Rebecca'),
    ('still-love-you', 'still love you (super slowed + reverb)', 'GLM-RST'),
]

DIFFS = {
    # lanes, allowed 16th positions, min gap (s), notes/s, chord rates, sustains: min gap to the next
    # note (beats), max share of notes that are holds; max_run = most notes in a row on one lane;
    # jump_gap = beats needed before a 2-lane jump is allowed (None = never); hold_over = a hold may
    # continue while notes come in other lanes (else it must end before the next note)
    'easy':   dict(lanes=3, subs=(0,), gap=0.42, nps=1.0, chords=0.0, triple=0.0,
                   hold=2.0, hold_max=0.18, max_run=2, jump_gap=None, hold_over=False),
    'medium': dict(lanes=4, subs=(0, 2), gap=0.24, nps=1.9, chords=0.04, triple=0.0,
                   hold=2.0, hold_max=0.12, max_run=3, jump_gap=1.5, hold_over=True),
    'hard':   dict(lanes=5, subs=(0, 1, 2, 3), gap=0.15, nps=3.0, chords=0.10, triple=0.0,
                   hold=2.0, hold_max=0.12, max_run=3, jump_gap=0.5, hold_over=True),
    'expert': dict(lanes=5, subs=(0, 1, 2, 3), gap=0.105, nps=4.4, chords=0.17, triple=0.03,
                   hold=2.0, hold_max=0.08, max_run=3, jump_gap=0.5, hold_over=True),
}
MIN_HOLD_BEATS = 1.0     # shorter sustains are fiddly: make them plain taps
SUB_WEIGHT = {0: 1.0, 2: 0.78, 1: 0.5, 3: 0.55}


def decode(path):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR),
                          '-f', 'f32le', '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32)


def frame_time(f):
    """Seconds for (fractional) frame index f: the centre of its analysis window."""
    return (np.asarray(f) * HOP + NFFT / 2) / SR + 0.012   # +12 ms: measured on synthetic kicks


def features(y):
    n = 1 + (len(y) - NFFT) // HOP
    win = np.hanning(NFFT).astype(np.float32)
    freqs = np.fft.rfftfreq(NFFT, 1 / SR).astype(np.float32)
    edges = np.geomspace(30, 11000, 41)
    bidx = np.digitize(freqs, edges) - 1
    M = np.zeros((40, len(freqs)), np.float32)
    for b in range(40):
        M[b, bidx == b] = 1
    C = np.zeros((12, len(freqs)), np.float32)
    midi = 69 + 12 * np.log2(np.maximum(freqs, 1) / 440)
    pc = np.round(midi).astype(int) % 12
    ok = (freqs >= 60) & (freqs <= 2200)
    for k in range(12):
        C[k, ok & (pc == k)] = 1
    bands = np.empty((n, 40), np.float32)
    chroma = np.empty((n, 12), np.float32)
    rms = np.empty(n, np.float32)
    cent = np.empty(n, np.float32)
    step = 1024
    for s in range(0, n, step):
        e = min(n, s + step)
        idx = np.arange(s, e)[:, None] * HOP + np.arange(NFFT)[None, :]
        fr = y[idx] * win
        mag = np.abs(np.fft.rfft(fr, axis=1)).astype(np.float32)
        bands[s:e] = (mag * mag) @ M.T
        chroma[s:e] = mag @ C.T
        rms[s:e] = np.sqrt(np.mean(fr * fr, axis=1))
        cent[s:e] = (mag @ freqs) / (mag.sum(1) + 1e-9)
    low_bands = int(np.searchsorted(edges, 160))
    high_from = int(np.searchsorted(edges, 2500))
    L = np.log1p(100 * bands / (bands.mean() + 1e-12))
    d = np.maximum(0, L - np.vstack([L[:1], L[:-1]]))
    flux = d.sum(1)
    low = d[:, :low_bands].sum(1)
    high = d[:, high_from:].sum(1)
    return dict(flux=detrend(flux), low=detrend(low), high=detrend(high), chroma=chroma, rms=rms, cent=cent, n=n)


def moving_avg(x, w):
    w = max(1, int(w))
    k = np.ones(w) / w
    return np.convolve(x, k, mode='same')


def detrend(x):
    x = np.maximum(0, x - moving_avg(x, FPS * 0.4))
    return x / (np.percentile(x, 99.5) + 1e-9)


def parabolic(a, i):
    if 0 < i < len(a) - 1:
        den = a[i - 1] - 2 * a[i] + a[i + 1]
        if den != 0:
            return i + 0.5 * (a[i - 1] - a[i + 1]) / den
    return float(i)


def estimate_period(env):
    e = env - env.mean()
    f = np.fft.rfft(e, 2 * len(e))
    ac = np.fft.irfft(f * np.conj(f))[:len(e)]
    ac /= ac[0]
    best, bestP = -1e9, None
    for bpm in np.arange(55, 200, 0.25):
        P = 60 * FPS / bpm
        s = 0
        for h, w in ((1, 1.0), (2, 0.5), (4, 0.25), (0.5, 0.25)):
            lag = P * h
            if lag < 2 or lag >= len(ac) - 1:
                continue
            i = int(lag)
            s += w * (ac[i] + (lag - i) * (ac[i + 1] - ac[i]))
        prior = np.exp(-0.5 * (np.log2(bpm / 115) / 0.9) ** 2)
        s *= 0.4 + 0.6 * prior
        if s > best:
            best, bestP = s, P
    # refine on long lags (8, 16, 32 beats) where a few frames error spread over many beats is small
    P = bestP
    for mult in (8, 16, 32):
        lag = P * mult
        if lag + 4 >= len(ac):
            break
        lo, hi = int(lag) - 3, int(lag) + 4
        i = lo + int(np.argmax(ac[lo:hi]))
        P = parabolic(ac, i) / mult
    return P


def interp(env, pos):
    pos = np.clip(pos, 0, len(env) - 1.001)
    i = pos.astype(int)
    fr = pos - i
    return env[i] * (1 - fr) + env[i + 1] * fr


def peak_at(env, pos, rad=1.2):
    """Max of env within +-rad frames of each (fractional) position."""
    out = np.zeros(len(pos))
    for off in np.linspace(-rad, rad, 7):
        out = np.maximum(out, interp(env, pos + off))
    return out


def beat_track(env, P, tight=100.0):
    N = len(env)
    e = env / (env.std() + 1e-9)
    score = e.copy()
    back = -np.ones(N, int)
    lo, hi = int(round(P / 2)), int(round(P * 2))
    offs = np.arange(-hi, -lo + 1)
    cost = -tight * np.log(-offs / P) ** 2
    for t in range(hi, N):
        c = score[t + offs] + cost
        k = int(np.argmax(c))
        score[t] = e[t] + c[k]
        back[t] = t + offs[k]
    t = N - hi + int(np.argmax(score[N - hi:]))
    beats = []
    while t >= 0:
        beats.append(t)
        t = back[t]
    return np.array(beats[::-1], float)


def global_grid(e, P, n):
    """Best straight grid (period, phase) by direct search: mean onset strength on the beats.
    Electronic tracks sit on a fixed grid; this is immune to the DP tracker's off-beat flips."""
    e2 = np.maximum(e, np.maximum(np.roll(e, 1), np.roll(e, -1)))   # +-1 frame tolerance
    best = (-1, P, 0.0)
    for p in P * (1 + np.linspace(-0.004, 0.004, 33)):
        for a in np.arange(0, p, 0.25):
            s = interp(e2, np.arange(a, n - 1, p)).mean()
            if s > best[0]:
                best = (s, p, a)
    s, p, a = best
    fine = (-1, p, a)
    for dp in np.linspace(-0.01, 0.01, 21):           # fine refinement on the undilated curve
        for da in np.arange(-1.0, 1.0, 0.05):
            q = interp(e, np.arange(a + da, n - 1, p + dp)).mean()
            if q > fine[0]:
                fine = (q, p + dp, a + da)
    return s, fine[1], fine[2]


def make_grid(env, low, P, n):
    """Beat positions (fractional frames) over the whole song."""
    e = env + 0.8 * low            # kicks pick the on-beat over the off-beat
    s_glob, p, a = global_grid(e, P, n)
    b = beat_track(env, P)
    e2 = np.maximum(e, np.maximum(np.roll(e, 1), np.roll(e, -1)))
    s_dp = interp(e2, b).mean()
    if s_glob >= 0.8 * s_dp:
        beats = np.arange(a, n - 1, p)
        return beats[beats >= 0], p, True
    # unsteady tempo: smooth the DP beats with a sliding local fit and extrapolate the ends
    sm = b.copy()
    for k in range(len(b)):
        lo, hi = max(0, k - 4), min(len(b), k + 5)
        x = np.arange(lo, hi)
        c = np.polyfit(x, b[lo:hi], 1)
        sm[k] = np.polyval(c, k)
    head = np.arange(sm[0] - P, -1, -P)[::-1]
    tail = np.arange(sm[-1] + P, n - 1, P)
    return np.concatenate([head, sm, tail]), P, False


def local_ref(x, t_frames, win_s=6.0):
    """Rolling 90th percentile of x around each frame, block-computed and interpolated."""
    blk = int(FPS)
    nb = len(x) // blk + 1
    pts = np.array([np.percentile(x[max(0, (k - int(win_s)) * blk):(k + int(win_s) + 1) * blk], 90)
                    for k in range(nb)])
    return np.interp(t_frames, np.arange(nb) * blk + blk / 2, pts)


def choose(cands, cfg, active_s, beat_s):
    """Greedy: strongest candidates first, keep a minimum gap, stop at the density target."""
    allowed = np.isin(cands['sub'], cfg['subs'])
    idx = np.where(allowed & (cands['score'] > 0.16))[0]
    idx = idx[np.argsort(-cands['score'][idx])]
    target = int(cfg['nps'] * active_s)
    gap = max(cfg['gap'], 0.0)
    times = cands['t']
    taken = np.zeros(len(times), bool)
    sel_t = []
    import bisect
    for k in idx:
        t = times[k]
        j = bisect.bisect_left(sel_t, t)
        if j > 0 and t - sel_t[j - 1] < gap - 1e-6:
            continue
        if j < len(sel_t) and sel_t[j] - t < gap - 1e-6:
            continue
        sel_t.insert(j, t)
        taken[k] = True
        if len(sel_t) >= target:
            break
    return np.where(taken)[0]


def lanes_for(sel, cands, F, N, beat_s, rng, cfg):
    t = cands['t'][sel]
    fr = cands['f'][sel]
    ch = F['chroma']
    pcs = []
    for f in fr:
        a = int(f)
        pcs.append(int(np.argmax(ch[a:a + 5].mean(0))))
    cent = F['cent'][np.clip(fr.astype(int) + 2, 0, F['n'] - 1)]
    lo, hi = np.percentile(F['cent'], 10), np.percentile(F['cent'], 90)
    cpct = np.clip((cent - lo) / (hi - lo + 1e-9), 0, 1)
    lanes = np.zeros(len(sel), int)
    lane = N // 2
    run = 0                        # notes in a row on the current lane, minus one
    for k in range(len(sel)):
        gap = t[k] - t[k - 1] if k else 99
        if k == 0 or gap > 2.5 * beat_s:
            lane = int(round(cpct[k] * (N - 1)))
            if k and lane == lanes[k - 1] and run + 1 >= cfg['max_run']:
                lane = lane + 1 if lane < N - 1 else lane - 1
            run = run + 1 if k and lane == lanes[k - 1] else 0
        else:
            d = (pcs[k] - pcs[k - 1] + 6) % 12 - 6
            step = 0 if d == 0 else int(np.sign(d)) * (1 if abs(d) <= 2 else 2)
            jg = cfg['jump_gap']
            if abs(step) == 2 and (jg is None or gap < jg * beat_s):
                step = int(np.sign(step))            # no 2-lane jumps on quick notes
            prev = lane
            lane += step
            if lane < 0:                             # past an edge: stop at the edge, or step back in
                lane = 0 if prev != 0 else 1
            if lane > N - 1:
                lane = N - 1 if prev != N - 1 else N - 2
            if lane == prev and run + 1 >= cfg['max_run']:
                # break up same-lane streams: move one lane, picking a side at random where there's room
                lane = prev + 1 if prev == 0 or (prev < N - 1 and rng.random() < 0.5) else prev - 1
            run = run + 1 if lane == prev else 0
        lanes[k] = lane
    return lanes


def build(song_id, title, artist):
    path = os.path.join(ROOT, 'audio', song_id + '.mp3')
    y = decode(path)
    dur = len(y) / SR
    F = features(y)
    del y
    env = 0.6 * F['flux'] + 0.25 * F['low'] + 0.15 * F['high']
    P = estimate_period(env)
    beats, P, steady = make_grid(env, F['low'], P, F['n'])
    bpm = 60 * FPS / P
    # bar phase: beat index mod 4 with the most low-end onset
    lows = peak_at(F['low'], beats)
    phase = int(np.argmax([lows[k::4].mean() for k in range(4)]))

    # 16th grid candidates
    pos, sub, bi = [], [], []
    for k in range(len(beats) - 1):
        for s in range(4):
            pos.append(beats[k] + (beats[k + 1] - beats[k]) * s / 4)
            sub.append(s)
            bi.append(k)
    pos = np.array(pos)
    sub = np.array(sub)
    bi = np.array(bi)
    strength = peak_at(env, pos)
    ref = local_ref(env, pos)
    rel = strength / (ref + 0.05)
    ab = strength / (np.percentile(strength, 98) + 1e-9)
    rms_s = moving_avg(F['rms'], FPS * 0.3)
    gate = interp(rms_s, pos) > 0.06 * np.percentile(F['rms'], 95)
    w = np.array([SUB_WEIGHT[s] for s in sub])
    downbeat = (sub == 0) & ((bi - phase) % 4 == 0)
    score = w * (0.65 * np.minimum(rel, 1.6) + 0.35 * np.minimum(ab, 1.3)) * (1 + 0.12 * downbeat) * gate
    cands = dict(t=frame_time(pos), f=pos, sub=sub, bi=bi, score=score,
                 low=peak_at(F['low'], pos), down=downbeat)
    active_s = gate.sum() / (len(gate) / max(1e-9, (frame_time(pos[-1]) - frame_time(pos[0]))))
    beat_s = P / FPS

    rng = np.random.default_rng(7)
    charts = {}
    for name, cfg in DIFFS.items():
        sel = choose(cands, cfg, active_s, beat_s)
        sel = sel[cands['t'][sel] > 1.2]          # leave a moment before the first note
        N = cfg['lanes']
        lanes = lanes_for(sel, cands, F, N, beat_s, rng, cfg)
        t = cands['t'][sel]
        notes = []
        lowv = cands['low'][sel]
        thr_ch = np.quantile(lowv, 1 - cfg['chords']) if cfg['chords'] > 0 else np.inf
        thr_tr = np.quantile(lowv, 1 - cfg['triple']) if cfg['triple'] > 0 else np.inf
        # chords first: the lanes each note occupies
        groups = []
        for k in range(len(sel)):
            group = [int(lanes[k])]
            on_beat = cands['sub'][sel[k]] in (0, 2)
            if N >= 4 and on_beat and lowv[k] >= thr_ch:
                other = group[0] + 2 if group[0] + 2 < N else group[0] - 2
                if N == 4 and other < 0:
                    other = group[0] + 1
                group.append(other)
                if N == 5 and lowv[k] >= thr_tr and cands['down'][sel[k]]:
                    group = [0, 2, 4] if group[0] % 2 == 0 else [1, 3, 4]
            groups.append(sorted(set(group)))
        # sustains where the sound holds; then keep only the strongest few
        hold_len = np.zeros(len(sel))
        hold_str = np.zeros(len(sel))
        for k in range(len(sel)):
            nxt = t[k + 1] if k + 1 < len(t) else t[k] + 4 * beat_s
            if cfg['hold_over']:
                # until the next note in any of this note's lanes, or the next chord; at most 4.5 beats
                mine = set(groups[k])
                j = k + 1
                while j < len(t) and len(groups[j]) == 1 and not (mine & set(groups[j])):
                    j += 1
                nxt = min(t[j] if j < len(t) else t[k] + 4 * beat_s, t[k] + 4.5 * beat_s)
            g = nxt - t[k]
            if g < cfg['hold'] * beat_s:
                continue
            f0 = int(cands['f'][sel[k]])
            f1 = int(f0 + g * FPS * 0.25)
            f2 = int(f0 + g * FPS * 0.75)
            if f2 <= f1:
                continue
            r0 = F['rms'][f0:f0 + 4].mean() + 1e-9
            rm = F['rms'][f1:f2 + 1].mean()
            pc = int(np.argmax(F['chroma'][f0:f0 + 5].mean(0)))
            c0 = F['chroma'][f0:f0 + 5, pc].mean() / (F['chroma'][f0:f0 + 5].sum(1).mean() + 1e-9)
            cm = (F['chroma'][f1:f2 + 1, pc] / (F['chroma'][f1:f2 + 1].sum(1) + 1e-9)).mean()
            if rm / r0 > 0.55 and cm > 0.6 * c0:
                ln = min(g - 0.5 * beat_s, 8 * beat_s)
                if ln >= MIN_HOLD_BEATS * beat_s:
                    hold_len[k] = ln
                    hold_str[k] = min(rm / r0, 1.2) * min(cm / (c0 + 1e-9), 1.5) * min(ln / beat_s, 4)
        cap = int(cfg['hold_max'] * len(sel))
        if (hold_len > 0).sum() > cap:
            keep = np.argsort(-hold_str)[:cap]
            mask = np.zeros(len(sel), bool)
            mask[keep] = True
            hold_len[~mask] = 0
        for k in range(len(sel)):
            for lane in groups[k]:
                notes.append([round(t[k] * 1000), lane, round(hold_len[k] * 1000), 0])
        # surge phrases: roughly every 22 s, two bars of notes glow
        next_at = 12.0
        bar_s = 4 * beat_s
        for nt in notes:
            ts = nt[0] / 1000
            if ts >= next_at:
                end = ts + 2 * bar_s
                for nn in notes:
                    if ts <= nn[0] / 1000 < end:
                        nn[3] = 1
                next_at = end + 22.0
        charts[name] = dict(lanes=N, notes=notes)
        print(f'  {name:6s} lanes={N} notes={len(notes):4d} ({len(notes) / max(1, active_s):.2f}/s) '
              f'holds={sum(1 for x in notes if x[2])} chords={len(notes) - len(set(x[0] for x in notes))}')
    # loudest 20 s for the menu preview
    hop_s = int(FPS)
    win = int(20 * FPS)
    e = np.convolve(F['rms'] ** 2, np.ones(win), mode='valid')[::hop_s]
    preview = float(np.argmax(e) * hop_s / FPS)
    bt = frame_time(beats)
    out = dict(id=song_id, title=title, artist=artist, duration=round(dur, 3), bpm=round(bpm, 2),
               steady=bool(steady), barPhase=phase, preview=round(preview, 1),
               beats=[round(x * 1000) for x in bt if x <= dur], charts=charts)
    with open(os.path.join(ROOT, 'charts', song_id + '.json'), 'w') as f:
        json.dump(out, f, ensure_ascii=False, separators=(',', ':'))
    return out


def main():
    want = set(sys.argv[1:])
    index = []
    for sid, title, artist in SONGS:
        if want and sid not in want:
            if os.path.exists(os.path.join(ROOT, 'charts', sid + '.json')):
                with open(os.path.join(ROOT, 'charts', sid + '.json')) as f:
                    d = json.load(f)
            else:
                continue
        else:
            print(f'{sid}:')
            d = build(sid, title, artist)
            print(f'  bpm={d["bpm"]} steady={d["steady"]} dur={d["duration"]:.0f}s')
        index.append(dict(id=sid, title=title, artist=artist, duration=d['duration'], bpm=d['bpm'],
                          notes={k: len(v['notes']) for k, v in d['charts'].items()}))
    with open(os.path.join(ROOT, 'charts', 'index.json'), 'w') as f:
        json.dump(index, f, ensure_ascii=False, indent=1)


if __name__ == '__main__':
    main()
