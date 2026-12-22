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
        "format": "abusub.words", "version": 1, "generator": "AbuSubtitle 工业级字幕工作站 V1.0",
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
           "[ar:AbuSubtitle 工业级字幕工作站 V1.0]", "[offset:0]", ""]
    for s in punched(project):
        if enhanced:
            body = "".join("<%s>%s" % (lrc_time(w["start"]), w["text"]) for w in words_of(s))
            out.append("[%s]%s" % (lrc_time(s.get("start")), body))
        else:
            out.append("[%s]%s" % (lrc_time(s.get("start")), str(s.get("text") or "").replace("\n", " ")))
    return "\n".join(out)


def to_ksc(project):
    out = ["[General]", "Title=" + str((project or {}).get("name") or ""),
           "Creator=AbuSubtitle 工业级字幕工作站 V1.0", "LyricsType=0", "", "[Lyrics]"]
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


# ============================================================================
# 解析：把导出的字幕格式回读为统一行结构（与前端 fromCanonical 对齐）
# 目标：自己导出的字幕，自己必须能认回来。
#
# 统一行结构：
#   {"id": str, "start": float, "end": float, "text": str, "text2": str,
#    "speaker": str, "syllables": [{"text","start","end"}, ...]}
# ============================================================================

def _name_of(filename):
    return str(filename or "").strip().lower()


def _new_row(start, end, text, text2="", speaker="", syllables=None):
    """构造统一行；逐字时间缺省时按整行时间生成一个字。"""
    start, end = num(start), num(end)
    text = str("" if text is None else text).strip()
    text2 = str("" if text2 is None else text2).strip()
    if syllables is None:
        syllables = ([{"text": text, "start": start, "end": end}] if text else [])
    return {"id": "sub-" + uuid.uuid4().hex[:7], "start": round(start, 3),
            "end": round(max(end, start), 3), "text": text, "text2": text2,
            "speaker": str(speaker or ""), "syllables": syllables}


def _clock_to_sec(s):
    """解析 HH:MM:SS,mmm / MM:SS.mmm / H:MM:SS.cc -> 秒。"""
    s = str(s or "").strip().replace(",", ".")
    m = re.match(r"^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$", s)
    if m:
        return num(m.group(1)) * 3600 + num(m.group(2)) * 60 + num(m.group(3)) + num("0." + (m.group(4) or "0"), 0)
    m = re.match(r"^(\d+):(\d{1,2})(?:\.(\d{1,3}))?$", s)
    if m:
        return num(m.group(1)) * 60 + num(m.group(2)) + num("0." + (m.group(3) or "0"), 0)
    return None


def _xml_text(s):
    """反转义 XML/HTML 实体。"""
    import html
    return html.unescape(str("" if s is None else s))


def _tag_strip(s):
    """去掉 <c.xx>/<i>/<br> 等标记，保留可见文本。"""
    t = re.sub(r"<br\s*/?>", "\n", str(s or ""), flags=re.I)
    t = re.sub(r"<[^>]+>", "", t)
    return _xml_text(t)


