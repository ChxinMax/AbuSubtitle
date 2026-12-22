# -*- coding: utf-8 -*-
import os
import re
import uuid
import subprocess


from ass_render import TRANSPARENT_MODES, _num_or, card_window, project_canvas, build_ass, SOLID_BG_COLORS

EXPORT_DIR = MEDIA_DIR = TMP_DIR = None
ass_font_opt = check_project_fonts = find_ffmpeg = None


def configure(export_dir, media_dir, tmp_dir, ass_font_opt_fn, check_fonts_fn, ffmpeg_fn):
    global EXPORT_DIR, MEDIA_DIR, TMP_DIR, ass_font_opt, check_project_fonts, find_ffmpeg
    EXPORT_DIR = export_dir
    MEDIA_DIR = media_dir
    TMP_DIR = tmp_dir
    ass_font_opt = ass_font_opt_fn
    check_project_fonts = check_fonts_fn
    find_ffmpeg = ffmpeg_fn

def solid_bg_color(bg, project=None):
    """解析请求的底色；未指定时回退到工程 settings.previewBg，再回退黑色。

    同时接受预设键 black/green/red 与任意 #RRGGBB 自定义色，非法值不生效。
    """
    def _norm(val):
        s = str(val or "").strip()
        if s.lower() in SOLID_BG_COLORS:
            return SOLID_BG_COLORS[s.lower()]
        if re.fullmatch(r"#[0-9A-Fa-f]{6}", s):
            return "0x" + s[1:].upper()
        return None

    c = _norm(bg)
    if c:
        return c
    if project:
        c = _norm((project.get("settings") or {}).get("previewBg"))
        if c:
            return c
    return SOLID_BG_COLORS["black"]


# 导出文件名：磁盘上仍用 uuid 保证安全/不覆盖，但下载时给「项目名 字幕文件…」的可读名。
# 模式后缀让多种导出物一眼可区分；中文/空格经 download 属性交给浏览器，不走 URL 白名单。
def export_display_name(project, mode):
    raw = str((project or {}).get("name") or "字幕工程")
    raw = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", raw)
    raw = re.sub(r"\s+", " ", raw).strip(" .")
    raw = raw[:60] or "字幕工程"
    suffix = {
        "burn": "字幕文件.mp4",
        "solid": "字幕文件（纯色背景）.mp4",
        "transparent_mov": "字幕文件（透明层）.mov",
        "green": "字幕文件（绿幕）.mp4",
    }.get(mode, "字幕文件.mp4")
    return raw + " " + suffix


