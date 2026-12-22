# -*- coding: utf-8 -*-
import os
import re
import json
import subprocess


BACKEND = None
find_ffmpeg = None
WAVE_DIR = None
WAVE_VERSION = 2


def configure(backend, ffmpeg_fn):
    global BACKEND, find_ffmpeg, WAVE_DIR
    BACKEND = backend
    find_ffmpeg = ffmpeg_fn
    WAVE_DIR = os.path.join(BACKEND, "data", "waveform")
    os.makedirs(WAVE_DIR, exist_ok=True)

# ---------- 波形峰值（供时间轴真实波形打点）----------
def _pcm_peaks(pcm_bytes, buckets=600):
    """把 16kHz 单声道 PCM16 分桶取瞬态包络，返回 0..1 列表。

    每桶取 max(abs) 而非 RMS：保留打击乐瞬态与句间静音，避免固定 600 桶平均后
    把压缩过的音频抹成一条实心色带。按 99.5 分位数归一化到 0.95，
    既不让单个尖峰把整体压扁，也不把整段音频顶满波形带。
    """
    try:
        import numpy as np
    except Exception:
        np = None
    if np is not None:
        a = np.frombuffer(pcm_bytes, dtype="<i2").astype(np.float32) / 32768.0
        if a.size == 0:
            return []
        n = max(1, min(buckets, a.size))
        chunks = np.array_split(np.abs(a), n)
        peaks = [float(c.max()) if c.size else 0.0 for c in chunks]
        ref = float(np.percentile(peaks, 99.5)) or 1.0
    else:
        # 无 numpy 时纯标准库降级，保证波形不因可选依赖缺失而整体消失
        import array
        a = array.array("h")
        a.frombytes(pcm_bytes[:len(pcm_bytes) // 2 * 2])
        if not a:
            return []
        n = max(1, min(buckets, len(a)))
        step = len(a) / n
        peaks = []
        for i in range(n):
            lo = int(i * step)
            hi = max(lo + 1, min(len(a), int((i + 1) * step)))
            peaks.append(max(abs(x) for x in a[lo:hi]) / 32768.0)
        s = sorted(peaks)
        ref = s[min(len(s) - 1, int(0.995 * (len(s) - 1)))] or 1.0
    scale = 0.95 / ref
    return [round(min(1.0, p * scale), 4) for p in peaks]


def compute_waveform(src_path, key):
    """从媒体文件生成波形峰值并缓存（key 决定缓存文件名）。返回 {peaks,duration,sr}。"""
    cache = os.path.join(WAVE_DIR, re.sub(r"[^A-Za-z0-9_-]", "", key)[:120] + "_v%d.json" % WAVE_VERSION)
    if os.path.isfile(cache):
        try:
            with open(cache, "r", encoding="utf-8") as f:
                data = json.load(f)
            if data.get("v") == WAVE_VERSION:
                return data
        except Exception:
            pass
    ff = find_ffmpeg()
    if not ff:
        return None
    # 解码为 16k 单声道 s16le，直接管道读；限制最长 30 分钟避免超大文件占内存
    cmd = [ff, "-v", "error", "-i", src_path, "-t", "1800", "-ac", "1", "-ar", "16000",
           "-f", "s16le", "-acodec", "pcm_s16le", "-"]
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=300)
        pcm = p.stdout
    except Exception:
        return None
    duration = round(len(pcm) / 2.0 / 16000.0, 3)
    # 每 0.1 秒一桶，长音频保留瞬态细节；600~4000 桶控制计算量与 JSON 体积
    buckets = max(600, min(4000, int(round(duration * 10))))
    peaks = _pcm_peaks(pcm, buckets)
    if not peaks:
        return None
    out = {"peaks": peaks, "duration": duration, "sr": 16000, "buckets": len(peaks), "v": WAVE_VERSION}
    try:
        tmp = cache + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(out, f)
        os.replace(tmp, cache)
    except Exception:
        pass
    return out


# ---------- 说话人区分（纯 numpy 轻量声纹聚类，离线无 token）----------
def _mel_filterbank(n_fft=512, sr=16000, n_mels=24):
    import numpy as np
    def hz2mel(h): return 2595.0 * np.log10(1.0 + h / 700.0)
    def mel2hz(m): return 700.0 * (10 ** (m / 2595.0) - 1.0)
    pts = np.linspace(hz2mel(20), hz2mel(sr / 2), n_mels + 2)
    hz = mel2hz(pts)
    bins = np.floor((n_fft + 1) * hz / sr).astype(int)
    fb = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for i in range(n_mels):
        l, c, r = bins[i], bins[i + 1], bins[i + 2]
        for j in range(l, min(c, fb.shape[1])):
            if c > l: fb[i, j] = (j - l) / float(c - l)
        for j in range(c, min(r, fb.shape[1])):
            if r > c: fb[i, j] = (r - j) / float(r - c)
    return fb


def _frame_mfcc(pcm_bytes, win=1.5, hop=1.0, sr=16000):
    """逐帧提取 24 维梅尔能量 + 能量，返回 (features[N][25], times[N])。"""
    import numpy as np
    a = np.frombuffer(pcm_bytes, dtype="<i2").astype(np.float32) / 32768.0
    if a.size < sr // 2:
        return [], []
    fb = _mel_filterbank()
    n_fft = 512
    n_win = int(win * sr); n_hop = int(hop * sr)
    feats, times = [], []
    for s in range(0, max(1, a.size - n_win), n_hop):
        seg = a[s:s + n_win]
        if seg.size < n_win:
            break
        energy = float(np.sqrt(np.mean(seg * seg)))
        if energy < 0.004:            # 静音帧跳过，避免把噪声聚成一类
            continue
        w = seg * np.hanning(n_win)
        spec = np.abs(np.fft.rfft(w, n=n_fft)) ** 2
        mel = np.log(np.maximum(fb @ spec, 1e-8))
        mel = (mel - mel.mean()) / (mel.std() + 1e-6)   # 归一化，消除音量影响
        feats.append(mel.tolist() + [energy])
        times.append(round(s / sr, 3))
    return feats, times


def _kmeans_1d_labels(feats, k, seed=42):
    """手写 KMeans，返回每个样本的簇标签。"""
    import numpy as np
    X = np.array(feats, dtype=np.float32)
    n = len(X)
    if n <= k:
        return list(range(n))
    rng = np.random.RandomState(seed)
    # k-means++ 初始化
    centers = [X[rng.randint(n)]]
    for _ in range(k - 1):
        d2 = np.min([((X - c) ** 2).sum(axis=1) for c in centers], axis=0)
        prob = d2 / (d2.sum() + 1e-8)
        centers.append(X[rng.choice(n, p=prob)])
    centers = np.array(centers)
    lab = np.zeros(n, dtype=int)
    for _ in range(40):
        d = ((X[:, None, :] - centers[None, :, :]) ** 2).sum(axis=2)
        new = d.argmin(axis=1)
        if np.array_equal(new, lab) and _ > 0:
            break
        lab = new
        for j in range(k):
            if (lab == j).any():
                centers[j] = X[lab == j].mean(axis=0)
    return lab.tolist()


def _pcm_to_mfcc(pcm_bytes, win=1.5, hop=1.0, sr=16000):
    """梅尔特征 + 一阶差分(delta)，增强说话人音色区分能力。返回 (feats, times)。"""
    import numpy as np
    feats, times = _frame_mfcc(pcm_bytes, win=win, hop=hop, sr=sr)
    if len(feats) < 3:
        return feats, times
    F = np.array(feats, dtype=np.float32)
    # 一阶差分：捕捉音色变化趋势，比静态梅尔更能区分不同人
    delta = np.zeros_like(F)
    delta[1:-1] = (F[2:] - F[:-2]) / 2.0
    delta[0] = F[1] - F[0]; delta[-1] = F[-1] - F[-2]
    # 拼接并降权能量维度（能量受音量影响大，不应主导说话人判断）
    combined = np.concatenate([F[:, :-1], delta[:, :-1] * 0.5], axis=1)
    return combined.tolist(), times


def _silhouette_score(feats, labels):
    """轮廓系数：衡量聚类质量，用于自动确定说话人数量。范围 [-1,1]，越高越好。"""
    import numpy as np
    X = np.array(feats, dtype=np.float32)
    labs = np.array(labels)
    k = len(set(labs.tolist()))
    if k < 2 or k >= len(X):
        return -1.0
    # 采样加速（长音频最多 300 点）
    idx = np.arange(len(X))
    if len(idx) > 300:
        idx = np.linspace(0, len(X) - 1, 300).astype(int)
    Xs, ls = X[idx], labs[idx]
    n = len(Xs)
    total = 0.0; cnt = 0
    for i in range(n):
        same = Xs[ls == ls[i]]
        if len(same) < 2:
            continue
        a = float(np.sqrt(((same - Xs[i]) ** 2).sum(axis=1)).mean())
        b = 1e9
        for c in set(ls.tolist()):
            if c == ls[i]:
                continue
            other = Xs[ls == c]
            if len(other):
                b = min(b, float(np.sqrt(((other - Xs[i]) ** 2).sum(axis=1)).mean()))
        if b < 1e9:
            total += (b - a) / max(a, b); cnt += 1
    return total / cnt if cnt else -1.0


def _smooth_labels(labels, window=7):
    """多数投票平滑标签，消除短时抖动，保留真实说话人切换。"""
    import numpy as np
    out = []
    n = len(labels)
    for i in range(n):
        lo, hi = max(0, i - window // 2), min(n, i + window // 2 + 1)
        w = labels[lo:hi]
        out.append(int(np.bincount(w).argmax()))
    return out


def diarize_audio(src_path, num_speakers=0, key=None):
    """说话人区分：自动确定人数（num_speakers=0）或按指定人数。返回 [{start,end,speaker}]。
    环境无 pyannote/torch，采用 梅尔+delta 特征 + KMeans + 轮廓系数自动定人数 + 多数投票平滑。
    这是轻量声纹聚类，非广播级 diarization；重叠语音/极短发言可能误判。"""
    auto = not num_speakers or int(num_speakers) <= 0
    k_fixed = max(1, min(6, int(num_speakers or 0)))
    cache_key = re.sub(r"[^A-Za-z0-9_-]", "", key or os.path.basename(src_path))[:110]
    cache = os.path.join(WAVE_DIR, "diar2_%s_%s.json" % (cache_key, "auto" if auto else k_fixed))
    if os.path.isfile(cache):
        try:
            with open(cache, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    ff = find_ffmpeg()
    if not ff:
        return []
    cmd = [ff, "-v", "error", "-i", src_path, "-t", "1800", "-ac", "1", "-ar", "16000",
           "-f", "s16le", "-acodec", "pcm_s16le", "-"]
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=300)
        pcm = p.stdout
    except Exception:
        return []
    feats, times = _pcm_to_mfcc(pcm)
    if len(feats) < 4:
        return []
    import numpy as np
    labs = None
    # 短音频（<20 帧，约 <20 秒）声纹聚类极不可靠，直接判单人，避免单人演讲被误切
    short_audio = len(feats) < 20
    if auto and not short_audio:
        # 轮廓系数自动定人数：在 2~4 之间选最优。
        best_k, best_score = 2, -2.0
        for k in (2, 3, 4):
            if len(feats) < k * 3:
                break
            kl = _kmeans_1d_labels(feats, k, seed=42)
            sc = _silhouette_score(feats, kl)
            if sc > best_score:
                best_score, best_k = sc, k
        labs = _kmeans_1d_labels(feats, best_k, seed=42)
        # 单人判定：主导簇占比 > 90% 或 轮廓系数偏低 -> 单人
        counts0 = np.bincount(labs, minlength=best_k)
        if counts0.max() / float(len(labs)) > 0.90 or best_score < 0.12:
            labs = [0] * len(labs)
    else:
        labs = [0] * len(feats)
        if k_fixed == 1:
            labs = [0] * len(feats)
        else:
            labs = _kmeans_1d_labels(feats, k_fixed, seed=42)
    labs = _smooth_labels(labs, window=7)
    # 重新编号：按首次出现顺序连续编号，保证 SPK_00/01 稳定
    remap = {}; nextid = 0
    for lb in labs:
        if lb not in remap:
            remap[lb] = nextid; nextid += 1
    labs = [remap[lb] for lb in labs]
    # 合并连续同说话人帧为段
    segments = []
    for i, (t, lb) in enumerate(zip(times, labs)):
        sp = "SPK_%02d" % lb
        if segments and segments[-1]["speaker"] == sp and abs(t - segments[-1]["end"]) < 1.2:
            segments[-1]["end"] = t + 1.0
        else:
            segments.append({"start": t, "end": round(t + 1.0, 3), "speaker": sp})
    for s in segments:
        s["start"] = round(s["start"], 3); s["end"] = round(s["end"], 3)
    try:
        with open(cache, "w", encoding="utf-8") as f:
            json.dump(segments, f)
    except Exception:
        pass
    return segments


def speaker_at(segments, t):
    """给定时间点返回说话人标签；无匹配返回空串。"""
    for s in segments or []:
        if s["start"] - 0.15 <= t <= s["end"] + 0.15:
            return s["speaker"]
    return ""