def parse_srt(text, bilingual=False):
    """SRT / 双语 SRT：序号 + 时间行 + 文本块。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    out = []
    for block in re.split(r"\n{2,}", src):
        lines = [l for l in block.split("\n") if l.strip()]
        ti = next((i for i, l in enumerate(lines) if "-->" in l), -1)
        if ti < 0:
            continue
        m = re.search(r"(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3}|\d+:\d{1,2}[,.]\d{1,3})\s*-->\s*"
                      r"(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3}|\d+:\d{1,2}[,.]\d{1,3})", lines[ti])
        if not m:
            continue
        st, en = _clock_to_sec(m.group(1)), _clock_to_sec(m.group(2))
        if st is None or en is None:
            continue
        body = lines[ti + 1:]
        t1, t2 = body[0] if body else "", ""
        # 双语探测：显式 bilingual，或块内两行且"原文含非ASCII + 译文为纯ASCII"（本系统双语 SRT 约定）
        auto_bi = (len(body) == 2 and
                   any(ord(c) > 127 for c in body[0]) and
                   all(ord(c) < 128 for c in body[1]))
        if bilingual or auto_bi:
            if len(body) > 1:
                t2 = body[1]
        else:
            t1 = " ".join(body)
        out.append(_new_row(st, en, _tag_strip(t1), _tag_strip(t2)))
    return out


def parse_vtt(text):
    """WebVTT / 词级 VTT / 双语 VTT：解析 <c.original>/<c.translation> 与词级时间戳。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    out = []
    for block in re.split(r"\n{2,}", src):
        lines = [l for l in block.split("\n") if l.strip()]
        ti = next((i for i, l in enumerate(lines) if "-->" in l), -1)
        if ti < 0:
            continue
        m = re.search(r"(\d+:\d{1,2}:\d{1,2}[.,]\d{1,3}|\d+:\d{1,2}[.,]\d{1,3})\s*-->\s*"
                      r"(\d+:\d{1,2}:\d{1,2}[.,]\d{1,3}|\d+:\d{1,2}[.,]\d{1,3})", lines[ti])
        if not m:
            continue
        st, en = _clock_to_sec(m.group(1)), _clock_to_sec(m.group(2))
        if st is None or en is None:
            continue
        body = lines[ti + 1:]
        orig, trans = [], []
        for line in body:
            has_orig = "<c.original>" in line
            has_trans = "<c.translation>" in line
            if has_orig or has_trans:
                om = re.findall(r"<c\.original>(.*?)</c>", line, re.S)
                tm = re.findall(r"<c\.translation>(.*?)</c>", line, re.S)
                if om:
                    orig += om
                if tm:
                    trans += tm
                rest = re.sub(r"<c\.(?:original|translation)>.*?</c>", "", line, flags=re.S).strip()
                if rest:
                    orig.append(rest)
            else:
                orig.append(line)
        t1 = _tag_strip("\n".join(orig))
        t2 = _tag_strip("\n".join(trans))
        # 词级：<00:00:01.000>字<00:00:01.500>字 —— 按时间戳切分
        sylls = []
        word_src = "\n".join(orig)
        parts = re.split(r"(<(?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3}>)", word_src)
        pending_at = None
        buf = []
        for p in parts:
            wm = re.match(r"^<((?:\d{1,3}:)?\d{1,2}:\d{2}[.,]\d{1,3})>$", p or "")
            if wm:
                if buf and pending_at is not None:
                    sylls.append({"text": _tag_strip("".join(buf)), "start": pending_at, "end": _clock_to_sec(wm.group(1)) or pending_at})
                    buf = []
                pending_at = _clock_to_sec(wm.group(1))
            else:
                buf.append(p or "")
        if buf:
            chunk = _tag_strip("".join(buf))
            if chunk:
                if pending_at is not None:
                    sylls.append({"text": chunk, "start": pending_at, "end": en})
                else:
                    sylls = []
        out.append(_new_row(st, en, t1, t2, syllables=sylls or None))
    return out