def render_video_core(project, mode, on_progress=None, bg=None):
    """渲染视频，返回 dict(name,size,url)。mode: burn|green|solid|transparent_mov。"""
    ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("未找到 ffmpeg，无法渲染视频")
    ass = None
    try:
        if on_progress: on_progress(10, "生成字幕轨道…")
        ass = build_ass(project, green=(mode == "green"))
        if mode == "transparent_mov":
            out_name = uuid.uuid4().hex[:12] + "_alpha.mov"
        elif mode == "solid":
            out_name = uuid.uuid4().hex[:12] + "_solid.mp4"
        else:
            out_name = uuid.uuid4().hex[:12] + ("_green" if mode == "green" else "_burn") + ".mp4"
        out = os.path.join(EXPORT_DIR, out_name)
        def _res():
            """统一返回结构：同步/异步导出共用，字体警告也在异步路径保留。"""
            _missing = check_project_fonts(project)
            return {"ok": True, "mode": mode, "name": out_name,
                    "downloadName": export_display_name(project, mode),
                    "size": os.path.getsize(out),
                    "url": "/api/export/download?file=" + out_name,
                    "fontWarning": ("以下字体本机未安装，烧录时 libass 会回退到系统默认字体：" + "、".join(_missing)) if _missing else None}
        dur = max(1.0, float(project.get("duration") or 0) or 0)
        media_name = (project.get("media") or {}).get("fileName") or (project.get("media") or {}).get("name") or ""
        media_id = (project.get("media") or {}).get("mediaId") or ""
        src = ""
        if media_id and os.path.isfile(os.path.join(MEDIA_DIR, media_id)):
            src = os.path.join(MEDIA_DIR, media_id)
        elif media_name:
            cand = os.path.join(MEDIA_DIR, re.sub(r"[^A-Za-z0-9._-]", "_", media_name))
            if os.path.isfile(cand):
                src = cand
            else:
                for fn in os.listdir(MEDIA_DIR):
                    if fn.endswith(media_name) or media_name in fn:
                        src = os.path.join(MEDIA_DIR, fn); break
        ass_arg = os.path.basename(ass)
        pw, ph = project_canvas(project)
        fps = (project.get("settings") or {}).get("fps") or 30
        # 源视频按画布等比缩放并补边，保证烧录结果与预览/WYSIWYG 的画布一致
        fit = "scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2," % (pw, ph, pw, ph)
        vf = fit + "ass=" + ass_arg + ass_font_opt()
        _bg = solid_bg_color(bg, project) if mode == "solid" else ("0x00FF00" if mode == "green" else "black")
        color_src = "color=c=%s:s=%dx%d:r=%s" % (_bg, pw, ph, fps)
        if on_progress: on_progress(25, "ffmpeg 正在编码…")
        # 真透明字幕层：黑底渲染字幕（保留走字/描边），再用 colorkey 把纯黑抠成 alpha=0。
        # 不用绿幕、不接原声（叠加层带原声会与底片重复）；libass 在透明底上不画字，故走抠黑底路线。
        if mode in TRANSPARENT_MODES:
            key = "colorkey=black:similarity=0.01:blend=0"
            alpha_vf = "ass=" + ass_arg + ass_font_opt() + ",format=rgba," + key
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur),
                   "-vf", alpha_vf + ",format=yuva444p10le",
                   "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", out]
            r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600, cwd=TMP_DIR)
            if r.returncode != 0 or not os.path.isfile(out):
                raise RuntimeError("ffmpeg 渲染失败：" + r.stderr.decode("utf-8", "ignore")[-400:])
            if on_progress: on_progress(100, "完成")
            return _res()
        # 图片链（烧录）：under=片头/片尾装饰图，over=普通贴纸；全部带 enable 时间窗
        under_chain, over_chain, sticker_inputs = _build_sticker_chain(project, pw, ph, 0, for_frame=False)
        sticker_chain = under_chain or over_chain
        vcodec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18" if mode == "green" else "20",
                  "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
        if mode == "solid":
            # 纯色背景 MP4：选定底色 + 正常走字字幕（build_ass green=False），
            # 工程挂了音频/视频素材时混入原声（音频走第 2 路输入）。
            # 纯色底压缩率极高，用 ultrafast 大幅提速（本机 CPU 编码 veryfast 1080p 会 10 分钟超时）。
            # color 源已是精确画布尺寸，无需 scale/pad（那是逐帧 1080p 缩放，是超时主因）
            solid_vf = "ass=" + ass_arg + ass_font_opt()
            solid_vcodec = ["-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
                            "-pix_fmt", "yuv420p", "-movflags", "+faststart"]
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur)]
            if src:
                cmd += ["-i", src]
            if sticker_chain:
                fc = _compose_filter("[0:v]" + ("null," if under_chain else ""),
                                     under_chain, over_chain, solid_vf)
                cmd += sticker_inputs + ["-filter_complex", fc, "-map", "[base]"]
                if src:
                    cmd += ["-map", "1:a?", "-shortest", "-c:a", "aac"]
            else:
                cmd += ["-vf", solid_vf, "-map", "0:v"]
                if src:
                    # -shortest 关键：否则 color 源到时后会傻等音频流跑完整段，逐帧同步导致卡死超时
                    cmd += ["-map", "1:a?", "-shortest", "-c:a", "aac"]
            cmd += solid_vcodec + [out]
        elif sticker_chain:
            fc = _compose_filter("[0:v]" + fit, under_chain, over_chain,
                                 "ass=" + ass_arg + ass_font_opt())
            if mode == "green":
                cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur)] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]"] + vcodec + [out]
            elif src:
                cmd = [ff, "-y", "-i", src] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]", "-map", "0:a?"] + vcodec + ["-c:a", "aac", out]
            else:
                cmd = [ff, "-y", "-f", "lavfi", "-i", color_src, "-t", str(dur)] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]"] + vcodec + [out]
        elif mode == "green":
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src,
                   "-t", str(dur), "-vf", vf] + vcodec + [out]
        elif src:
            cmd = [ff, "-y", "-i", src, "-vf", vf] + vcodec + ["-c:a", "aac", out]
        else:
            cmd = [ff, "-y", "-f", "lavfi", "-i", color_src,
                   "-t", str(dur), "-vf", vf] + vcodec + [out]
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=600, cwd=TMP_DIR)
        if r.returncode != 0 or not os.path.isfile(out):
            raise RuntimeError("ffmpeg 渲染失败：" + r.stderr.decode("utf-8", "ignore")[-400:])
        if on_progress: on_progress(100, "完成")
        return _res()
    finally:
        if ass:
            try: os.remove(ass)
            except Exception: pass


