# -*- coding: utf-8 -*-
"""自动打轴：把用户粘贴的歌词文本行对齐到 whisper 词级时间戳，生成行级/逐字时间轴。

纯函数模块，无第三方依赖，便于单元测试。
  lines - [{id, text}]        用户歌词行（按行序）
  words - [{text,start,end}]  whisper 识别词级时间戳（按时间序）
返回 [{id, start, end, syllables:[{text,start,end}]}]：
  - 对齐成功：写入逐字时间与行起止（行 start = 首字 start，end = 末字 end）
  - 无可用识别：该行 start/end 为 None，不写入时间（留给手动打点）
"""
import re
import unicodedata

_PUNCT_RE = re.compile(
    r"[\s\.,!?;:'\"()\[\]{}<>《》「」『』，。！？；：、（）【】·—…\-~/\\|+=*_#@&$%]+"
)


def _clean_chars(text):
    """文本 -> 可对齐字符列表：去标点空白、全角转半角、字母转小写。"""
    s = unicodedata.normalize("NFKC", str(text or ""))
    return [ch.lower() for ch in s if not _PUNCT_RE.match(ch)]


def _lcs_pairs(a, b):
    """最长公共子序列匹配对 [(i,j)]：a[i] 与 b[j] 字形相同，保序。"""
    n, m = len(a), len(b)
    if not n or not m:
        return []
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        ai = a[i - 1]
        row, prev = dp[i], dp[i - 1]
        for j in range(1, m + 1):
            row[j] = prev[j - 1] + 1 if ai == b[j - 1] else max(prev[j], row[j - 1])
    pairs = []
    i, j = n, m
    while i > 0 and j > 0:
        if a[i - 1] == b[j - 1]:
            pairs.append((i - 1, j - 1)); i -= 1; j -= 1
        elif dp[i - 1][j] >= dp[i][j - 1]:
            i -= 1
        else:
            j -= 1
    pairs.reverse()
    return pairs


def _fill_and_normalize(times, avg_dur, min_dur=0.02):
    """把 None 用前后锚点线性插值补齐，再全局强制单调、非负、最小字长。"""
    n = len(times)
    if not n:
        return
    known = [i for i, t in enumerate(times) if t is not None]
    if not known:
        return
    first = known[0]
    fs = times[first][0]
    step = max(avg_dur, times[first][1] - times[first][0])
    for i in range(first):
        times[i] = (fs - (first - i) * step, fs - (first - i - 1) * step)
    last = known[-1]
    le = times[last][1]
    step = max(avg_dur, times[last][1] - times[last][0])
    for i in range(last + 1, n):
        times[i] = (le + (i - last - 1) * step, le + (i - last) * step)
    for k in range(len(known) - 1):
        a, b = known[k], known[k + 1]
        if b - a <= 1:
            continue
        ae = times[a][1]
        bs = times[b][0]
        span = bs - ae if bs > ae else (b - a) * avg_dur
        st = span / (b - a)
        for x in range(a + 1, b):
            times[x] = (ae + (x - a - 1) * st, ae + (x - a) * st)
    prev = 0.0
    # 单字时长上限：ASR 有时把间奏/拖音并成一个超长词，导致某个字被拉到数秒。
    # 超过上限即截断，避免行尾异常拖长。
    max_dur = max(avg_dur * 4, 0.6)
    for i in range(n):
        s, e = times[i]
        s = max(prev, s)
        e = max(s + min_dur, e)
        e = min(e, s + max_dur)
        times[i] = (s, e)
        prev = e


def align_lyrics_to_words(lines, words, duration=None):
    """歌词行 + 识别词 -> 带时间的字幕行。"""
    lines = lines or []
    words = words or []
    # 展开识别词为字符流：一个词内按字符数均分该词时长
    asr = []
    for w in words:
        try:
            st = float(w.get("start", 0))
            en = float(w.get("end", st))
        except (TypeError, ValueError):
            continue
        if en <= st:
            en = st + 0.08
        chars = _clean_chars(w.get("text", ""))
        if not chars:
            continue
        step = (en - st) / len(chars)
        for i, c in enumerate(chars):
            asr.append((c, st + i * step, st + (i + 1) * step))
    empty = [{"id": l.get("id"), "start": None, "end": None, "syllables": []} for l in lines]
    if not asr:
        return empty
    try:
        avg_dur = max(0.08, (asr[-1][2] - asr[0][1]) / max(1, len(asr)))
    except Exception:
        avg_dur = 0.2

    # 展开用户歌词为字符流（带行号）
    user = []
    for li, line in enumerate(lines):
        for c in _clean_chars(line.get("text", "")):
            user.append((c, li))
    if not user:
        return empty

    pairs = _lcs_pairs([u[0] for u in user], [a[0] for a in asr])
    times = [None] * len(user)
    for ui, ai in pairs:
        times[ui] = (asr[ai][1], asr[ai][2])

    # 锚点太少（识别与歌词对不上）：整批留空，交回手动打点。
    # 绝不按字数比例均匀铺开——那会产出"看起来有、实际全错"的时间，比留空更糟。
    min_anchors = max(2, int(len(user) * 0.15))
    if len(pairs) < min_anchors:
        return empty
    _fill_and_normalize(times, avg_dur)

    cap = None
    if duration:
        try:
            cap = float(duration)
        except (TypeError, ValueError):
            cap = None

    out = []
    for li, line in enumerate(lines):
        idxs = [i for i, u in enumerate(user) if u[1] == li]
        if not idxs:
            out.append({"id": line.get("id"), "start": None, "end": None, "syllables": []})
            continue
        syl = []
        for i in idxs:
            s, e = times[i]
            s = round(max(0.0, s), 3)
            e = round(max(s + 0.02, e), 3)
            if cap is not None:
                s = round(min(s, cap), 3)
                e = round(min(e, cap), 3)
            syl.append({"text": user[i][0], "start": s, "end": e})
        st = syl[0]["start"]
        en = max(syl[-1]["end"], round(st + 0.08, 3))
        out.append({
            "id": line.get("id"),
            "start": st,
            "end": en,
            "syllables": syl,
        })
    return out