def parse_ass(text):
    r"""ASS / SSA（含卡拉OK \kf 与双语 \N）：Dialogue 行 -> 统一行。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    fmt = ["layer", "start", "end", "style", "name", "marginl", "marginr", "marginv", "effect", "text"]
    # 只在 [Events] 段内取 Format（[V4+ Styles] 段也有 Format，字段完全不同）
    in_events = False
    for line in src.split("\n"):
        if line.strip().lower().startswith("["):
            in_events = line.strip().lower().startswith("[events]")
            continue
        if in_events and line.strip().lower().startswith("format:"):
            fmt = [c.strip().lower() for c in line.strip()[7:].split(",")]
            break
    out = []
    for line in src.split("\n"):
        ls = line.strip()
        if not ls.lower().startswith("dialogue:"):
            continue
        body = ls[9:]
        vals = body.split(",", max(0, len(fmt) - 1))
        d = dict(zip(fmt, vals))
        st, en = _clock_to_sec(d.get("start")), _clock_to_sec(d.get("end"))
        if st is None or en is None:
            continue
        raw = d.get("text", "")
        # 双语 ASS：主/译用 \N 分隔（本系统 to_bilingual_ass 约定）；在替换前先探测
        bilingual_ass = ("\\N" in raw)
        # \kf / \k 逐字：{...\kf50...}字 -> syllable
        sylls = []
        plain = []
        pos = st
        km = re.finditer(r"\{[^}]*?\\k(?:f|o)?(\d+)[^}]*\}([^{]*)", raw)
        consumed = 0
        for hit in km:
            consumed = hit.end()
            cs = num(hit.group(1), 0)
            chunk = hit.group(2).replace("\\N", "\n").replace("\\n", "\n")
            chunk = re.sub(r"\\[a-zA-Z@][^\\]*", "", chunk)  # 去掉其它 override
            chunk = _xml_text(chunk)
            plain.append(chunk)
            visible = "".join(c for c in chunk if c not in "\n")
            if visible:
                nxt = pos + cs / 100.0
                sylls.append({"text": visible, "start": round(pos, 3), "end": round(nxt, 3)})
                pos = nxt
        tail = raw[consumed:]
        if tail:
            tail = tail.replace("\\N", "\n").replace("\\n", "\n")
            tail = _xml_text(re.sub(r"\{[^}]*\}", "", tail))
            plain.append(tail)
        t1 = "".join(plain)
        # 双语 ASS：主/译两行用 \N 分隔（已在上方探测，此处 \N 已被替换为 \n）
        t2 = ""
        if bilingual_ass:
            parts = t1.split("\n")
            if len(parts) >= 2:
                t1, t2 = "\n".join(parts[:-1]), parts[-1]
        out.append(_new_row(st, en, t1, t2, d.get("name", "") or d.get("speaker", ""),
                            sylls or None))
    # build_ass 采用双层叠加（主层+描边层），内容相同；回导去重避免字幕翻倍
    dedup = []
    seen = set()
    for row in out:
        sig = (row["start"], row["end"], row["text"], row["text2"])
        if sig not in seen:
            seen.add(sig)
            dedup.append(row)
    return dedup


def parse_lrc(text, enhanced=False):
    """LRC / 增强 LRC：[mm:ss.xx] 行，增强版含 <mm:ss.xx> 逐词。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    # 内容含 <mm:ss.xx> 逐字标记时自动按增强模式解析（扩展名都是 .lrc）
    if not enhanced:
        enhanced = bool(re.search(r"<\d{1,2}:\d{1,2}[.:]\d{1,3}>", src))
    rows = []
    for line in src.split("\n"):
        om = re.search(r"\[(\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?)\](.*)$", line)
        if not om:
            continue
        st = _clock_to_sec(om.group(1))
        if st is None:
            continue
        body = om.group(2)
        if enhanced and "<" in body:
            parts = re.split(r"(<(\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?)>)", body)
            sylls = []
            pend = None
            buf = []
            for p in parts:
                wm = re.match(r"^<(\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?)>$", p or "")
                if wm:
                    if buf and pend is not None:
                        sylls.append({"text": "".join(buf), "start": pend, "end": _clock_to_sec(wm.group(1)) or pend})
                        buf = []
                    pend = _clock_to_sec(wm.group(1))
                else:
                    buf.append(p or "")
            if buf:
                txt = "".join(buf)
                if txt and pend is not None:
                    sylls.append({"text": txt, "start": pend, "end": pend + 0.5})
            rows.append((st, re.sub(r"<[^>]+>", "", body).strip(), sylls))
        else:
            rows.append((st, re.sub(r"<[^>]+>", "", body).strip(), []))
    out = []
    for i, (st, txt, sylls) in enumerate(rows):
        en = rows[i + 1][0] if i + 1 < len(rows) else st + 3
        if not txt and not sylls:
            continue
        out.append(_new_row(st, en, txt, syllables=sylls or None))
    return out