def _card_art_items(project):
    """片头/片尾模板装饰图 -> 贴纸项，绑定到卡片真实时间窗，走 under 层（在文字之下）。"""
    if str(project.get("mode") or "karaoke") in ("media", "live"):
        return []
    out = []
    for which in ("intro", "outro"):
        card, start, end, visible = card_window(project, which)
        mid = str(card.get("image") or "")
        if not mid or not visible:
            continue
        out.append({
            "_layer": "under",
            "mediaId": mid,
            "start": start, "end": end,
            "x": _num_or(card.get("imageX"), 0.5),
            "y": _num_or(card.get("imageY"), 0.5),
            "w": _num_or(card.get("imageW"), 1) or 1,
            "h": _num_or(card.get("imageH"), 1) or 1,
            "opacity": _num_or(card.get("imageOpacity"), 0.9),
        })
    return out


def _sticker_inputs(project):
    """返回图片输入项 [(stk, path)]，含普通贴纸（over 层）与片头/片尾装饰图（under 层）。"""
    out = []
    for stk in list(project.get("stickers") or []) + _card_art_items(project):
        if not isinstance(stk, dict) or stk.get("enabled") is False:
            continue
        mid = str(stk.get("mediaId") or "")
        if not mid:
            continue
        p = os.path.join(MEDIA_DIR, mid)
        if os.path.isfile(p) and re.search(r"\.(png|jpe?g|webp|gif|bmp)$", p, re.I):
            out.append((stk, p))
    return out


def _sticker_visible(stk, t):
    """贴纸在时间 t 是否可见。"""
    start = float(stk.get("start") or 0); end = float(stk.get("end") or 0)
    return start <= t <= (end if end > 0 else 1e9)


def _sticker_filter(stk, inp_idx, pw, ph, enable, in_label="base", out_label="base"):
    """构造单个贴纸的 scale + overlay 滤镜串。inp_idx 为输入流编号，enable 为可见条件串。"""
    x = float(stk.get("x", 0.5)); y = float(stk.get("y", 0.5))
    w = float(stk.get("w", 0.2) or 0.2); h = float(stk.get("h", 0) or 0)
    fw = max(2, int(round(w * pw)))
    scale = "scale=%d:%d" % (fw, -2) if not h else "scale=%d:%d" % (fw, max(2, int(round(h * ph))))
    # 估算缩放后高度用于居中
    fh = max(2, int(round(h * ph))) if h else fw
    px = int(round(x * pw - fw / 2)); py = int(round(y * ph - fh / 2))
    px = max(0, min(pw - fw, px)); py = max(0, min(ph - fh, py))
    op = float(stk.get("opacity", 1))
    alpha = "" if op >= 0.999 else ",format=rgba,colorchannelmixer=rr=1:gg=1:bb=1:aa=%.3f" % op
    # overlay 的 x/y 用偶数（yuv420p 要求）
    px -= px % 2; py -= py % 2
    return "[%d:v]%s%s[o%d];[%s][o%d]overlay=%d:%d%s[%s]" % (
        inp_idx, scale, alpha, inp_idx, in_label, inp_idx, px, py,
        (":" + enable) if enable else "", out_label)


