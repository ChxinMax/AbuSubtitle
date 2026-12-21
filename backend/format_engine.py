# -*- coding: utf-8 -*-
r"""AbuSubtitle 字幕格式引擎（后端唯一真源）。

历史问题：主工作站导出字幕依赖根目录 js/formats.js 挂到 window.ABS，
而根目录 js/ 同时承担 OBS 透明字幕与离线降级职责，导致主链路与旧静态层耦合。
本模块把原 F.exporters 的 22 种格式导出完整迁到 Python，后端 /api/export/subtitle
提供统一入口；js/formats.js 仅保留给 OBS/离线降级使用，不再参与主工作台导出。
"""
import json
import re
import uuid
import datetime

# ASS 渲染器由 server.build_ass 注入，避免循环 import；未注入时给出明确错误。
ASS_RENDERER = None


def num(v, default=0.0):
    try:
        if v is None or v == "":
            return float(default)
        n = float(v)
        return n if n == n and n not in (float("inf"), float("-inf")) else float(default)
    except (TypeError, ValueError):
        return float(default)


def pad(n, width=2):
    return str(int(n)).zfill(width)


def srt_time(t):
    t = max(0.0, num(t))
    ms = int(round((t % 1) * 1000))
    sec = int(t)
    if ms >= 1000:
        ms -= 1000
        sec += 1
    return "%s:%s:%s,%s" % (pad(sec // 3600), pad((sec % 3600) // 60), pad(sec % 60), pad(ms, 3))


def vtt_time(t):
    return srt_time(t).replace(",", ".")


def ass_time(t):
    t = max(0.0, num(t))
    return "%d:%02d:%05.2f" % (int(t // 3600), int((t % 3600) // 60), t % 60)


def lrc_time(t):
    t = max(0.0, num(t))
    m = int(t // 60)
    s = t - m * 60
    return "%s:%s" % (pad(m), ("0" + ("%.2f" % s)) if s < 10 else ("%.2f" % s))


def xml_escape(s):
    return (str("" if s is None else s)
            .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;"))


def canvas_of(project):
    s = (project or {}).get("settings") or {}
    c = s.get("canvas") or {}
    w, h = num(c.get("w"), 0), num(c.get("h"), 0)
    if not (w > 0 and h > 0):
        m = re.search(r"(\d+)\s*[x×]\s*(\d+)", str(s.get("resolution") or ""), re.I)
        if m:
            w, h = float(m.group(1)), float(m.group(2))
    if not (w > 0 and h > 0):
        w, h = 1920.0, 1080.0
    return {"w": int(w), "h": int(h), "scale": min(w, h) / 1080.0}


def punched(project):
    """交付格式只导出已打点行；工程文件保留未打点行。"""
    out = []
    for s in (project or {}).get("subtitles") or []:
        a, b = s.get("start"), s.get("end")
        try:
            if a is not None and b is not None and float(b) > float(a):
                out.append(s)
        except (TypeError, ValueError):
            continue
    return out


def words_of(sub):
    ws = (sub.get("syllables") or []) or [{"text": sub.get("text"), "start": sub.get("start"), "end": sub.get("end")}]
    return [{"text": str("" if w.get("text") is None else w.get("text")),
             "start": num(w.get("start"), sub.get("start")),
             "end": num(w.get("end"), sub.get("end"))} for w in ws]


def canonical(project):
    c = canvas_of(project)
    s = (project or {}).get("settings") or {}
    return {
        "format": "abusub.words", "version": 1, "generator": "AbuSubtitle Station",
        "meta": {
            "name": (project or {}).get("name") or "未命名工程", "language": "zh-CN",
            "resolution": "%dx%d" % (c["w"], c["h"]),
            "canvas": s.get("canvas") or None,
            "fps": num(s.get("fps"), 30),
            "duration": num((project or {}).get("duration")),
            "exportedAt": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        },
        "style": (project or {}).get("style") or {},
        "lines": [{"id": s.get("id"), "start": num(s.get("start")), "end": num(s.get("end")),
                   "speaker": s.get("speaker") or "", "words": words_of(s)}
                  for s in punched(project)],
    }


def to_srt(project):
    out = []
    for i, s in enumerate(punched(project)):
        out += [str(i + 1), srt_time(s.get("start")) + " --> " + srt_time(s.get("end")),
                str(s.get("text") or ""), ""]
    return "\n".join(out)


def to_vtt(project, with_word_timing=False):
    out = ["WEBVTT", ""]
    for i, s in enumerate(punched(project)):
        out.append(str(i + 1))
        out.append(vtt_time(s.get("start")) + " --> " + vtt_time(s.get("end"))
                   + " line:90% position:50% align:middle")
        if with_word_timing:
            out.append("".join("<%s>%s" % (vtt_time(w["start"]), xml_escape(w["text"]))
                               for w in words_of(s)))
        else:
            out.append(str(s.get("text") or "").replace("\n", "<br>"))
        out.append("")
    return "\n".join(out)


def to_lrc(project, enhanced=False):
    out = ["[ti:%s]" % str((project or {}).get("name") or "未命名").replace("[", "").replace("]", ""),
           "[ar:AbuSubtitle Station]", "[offset:0]", ""]
    for s in punched(project):
        if enhanced:
            body = "".join("<%s>%s" % (lrc_time(w["start"]), w["text"]) for w in words_of(s))
            out.append("[%s]%s" % (lrc_time(s.get("start")), body))
        else:
            out.append("[%s]%s" % (lrc_time(s.get("start")), str(s.get("text") or "").replace("\n", " ")))
    return "\n".join(out)


def to_ksc(project):
    out = ["[General]", "Title=" + str((project or {}).get("name") or ""),
           "Creator=AbuSubtitle Station", "LyricsType=0", "", "[Lyrics]"]
    for s in punched(project):
        body = "".join("\\%s(%d)" % (w["text"], max(1, round((w["end"] - w["start"]) * 100)))
                       for w in words_of(s))
        out.append("[%s]%s" % (lrc_time(s.get("start")), body))
    return "\n".join(out)


def to_ttml(project):
    c = canvas_of(project)
    st = (project or {}).get("style") or {}
    font = str(st.get("fontFamily") or "sans-serif").split(",")[0].strip()
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" '
           'xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" '
           'ttp:profile="http://www.w3.org/ns/ttml/profile/imsc1/text" ttp:timeBase="media" '
           'ttp:cellResolution="32 15">',
           "  <head><metadata><ttm:title>%s</ttm:title></metadata>" % xml_escape((project or {}).get("name")),
           '    <styling><style xml:id="s1" tts:fontFamily="%s" tts:fontSize="%dc" tts:color="%s" '
           'tts:textAlign="middle" tts:textOutline="%s %spx"/></styling>'
           % (xml_escape(font), round(num(st.get("fontSize"), 54) / 4),
              xml_escape(st.get("primary") or "#ffffff"), xml_escape(st.get("outline") or "#000000"),
              num(st.get("outlineWidth"), 3)),
           '    <layout><region xml:id="r1" tts:origin="10%% 75%%" tts:extent="80%% 20%%" tts:displayAlign="after"/></layout>',
           "  </head><body region=\"r1\"><div>"]
    for s in punched(project):
        agent = (' ttm:agent="%s"' % xml_escape(s["speaker"])) if s.get("speaker") else ""
        out.append('    <p xml:id="line-%s" begin="%s" end="%s" style="s1"%s>'
                   % (xml_escape(s.get("id") or ""), vtt_time(s.get("start")), vtt_time(s.get("end")), agent))
        words = words_of(s)
        if words:
            for w in words:
                out.append('      <span begin="%s" end="%s">%s</span>'
                           % (vtt_time(w["start"]), vtt_time(w["end"]), xml_escape(w["text"])))
        else:
            out.append("      " + xml_escape(s.get("text")))
        out.append("    </p>")
    out += ["  </div></body></tt>"]
    return "\n".join(out)


def to_ebutttd(project):
    c = canvas_of(project)
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" '
           'xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ebuttm="urn:ebu:tt:metadata" '
           'ttp:profile="http://www.w3.org/ns/ttml/profile/imsc1.1/text" ttp:timeBase="media" '
           'ttp:cellResolution="32 15" tts:extent="%dpx %dpx">' % (c["w"], c["h"]),
           "  <head><metadata><ebuttm:documentMetadata><ebuttm:documentEbml>%s</ebuttm:documentEbml>"
           "</ebuttm:documentMetadata></metadata>" % xml_escape((project or {}).get("name")),
           '    <styling><style xml:id="s1" tts:fontFamily="sansSerif" tts:fontSize="100%" tts:color="white" '
           'tts:textAlign="center" tts:textOutline="black 2px" xmlns:ebutts="urn:ebu:tt:style" '
           'ebutts:lineHeight="120%"/></styling>',
           '    <layout><region xml:id="r1" tts:origin="10%% 78%%" tts:extent="80%% 18%%" tts:displayAlign="after"/></layout>',
           "  </head><body region=\"r1\"><div>"]
    for s in punched(project):
        out.append('    <p xml:id="l%s" begin="%s" end="%s" style="s1">%s</p>'
                   % (xml_escape(s.get("id") or ""), vtt_time(s.get("start")), vtt_time(s.get("end")),
                      xml_escape(s.get("text"))))
    out += ["  </div></body></tt>"]
    return "\n".join(out)


def _scc_tc(t, fps=30):
    f = int(round(num(t) * fps))
    ff = f % 30
    tot = f // 30
    return "%s:%s:%s:%s" % (pad(tot // 3600), pad((tot % 3600) // 60), pad(tot % 60), pad(ff))


def to_scc(project):
    out = ["Scenarist_SCC V1.0", ""]
    for s in punched(project):
        out.append(_scc_tc(s.get("start")) + "\t94AE 94AE 9420 942C 942F")
        chars = []
        for ch in list(str(s.get("text") or "").upper())[:32]:
            code = ord(ch[0])
            chars += [0x20 + ((code >> 5) & 0x07), 0x20 + (code & 0x1F)]
        for i in range(0, len(chars), 2):
            pair = chars[i:i + 2]
            while len(pair) < 2:
                pair.append(0x20)
            out.append("00:00:00:00\t94%02X%02X" % (pair[0], pair[1]))
        out.append(_scc_tc(s.get("end")) + "\t942C 942F")
        out.append("")
    return "\n".join(out)


def _frame_tc(t, fps):
    f = int(round(num(t) * fps))
    base = int(round(fps))
    ff = f % base
    tot = f // base
    return "%s:%s:%s:%s" % (pad(tot // 3600), pad((tot % 3600) // 60), pad(tot % 60), pad(ff))


def to_edl(project):
    fps = num(((project or {}).get("settings") or {}).get("fps"), 30) or 30
    out = ["TITLE: " + str((project or {}).get("name") or "SUBTITLE"), "FCM: NON-DROP FRAME", ""]
    for i, s in enumerate(punched(project)):
        n = str(i + 1).zfill(3)
        a, b = _frame_tc(s.get("start"), fps), _frame_tc(s.get("end"), fps)
        out.append("%s  AX       V     C        %s %s %s %s" % (n, a, b, a, b))
        clip = re.sub(r"[^\x20-\x7E]", "", str(s.get("text") or ""))[:32] or "SUB"
        out.append("FROM CLIP NAME: " + clip)
        out.append("* COMMENT: " + str(s.get("text") or ""))
        out.append("")
    return "\n".join(out)


def to_fcpxml(project):
    s = (project or {}).get("settings") or {}
    fps = num(s.get("fps"), 30) or 30
    c = canvas_of(project)
    base = int(round(fps))
    out = ['<?xml version="1.0" encoding="UTF-8"?>', "<!DOCTYPE fcpxml>", '<fcpxml version="1.8">',
           "  <resources>",
           '    <format id="r1" name="FFVideoFormatCustom%d" frameDuration="1/%ds" width="%d" height="%d"/>'
           % (base, base, c["w"], c["h"]),
           '    <effect id="r2" name="Text" uid=".../TextGenerator" />', "  </resources>",
           "  <library><event name=\"%s\"><project name=\"%s\">"
           % (xml_escape((project or {}).get("name")), xml_escape((project or {}).get("name"))),
           '    <sequence duration="%df" format="r1"><spine>'
           % int(round(num((project or {}).get("duration")) * fps))]
    for sub in punched(project):
        dur = max(1, int(round((num(sub.get("end")) - num(sub.get("start"))) * fps)))
        out.append('      <generator-clip name="%s" duration="%df" ref="r2">' % (xml_escape(sub.get("text")), dur))
        out.append('        <text><text-style font-size="54" alignment="center"/><string>%s</string></text>'
                   % xml_escape(sub.get("text")))
        out.append("      </generator-clip>")
    out += ["    </spine></sequence>", "  </project></event></library>", "</fcpxml>"]
    return "\n".join(out)


def to_sami(project):
    out = ["<SAMI>", "<HEAD><TITLE>%s</TITLE>" % xml_escape((project or {}).get("name") or "Subtitle"),
           "<STYLE TYPE=\"text/css\">", "<!--",
           "P { font-family: Arial; font-size: 24pt; color: #ffffff; text-align: center; }",
           ".EN { lang: en-US; }", "--->", "</STYLE>", "</HEAD>", "<BODY>"]
    for s in punched(project):
        ms = int(round(num(s.get("start")) * 1000))
        me = int(round(num(s.get("end")) * 1000))
        out.append("<SYNC Start=%d><P Class=EN>%s" % (ms, xml_escape(s.get("text"))))
        out.append("<SYNC Start=%d><P Class=EN>&nbsp;" % me)
    out += ["</BODY>", "</SAMI>"]
    return "\r\n".join(out)


def to_sbv(project):
    out = []
    for s in punched(project):
        out += [vtt_time(s.get("start")).replace(".", ","), str(s.get("text") or ""), ""]
    return "\n".join(out)


def to_microdvd(project):
    fps = num(((project or {}).get("settings") or {}).get("fps"), 30) or 30
    out = []
    for s in punched(project):
        a = int(round(num(s.get("start")) * fps))
        b = int(round(num(s.get("end")) * fps))
        out.append("{%d}{%d}%s" % (a, b, str(s.get("text") or "").replace("|", " ")))
    return "\r\n".join(out)


def to_subviewer2(project):
    out = ["[SUBTITLE]", ""]
    for s in punched(project):
        out.append(srt_time(s.get("start")) + "," + srt_time(s.get("end")))
        out.append(str(s.get("text") or "").replace("\n", "[br]"))
        out.append("")
    return "\r\n".join(out)


def to_bilingual_srt(project):
    out = []
    for i, s in enumerate(punched(project)):
        out += [str(i + 1), srt_time(s.get("start")) + " --> " + srt_time(s.get("end")),
                xml_escape(s.get("text"))]
        if s.get("text2"):
            out.append(xml_escape(s.get("text2")))
        out.append("")
    return "\n".join(out)


def to_bilingual_vtt(project):
    out = ["WEBVTT", ""]
    for i, s in enumerate(punched(project)):
        out += [str(i + 1), vtt_time(s.get("start")) + " --> " + vtt_time(s.get("end"))
                + " line:90% position:50% align:middle",
                "<c.original>" + xml_escape(s.get("text")) + "</c>"]
        if s.get("text2"):
            out.append("<c.translation>" + xml_escape(s.get("text2")) + "</c>")
        out.append("")
    return "\n".join(out)


def to_bilingual_ass(project):
    st = (project or {}).get("style") or {}
    c = canvas_of(project)
    fs = int(round(num(st.get("fontSize"), 54) * c["scale"]))
    font = str(st.get("fontFamily") or "sans-serif")
    head = ("[Script Info]\nScriptType: v4.00+\nPlayResX: %d\nPlayResY: %d\nWrapStyle: 2\n"
            "ScaledBorderAndShadow: yes\n\n[V4+ Styles]\n"
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n"
            "Style: Default,%s,%d,&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,1,3,0,2,60,60,60,1\n"
            "Style: Trans,%s,%d,&H0000FFFF,&H000000FF,&H00000000,&H80000000,0,0,1,2,0,2,60,60,20,1\n\n"
            "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
            % (c["w"], c["h"], font, fs, font, int(round(fs * 0.7))))
    lines = []
    for s in punched(project):
        txt = str(s.get("text") or "").replace("{", "(").replace("}", ")").replace("\n", "\\N")
        txt2 = str(s.get("text2") or "").replace("{", "(").replace("}", ")").replace("\n", "\\N")
        lines.append("Dialogue: 0,%s,%s,Default,,0,0,0,,%s\\N%s\n"
                     % (ass_time(s.get("start")), ass_time(s.get("end")), txt, txt2))
    return head + "".join(lines)


def to_h5(project):
    data = canonical(project)
    payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    c = canvas_of(project)
    st = data["style"] or {}
    title = str(data["meta"]["name"]).replace("<", "&lt;")
    p = []
    p.append("<!DOCTYPE html><html lang=\"zh-CN\"><head><meta charset=\"UTF-8\">")
    p.append("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">")
    p.append("<title>" + title + " · 字幕预览</title>")
    p.append("<style>*{box-sizing:border-box}body{margin:0;background:#0a0a0c;color:#eee;font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}"
             ".wrap{width:min(96vw,1100px)}.stage{position:relative;background:#000;border-radius:12px;overflow:hidden;aspect-ratio:"
             + str(c["w"]) + "/" + str(c["h"]) + "}canvas{width:100%;height:100%;display:block}.bar{display:flex;align-items:center;gap:12px;padding:14px 4px}"
             "button{background:#f0b429;color:#1a1405;border:0;border-radius:8px;padding:9px 18px;font-weight:700;cursor:pointer}"
             "input[type=range]{flex:1;accent-color:#f0b429}.t{font-variant-numeric:tabular-nums;font-size:12px;color:#aaa}"
             ".hint{text-align:center;color:#666;font-size:11px;margin-top:6px}</style></head><body><div class=\"wrap\">")
    p.append("<div class=\"stage\"><canvas id=\"c\" width=\"" + str(c["w"]) + "\" height=\"" + str(c["h"]) + "\"></canvas></div>")
    p.append("<div class=\"bar\"><button id=\"play\">▶ 播放</button><input id=\"seek\" type=\"range\" min=\"0\" max=\""
             + str(data["meta"]["duration"] or 60) + "\" step=\"0.01\" value=\"0\"><span class=\"t\" id=\"time\">00:00.00</span></div>")
    p.append("<div class=\"hint\">AbuSubtitle 生成的自包含 H5 · 双击即可离线播放，无需任何文件</div></div>")
    p.append("<script>var W=" + str(c["w"]) + ",H=" + str(c["h"]) + ",S=" + str(c["scale"]) + ";var D=" + payload + ";")
    p.append("var c=document.getElementById('c'),x=c.getContext('2d'),seek=document.getElementById('seek'),play=document.getElementById('play'),tm=document.getElementById('time');")
    p.append("var t=0,playing=false,last=performance.now(),dur=D.meta.duration||60;")
    p.append("function ff(s){s=Math.max(0,s|0);return String((s/60)|0).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}")
    p.append("function draw(){x.clearRect(0,0,W,H);var st=D.style||{},vis=D.lines.filter(function(l){return t>=l.start-0.001&&t<=l.end+0.001});")
    p.append("vis=vis.slice(0,st.maxLines||2);x.textAlign='center';x.textBaseline='middle';")
    p.append("vis.forEach(function(l,i){var fs=(st.fontSize||60)*S,y=H-130*S-i*fs*1.4,txt=l.words.map(function(w){return w.text}).join('');")
    p.append("x.font=(st.fontWeight||'bold')+' '+fs+'px '+st.fontFamily;")
    p.append("if(st.kind==='karaoke'){var widths=l.words.map(function(w){return x.measureText(w.text).width});")
    p.append("var total=widths.reduce(function(a,b){return a+b},0),startX=W/2-total/2;")
    p.append("x.fillStyle=st.secondary||'#35c8ff';var cx=startX;")
    p.append("l.words.forEach(function(w){x.textAlign='left';x.fillText(w.text,cx,y);cx+=x.measureText(w.text).width});")
    p.append("var prog=W*Math.max(0,Math.min(1,(t-l.start)/Math.max(0.1,l.end-l.start)));")
    p.append("x.save();x.beginPath();x.rect(0,y-fs,prog,fs*2);x.clip();")
    p.append("x.fillStyle=st.primary||'#fff';cx=startX;l.words.forEach(function(w){x.fillText(w.text,cx,y);cx+=x.measureText(w.text).width});x.restore();x.textAlign='center'}")
    p.append("else{x.fillStyle=st.primary||'#fff';x.fillText(txt,W/2,y)}})}")
    p.append("function loop(n){if(playing){t+=(n-last)/1000;last=n;if(t>=dur){t=dur;playing=false;play.textContent='▶ 播放'}")
    p.append("seek.value=t;tm.textContent=ff(t)}draw();requestAnimationFrame(loop)}")
    p.append("play.onclick=function(){if(t>=dur)t=0;playing=!playing;last=performance.now();play.textContent=playing?'⏸ 暂停':'▶ 播放'};")
    p.append("seek.oninput=function(){t=+seek.value;tm.textContent=ff(t);draw()};requestAnimationFrame(loop);")
    p.append("</script></body></html>")
    return "\n".join(p)


def to_ass(project):
    if ASS_RENDERER is None:
        raise RuntimeError("ASS 渲染器尚未初始化；请在 server.py 中注入 build_ass")
    path = ASS_RENDERER(project)
    with open(path, "r", encoding="utf-8-sig") as f:
        return f.read()


def to_project(project):
    return json.dumps(project, ensure_ascii=False, indent=2)


EXPORTERS = {
    "bilingualSrt": {"name": "双语 SRT（原文+译文）", "ext": "srt", "mime": "text/plain;charset=utf-8", "fn": to_bilingual_srt},
    "bilingualVtt": {"name": "双语 VTT", "ext": "vtt", "mime": "text/vtt;charset=utf-8", "fn": to_bilingual_vtt},
    "bilingualAss": {"name": "双语 ASS 卡拉OK", "ext": "ass", "mime": "text/plain;charset=utf-8", "fn": to_bilingual_ass},
    "ebuttd": {"name": "EBU-TT-D", "ext": "ttml", "mime": "application/ttml+xml;charset=utf-8", "fn": to_ebutttd},
    "scc": {"name": "SCC 隐藏字幕", "ext": "scc", "mime": "text/plain;charset=utf-8", "fn": to_scc},
    "edl": {"name": "EDL (CMX3600)", "ext": "edl", "mime": "text/plain;charset=utf-8", "fn": to_edl},
    "fcpxml": {"name": "FCP XML", "ext": "fcpxml", "mime": "application/xml;charset=utf-8", "fn": to_fcpxml},
    "h5": {"name": "H5 播放器", "ext": "html", "mime": "text/html;charset=utf-8", "fn": to_h5},
    "srt": {"name": "SRT", "ext": "srt", "mime": "text/plain;charset=utf-8", "fn": to_srt},
    "vtt": {"name": "WebVTT", "ext": "vtt", "mime": "text/vtt;charset=utf-8", "fn": lambda p: to_vtt(p, False)},
    "vttWords": {"name": "WebVTT（词级时间戳）", "ext": "vtt", "mime": "text/vtt;charset=utf-8", "fn": lambda p: to_vtt(p, True)},
    "ass": {"name": "ASS 卡拉OK", "ext": "ass", "mime": "text/plain;charset=utf-8", "fn": to_ass},
    "lrc": {"name": "LRC 歌词", "ext": "lrc", "mime": "text/plain;charset=utf-8", "fn": lambda p: to_lrc(p, False)},
    "lrcEnhanced": {"name": "LRC 增强（逐词）", "ext": "lrc", "mime": "text/plain;charset=utf-8", "fn": lambda p: to_lrc(p, True)},
    "ksc": {"name": "KSC 兼容", "ext": "ksc", "mime": "text/plain;charset=utf-8", "fn": to_ksc},
    "ttml": {"name": "TTML / IMSC", "ext": "ttml", "mime": "application/ttml+xml;charset=utf-8", "fn": to_ttml},
    "sami": {"name": "SAMI (SMI)", "ext": "smi", "mime": "text/html;charset=utf-8", "fn": to_sami},
    "sbv": {"name": "YouTube SBV", "ext": "sbv", "mime": "text/plain;charset=utf-8", "fn": to_sbv},
    "microdvd": {"name": "MicroDVD", "ext": "sub", "mime": "text/plain;charset=utf-8", "fn": to_microdvd},
    "subviewer2": {"name": "SubViewer 2.0", "ext": "sub", "mime": "text/plain;charset=utf-8", "fn": to_subviewer2},
    "words": {"name": "词级 JSON", "ext": "words.json", "mime": "application/json;charset=utf-8", "fn": lambda p: json.dumps(canonical(p), ensure_ascii=False, indent=2)},
    "project": {"name": "工程文件", "ext": "absub.json", "mime": "application/json;charset=utf-8", "fn": to_project},
}


def render(project, key):
    """渲染单一格式。返回 (text, meta)；key 不存在抛 ValueError。"""
    ex = EXPORTERS.get(str(key or ""))
    if not ex:
        raise ValueError("unknown format: %s" % key)
    text = ex["fn"](project)
    meta = {k: ex[k] for k in ("name", "ext", "mime")}
    meta["key"] = key
    meta["skipped"] = len((project or {}).get("subtitles") or []) - len(punched(project))
    return text, meta


def render_all(project, keys=None):
    """批量渲染：返回 [(filename, text, meta)]，供 ZIP 打包使用。"""
    name = re.sub(r"[^\w\u4e00-\u9fff-]", "_", str((project or {}).get("name") or "subtitle"))[:60]
    out = []
    for key in (keys or EXPORTERS.keys()):
        text, meta = render(project, key)
        out.append((name + "." + meta["ext"], text, meta))
    return out
