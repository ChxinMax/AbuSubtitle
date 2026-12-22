/* ============================================================
   formats.js — 统一词级 JSON 内核 + 多格式导入/导出
   内部唯一真值：Line { id, start, end, speaker, words:[{text,start,end}] }
   ============================================================ */
(function (global) {
  'use strict';
  var ABS = global.ABS;
  var U = ABS.util;
  var F = ABS.Formats = {};

  /* 画布规格：新版读 settings.canvas，旧版回退 resolution 字符串 */
  function canvasOf(p) {
    var s = (p && p.settings) || {};
    var c = s.canvas || {};
    var w = Number(c.w), h = Number(c.h);
    if (!(w > 0 && h > 0)) {
      var m = String(s.resolution || '').match(/(\d+)\s*[x×]\s*(\d+)/i);
      if (m) { w = Number(m[1]); h = Number(m[2]); }
    }
    if (!(w > 0 && h > 0)) { w = 1920; h = 1080; }
    return { w: w, h: h, scale: Math.min(w, h) / 1080 };
  }

  /* ---------------- 统一词级 JSON ---------------- */
  function wordsOf(sub) {
    var words = (sub.syllables && sub.syllables.length)
      ? sub.syllables
      : [{ text: sub.text, start: sub.start, end: sub.end }];
    return words.map(function (w) {
      return { text: String(w.text == null ? '' : w.text), start: U.num(w.start, sub.start), end: U.num(w.end, sub.end) };
    });
  }
  function canonical(p) {
    return {
      format: 'abusub.words',
      version: 1,
      generator: 'AbuSubtitle 工业级字幕工作站 V1.0',
      meta: {
        name: p.name || '未命名工程',
        language: 'zh-CN',
        resolution: (function () { var c = canvasOf(p); return c.w + 'x' + c.h; })(),
        canvas: p.settings.canvas || null,
        fps: U.num(p.settings.fps, 30),
        duration: U.num(p.duration),
        exportedAt: new Date().toISOString()
      },
      style: U.deepClone(p.style),
      lines: p.subtitles.map(function (s) {
        return { id: s.id, start: U.num(s.start), end: U.num(s.end), speaker: s.speaker || '', words: wordsOf(s) };
      })
    };
  }
  function fromCanonical(doc) {
    if (!doc || !Array.isArray(doc.lines)) throw new Error('词级 JSON 缺少 lines 数组');
    var subs = doc.lines.map(function (l) {
      var s = ABS.newSubtitle(l.start, l.end, (l.words || []).map(function (w) { return w.text; }).join(''));
      s.id = l.id || s.id;
      s.speaker = U.safeText(l.speaker, 40);
      if (Array.isArray(l.words) && l.words.length) {
        s.syllables = l.words.map(function (w) {
          return { text: U.safeText(w.text, 100), start: U.num(w.start), end: U.num(w.end) };
        });
      }
      return s;
    });
    return subs;
  }
  F.canonical = canonical;
  F.fromCanonical = fromCanonical;
  F.wordsOf = wordsOf;

  /* ---------------- 时间格式辅助 ---------------- */
  function vttTime(t) {
    t = Math.max(0, U.num(t));
    var ms = Math.round((t % 1) * 1000), sec = Math.floor(t);
    if (ms === 1000) { ms = 0; sec++; }
    return U.pad(Math.floor(sec / 3600)) + ':' + U.pad(Math.floor(sec / 60) % 60) + ':' + U.pad(sec % 60) + '.' + U.pad(ms, 3);
  }
  function lrcTime(t) {
    t = Math.max(0, U.num(t));
    var m = Math.floor(t / 60), s = t % 60;
    return U.pad(m) + ':' + (s < 10 ? '0' : '') + s.toFixed(2);
  }
  function ttmlTime(t) { return vttTime(t); }
  function xml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function wordsToText(words) { return (words || []).map(function (w) { return w.text; }).join(''); }

  /* ---------------- VTT ---------------- */
  F.toVTT = function (p, withWordTiming) {
    var out = ['WEBVTT', ''];
    p.subtitles.forEach(function (s, i) {
      out.push(i + 1);
      out.push(vttTime(s.start) + ' --> ' + vttTime(s.end) + ' line:90% position:50% align:middle');
      if (withWordTiming && s.syllables.length) {
        var body = '';
        s.syllables.forEach(function (w) { body += '<' + vttTime(w.start) + '>' + xml(w.text); });
        out.push(body);
      } else {
        out.push(xml(s.text).replace(/\n/g, '<br>'));
      }
      out.push('');
    });
    return out.join('\n');
  };
  F.parseVTT = function (src) {
    var lines = String(src || '').replace(/\r\n?/g, '\n').split('\n'), out = [], i = 0;
    while (i < lines.length) {
      var m = lines[i].match(/(\d{1,3}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,3}:\d{2}[.,]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}:\d{2}[.,]\d{1,3}|\d{1,3}:\d{2}[.,]\d{1,3})/);
      if (!m) { i++; continue; }
      var start = U.parseTime(m[1]), end = U.parseTime(m[2]);
      var body = [], wordTags = [], lineNo = 0;
      i++;
      while (i < lines.length && lines[i].trim() !== '') {
        if (lineNo++) body.push('\n');
        var line = lines[i];
        var parts = line.split(/(<(?:\d{1,3}:)?\d{1,3}:\d{2}[.,]\d{1,3}>)/g);
        parts.forEach(function (seg) {
          if (!seg) return;
          var tm = seg.match(/^<(.+)>$/);
          if (tm) wordTags.push({ at: U.parseTime(tm[1]), pos: body.join('').length });
          else body.push(seg.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&'));
        });
        i++;
      }
      var text = body.join('').replace(/<br\s*\/?>/gi, '\n');
      var sub = ABS.newSubtitle(start, Math.max(end, start + 0.2), text);
      if (wordTags.length) {
        var chars = Array.from(text), words = [];
        for (var k = 0; k < wordTags.length; k++) {
          var next = k + 1 < wordTags.length ? wordTags[k + 1].pos : chars.length;
          var chunk = chars.slice(wordTags[k].pos, next).join('').replace(/^\s+|\s+$/g, '');
          var we = k + 1 < wordTags.length ? wordTags[k + 1].at : sub.end;
          if (chunk) words.push({ text: chunk, start: wordTags[k].at, end: we });
        }
        if (words.length) sub.syllables = words;
      }
      out.push(sub);
    }
    return out;
  };

  /* ---------------- LRC ---------------- */
  F.toLRC = function (p, enhanced) {
    var out = ['[ti:' + String(p.name).replace(/[\[\]]/g, '') + ']', '[ar:AbuSubtitle 工业级字幕工作站 V1.0]', '[offset:0]', ''];
    p.subtitles.forEach(function (s) {
      if (enhanced && s.syllables.length) {
        var body = '';
        s.syllables.forEach(function (w) { body += '<' + lrcTime(w.start) + '>' + w.text; });
        out.push('[' + lrcTime(s.start) + ']' + body);
      } else {
        out.push('[' + lrcTime(s.start) + ']' + s.text.replace(/\n/g, ' '));
      }
    });
    return out.join('\n');
  };
  F.parseLRC = function (src) {
    var out = [];
    String(src || '').split(/\r?\n/).forEach(function (line) {
      var tm = line.match(/^\[(\d{1,3}:\d{2}(?:\.\d{1,2})?)\](.*)$/);
      if (!tm) return;
      var start = U.parseTime(tm[1]), body = tm[2], words = [];
      var re = /<(\d{1,3}:\d{2}(?:\.\d{1,2})?)>/g, m, last = 0, tags = [];
      while ((m = re.exec(body))) { tags.push({ at: U.parseTime(m[1]), pos: m.index }); }
      if (tags.length) {
        // 按 <time> 标签切分文本，得到逐词时间
        var pieces = body.split(/(?:<\d{1,3}:\d{2}(?:\.\d{1,2})?>)/g).filter(function (x) { return x !== ''; });
        pieces.forEach(function (txt, i) {
          var st = tags[i] ? tags[i].at : start;
          var en = i + 1 < tags.length ? tags[i + 1].at : start + 2;
          words.push({ text: txt, start: st, end: Math.max(en, st + 0.05) });
        });
      }
      var text = body.replace(/<\d{1,3}:\d{2}(?:\.\d{1,2})?>/g, '');
      var sub = ABS.newSubtitle(start, start + 2, text);
      if (words.length) sub.syllables = words;
      out.push(sub);
    });
    if (out.length) {
      out.forEach(function (s, i) { if (i < out.length - 1) s.end = out[i + 1].start; });
    }
    return out;
  };

  /* ---------------- KSC（兼容词级分隔） ---------------- */
  F.toKSC = function (p) {
    var out = ['[General]', 'Title=' + p.name, 'Creator=AbuSubtitle 工业级字幕工作站 V1.0', 'LyricsType=0', '', '[Lyrics]'];
    p.subtitles.forEach(function (s) {
      var words = wordsOf(s);
      var line = '[' + lrcTime(s.start) + ']' + words.map(function (w) {
        return '\\' + w.text + '(' + Math.max(1, Math.round((w.end - w.start) * 100)) + ')';
      }).join('');
      out.push(line);
    });
    return out.join('\n');
  };
  F.parseKSC = function (src) {
    var out = [];
    String(src || '').split(/\r?\n/).forEach(function (line) {
      var tm = line.match(/^\[(\d{1,3}:\d{2}(?:\.\d{1,2})?)\](.*)$/);
      if (!tm) return;
      var start = U.parseTime(tm[1]), body = tm[2], words = [];
      var re = /\\([^\\(]+)(?:\((\d+)\))?/g, m, cursor = start;
      while ((m = re.exec(body))) {
        var dur = m[2] ? U.num(m[2]) / 100 : 0.4;
        words.push({ text: m[1], start: cursor, end: cursor + dur });
        cursor += dur;
      }
      var sub = ABS.newSubtitle(start, Math.max(cursor, start + 0.5), words.map(function (w) { return w.text; }).join(''));
      if (words.length) sub.syllables = words;
      out.push(sub);
    });
    return out;
  };

  /* ---------------- TTML / IMSC ---------------- */
  F.toTTML = function (p) {
    var _c = canvasOf(p), res = [_c.w, _c.h];
    var out = ['<?xml version="1.0" encoding="UTF-8"?>'];
    out.push('<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" ' +
      'xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" ' +
      'ttp:profile="http://www.w3.org/ns/ttml/profile/imsc1/text" ttp:timeBase="media" ' +
      'ttp:cellResolution="32 15">');
    out.push('  <head><metadata><ttm:title>' + xml(p.name) + '</ttm:title></metadata>');
    out.push('    <styling><style xml:id="s1" tts:fontFamily="' + xml(p.style.fontFamily.split(',')[0]) +
      '" tts:fontSize="' + Math.round(U.num(p.style.fontSize) / 4) + 'c" tts:color="' + p.style.primary +
      '" tts:textAlign="middle" tts:textOutline="' + p.style.outline + ' ' + U.num(p.style.outlineWidth) + 'px"/></styling>');
    out.push('    <layout><region xml:id="r1" tts:origin="10% 75%" tts:extent="80% 20%" tts:displayAlign="after"/></layout>');
    out.push('  </head><body region="r1"><div>');
    p.subtitles.forEach(function (s) {
      out.push('    <p xml:id="line-' + U.escapeHtml(s.id) + '" begin="' + ttmlTime(s.start) + '" end="' + ttmlTime(s.end) + '" style="s1"' +
        (s.speaker ? ' ttm:agent="' + xml(s.speaker) + '"' : '') + '>');
      if (s.syllables.length) {
        s.syllables.forEach(function (w) {
          out.push('      <span begin="' + ttmlTime(w.start) + '" end="' + ttmlTime(w.end) + '">' + xml(w.text) + '</span>');
        });
      } else out.push('      ' + xml(s.text));
      out.push('    </p>');
    });
    out.push('  </div></body></tt>');
    return out.join('\n');
  };
  F.parseTTML = function (src) {
    var doc;
    try { doc = new DOMParser().parseFromString(String(src || ''), 'application/xml'); }
    catch (e) { return []; }
    var nodes = doc.querySelectorAll('p'), out = [];
    Array.prototype.forEach.call(nodes, function (pn) {
      var start = U.parseTime(pn.getAttribute('begin') || 0), end = U.parseTime(pn.getAttribute('end') || 0);
      var spans = pn.querySelectorAll('span'), words = [];
      Array.prototype.forEach.call(spans, function (sn) {
        words.push({ text: sn.textContent, start: U.parseTime(sn.getAttribute('begin') || start), end: U.parseTime(sn.getAttribute('end') || end) });
      });
      var sub = ABS.newSubtitle(start, Math.max(end, start + 0.5), words.length ? words.map(function (w) { return w.text; }).join('') : pn.textContent.trim());
      if (words.length) sub.syllables = words;
      sub.speaker = pn.getAttribute('ttm:agent') || '';
      out.push(sub);
    });
    return out;
  };

  /* ---------------- H5 演示片段 ---------------- */
  F.h5Snippet = function () {
    return '<script>\n' +
      'fetch("words.json").then(r=>r.json()).then(data=>{\n' +
      '  const box=document.getElementById("subtitle");\n' +
      '  function tick(t){\n' +
      '    const line=data.lines.find(l=>t>=l.start&&t<=l.end);\n' +
      '    box.innerHTML=""; if(!line) return;\n' +
      '    line.words.forEach(w=>{\n' +
      '      const s=document.createElement("span");\n' +
      '      s.textContent=w.text;\n' +
      '      s.style.color=(t>=w.end)?data.style.secondary:data.style.primary;\n' +
      '      box.appendChild(s);\n' +
      '    });\n' +
      '  }\n' +
      '  requestAnimationFrame(function loop(){tick(video.currentTime);requestAnimationFrame(loop);});\n' +
      '});\n<\/script>';
  };

  /* ---------------- 统一入口 ---------------- */
  F.parseAny = function (name, text) {
    var n = String(name || '').toLowerCase();
    if (/\.ass$|\.ssa$/.test(n)) return ABS.parseASS(text).subtitles;
    if (/\.srt$/.test(n)) return ABS.parseSRT(text);
    if (/\.vtt$|\.webvtt$/.test(n)) return F.parseVTT(text);
    if (/\.lrc$/.test(n)) return F.parseLRC(text);
    if (/\.ksc$/.test(n)) return F.parseKSC(text);
    if (/\.ttml$|\.dfxp$|\.imsc$|\.xml$/.test(n)) return F.parseTTML(text);
    if (/\.json$/.test(n)) {
      try {
        var obj = JSON.parse(text);
        if (obj && obj.format === 'abusub.words') return fromCanonical(obj);
      } catch (e) { /* 落到下面的字幕探测 */ }
    }
    if (/^WEBVTT/i.test(String(text || ''))) return F.parseVTT(text);
    if (/^\[script info\]/im.test(String(text || ''))) return ABS.parseASS(text).subtitles;
    if (/<tt[\s>]/i.test(String(text || ''))) return F.parseTTML(text);
    if (/\[\d{1,3}:\d{2}/.test(String(text || ''))) return F.parseLRC(text);
    return ABS.parseSRT(text);
  };

  /* ---------------- H5 单文件播放器导出 ---------------- */
  F.toH5 = function (p) {
    var data = canonical(p);
    var payload = JSON.stringify(data).replace(/<\//g, '<\\/');
    var _hc = canvasOf(p), HW = _hc.w, HH = _hc.h, HS = _hc.scale;
    var title = String(data.meta.name || '字幕').replace(/</g, '&lt;');
    return '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8">'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">'
      + '<title>' + title + ' · 字幕预览</title>'
      + '<style>*{box-sizing:border-box}body{margin:0;background:#0a0a0c;color:#eee;font-family:system-ui,"Microsoft YaHei",sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center}'
      + '.wrap{width:min(96vw,1100px)}.stage{position:relative;background:#000;border-radius:12px;overflow:hidden;aspect-ratio:' + HW + '/' + HH + '}'
      + 'canvas{width:100%;height:100%;display:block}.bar{display:flex;align-items:center;gap:12px;padding:14px 4px}'
      + 'button{background:#f0b429;color:#1a1405;border:0;border-radius:8px;padding:9px 18px;font-weight:700;cursor:pointer}'
      + 'input[type=range]{flex:1;accent-color:#f0b429}.t{font-variant-numeric:tabular-nums;font-size:12px;color:#aaa}'
      + '.hint{text-align:center;color:#666;font-size:11px;margin-top:6px}</style></head><body><div class="wrap">'
      + '<div class="stage"><canvas id="c" width="' + HW + '" height="' + HH + '"></canvas></div>'
      + '<div class="bar"><button id="play">▶ 播放</button><input id="seek" type="range" min="0" max="' + (data.meta.duration || 60) + '" step="0.01" value="0">'
      + '<span class="t" id="time">00:00.00</span></div><div class="hint">AbuSubtitle 生成的自包含 H5 · 双击即可离线播放，无需任何文件</div></div>'
      + '<script>var W=' + HW + ',H=' + HH + ',S=' + HS + ';var D=' + payload + ';'
      + 'var c=document.getElementById("c"),x=c.getContext("2d"),seek=document.getElementById("seek"),play=document.getElementById("play"),tm=document.getElementById("time");'
      + 'var t=0,playing=false,last=performance.now(),dur=D.meta.duration||60;'
      + 'function ff(s){s=Math.max(0,s|0);return String((s/60)|0).padStart(2,"0")+":"+String(s%60).padStart(2,"0")}'
      + 'function draw(){x.clearRect(0,0,W,H);var st=D.style||{},vis=D.lines.filter(function(l){return t>=l.start-0.001&&t<=l.end+0.001});'
      + 'if(!vis.length){var pr=D.lines.filter(function(l){return l.end<t}).sort(function(a,b){return b.end-a.end})[0];if(pr&&st.gapHold!==false)vis=[pr]}'
      + 'vis=vis.slice(0,st.maxLines||2);x.textAlign="center";x.textBaseline="middle";'
      + 'vis.forEach(function(l,i){var fs=(st.fontSize||60)*S,y=H-130*S-i*fs*1.4,txt=l.words.map(function(w){return w.text}).join("");'
      + 'x.font=(st.fontWeight||"bold")+" "+fs+"px "+st.fontFamily;'
      + 'if(st.kind==="karaoke"){var widths=l.words.map(function(w){return x.measureText(w.text).width});'
      + 'var total=widths.reduce(function(a,b){return a+b},0),startX=W/2-total/2;'
      + 'x.fillStyle=st.secondary||"#35c8ff";var cx=startX;'
      + 'l.words.forEach(function(w,i){x.textAlign="left";x.fillText(w.text,cx,y);cx+=widths[i]});'
      + 'var prog=W*Math.max(0,Math.min(1,(t-l.start)/Math.max(0.1,l.end-l.start)));'
      + 'x.save();x.beginPath();x.rect(0,y-fs,prog,fs*2);x.clip();'
      + 'x.fillStyle=st.primary||"#fff";cx=startX;l.words.forEach(function(w,i){x.fillText(w.text,cx,y);cx+=widths[i]});x.restore();x.textAlign="center"}'
      + 'else{x.fillStyle=st.primary||"#fff";x.fillText(txt,W/2,y)}})}'
      + 'function loop(n){if(playing){t+=(n-last)/1000;last=n;if(t>=dur){t=dur;playing=false;play.textContent="▶ 播放"}'
      + 'seek.value=t;tm.textContent=ff(t)}draw();requestAnimationFrame(loop)}'
      + 'play.onclick=function(){if(t>=dur)t=0;playing=!playing;last=performance.now();play.textContent=playing?"⏸ 暂停":"▶ 播放"};'
      + 'seek.oninput=function(){t=+seek.value;tm.textContent=ff(t);draw()};requestAnimationFrame(loop);'
      + '<\/script></body></html>';
  };

  /* ---------------- 双语导出 ---------------- */
  function hasBilingual(p) {
    return (p.subtitles || []).some(function (s) { return !!s.text2; });
  }
  F.toBilingualSRT = function (p) {
    var out = [];
    p.subtitles.forEach(function (s, i) {
      out.push(i + 1);
      out.push(vttTime(s.start).replace('.', ',') + ' --> ' + vttTime(s.end).replace('.', ','));
      out.push(xml(s.text || ''));
      if (s.text2) out.push(xml(s.text2));
      out.push('');
    });
    return out.join('\n');
  };
  F.toBilingualVTT = function (p) {
    var out = ['WEBVTT', ''];
    p.subtitles.forEach(function (s, i) {
      out.push(i + 1);
      out.push(vttTime(s.start) + ' --> ' + vttTime(s.end) + ' line:90% position:50% align:middle');
      out.push('<c.original>' + xml(s.text || '') + '</c>');
      if (s.text2) out.push('<c.translation>' + xml(s.text2) + '</c>');
      out.push('');
    });
    return out.join('\n');
  };
  F.toBilingualASS = function (p) {
    // 双语：原文主样式 Default，译文次样式 Trans（小字、偏下）
    var st = p.style || {};
    var _c = canvasOf(p), _fs = Math.round((st.fontSize || 54) * _c.scale);
    var _font = (ABS.normFont ? ABS.normFont(st.fontFamily) : 'Microsoft YaHei');
    var head = '[Script Info]\nScriptType: v4.00+\nPlayResX: ' + _c.w + '\nPlayResY: ' + _c.h + '\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n'
      + '[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n'
      + 'Style: Default,' + _font + ',' + _fs + ',&H00FFFFFF,&H000000FF,&H00000000,&H80000000,-1,0,1,3,0,2,60,60,60,1\n'
      + 'Style: Trans,' + _font + ',' + Math.round(_fs * 0.7) + ',&H0000FFFF,&H000000FF,&H00000000,&H80000000,0,0,1,2,0,2,60,60,20,1\n\n'
      + '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
    function assTime(t) { return ttmlTime(t).replace('.', '.'); }
    function esc(s) { return String(s || '').replace(/\{/g, '(').replace(/\}/g, ')').replace(/\n/g, '\\N'); }
    var lines = [];
    p.subtitles.forEach(function (s) {
      lines.push('Dialogue: 0,' + assTime(s.start) + ',' + assTime(s.end) + ',Default,,0,0,0,,'
        + esc(s.text || '') + '\\N' + esc(s.text2 || '') + '\n');
    });
    return head + lines.join('');
  };

  /* ---------------- 广播 / NLE 交换格式 ---------------- */
  // EBU-TT-D（IMSC 子集，带显式区域和字体）
  F.toEBUTTD = function (p) {
    var _c = canvasOf(p), res = [_c.w, _c.h];
    var out = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttp="http://www.w3.org/ns/ttml#parameter" '
      + 'xmlns:tts="http://www.w3.org/ns/ttml#styling" xmlns:ebuttm="urn:ebu:tt:metadata" '
      + 'ttp:profile="http://www.w3.org/ns/ttml/profile/imsc1.1/text" ttp:timeBase="media" '
      + 'ttp:cellResolution="32 15" tts:extent="' + res[0] + 'px ' + res[1] + 'px">',
      '  <head><metadata><ebuttm:documentMetadata><ebuttm:documentEbml>' + xml(p.name) + '</ebuttm:documentEbml></ebuttm:documentMetadata></metadata>',
      '    <styling><style xml:id="s1" tts:fontFamily="sansSerif" tts:fontSize="100%" tts:color="white" '
      + 'tts:textAlign="center" tts:textOutline="black 2px" ebutts:lineHeight="120%" xmlns:ebutts="urn:ebu:tt:style"/></styling>',
      '    <layout><region xml:id="r1" tts:origin="10% 78%" tts:extent="80% 18%" tts:displayAlign="after"/></layout>',
      '  </head><body region="r1"><div>'];
    p.subtitles.forEach(function (s) {
      out.push('    <p xml:id="l' + U.escapeHtml(s.id) + '" begin="' + ttmlTime(s.start) + '" end="' + ttmlTime(s.end) + '" style="s1">' + xml(s.text || '') + '</p>');
    });
    out.push('  </div></body></tt>');
    return out.join('\n');
  };
  // SCC（Scenarist Closed Caption，Line 21 帧率编码，简化版：roll-up 单行）
  F.toSCC = function (p) {
    var out = ['Scenarist_SCC V1.0', ''];
    function sccTC(t, fps) {
      var f = Math.round(t * fps);
      var ff = f % 30, tot = Math.floor(f / 30), ss = tot % 60, mm = Math.floor(tot / 60) % 60, hh = Math.floor(tot / 3600);
      return pad(hh) + ':' + pad(mm) + ':' + pad(ss) + ':' + pad(ff);
    }
    function pad(n) { return String(Math.floor(n)).padStart(2, '0'); }
    function hexTxt(s) {
      // 大写 ASCII -> Line 21 字节对（0x20 起），中文用 '?' 占位（SCC 仅支持 Latin）
      var b = [];
      Array.from(String(s || '').toUpperCase()).slice(0, 32).forEach(function (c) {
        var code = c.charCodeAt(0);
        b.push(0x20 + ((code >> 5) & 0x07), 0x20 + (code & 0x1F));
      });
      for (var i = 0; i < b.length; i += 2) out.push(sccTC(0, 30) + '\t94' + hex2(b[i]) + hex2(b[i + 1] || 0x20));
    }
    function hex2(n) { return n.toString(16).toUpperCase().padStart(2, '0'); }
    p.subtitles.forEach(function (s) {
      out.push(sccTC(s.start, 30) + '\t94AE 94AE 9420 942C 942F'); // RDC + RCL
      hexTxt(s.text || '');
      out.push(sccTC(s.end, 30) + '\t942C 942F');
      out.push('');
    });
    return out.join('\n');
  };
  // EDL（CMX3600，供线性剪辑/字幕参考）
  F.toEDL = function (p) {
    var fps = U.num(p.settings.fps, 30);
    function tc(t) {
      var f = Math.round(t * fps);
      var ff = f % Math.round(fps), tot = Math.floor(f / fps), ss = tot % 60, mm = Math.floor(tot / 60) % 60, hh = Math.floor(tot / 3600);
      return pad(hh) + ':' + pad(mm) + ':' + pad(ss) + ':' + pad(ff);
    }
    function pad(n) { return String(Math.floor(n)).padStart(2, '0'); }
    var out = ['TITLE: ' + String(p.name || 'SUBTITLE'), 'FCM: NON-DROP FRAME', ''];
    p.subtitles.forEach(function (s, i) {
      var n = String(i + 1).padStart(3, '0');
      out.push(n + '  AX       V     C        ' + tc(s.start) + ' ' + tc(s.end) + ' ' + tc(s.start) + ' ' + tc(s.end));
      out.push('FROM CLIP NAME: ' + String(s.text || '').replace(/[^\x20-\x7E]/g, '').slice(0, 32) || 'SUB');
      out.push('* COMMENT: ' + String(s.text || ''));
      out.push('');
    });
    return out.join('\n');
  };
  // FCP XML（Final Cut Pro 7 交换，字幕作为文字发生器片段）
  F.toFCPXML = function (p) {
    var fps = U.num(p.settings.fps, 30);
    var _fc = canvasOf(p);
    function fr(t) { return Math.round(t * fps); }
    var out = ['<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE fcpxml>', '<fcpxml version="1.8">',
      '  <resources>', '    <format id="r1" name="FFVideoFormatCustom' + Math.round(fps) + '" frameDuration="1/' + Math.round(fps) + 's" width="' + _fc.w + '" height="' + _fc.h + '"/>',
      '    <effect id="r2" name="Text" uid=".../TextGenerator" />', '  </resources>',
      '  <library><event name="' + xml(p.name) + '"><project name="' + xml(p.name) + '">',
      '    <sequence duration="' + fr(p.duration) + 'f" format="r1"><spine>'];
    p.subtitles.forEach(function (s) {
      out.push('      <generator-clip name="' + xml(s.text) + '" duration="' + Math.max(1, fr(s.end - s.start)) + 'f" ref="r2">');
      out.push('        <text><text-style font-size="54" alignment="center"/><string>' + xml(s.text || '') + '</string></text>');
      out.push('      </generator-clip>');
    });
    out.push('    </spine></sequence>', '  </project></event></library>', '</fcpxml>');
    return out.join('\n');
  };

  // ---- 补充格式：SAMI / YouTube SBV / MicroDVD / SubViewer 2.0 ----
  function srtTimeComma(t) {
    t = Math.max(0, U.num(t));
    var ms = Math.round((t % 1) * 1000), sec = Math.floor(t);
    if (ms === 1000) { ms = 0; sec++; }
    return U.pad(Math.floor(sec / 3600)) + ':' + U.pad(Math.floor(sec / 60) % 60) + ':' + U.pad(sec % 60) + ',' + U.pad(ms, 3);
  }
  F.toSAMI = function (p) {
    var out = ['<SAMI>', '<HEAD><TITLE>' + U.safeText(p.name || 'Subtitle', 120) + '</TITLE>',
      '<STYLE TYPE="text/css">', '<!--', 'P { font-family: Arial; font-size: 24pt; color: #ffffff; text-align: center; }',
      '.EN { lang: en-US; }', '--->', '</STYLE>', '</HEAD>', '<BODY>'];
    (p.subtitles || []).forEach(function (s) {
      var ms = Math.round(U.num(s.start) * 1000), me = Math.round(U.num(s.end) * 1000);
      out.push('<SYNC Start=' + ms + '><P Class=EN>&nbsp;');
      out.push('<SYNC Start=' + me + '><P Class=EN>&nbsp;');
      // 实际文本插在起始 SYNC 的 P 中
      out[out.length - 2] = '<SYNC Start=' + ms + '><P Class=EN>' + U.safeText(s.text, 500);
    });
    out.push('</BODY>', '</SAMI>');
    return out.join('\r\n');
  };
  F.toSBV = function (p) {
    var out = [];
    (p.subtitles || []).forEach(function (s) {
      out.push(vttTime(s.start).replace('.', ','), s.text || '', '');
    });
    return out.join('\n');
  };
  F.toMicroDVD = function (p) {
    var fps = U.num(p.settings && p.settings.fps, 30) || 30;
    var out = [];
    (p.subtitles || []).forEach(function (s) {
      var a = Math.round(U.num(s.start) * fps), b = Math.round(U.num(s.end) * fps);
      out.push('{' + a + '}{' + b + '}' + String(s.text || '').replace(/\|/g, ' '));
    });
    return out.join('\r\n');
  };
  F.toSubViewer2 = function (p) {
    var out = ['[SUBTITLE]', ''];
    (p.subtitles || []).forEach(function (s) {
      out.push(srtTimeComma(s.start) + ',' + srtTimeComma(s.end));
      out.push(String(s.text || '').replace(/\[br\]/gi, '\n').replace(/\n/g, '[br]'));
      out.push('');
    });
    return out.join('\r\n');
  };

  F.exporters = {
    // 双语（仅在有译文时可用，run 里给出提示）
    bilingualSrt: { name: '双语 SRT（原文+译文）', ext: 'srt', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toBilingualSRT(p); } },
    bilingualVtt: { name: '双语 VTT', ext: 'vtt', mime: 'text/vtt;charset=utf-8', run: function (p) { return F.toBilingualVTT(p); } },
    bilingualAss: { name: '双语 ASS 卡拉OK', ext: 'ass', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toBilingualASS(p); } },
    // 广播 / NLE
   ebuttd: { name: 'EBU-TT-D', ext: 'ttml', mime: 'application/ttml+xml;charset=utf-8', run: function (p) { return F.toEBUTTD(p); } },
    scc: { name: 'SCC 隐藏字幕', ext: 'scc', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toSCC(p); } },
    edl: { name: 'EDL (CMX3600)', ext: 'edl', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toEDL(p); } },
    fcpxml: { name: 'FCP XML', ext: 'fcpxml', mime: 'application/xml;charset=utf-8', run: function (p) { return F.toFCPXML(p); } },
    h5: { name: 'H5 播放器', ext: 'html', mime: 'text/html;charset=utf-8', run: function (p) { return F.toH5(p); } },
    srt: { name: 'SRT', ext: 'srt', mime: 'text/plain;charset=utf-8', run: function (p) { return ABS.toSRT(p); } },
    vtt: { name: 'WebVTT', ext: 'vtt', mime: 'text/vtt;charset=utf-8', run: function (p) { return F.toVTT(p, false); } },
    vttWords: { name: 'WebVTT（词级时间戳）', ext: 'vtt', mime: 'text/vtt;charset=utf-8', run: function (p) { return F.toVTT(p, true); } },
    ass: { name: 'ASS 卡拉OK', ext: 'ass', mime: 'text/plain;charset=utf-8', run: function (p) { return ABS.toASS(p); } },
    lrc: { name: 'LRC 歌词', ext: 'lrc', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toLRC(p, false); } },
    lrcEnhanced: { name: 'LRC 增强（逐词）', ext: 'lrc', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toLRC(p, true); } },
    ksc: { name: 'KSC 兼容', ext: 'ksc', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toKSC(p); } },
    ttml: { name: 'TTML / IMSC', ext: 'ttml', mime: 'application/ttml+xml;charset=utf-8', run: function (p) { return F.toTTML(p); } },
    sami: { name: 'SAMI (SMI)', ext: 'smi', mime: 'text/html;charset=utf-8', run: function (p) { return F.toSAMI(p); } },
    sbv: { name: 'YouTube SBV', ext: 'sbv', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toSBV(p); } },
    microdvd: { name: 'MicroDVD', ext: 'sub', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toMicroDVD(p); } },
    subviewer2: { name: 'SubViewer 2.0', ext: 'sub', mime: 'text/plain;charset=utf-8', run: function (p) { return F.toSubViewer2(p); } },
    words: { name: '词级 JSON', ext: 'words.json', mime: 'application/json;charset=utf-8', run: function (p) { return JSON.stringify(canonical(p), null, 2); } },
    project: { name: '工程文件', ext: 'absub.json', mime: 'application/json;charset=utf-8', run: function (p) { return ABS.toJSON(p); } }
  };

})(window);
