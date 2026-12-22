# -*- coding: utf-8 -*-
import os
import re
import uuid
import format_engine


TMP_DIR = None
normalize_font = None


def configure(tmp_dir, normalize_font_fn):
    global TMP_DIR, normalize_font
    TMP_DIR = tmp_dir
    normalize_font = normalize_font_fn

def _ass_time(sec):
    sec = max(0.0, float(sec or 0))
    h = int(sec // 3600); m = int((sec % 3600) // 60); s = sec % 60
    return "%d:%02d:%05.2f" % (h, m, s)


def _ass_color(hexstr, default):
    """#RRGGBB -> ASS &HAABBGGRR（AA=00 不透明）。"""
    s = str(hexstr or default).lstrip("#")
    if len(s) != 6:
        s = default.lstrip("#")
    try:
        r, g, b = s[0:2], s[2:4], s[4:6]
        return "&H00" + b + g + r
    except Exception:
        return "&H00FFFFFF"


def _num_or(value, default):
    """数值回退：保留合法的 0（描边宽度 0 = 无描边），仅 None/空/非数值才用 default。
    直接写 `x or 4` 会把 0 误当成缺省，导致"描边宽度拖到 0"在导出时又变回 4px。"""
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def kara_timing(sub, style, fps=30):
    r"""卡拉OK时间语义规范（与前端 src/karaoke-timing.js 的 karaTiming 严格对拍一致）。

    这是预览与导出的单一真源：delay/hold/变色起点/停留终点/逐字压缩系数
    全部在这里计算，build_ass 与前端 drawOneTrack 都从同一套规则派生。
    任何改动都必须先跑 tests/parity/test_parity.py，确保前后端逐字段一致。

    返回 dict: start,end,span,delay,hold,sweepStart,visibleEnd,kfScale
    """
    start = _num_or(sub.get("start"), 0.0)
    raw_end = sub.get("end")
    try:
        raw_end = float(raw_end)
    except (TypeError, ValueError):
        raw_end = None
    min_len = 1.0 / fps if fps else 0.001
    end = raw_end if (raw_end is not None and raw_end > start) else start + min_len
    span = end - start

    raw_delay = sub.get("karaDelay")
    if raw_delay is None:
        raw_delay = style.get("karaokeDelay", 0)
    # 上限固定 0.001：与前端 clampDelay 一致，且保持既有导出行为不变
    delay = max(0.0, min(max(0.0, span - 0.001), _num_or(raw_delay, 0.0)))

    raw_hold = sub.get("karaHold")
    if raw_hold is None:
        raw_hold = style.get("karaokeHold", 0)
    hold = max(0.0, _num_or(raw_hold, 0.0))

    kf_scale = max(0.001, (span - delay) / span) if span > 0 else 1.0
    return {
        "start": start, "end": end, "span": span,
        "delay": delay, "hold": hold,
        "sweepStart": start + delay, "visibleEnd": end + hold,
        "kfScale": kf_scale,
    }


def _ass_escape(text):
    return str(text or "").replace("\\", "/").replace("{", "(").replace("}", ")").replace("\n", " ")


def _karaoke_body(text, words, render_word):
    r"""按原文顺序拼 \kf 逐字段；原文里的空格/标点不属于任何 syllable，作为普通字符保留。
    老逻辑只遍历 syllables，导致「哀牢叠翠 龙川江长」导出成「哀牢叠翠龙川江长」。"""
    chars = list(str(text or ""))
    out = []
    ci = 0
    for w in words or []:
        wt = str(w.get("text") or "")
        if not wt:
            continue
        # 先吐出原文中不属于逐字单元的字符（空格、标点）
        while ci < len(chars) and "".join(chars[ci:ci + len(wt)]) != wt:
            out.append(_ass_escape(chars[ci]))
            ci += 1
        if ci < len(chars) and "".join(chars[ci:ci + len(wt)]) == wt:
            out.append(render_word(w))
            ci += len(wt)
        else:
            # 逐字文本与原文对不上时仍然输出该字，避免丢字
            out.append(render_word(w))
    while ci < len(chars):
        out.append(_ass_escape(chars[ci]))
        ci += 1
    return "".join(out)


def project_canvas(project):
    """返回工程画布 (w, h)。新版读 settings.canvas，旧版回退 resolution 字符串，默认 1920x1080。"""
    s = project.get("settings") or {}
    c = s.get("canvas") or {}
    w, h = c.get("w"), c.get("h")
    if not (w and h):
        m = re.search(r"(\d+)\s*[x×]\s*(\d+)", str(s.get("resolution") or ""), re.I)
        if m:
            w, h = int(m.group(1)), int(m.group(2))
    try:
        w, h = int(w) or 1920, int(h) or 1080
    except Exception:
        w, h = 1920, 1080
    return max(320, min(7680, w)), max(320, min(7680, h))


def _fx_fill_hex(fx):
    """从 fill（字符串或 {grad:[...]}）取 ASS 主填充色；渐变取中间色近似。"""
    fill = (fx or {}).get("fill")
    if isinstance(fill, str):
        return fill
    if isinstance(fill, dict):
        g = fill.get("grad") or []
        if len(g) >= 3:
            return g[1]
        if len(g) >= 2:
            return g[0]
    return None


def _fx_anim_tags(fx, dur_ms):
    """入场动画 -> ASS override 标签片段。"""
    a = (fx or {}).get("anim") or {}
    t = a.get("type") or "none"
    d = int(a.get("dur") or 420)
    if t == "fade":
        return "{\\fad(%d,%d)}" % (d, int(d * 0.6))
    if t == "pop":
        return "{\\fscx60\\fscy60\\t(0,%d,\\fscx100\\fscy100)\\fad(120,120)}" % d
    if t == "zoom":
        return "{\\fscx78\\fscy78\\t(0,%d,\\fscx100\\fscy100)\\fad(150,120)}" % d
    if t == "bounce":
        return "{\\fscy70\\t(0,%d,\\fscy112)\\t(%d,%d,\\fscy100)\\fad(90,120)}" % (int(d*0.6), int(d*0.6), d)
    if t == "spin":
        return "{\\frz-18\\fscx70\\fscy70\\t(0,%d,\\frz0\\fscx100\\fscy100)\\fad(140,120)}" % d
    if t == "slideUp":
        return "{\\fad(220,180)}"
    if t == "blink":
        return "{\\fad(160,160)}"
    return ""


def _track_layout_tags(st, sub, pw, ph, S, dur):
    r"""把轨道级布局（锚点 \pos / 飘动 \move / 竖排 \vert / 变形 \fax/缩放）转成 ASS override 标签。
    与前端 drawOneTrack 的锚点/飘动/竖排/变形逻辑对应，保证 WYSIWYG 一致。"""
    tags = ""
    # 竖排：libass 的 \vert 在 ffmpeg 滤镜下不可靠，改用逐字 \pos 定位（见 render_subs 竖排分支）
    # 变形字体近似：斜切 \fax、拱形/波浪用纵向缩放近似
    warp = st.get("warp") or "none"
    if warp == "slant":
        tags += "\\fax(-0.22)"
    elif warp == "arch":
        tags += "\\fscy112"
    elif warp == "wave":
        tags += "\\fax(0.12)"
    # 飘动：\move(x1,y1,x2,y2,start,end)，时间用本行相对毫秒
    motion = st.get("motion")
    if isinstance(motion, dict) and motion.get("from") and motion.get("to"):
        x1, y1 = motion["from"]; x2, y2 = motion["to"]
        md = int(round(float(motion.get("dur") or dur) * 1000))
        tags += "\\move(%d,%d,%d,%d,0,%d)" % (round(x1 * pw), round(y1 * ph), round(x2 * pw), round(y2 * ph), max(1, md))
    else:
        # 锚点：归一化坐标覆盖默认对齐位置
        anchor = st.get("anchor")
        if isinstance(anchor, (list, tuple)) and len(anchor) >= 2:
            ax = int(round(float(anchor[0]) * pw + float(st.get("dx") or 0) * S))
            ay = int(round(float(anchor[1]) * ph + float(st.get("dy") or 0) * S))
            tags += "\\pos(%d,%d)" % (ax, ay)
    return tags


def _fx_dialogue_lines(sub, st, pw, ph, S, fx, body_for_layer, green=False, base_tags="", kara=False, kara_sec=None):
    r"""把一条字幕按 fx 配方展开成多层 ASS Dialogue 行。
    body_for_layer(kind) 返回该层要显示的字幕正文（含 {\kf} 卡拉OK标签）。
    KTV 走字：kara=True 时描边层与填充层都用 \kf 扫各自 \2c->\1c，
    填充与描边同步从左到右平滑变色（对应前端预览的未唱/已唱双层 clip）。
    返回 (list[str], head_style_override) —— 这里不需要改 head，靠行内 override 实现。"""
    lines = []
    start = _ass_time(sub.get("start")); end = _ass_time(sub.get("end"))
    strokes = fx.get("strokes") or []
    glow = fx.get("glow")
    shadow = fx.get("shadow")
    box = fx.get("box")
    fill = _fx_fill_hex(fx) or st.get("primary") or "#ffffff"
    a = fx.get("anim") or {}
    anim = _fx_anim_tags(fx, 0)
    align = {"bottom": 2, "center": 5, "top": 8}.get(st.get("position", "bottom"), 2)
    dur = max(0.1, float(sub.get("end") or 0) - float(sub.get("start") or 0))
    # 行级 effect 由 body_for 拼进正文（含用户手改 \pos）；此处只在无 effect 时补轨道布局标签
    eff = str(sub.get("effect") or "").strip()
    layout = _track_layout_tags(st, sub, pw, ph, S, dur)
    common = base_tags + anim + ("" if eff else ("{" + layout + "}" if layout else ""))

    def emit(tag, body, layer=0):
        lines.append("Dialogue: %d,%s,%s,Default,,0,0,0,,%s%s\n" % (layer, start, end, tag, body))

    # 气泡底：用「粗 bord 色块」贴合文字（验证过与文字同锚点），边框层先画、底色层覆盖中心
    # libass 中 \p1 drawing 定位不可靠，故不用 drawing；\blur 发光并入文字层，不产生额外层
    lidx = 0
    if box and not green:
        bg = box.get("bg") or "rgba(0,0,0,0.55)"
        m = re.match(r"rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+))?\s*\)", str(bg))
        if m:
            r, g, b = int(m.group(1)), int(m.group(2)), int(m.group(3))
            alpha = float(m.group(4)) if m.group(4) else 1.0
            aa = int(round((1 - alpha) * 255))
            bgc = "&H%02X%02X%02X%02X" % (aa, b, g, r)
            padw = int(round((box.get("pad") or [22, 34])[0] * S))
            bw = int(round((box.get("bw") or 0) * S))
            if box.get("border") and bw > 0:
                bc = _ass_color(box.get("border"), "ffffff")
                emit(common + "{\\bord%d\\3c%s\\c%s}" % (padw + bw, bc, bc), body_for_layer("stroke"), layer=lidx); lidx += 1
            emit(common + "{\\bord%d\\3c%s\\c%s}" % (padw, bgc, bgc), body_for_layer("stroke"), layer=lidx); lidx += 1

    # 多层描边：外->内，逐层加粗 bord；每层填充也用描边色，只有最上层显示 fill
    # KTV 走字：\kf 唱前=\2c 唱过=\1c。唱前=主色白+原描边，唱过=secondary 高亮（含描边染色）
    # 描边宽度 0 = 无描边：跳过整个描边层，避免 0 被 `or` 回退成 4px
    for s in strokes:
        sw = int(round(_num_or(s.get("w"), 0) * S))
        if sw <= 0:
            continue
        sc = _ass_color(s.get("c"), "000000")
        if kara and kara_sec:
            stroke_tag = "{\\bord%d\\2c%s\\1c%s}" % (max(0, sw), sc, kara_sec)
        else:
            stroke_tag = "{\\bord%d\\3c%s\\c%s}" % (max(0, sw), sc, sc)
        emit(common + stroke_tag, body_for_layer("stroke"), layer=lidx); lidx += 1

    # 文字本体：fill + 最内层描边 + 阴影 + 发光(\blur) + 动画
    inner_w = int(round(_num_or(strokes[-1].get("w"), 0) * S)) if strokes else int(round(_num_or(st.get("outlineWidth"), 3) * S))
    inner_c = _ass_color(strokes[-1].get("c"), "000000") if strokes else _ass_color(st.get("outline"), "000000")
    fc = _ass_color(fill, "ffffff")
    shw = int(round((shadow.get("x") or 0) * S)) if shadow else 0
    blur = int(round((glow.get("blur") or 0) * S * 0.35)) if glow and not green else 0
    if kara and kara_sec:
        # 填充层 \2c=唱前(主色白) \1c=唱过(secondary 高亮)，\kf 平滑扫
        tag = common + "{\\bord%d\\3c%s\\2c%s\\1c%s\\shad%d\\blur%d}" % (inner_w, inner_c, fc, kara_sec, shw, blur)
    else:
        tag = common + "{\\bord%d\\3c%s\\c%s\\shad%d\\blur%d}" % (inner_w, inner_c, fc, shw, blur)
    if green:
        tag = common + "{\\bord%d\\3c&H000000&\\c&H0044FFFF\\shad0}" % max(2, inner_w)
    emit(tag, body_for_layer("fill"), layer=lidx)
    return lines


def _match_track_filter(s, flt):
    """轨道筛选：{speaker:'SPK_00'} / {all:true} / {role:'...'}。"""
    if not isinstance(flt, dict):
        return False
    if flt.get("all"):
        return True
    if flt.get("speaker"):
        return (s.get("speaker") or "") == flt["speaker"]
    if flt.get("role"):
        return (s.get("role") or "") == flt["role"]
    return False


DEFAULT_CARD = {
    "enabled": False, "text": "", "duration": 3, "fontSize": 64,
    "color": "#ffffff", "position": "center", "fade": 0.5,
    # 行业惯例片头/片尾卡字段（缺省值即旧工程行为，向后兼容）
    "subtitle": "", "subFontSize": 34, "subColor": "#d8dee9",
    "fontFamily": "", "bold": True, "italic": False, "letterSpacing": 0,
    "alignH": "center", "outlineWidth": None, "outlineColor": None, "shadow": 0,
    "anim": "fade", "bgColor": "", "bgOpacity": 0.55,
}


def card_duration(project):
    """工程总时长：优先 duration，否则取字幕最大出点。与前端 card-timing.js 一致。"""
    d = _num_or(project.get("duration"), 0)
    if d and d > 0:
        return d
    end = 0.0
    for s in (project.get("subtitles") or []):
        try:
            e = float(s.get("end") or 0)
            if e > end:
                end = e
        except (TypeError, ValueError):
            continue
    return end


def card_window(project, which):
    """片头/片尾窗口，返回 (card, start, end, visible)。与前端 card-timing.js 对拍。"""
    raw = project.get("intro") if which == "intro" else project.get("outro")
    card = dict(DEFAULT_CARD)
    if isinstance(raw, dict):
        card.update(raw)
    total = card_duration(project)
    dur = max(0.1, _num_or(card.get("duration"), 3))
    start = 0.0 if which == "intro" else max(0.0, total - dur)
    end = min(dur, total or dur) if which == "intro" else total
    text = str(card.get("text") or "").strip()
    visible = bool(card.get("enabled")) and bool(text) and end > start
    return card, start, end, visible


def card_dialogue(project, which, pw, ph, green=False):
    """生成片头/片尾 ASS Dialogue：主/副标题分层、独立字体字形、水平+垂直对齐、
    描边阴影、入场动画、背景遮罩。与前端 drawCard 对齐；返回可能含背景+文字两行。"""
    card, start, end, visible = card_window(project, which)
    if not visible:
        return ""
    lines = [x for x in re.split(r"\r?\n", str(card.get("text") or "")) if x.strip()]
    if not lines:
        return ""
    S = min(pw, ph) / 1080.0
    st = project.get("style") or {}
    fs = int(round(max(8, _num_or(card.get("fontSize"), 64)) * S))
    ow = int(round(_num_or(card.get("outlineWidth"), _num_or(st.get("outlineWidth"), 3)) * S))
    outline = _ass_color(card.get("outlineColor") or st.get("outline"), "000000")
    shadow = max(0, int(round(_num_or(card.get("shadow"), 0) * S)))
    color = "&H0044FFFF" if green else _ass_color(card.get("color"), "ffffff")
    font = normalize_font(card.get("fontFamily") or st.get("fontFamily"), "")
    bold = "\\b1" if card.get("bold", True) else "\\b0"
    italic = "\\i1" if card.get("italic") else "\\i0"
    fsp = int(round(_num_or(card.get("letterSpacing"), 0) * S))
    posv = str(card.get("position") or "center")
    posh = str(card.get("alignH") or "center")
    # ASS \an 是九宫格：top=7/8/9，center=4/5/6，bottom=1/2/3；列=左/中/右
    an = {"top": 7, "center": 4, "bottom": 1}.get(posv, 4) + {"left": 0, "center": 1, "right": 2}.get(posh, 1)
    xf = {"left": 0.08, "center": 0.5, "right": 0.92}.get(posh, 0.5)
    yf = {"top": 0.22, "center": 0.5, "bottom": 0.8}.get(posv, 0.5)
    px, py = round(pw * xf), round(ph * yf)
    fade = max(0.0, _num_or(card.get("fade"), 0))
    fadms = int(round(fade * 1000))
    fad = "\\fad(%d,%d)" % (fadms, fadms) if fade > 0 else ""
    anim = str(card.get("anim") or "fade")
    animtag = ""
    if anim == "zoom" and fadms > 0:
        animtag = "\\fscx72\\fscy72\\t(0,%d,\\fscx100\\fscy100)" % fadms
    elif anim == "slide" and fadms > 0:
        off = int(round(ph * 0.06))
        animtag = "\\move(%d,%d,%d,%d,0,%d)" % (px, py + off, px, py, fadms)
    # 单一外层花括号，禁止嵌套（libass 不解析 {\fad(...)} 这种嵌套）
    tags = ["\\an%d" % an, "\\pos(%d,%d)" % (px, py), "\\fs%d" % fs]
    if font:
        tags.append("\\fn%s" % font)
    tags += [bold, italic]
    if fsp:
        tags.append("\\fsp%d" % fsp)
    tags += ["\\bord%d" % ow, "\\3c%s" % outline, "\\shad%d" % shadow, "\\1c%s" % color]
    if fad:
        tags.append(fad)
    if animtag:
        tags.append(animtag)
    lead = "{" + "".join(tags) + "}"
    body = "\\N".join(_ass_escape(x) for x in lines)
    # 副标题：主文字后换行，行内 override 切小字/副色（可多行）
    sub = str(card.get("subtitle") or "").strip()
    if sub:
        sfs = int(round(max(8, _num_or(card.get("subFontSize"), 34)) * S))
        scolor = "&H0044FFFF" if green else _ass_color(card.get("subColor"), "d8dee9")
        sublines = "\\N".join(_ass_escape(x) for x in re.split(r"\r?\n", sub) if x.strip())
        body += "\\N{\\fs%d\\1c%s}%s" % (sfs, scolor, sublines)
    out = "Dialogue: 0,%s,%s,Default,,0,0,0,,%s%s\n" % (_ass_time(start), _ass_time(end), lead, body)
    # 背景遮罩：先画全屏矩形 Drawing，再叠文字；绿幕导出跳过（避免盖住抠像底）
    bg = str(card.get("bgColor") or "").strip()
    if bg and not green:
        op = _num_or(card.get("bgOpacity"), 0.55)
        alpha = int(round((1 - max(0.0, min(1.0, op))) * 255))
        bgtags = ["\\p1", "\\1c%s" % _ass_color(bg, "000000"), "\\alpha&H%02X&" % alpha]
        if fad:
            bgtags.append(fad)
        out = ("Dialogue: 0,%s,%s,Default,,0,0,0,,{%s}m 0 0 l %d 0 l %d %d l 0 %d\n"
               % (_ass_time(start), _ass_time(end), "".join(bgtags), pw, pw, ph, ph)) + out
    return out


def build_ass(project, green=False):
    """把工程字幕生成 ASS 文件，返回路径。green=True 时用高对比亮黄字便于抠像。"""
    st = project.get("style") or {}
    pw, ph = project_canvas(project)
    S = min(pw, ph) / 1080.0
    primary = _ass_color(st.get("primary"), "ffffff")
    secondary = _ass_color(st.get("secondary"), "35c8ff")
    outline = _ass_color(st.get("outline"), "000000")
    if green:
        primary = "&H0044FFFF"   # BGR 顺序 -> 亮黄，绿幕上对比最强
        secondary = "&H0000FFFF"
    fs = int(round((int(st.get("fontSize") or 54)) * S))
    ow = int(round(_num_or(st.get("outlineWidth"), 3) * S))
    font = normalize_font(st.get("fontFamily"))  # 规范化：通用族名映射 + 复合串取首段，保证 libass 解析正确
    bold = -1 if str(st.get("fontWeight", "bold")) in ("bold", "700", "-1") else 0
    italic = -1 if st.get("italic") else 0
    # 位置/对齐：position = bottom|center|top，alignH = left|center|right（排版模板写入）
    # ASS 对齐码：底 1/2/3，中 4/5/6，顶 7/8/9（左/中/右）
    _vpos = {"bottom": 0, "center": 1, "top": 2}.get(st.get("position", "bottom"), 0)
    _hpos = {"left": 0, "center": 1, "right": 2}.get(st.get("alignH", "center"), 1)
    align = _vpos * 3 + _hpos + 1
    spacing = int(round((int(st.get("spacing") or 0)) * S))
    scale = int(st.get("scale") or 100)
    shadow = int(round((int(st.get("shadow") or 0)) * S))
    head = (
        "[Script Info]\nScriptType: v4.00+\nPlayResX: %d\nPlayResY: %d\n" % (pw, ph) +
        "WrapStyle: 2\nScaledBorderAndShadow: yes\nYCbCr Matrix: TV.709\n\n"
        "[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
        "Style: Default,%s,%d,%s,%s,%s,&H80000000,%d,%d,0,0,%d,%d,%d,0,1,%d,%d,%d,60,60,60,1\n\n"
        "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        % (font, fs, primary, secondary, outline, bold, italic, scale, scale, spacing, ow, shadow, align)
    )
    lines = []

    def render_subs(subs, rst, excluded=None, layer_base=0):
        """按轨道 style 渲染一组字幕。rst 为该轨最终 style（全局+覆盖）。"""
        fx_recipe = rst.get("fx") if isinstance(rst.get("fx"), dict) else None
        # 轨道级字号/对齐/字体覆盖：生成行首 override 块
        # 字体优先级：花字配方 > 轨道 style > 全局 style，均规范化后输出 \fn
        # （预览侧 trackStyle 会合并 track.fontFamily、花字用 fx.fontFamily，导出必须同步）
        rfont = normalize_font((fx_recipe or {}).get("fontFamily") or rst.get("fontFamily") or st.get("fontFamily"))
        rfs = int(round((int(rst.get("fontSize") or st.get("fontSize") or 54)) * S))
        rv = {"bottom": 0, "center": 1, "top": 2}.get(rst.get("position", st.get("position", "bottom")), 0)
        rh = {"left": 0, "center": 1, "right": 2}.get(rst.get("alignH", st.get("alignH", "center")), 1)
        ralign = rv * 3 + rh + 1
        style_override = "{\\fn%s\\fs%d\\an%d}" % (rfont, rfs, ralign)
        for idx, sub in enumerate(subs or []):
            if excluded is not None and idx in excluded:
                continue
            # 变色时机：统一走 kara_timing() 规范（与前端 src/karaoke-timing.js 对拍锁定）
            _eff_style = dict(st); _eff_style.update(rst.get("karaokeDelay") is not None and {"karaokeDelay": rst["karaokeDelay"]} or {})
            _eff_style.update(rst.get("karaokeHold") is not None and {"karaokeHold": rst["karaokeHold"]} or {})
            kt = kara_timing(sub, _eff_style)
            raw_start = kt["start"]
            raw_end = kt["end"]
            span = kt["span"]
            delay = kt["delay"]
            hold = kt["hold"]
            start = _ass_time(raw_start)
            kstart = _ass_time(kt["sweepStart"])
            end = _ass_time(raw_end)
            vend = _ass_time(kt["visibleEnd"])
            kf_scale = kt["kfScale"]
            words = sub.get("syllables") or [{"text": sub.get("text", ""), "start": sub.get("start"), "end": sub.get("end")}]
            ov = str(sub.get("effect") or "").strip()
            # 行级画布编辑框：归一化 box -> ASS \pos + \fs，与前端预览一致
            boxov = ""
            bx = sub.get("box")
            if isinstance(bx, dict) and bx:
                bfs = int(round(rfs * float(bx.get("scale") or 1)))
                boxov = "\\pos(%d,%d)\\fs%d\\an5" % (
                    round(float(bx.get("x", 0.5)) * pw), round(float(bx.get("y", 0.5)) * ph), max(1, bfs))
            ov = ov if (ov.startswith("{") and ov.endswith("}")) else ("{" + ov + "}" if ov else "")
            if boxov:
                ov = ov[:-1] + boxov + "}" if ov else "{" + boxov + "}"
            kara = (fx_recipe.get("karaoke") if fx_recipe else rst.get("kind") == "karaoke") and not green
            # 每轨字号/对齐用行首 override 覆盖 head 的默认 Style
            lead = style_override

            # 竖排：libass 不支持 \vert，改为逐字 \pos 定位（字自上而下，多列自右向左）
            if str(rst.get("direction", "h")) == "v":
                chars = list(sub.get("text") or "")
                anchor = rst.get("anchor") or [0.85, 0.5]
                cx = float(anchor[0]) * pw
                cy = float(anchor[1]) * ph
                step = rfs * 1.06
                per_col = 16
                cols = max(1, (len(chars) + per_col - 1) // per_col)
                colw = rfs * 1.25
                fillv = _fx_fill_hex(fx_recipe) if fx_recipe else None
                fillv = rst.get("color") or fillv or ("&H0044FFFF" if green else "ffffff")
                fcv = _ass_color(fillv, "ffffff")
                _vstroke = (fx_recipe or {}).get("strokes", [{}])[0] if (fx_recipe or {}).get("strokes") else None
                ocv = _ass_color(_vstroke.get("c") if _vstroke else rst.get("outline"), "000000")
                owv = int(round(_num_or((_vstroke.get("w") if _vstroke else rst.get("outlineWidth")), 3) * S))
                for ci in range(cols):
                    colx = cx + (cols - 1 - ci) * colw
                    for ri in range(per_col):
                        ii = ci * per_col + ri
                        if ii >= len(chars): break
                        ch = chars[ii]
                        yy = cy - (per_col - 1) * step / 2 + ri * step
                        yy = max(rfs, min(ph - rfs, yy))
                        tag = "{\\fn%s\\fs%d\\an5\\pos(%d,%d)\\bord%d\\3c%s\\c%s}" % (rfont, rfs, int(colx), int(yy), owv, ocv, fcv)
                        lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s%s\n" % (start, vend, tag, _ass_escape(ch)))
                continue

            # KTV 走字唱前色：花字配方优先，其次轨道/全局 secondary
            sec_hex = ((fx_recipe or {}).get("secondary") or rst.get("secondary") or st.get("secondary") or "35c8ff")
            kara_sec = _ass_color(sec_hex, "35c8ff")
            fx2 = dict(fx_recipe) if fx_recipe else None
            if fx2 and rst.get("color"):
                fx2["fill"] = rst["color"]

            def body_for(kind, kara_on=True, scale=1.0):
                # 填充层与描边层都用 \kf，保证填充+描边同步平滑扫光；scale 把字时长压进变色窗口
                if kara_on and kara and kind in ("fill", "stroke"):
                    def _render_word(w):
                        wd = max(0.001, (float(w.get("end") or 0) - float(w.get("start") or 0)))
                        dur = max(1, int(round(wd * 100 * scale)))
                        return "{\\kf%d}%s" % (dur, _ass_escape(w.get("text")))
                    return ov + _karaoke_body(sub.get("text", ""), words, _render_word)
                return ov + _ass_escape(sub.get("text", ""))

            # 延迟期间：先出白字（无扫色标签），从行首持续到变色起点
            if delay > 0:
                pre = dict(sub)
                pre["start"] = raw_start
                pre["end"] = raw_start + delay
                if fx2 and not green:
                    lines.extend(_fx_dialogue_lines(pre, rst, pw, ph, S, fx2,
                        lambda kind: body_for(kind, False, 1.0), green=False, base_tags=lead,
                        kara=False, kara_sec=None))
                else:
                    lay_pre = _track_layout_tags(rst, pre, pw, ph, S, delay)
                    lay_pre_block = ("{" + lay_pre + "}") if (lay_pre and not ov) else ""
                    lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s\n" % (
                        start, kstart, lead + lay_pre_block + ov + _ass_escape(sub.get("text", ""))))

            # 扫色段：从变色起点到行末（行末扫完），之后按 hold 延长显示
            kara_sub = dict(sub)
            kara_sub["start"] = raw_start + delay
            kara_sub["end"] = raw_end + hold
            if fx2 and not green:
                lines.extend(_fx_dialogue_lines(kara_sub, rst, pw, ph, S, fx2,
                    lambda kind: body_for(kind, True, kf_scale), green=False, base_tags=lead,
                    kara=kara, kara_sec=kara_sec))
            else:
                lay = _track_layout_tags(rst, kara_sub, pw, ph, S, span - delay)
                lay_block = ("{" + lay + "}") if (lay and not ov) else ""
                if kara:
                    # 非花字也走 KTV 双层：\kf 唱前=\2c 唱过=\1c。唱前=主色白+原描边，唱过=secondary 高亮
                    oc = _ass_color(rst.get("outline"), "000000")
                    fc = _ass_color(rst.get("color") or st.get("primary"), "ffffff")
                    _ow_src = rst.get("outlineWidth") if rst.get("outlineWidth") is not None else st.get("outlineWidth")
                    ow = int(round(_num_or(_ow_src, 3) * S))
                    lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s{\\bord%d\\2c%s\\1c%s}%s\n" % (
                        kstart, vend, lead + lay_block, ow, oc, kara_sec, body_for("stroke", True, kf_scale)))
                    lines.append("Dialogue: 1,%s,%s,Default,,0,0,0,,%s{\\bord%d\\3c%s\\2c%s\\1c%s}%s\n" % (
                        kstart, vend, lead + lay_block, ow, oc, fc, kara_sec, body_for("fill", True, kf_scale)))
                else:
                    body = lead + lay_block + (ov + _ass_escape(sub.get("text", "")))
                    lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s\n" % (kstart, vend, body))

        return len(lines)

    # 多轨：主轨 + 额外轨。未开启 multiTrack 时仅主轨，行为与旧版一致。
    # 未打点行（时间为空）在预览与时间轴都不显示，导出同样跳过，避免 0 时刻垃圾行。
    def _punched(s):
        a, b = s.get("start"), s.get("end")
        try:
            return a is not None and b is not None and float(b) > float(a)
        except (TypeError, ValueError):
            return False
    main_subs = [s for s in (project.get("subtitles") or []) if _punched(s)]
    excluded = set()
    if project.get("multiTrack"):
        for tr in (project.get("tracks") or []):
            if not tr or tr.get("enabled") is False:
                continue
            flt = tr.get("filter")
            if flt and not tr.get("subs"):
                # 纯筛选轨：标记主轨对应项，避免主轨重复渲染
                for i, s in enumerate(main_subs):
                    if _match_track_filter(s, flt):
                        excluded.add(i)
    render_subs(main_subs, st, excluded if project.get("multiTrack") else None)
    if project.get("multiTrack"):
        for tr in (project.get("tracks") or []):
            if not tr or tr.get("enabled") is False:
                continue
            rst = dict(st); rst.update(tr.get("style") or {})
            own = [s for s in (tr.get("subs") or []) if _punched(s)]
            flt = tr.get("filter")
            if flt:
                for s in main_subs:
                    if _match_track_filter(s, flt):
                        own.append(s)
            own.sort(key=lambda x: float(x.get("start") or 0))
            render_subs(own, rst)
    # 片头/片尾卡片（仅卡拉OK模式），与字幕走同一份 ASS，保证视频烧录一致
    # mode 归一化与前端 modeOf 一致：media/live 之外都视为 karaoke（兼容老工程的 presetId）
    if str(project.get("mode") or "karaoke") not in ("media", "live"):
        lines.append(card_dialogue(project, "intro", pw, ph, green=green))
        lines.append(card_dialogue(project, "outro", pw, ph, green=green))
    path = os.path.join(TMP_DIR, uuid.uuid4().hex + ".ass")
    with open(path, "w", encoding="utf-8-sig") as f:
        f.write(head + "".join(lines))
    return path


# ---------- 视频渲染核心（供同步与异步任务复用）----------
# 后端格式引擎的 ASS 导出复用 build_ass，保证字幕导出与视频烧录走同一套时间语义。
format_engine.ASS_RENDERER = build_ass

TRANSPARENT_MODES = ("transparent_mov",)

# 纯色背景 MP4：预览底色预设键或任意 #RRGGBB -> ffmpeg color 字面量（与前端 previewBgColor 一致）
SOLID_BG_COLORS = {"black": "black", "green": "0x00B40A", "red": "0xD32F2F"}