def parse_ksc(text):
    r"""KSC：\词(duration) -> 逐字时长（厘秒）。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    out = []
    for line in src.split("\n"):
        om = re.search(r"\[(\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?)\](.*)$", line)
        if not om:
            continue
        st = _clock_to_sec(om.group(1))
        if st is None:
            continue
        body = om.group(2)
        toks = re.findall(r"\\(.+?)\((\d+)\)", body)
        sylls = []
        pos = st
        for chunk, cs in toks:
            dur = max(0.01, num(cs, 10) / 100.0)
            nxt = pos + dur
            sylls.append({"text": _xml_text(chunk), "start": round(pos, 3), "end": round(nxt, 3)})
            pos = nxt
        txt = "".join(s["text"] for s in sylls)
        out.append(_new_row(st, pos, txt, syllables=sylls or None))
    return out


def parse_ttml(text):
    """TTML / EBU-TT-D / IMSC：<p begin end> + <span> 逐字。"""
    out = []
    for p in re.findall(r"<p\b([^>]*)>(.*?)</p>", str(text or ""), re.S | re.I):
        attrs, inner = p
        bm = re.search(r"\bbegin=\"([^\"]+)\"", attrs)
        em = re.search(r"\bend=\"([^\"]+)\"", attrs)
        st = _clock_to_sec(bm.group(1)) if bm else None
        en = _clock_to_sec(em.group(1)) if em else None
        if st is None:
            continue
        if en is None:
            en = st + 3
        spans = re.findall(r"<span\b([^>]*)>(.*?)</span>", inner, re.S | re.I)
        sylls = []
        if spans:
            pos = st
            for sa, si in spans:
                sm = re.search(r"\bbegin=\"([^\"]+)\"", sa)
                exm = re.search(r"\bend=\"([^\"]+)\"", sa)
                s0 = _clock_to_sec(sm.group(1)) if sm else pos
                s1 = _clock_to_sec(exm.group(1)) if exm else (s0 + 0.5)
                chunk = _tag_strip(si)
                if chunk:
                    sylls.append({"text": chunk, "start": round(s0, 3), "end": round(s1, 3)})
                    pos = s1
        txt = "".join(s["text"] for s in sylls) if sylls else _tag_strip(inner)
        out.append(_new_row(st, en, txt, syllables=sylls or None))
    return out


def parse_scc(text):
    """SCC：起始控制码行 -> 字节对行 -> 结束控制码行（仅 ASCII 可还原）。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    events = []
    for line in src.split("\n"):
        if "\t" not in line:
            continue
        tc, codes = line.split("\t", 1)
        tm = re.match(r"^(\d+):(\d+):(\d+):(\d+)", tc.strip())
        if not tm:
            continue
        t = num(tm.group(1)) * 3600 + num(tm.group(2)) * 60 + num(tm.group(3)) + num(tm.group(4)) / 30.0
        events.append((t, codes.upper().replace(" ", "")))
    out = []
    start = None
    end = None
    chars = []
    for t, codes in events:
        is_ctrl = bool(re.match(r"^(?:94AE){0,2}9420", codes)) or codes in ("942C942F", "942C")
        if is_ctrl and "9420" in codes:  # 起始行：94AE 94AE 9420 942C 942F
            start, end, chars = t, t, []
            continue
        if codes in ("942C942F", "942C") or codes.endswith("942C942F"):
            if start is not None:
                end = t
                txt = "".join(chars).strip()
                if txt:
                    out.append(_new_row(start, end, txt))
                start, chars = None, []
            continue
        # 字节对行：942228 942225 ... -> 每个 94XXYY 解一个字符
        for pair in re.findall(r"94([0-9A-F]{2})([0-9A-F]{2})", codes):
            b1, b2 = int(pair[0], 16), int(pair[1], 16)
            code = ((b1 - 0x20) << 5) | (b2 - 0x20)
            if 0x20 <= code < 0x7F:
                chars.append(chr(code))
    if start is not None and chars:  # 收尾未闭合
        out.append(_new_row(start, end or start + 3, "".join(chars).strip()))
    return out