def _build_sticker_chain(project, pw, ph, base_in=0, t=None, for_frame=False, under_base="vfit"):
    """返回 (under_chain, over_chain, 输入参数列表)。base_in 为主输入编号。
    under 层（片头/片尾装饰图）在 ASS 文字之前叠加，over 层（普通贴纸）在文字之后。
    单帧预览(for_frame=True)：只叠加时间 t 可见的项、无 enable；烧录：全部带 enable。"""
    inputs = []   # ['-loop','1','-i',path, ...] 片段
    idx = base_in + 1
    under, over = "", ""
    for stk, path in _sticker_inputs(project):
        if for_frame and not _sticker_visible(stk, t or 0):
            continue
        enable = "" if for_frame else "enable='between(t,%g,%g)'" % (
            float(stk.get("start") or 0), float(stk.get("end") or 1e9))
        flt = _sticker_filter(stk, idx, pw, ph, enable,
                              under_base if stk.get("_layer") == "under" else "base", "base")
        if stk.get("_layer") == "under":
            under += flt
        else:
            over += flt
        inputs += ["-loop", "1", "-i", path]
        idx += 1
    return under, over, inputs


def _compose_filter(base_pre, under_chain, over_chain, ass_vf):
    """拼接滤镜图：under（片头/片尾装饰图）在 ASS 文字前，over（普通贴纸）在文字后。
    base_pre 无 under 时保留原 fit 尾逗号；有 under 时由调用方去掉尾逗号接 [vfit]。"""
    if under_chain:
        fc = base_pre.rstrip(",") + "[vfit];" + under_chain + ";[base]" + ass_vf + "[base]"
    else:
        fc = base_pre + ass_vf + "[base]"
    return fc + (";" + over_chain if over_chain else "")


def render_preview_frame(project, t, with_video=False):
    """WYSIWYG 校验：用 ffmpeg/libass 渲染指定时间点的单帧 PNG，所见即最终烧录效果。
    返回 png 绝对路径。with_video=True 时叠加真实视频帧，否则黑底。"""
    ff = find_ffmpeg()
    if not ff:
        raise RuntimeError("未找到 ffmpeg")
    ass = None
    try:
        ass = build_ass(project, green=False)
        ass_arg = os.path.basename(ass)
        pw, ph = project_canvas(project)
        fit = "scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2," % (pw, ph, pw, ph)
        vf = fit + "ass=" + ass_arg + ass_font_opt()
        out = os.path.join(EXPORT_DIR, "frame_%s.png" % uuid.uuid4().hex[:12])
        media_id = (project.get("media") or {}).get("mediaId") or ""
        src = os.path.join(MEDIA_DIR, media_id) if media_id and os.path.isfile(os.path.join(MEDIA_DIR, media_id)) else ""
        seek = "%.3f" % max(0.0, float(t or 0))
        # 贴纸：单帧只叠加该时刻可见的；用 filter_complex 把它们 scale+overlay 到字幕帧上
        under_chain, over_chain, sticker_inputs = _build_sticker_chain(project, pw, ph, 0, t=float(t or 0), for_frame=True)
        sticker_chain = under_chain or over_chain
        if sticker_chain:
            fc = _compose_filter("[0:v]" + fit, under_chain, over_chain,
                                 "ass=" + ass_arg + ass_font_opt())
            if with_video and src:
                cmd = [ff, "-y", "-ss", seek, "-i", src] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]", "-frames:v", "1", out]
            else:
                cmd = [ff, "-y", "-f", "lavfi", "-i", "color=c=black:s=%dx%d:r=30" % (pw, ph)] + sticker_inputs + [
                    "-filter_complex", fc, "-map", "[base]", "-frames:v", "1", out]
        elif with_video and src:
            cmd = [ff, "-y", "-ss", seek, "-i", src, "-frames:v", "1", "-vf", vf, out]
        else:
            cmd = [ff, "-y", "-f", "lavfi", "-i", "color=c=black:s=%dx%d:r=30" % (pw, ph),
                   "-ss", seek, "-frames:v", "1", "-vf", vf, out]
        r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60, cwd=TMP_DIR)
        if r.returncode != 0 or not os.path.isfile(out):
            raise RuntimeError("帧渲染失败：" + r.stderr.decode("utf-8", "ignore")[-300:])
        return out
    finally:
        if ass:
            try: os.remove(ass)
            except Exception: pass
