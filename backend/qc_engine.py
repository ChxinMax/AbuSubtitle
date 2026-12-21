# -*- coding: utf-8 -*-
r"""AbuSubtitle 质检引擎（后端唯一真源）。

迁移自 js/qc.js：SMPTE 时间码（含 29.97/59.94 丢帧）、CPM/WPM、单行字数、
最短/最长时长、相邻重叠、帧对齐、安全区、断句与未打点提示。
根目录 js/qc.js 仅保留给 OBS/离线降级页，主工作站一律用本模块。
"""
import re

FPS_TABLE = {
    "23.976": {"real": 24000.0 / 1001.0, "nominal": 24, "drop": False},
    "24": {"real": 24.0, "nominal": 24, "drop": False},
    "25": {"real": 25.0, "nominal": 25, "drop": False},
    "29.97": {"real": 30000.0 / 1001.0, "nominal": 30, "drop": True},
    "30": {"real": 30.0, "nominal": 30, "drop": False},
    "50": {"real": 50.0, "nominal": 50, "drop": False},
    "59.94": {"real": 60000.0 / 1001.0, "nominal": 60, "drop": True},
    "60": {"real": 60.0, "nominal": 60, "drop": False},
}

DEFAULT_RULES = {
    "cpmMax": 300, "wpmMax": 180, "maxCharsPerLine": 20,
    "minDur": 0.8, "maxDur": 7.0, "minGap": 0.08,
    "safeAreaPx": 90, "checkBreak": True,
}


def num(v, default=0.0):
    try:
        if v is None or v == "":
            return float(default)
        n = float(v)
        return n if n == n and n not in (float("inf"), float("-inf")) else float(default)
    except (TypeError, ValueError):
        return float(default)


def fps_info(fps):
    key = str(fps)
    if key in FPS_TABLE:
        return dict(FPS_TABLE[key])
    n = num(fps, 30)
    best, diff = None, 1e9
    for info in FPS_TABLE.values():
        d = abs(info["real"] - n)
        if d < diff:
            best, diff = info, d
    return dict(best or FPS_TABLE["30"])