def parse_edl(text, fps=30):
    """EDL CMX3600：事件行时间码 + * COMMENT 文本。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    out = []
    pending = None
    for line in src.split("\n"):
        em = re.match(r"^\s*(\d{3})\s+\w+\s+V\s+C\s+(\d+:\d+:\d+:\d+)\s+(\d+:\d+:\d+:\d+)", line)
        if em:
            def tc2s(tc):
                a, b, c, d = [int(x) for x in tc.split(":")]
                return a * 3600 + b * 60 + c + d / max(1.0, num(fps, 30))
            pending = [tc2s(em.group(2)), tc2s(em.group(3)), line]
            continue
        cm = re.match(r"^\*\s*COMMENT:\s*(.*)$", line, re.I)
        if cm and pending:
            txt = cm.group(1).strip()
            if txt:
                out.append(_new_row(pending[0], pending[1], txt))
            else:
                fm = re.search(r"FROM CLIP NAME:\s*(.*)$", str(pending[2]), re.I)
                if fm:
                    out.append(_new_row(pending[0], pending[1], fm.group(1).strip()))
            pending = None
    return out


def parse_fcpxml(text, fps=30):
    """FCPXML：generator-clip 时长（帧）+ <string> 文本，按序列累加时间。"""
    out = []
    pos = 0.0
    for clip in re.findall(r"<generator-clip\b([^>]*)>(.*?)</generator-clip>", str(text or ""), re.S | re.I):
        attrs, inner = clip
        fm = re.search(r"duration=\"(\d+)f\"", attrs)
        dur = max(1.0, num(fm.group(1), 1) if fm else 1) / max(1.0, num(fps, 30))
        sm = re.search(r"<string>(.*?)</string>", inner, re.S | re.I)
        txt = _tag_strip(sm.group(1)) if sm else ""
        n = re.search(r"name=\"([^\"]*)\"", attrs)
        txt = txt or (_xml_text(n.group(1)) if n else "")
        if txt:
            out.append(_new_row(pos, pos + dur, txt))
        pos += dur
    return out


def parse_sami(text):
    """SAMI / SMI：<SYNC Start=毫秒> 文本 + &nbsp; 结束。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    events = []
    for sm in re.finditer(r"<SYNC\s+Start\s*=\s*\"?(\d+)\"?[^>]*>(.*?)(?=<SYNC|\Z)", src, re.S | re.I):
        t = num(sm.group(1)) / 1000.0
        txt = _tag_strip(re.sub(r"<P\b[^>]*>", "", sm.group(2), flags=re.I))
        events.append((t, txt))
    out = []
    for i, (t, txt) in enumerate(events):
        clean = txt.replace("\xa0", "").strip()
        if not clean:
            continue
        en = events[i + 1][0] if i + 1 < len(events) else t + 3
        out.append(_new_row(t, en, clean))
    return out


def parse_sbv(text):
    """YouTube SBV：单起始时间行 HH:MM:SS,mmm + 文本；结束时间取下一行起点。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    events = []
    lines = src.split("\n")
    i = 0
    while i < len(lines):
        m = re.match(r"\s*(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3})\s*$", lines[i])
        if not m:
            i += 1
            continue
        st = _clock_to_sec(m.group(1))
        body = []
        i += 1
        while i < len(lines) and lines[i].strip():
            body.append(lines[i])
            i += 1
        if st is not None and body:
            events.append((st, _tag_strip("\n".join(body))))
    out = []
    for i, (st, txt) in enumerate(events):
        en = events[i + 1][0] if i + 1 < len(events) else st + 3
        out.append(_new_row(st, en, txt))
    return out


def parse_microdvd(text, fps=30):
    """MicroDVD：{起始帧}{结束帧}文本。"""
    out = []
    f = max(1.0, num(fps, 30))
    for line in str(text or "").replace("\r", "").split("\n"):
        m = re.match(r"\s*\{(\d+)\}\{(\d+)\}(.*)$", line)
        if not m:
            continue
        out.append(_new_row(num(m.group(1)) / f, num(m.group(2)) / f,
                            _tag_strip(m.group(3)).replace("|", "\n")))
    return out


def parse_subviewer2(text):
    """SubViewer 2：[SUBTITLE] + HH:MM:SS,mmm,HH:MM:SS,mmm + 文本。"""
    src = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
    out = []
    lines = [l for l in src.split("\n")]
    i = 0
    while i < len(lines):
        m = re.match(r"\s*(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3})\s*,\s*(\d+:\d{1,2}:\d{1,2}[,.]\d{1,3})\s*$", lines[i])
        if not m:
            i += 1
            continue
        st, en = _clock_to_sec(m.group(1)), _clock_to_sec(m.group(2))
        body = []
        i += 1
        while i < len(lines) and lines[i].strip():
            body.append(lines[i])
            i += 1
        if st is not None and en is not None:
            out.append(_new_row(st, en, _tag_strip(" ".join(body)).replace("[br]", "\n")))
    return out


def parse_words(text):
    """词级 JSON：abusub.words -> 统一行（原样保留逐字时间）。"""
    obj = json.loads(str(text)) if isinstance(text, str) else text
    if not isinstance(obj, dict) or obj.get("format") != "abusub.words":
        raise ValueError("不是 abusub.words 词级 JSON")
    out = []
    for l in obj.get("lines") or []:
        words = [{"text": str(w.get("text") or ""), "start": num(w.get("start")),
                  "end": num(w.get("end"))} for w in (l.get("words") or [])]
        txt = "".join(w["text"] for w in words)
        out.append(_new_row(l.get("start"), l.get("end"), txt,
                            speaker=l.get("speaker", ""), syllables=words or None))
    return out


# 扩展名 -> 解析器；.sub 同时匹配 MicroDVD / SubViewer2，按内容探测。
_PARSERS_BY_EXT = {
    "srt": lambda t: parse_srt(t, False),
    "vtt": parse_vtt,
    "webvtt": parse_vtt,
    "ass": parse_ass,
    "ssa": parse_ass,
    "lrc": lambda t: parse_lrc(t, False),
    "ksc": parse_ksc,
    "ttml": parse_ttml,
    "dfxp": parse_ttml,
    "imsc": parse_ttml,
    "xml": parse_ttml,
    "scc": parse_scc,
    "edl": parse_edl,
    "fcpxml": parse_fcpxml,
    "smi": parse_sami,
    "sbv": parse_sbv,
    "sub": None,  # 内容探测
    "words.json": parse_words,
    "json": parse_words,
}

# 明确不可按字幕导入的格式（H5 是播放器，工程文件走"打开工程"）
NON_SUBTITLE_EXTS = {"html", "htm", "absub.json"}


def parse(filename, text, fps=30):
    """统一解析入口：文件名扩展名 -> 对应解析器。返回统一行结构列表。

    与导出 EXPORTERS 闭环：凡本系统导出的字幕格式，均能回读。
    H5 / 工程文件明确拒绝（它们不是"字幕文本"）。
    """
    name = _name_of(filename)
    # 复合扩展名（words.json / absub.json）优先于最后一段匹配
    if name.endswith(".absub.json"):
        raise ValueError("工程文件请用「打开工程」载入，不是字幕文本")
    if name.endswith(".words.json"):
        return parse_words(text)
    ext = name.rsplit(".", 1)[-1] if "." in name else ""
    if ext in NON_SUBTITLE_EXTS:
        raise ValueError("该格式不是字幕文本（%s），请用对应方式打开" % ext)
    if ext in ("sub", ""):
        head = str(text or "")[:512]
        if re.match(r"\s*\{?\d+\}\{?\d+\}", head) or re.search(r"^\{\d+\}\{\d+\}", head, re.M):
            return parse_microdvd(text, fps)
        if re.search(r"\d+:\d{1,2}:\d{1,2}[,.]\d{1,3}\s*,\s*\d+:\d{1,2}:\d{1,2}", head):
            return parse_subviewer2(text)
        if re.search(r"<tt\b", head, re.I):
            return parse_ttml(text)
        if re.search(r"<SAMI\b", head, re.I):
            return parse_sami(text)
    parser = _PARSERS_BY_EXT.get(ext)
    if parser is None:
        # 无扩展名/未知扩展名：内容探测
        head = str(text or "")[:512]
        if re.match(r"\s*WEBVTT", head, re.I):
            return parse_vtt(text)
        if re.search(r"\[Script Info\]", head, re.I):
            return parse_ass(text)
        if re.search(r"<tt\b", head, re.I):
            return parse_ttml(text)
        if re.search(r"<fcpxml\b", head, re.I):
            return parse_fcpxml(text, fps)
        if re.search(r"<SAMI\b", head, re.I):
            return parse_sami(text)
        if re.search(r"^\d+\s+\w+\s+V\s+C\s+\d+:\d+:\d+:\d+", head, re.M):
            return parse_edl(text, fps)
        if re.search(r"Scenarist_SCC", head, re.I):
            return parse_scc(text)
        if re.search(r"\[\d{1,2}:\d{1,2}", head):
            return parse_lrc(text, False)
        if re.search(r"\d+:\d{1,2}:\d{1,2}[,.]\d{1,3}\s*,\s*", head):
            return parse_subviewer2(text)
        if re.search(r"\d+:\d{1,2}:\d{1,2}[,.]\d{1,3}\s*-->", head):
            return parse_srt(text, False)
        if head.lstrip().startswith("{"):
            return parse_microdvd(text, fps)
        return parse_srt(text, False)  # 最后兜底
    return parser(text)