def sec_to_tc(sec, fps=30):
    info = fps_info(fps)
    sec = max(0.0, num(sec))
    nominal = info["nominal"]
    total_frames = int(round(sec * info["real"]))
    df = total_frames
    if info["drop"]:
        drop_frames = int(round(nominal * 0.066666))
        frames_per_min = int(round(nominal * 60)) - drop_frames
        frames_per_10min = frames_per_min * 10 + drop_frames
        d = df // frames_per_10min
        m = df % frames_per_10min
        df += drop_frames * 9 * d
        if m >= drop_frames:
            df += drop_frames * (m // frames_per_min)
    ff = df % nominal
    total_sec = df // nominal
    ss = total_sec % 60
    mm = (total_sec // 60) % 60
    hh = total_sec // 3600
    return "%s:%s:%s:%s" % (str(hh).zfill(2), str(mm).zfill(2), str(ss).zfill(2), str(ff).zfill(2))


def tc_to_sec(tc, fps=30):
    info = fps_info(fps)
    m = re.search(r"(\d{1,3}):(\d{1,2}):(\d{1,2})[:;](\d{1,2})", str(tc or ""))
    if not m:
        return float("nan")
    hh, mm, ss, ff = (int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)))
    nominal = info["nominal"]
    df = ((hh * 60 + mm) * 60 + ss) * nominal + ff
    if info["drop"]:
        drop_frames = int(round(nominal * 0.066666))
        total_min = 60 * hh + mm
        df -= drop_frames * (total_min - total_min // 10)
    return df / info["real"]


def sec_to_frame(sec, fps=30):
    return int(round(num(sec) * fps_info(fps)["real"]))


def frame_to_sec(frame, fps=30):
    return num(frame) / fps_info(fps)["real"]


def snap_to_frame(sec, fps=30):
    return frame_to_sec(sec_to_frame(sec, fps), fps)


def default_rules():
    return dict(DEFAULT_RULES)


def is_cjk(s):
    return bool(re.search(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]", str(s or "")))


def char_count(s):
    return len([c for c in str(s or "") if not c.isspace()])


def word_count(s):
    return len(re.findall(r"[A-Za-z0-9']+", str(s or "").strip()))


def check(project, rules=None):
    r = dict(DEFAULT_RULES)
    for k, v in (rules or {}).items():
        if k in r:
            r[k] = v
    subs = (project or {}).get("subtitles") or []
    fps = num(((project or {}).get("settings") or {}).get("fps"), 30) or 30
    info = fps_info(fps)
    issues = []

    def add(level, code, line_id, time, message):
        issues.append({"level": level, "code": code, "lineId": line_id or "",
                       "time": num(time), "timecode": sec_to_tc(time, fps), "message": message})

    for i, s in enumerate(subs):
        if s.get("start") is None or s.get("end") is None or not num(s.get("end")):
            add("warn", "NOT_PUNCHED", s.get("id"), 0,
                "第 %d 行尚未打点（时间为空），进入监听模式后按空格或红点记入起止" % (i + 1))
            continue
        txt = str(s.get("text") or "")
        dur = max(0.0, num(s.get("end")) - num(s.get("start")))
        cjk = is_cjk(txt)
        cpm = (char_count(txt) / dur * 60 if cjk else word_count(txt) / dur * 60) if dur > 0 else 0
        limit = r["cpmMax"] if cjk else r["wpmMax"]
        unit = "字符/分钟(CPM)" if cjk else "词/分钟(WPM)"

        if cpm > limit:
            add("warn", "SPEED_HIGH", s.get("id"), s.get("start"),
                "阅读速度 %d %s，超过上限 %s（第 %d 行）" % (round(cpm), unit, limit, i + 1))
        cc = char_count(txt)
        if cc > r["maxCharsPerLine"]:
            add("warn", "LINE_LONG", s.get("id"), s.get("start"),
                "单行 %d 字符，超过建议的 %s（第 %d 行）" % (cc, r["maxCharsPerLine"], i + 1))
        if 0 < dur < r["minDur"]:
            add("warn", "TOO_SHORT", s.get("id"), s.get("start"),
                "显示时长 %.2fs 短于 %ss，观众可能来不及读（第 %d 行）" % (dur, r["minDur"], i + 1))
        if dur > r["maxDur"]:
            add("warn", "TOO_LONG", s.get("id"), s.get("start"),
                "显示时长 %.2fs 超过 %ss，建议拆分（第 %d 行）" % (dur, r["maxDur"], i + 1))
        tol = 0.25 / info["real"]
        if abs(snap_to_frame(s.get("start"), fps) - num(s.get("start"))) > tol:
            add("info", "OFF_FRAME", s.get("id"), s.get("start"),
                "起点 %.3fs 未对齐帧网格（%s）" % (num(s.get("start")), sec_to_tc(s.get("start"), fps)))
        if r["checkBreak"] and re.search(r"[，。、；：,;:]$", txt.strip()):
            add("info", "TRAILING_PUNCT", s.get("id"), s.get("start"),
                "行尾标点「%s」建议移除（第 %d 行）" % (txt.strip()[-1], i + 1))
        if i > 0:
            prev = subs[i - 1]
            if prev.get("start") is not None and prev.get("end") is not None:
                gap = num(s.get("start")) - num(prev.get("end"))
                if gap < r["minGap"]:
                    add("error", "OVERLAP", s.get("id"), s.get("start"),
                        "与上一行重叠 %.3fs（上一行结束 %.3fs）" % (abs(gap), num(prev.get("end"))))
        if num(s.get("end")) <= num(s.get("start")):
            add("error", "BAD_TIME", s.get("id"), s.get("start"),
                "结束时间不晚于开始时间（第 %d 行）" % (i + 1))

    st = (project or {}).get("style") or {}
    se = (project or {}).get("settings") or {}
    safe = num(st["safeArea"] if st.get("safeArea") is not None else se.get("safeArea"), 0)
    if safe > 0 and safe < r["safeAreaPx"]:
        add("warn", "SAFE_AREA", "", 0,
            "底部安全区 %spx 小于建议的 %spx，字幕可能贴近画面边缘" % (safe, r["safeAreaPx"]))

    errors = sum(1 for x in issues if x["level"] == "error")
    warns = sum(1 for x in issues if x["level"] == "warn")
    infos = sum(1 for x in issues if x["level"] == "info")
    return {
        "ok": errors == 0 and warns == 0,
        "issues": issues,
        "summary": {
            "lines": len(subs), "errors": errors, "warnings": warns, "infos": infos,
            "fps": info["nominal"], "dropFrame": info["drop"],
            "durationTC": sec_to_tc((project or {}).get("duration"), fps),
        },
    }


def report_text(result, project):
    s = result["summary"]
    out = [
        "字幕质量检查报告",
        "工程：" + str((project or {}).get("name") or "未命名"),
        "时间码：%s fps (%s) · 时长 %s"
        % (s["fps"], "drop-frame" if s["dropFrame"] else "non-drop", s["durationTC"]),
        "字幕行数：%d · 错误 %d · 警告 %d · 提示 %d"
        % (s["lines"], s["errors"], s["warnings"], s["infos"]),
        "----------------------------------------",
    ]
    if not result["issues"]:
        out.append("未发现问题。")
    for i, x in enumerate(result["issues"], 1):
        out.append("%d. [%s] %s  %s" % (i, x["level"].upper(), x["timecode"], x["message"]))
    return "\n".join(out)
