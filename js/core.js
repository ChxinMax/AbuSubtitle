/* ============================================================
   core.js — 数据模型 / 字幕格式 / 持久化 / 历史记录
   纯 JavaScript，无任何外部依赖。
   ============================================================ */
(function (global) {
  'use strict';

  var ABS = global.ABS = global.ABS || {};

  /* ---------- 基础工具 ---------- */
  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function num(v, d) { var n = parseFloat(v); return isFinite(n) ? n : (d === undefined ? 0 : d); }
  function deepClone(o) { try { return JSON.parse(JSON.stringify(o)); } catch (e) { return null; } }
  // 字体规范化：ASS Fontname 不能含逗号（会打乱 Style 列），也不认 CSS 通用族名。
  // 复合串取第一段，通用族名映射成具体字体名。与后端 normalize_font / 前端 font-utils.js 语义一致。
  var FONT_GENERIC_MAP = { 'sans-serif': 'Microsoft YaHei', 'serif': 'SimSun', 'monospace': 'Consolas', 'system-ui': 'Microsoft YaHei', 'cursive': 'KaiTi', 'fantasy': 'SimHei' };
  function normFont(v) {
    if (!v) return 'Microsoft YaHei';
    var first = String(v).split(',')[0].trim().replace(/^["']|["']$/g, '').trim();
    if (!first) return 'Microsoft YaHei';
    return FONT_GENERIC_MAP[first.toLowerCase()] || first;
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function safeText(s, max) {
    var t = String(s == null ? '' : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
    return max && t.length > max ? t.slice(0, max) : t;
  }

  /* 时间解析：支持 00:00:00.000 / 00:00:00,000 / 00:00.000 / 12.345 */
  function parseTime(v) {
    if (typeof v === 'number') return Math.max(0, v);
    var s = String(v == null ? '' : v).trim().replace(',', '.');
    if (!s) return 0;
    var m = s.match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
    if (m) return num(m[1]) * 3600 + num(m[2]) * 60 + num(m[3]) + (m[4] ? num('0.' + m[4]) : 0);
    m = s.match(/^(\d{1,3}):(\d{1,2})(?:\.(\d{1,3}))?$/);
    if (m) return num(m[1]) * 60 + num(m[2]) + (m[3] ? num('0.' + m[3]) : 0);
    var n = parseFloat(s);
    return isFinite(n) ? Math.max(0, n) : 0;
  }
  function pad(n, w) { return String(Math.floor(n)).padStart(w || 2, '0'); }
  function fmtTime(t, withMs) {
    t = Math.max(0, num(t));
    var ms = Math.round((t - Math.floor(t)) * 1000);
    var sec = Math.floor(t);
    if (ms === 1000) { ms = 0; sec++; }
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return pad(h) + ':' + pad(m) + ':' + pad(s) + (withMs === false ? '' : '.' + pad(ms, 3));
  }
  function fmtShort(t) {
    t = Math.max(0, num(t));
    var m = Math.floor(t / 60), s = Math.floor(t % 60), cs = Math.round((t % 1) * 100);
    if (cs === 100) { cs = 0; s++; }
    return pad(m) + ':' + pad(s) + '.' + pad(cs);
  }
  function fmtAssTime(t) {
    t = Math.max(0, num(t));
    var h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60);
    var cs = Math.round((t - Math.floor(t)) * 100);
    if (cs >= 100) { cs -= 100; s++; }
    return h + ':' + pad(m) + ':' + pad(s) + '.' + pad(cs);
  }
  function fmtSrtTime(t) { return fmtTime(t).replace('.', ','); }
  function fmtFrames(t, fps) { return String(Math.max(0, Math.round(num(t) * (fps || 30)))); }

  /* ---------- 默认样式与预设 ---------- */
  var DEFAULT_STYLE = {
    kind: 'karaoke',
    fontFamily: 'Microsoft YaHei',
    fontSize: 64,
    fontWeight: 400,
    italic: false,
    primary: '#ffffff',
    secondary: '#35c8ff',
    outline: '#000000',
    outlineWidth: 3,
    shadow: true,
    shadowBlur: 8,
    shadowColor: '#000000',
    backColor: '#000000',
    backAlpha: 0,
    marginV: 60,
    alignment: 2,
    spacing: 0,
    lineSpacing: 6,
    karaokeMode: 'sweep',
    maxLines: 2
  };

  var PRESETS = [
    { id: 'cinema', name: '电影白', desc: '高对比白字 + 硬描边，适合成片交付', sw: '#ffffff', patch: { kind: 'normal', primary: '#ffffff', secondary: '#ffffff', outline: '#000000', outlineWidth: 3, shadow: true, fontSize: 56 } },
    { id: 'ktv', name: 'KTV 蓝', desc: '经典卡拉OK扫色，唱过部分变青蓝', sw: '#35c8ff', patch: { kind: 'karaoke', primary: '#ffffff', secondary: '#35c8ff', outline: '#000000', outlineWidth: 3.5, karaokeMode: 'sweep', fontSize: 64 } },
    { id: 'gold', name: '舞台金', desc: '暖金扫色，适合晚会与 MV', sw: '#ffd35c', patch: { kind: 'karaoke', primary: '#fff4d6', secondary: '#ffb52e', outline: '#3a1e00', outlineWidth: 4, glow: true, karaokeMode: 'glow', fontSize: 68 } },
    { id: 'news', name: '新闻条', desc: '半透明底色，适合访谈与直播', sw: '#e8eef7', patch: { kind: 'normal', primary: '#e8eef7', secondary: '#e8eef7', outline: '#000000', outlineWidth: 1.5, backAlpha: 55, fontSize: 46, marginV: 48 } },
    { id: 'pink', name: '霓虹粉', desc: '发光扫色，适合新媒体短片', sw: '#ff5fa2', patch: { kind: 'karaoke', primary: '#ffffff', secondary: '#ff5fa2', outline: '#2a0016', outlineWidth: 3, karaokeMode: 'glow', fontSize: 62 } },
    { id: 'green', name: '现场绿', desc: '高识别度字幕，适合现场大屏', sw: '#7dff9b', patch: { kind: 'normal', primary: '#7dff9b', secondary: '#7dff9b', outline: '#00220b', outlineWidth: 4, fontSize: 60 } }
  ];

  /* ---------- 分词 / 音节 ---------- */
  function isCJK(ch) { return /[\u2e80-\u9fff\u3040-\u30ff\uac00-\ud7af\uf900-\ufaff]/.test(ch); }
  function tokenize(text) {
    var out = [], buf = '';
    var chars = Array.from(safeText(text));
    for (var i = 0; i < chars.length; i++) {
      var ch = chars[i];
      if (/\s/.test(ch)) {
        if (buf) buf += ' ';
        else if (out.length) out[out.length - 1] += ' ';
        continue;
      }
      if (isCJK(ch)) { if (buf) { out.push(buf); buf = ''; } out.push(ch); }
      else buf += ch;
    }
    if (buf) out.push(buf);
    return out;
  }
  function syncSyllables(sub) {
    if (!sub) return sub;
    var tokens = tokenize(sub.text);
    var old = sub.syllables || [];
    var start = num(sub.start), end = Math.max(start + 0.1, num(sub.end, start + 3));
    sub.syllables = tokens.map(function (tok, i) {
      var prev = old[i] || {};
      var ds = start + (end - start) * i / tokens.length;
      var de = start + (end - start) * (i + 1) / tokens.length;
      return {
        text: tok,
        start: clamp(num(prev.start, ds), start, end),
        end: clamp(num(prev.end, de), start, end)
      };
    });
    return sub;
  }
  function newSubtitle(start, end, text) {
    var s = {
      id: uid('sub'),
      start: Math.max(0, num(start)),
      end: Math.max(num(start) + 0.1, num(end, num(start) + 3)),
      text: safeText(text, 500),
      speaker: '',
      syllables: []
    };
    return syncSyllables(s);
  }

  /* ---------- 工程 ---------- */
  function newProject(name) {
    return {
      version: 1,
      id: uid('prj'),
      name: safeText(name || '未命名工程', 80),
      mode: 'karaoke',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      duration: 0,
      media: { name: '', fileName: '', duration: 0, type: '' },
      settings: { fps: 30, timebase: 'ms', zoom: 12, resolution: '1280x720', safeArea: 90, snap: true, autoScroll: true, safeFrame: true, showSpeakers: true, maxLines: 2, gapHold: true },
      style: Object.assign({}, DEFAULT_STYLE),
      subtitles: [],
      tracks: [
        { id: 'sub', name: '字幕 1', visible: true, locked: false },
        { id: 'audio', name: '音频 1', visible: true, muted: false }
      ],
      selectedId: null
    };
  }
  function normalizeProject(raw) {
    var p = newProject();
    if (!raw || typeof raw !== 'object') return p;
    p.id = safeText(raw.id, 60) || p.id;
    p.name = safeText(raw.name, 80) || p.name;
    p.mode = ['karaoke', 'media', 'live'].indexOf(raw.mode) >= 0 ? raw.mode : 'karaoke';
    p.duration = Math.max(0, num(raw.duration));
    p.media = Object.assign({}, p.media, raw.media && typeof raw.media === 'object' ? raw.media : {});
    p.settings = Object.assign({}, p.settings, raw.settings && typeof raw.settings === 'object' ? raw.settings : {});
    p.style = Object.assign({}, DEFAULT_STYLE, raw.style && typeof raw.style === 'object' ? raw.style : {});
    p.tracks = Array.isArray(raw.tracks) && raw.tracks.length ? raw.tracks : p.tracks;
    var list = Array.isArray(raw.subtitles) ? raw.subtitles : [];
    p.subtitles = list.slice(0, 5000).map(function (s) {
      var t = newSubtitle(s.start, s.end, s.text);
      t.id = safeText(s.id, 60) || t.id;
      t.speaker = safeText(s.speaker, 40);
      if (Array.isArray(s.syllables) && s.syllables.length) {
        t.syllables = s.syllables.slice(0, 500).map(function (y) {
          return { text: safeText(y.text, 100), start: num(y.start, t.start), end: num(y.end, t.end) };
        });
      }
      return t;
    }).sort(function (a, b) { return a.start - b.start; });
    p.selectedId = null;
    return p;
  }
  function sortSubs(p) { p.subtitles.sort(function (a, b) { return a.start - b.start || a.end - b.end; }); return p; }

  /* 当前时刻应显示的字幕。
     严格落在 [start,end] 内的行优先；若处于两句之间的空隙且 gapHold 开启，
     则保持上一条（卡拉OK歌词停留到下一句开始），避免句间黑屏。
     time 在第一条开始前、或最后一条结束后不补行。 */
  function activeSubs(subtitles, time, maxLines, gapHold) {
    var list = Array.isArray(subtitles) ? subtitles : [];
    var n = Math.max(1, num(maxLines, 2));
    var t = num(time);
    var inRange = list.filter(function (s) { return t >= num(s.start) - 0.001 && t <= num(s.end) + 0.001; });
    if (inRange.length) return inRange.slice(0, n);
    if (gapHold === false || !list.length) return [];
    // 找 time 之前最后一条已结束的字幕
    var prev = null;
    for (var i = 0; i < list.length; i++) {
      if (num(list[i].end) + 0.001 < t) prev = list[i]; else break;
    }
    if (!prev) return [];
    // 空隙保持：仅当存在后续字幕（即上一句并非最后一句）时保持，避免片尾永久挂字
    var hasNext = list.some(function (s) { return num(s.start) > t; });
    if (!hasNext) return [];
    return [prev];
  }

  /* ---------- ASS ---------- */
  function assColor(v, fallback) {
    var d = fallback || '#ffffff';
    if (!v) return { color: d, alpha: 255 };
    var m = String(v).match(/&H([0-9a-fA-F]{6,8})/);
    if (!m) return { color: d, alpha: 255 };
    var h = m[1].padStart(8, '0');
    var a = parseInt(h.slice(0, 2), 16);
    return { color: '#' + h.slice(6, 8) + h.slice(4, 6) + h.slice(2, 4), alpha: 255 - a };
  }
  function cssToAss(css, alpha) {
    var c = /^#?([0-9a-f]{6})$/i.exec(String(css || '#ffffff'));
    if (!c) c = ['', 'ffffff'];
    var h = c[1].toLowerCase();
    var a = clamp(255 - num(alpha, 255), 0, 255).toString(16).padStart(2, '0');
    return ('&H' + a + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2)).toUpperCase();
  }
  function splitFields(line, limit) {
    var parts = String(line).split(',');
    var head = parts.slice(0, limit - 1);
    var rest = parts.slice(limit - 1).join(',');
    head.push(rest);
    return head;
  }
  function parseKaraokeText(text) {
    var re = /\{(\\[^}]*)\}/g;
    var plain = '', marks = [], last = 0, m;
    while ((m = re.exec(text))) {
      plain += text.slice(last, m.index);
      var k = m[1].match(/\\k(?:[fo])?(\d+)/i);
      if (k) marks.push({ pos: Array.from(plain).length, dur: Math.max(0.01, num(k[1]) / 100) });
      last = m.index + m[0].length;
    }
    plain += text.slice(last);
    plain = plain.replace(/\\N/g, '\n').replace(/\\n/g, ' ').replace(/\\h/g, ' ')
      .replace(/\{\\[^}]*\}/g, '').replace(/\\([{}])/g, '$1');
    return { plain: plain, marks: marks };
  }
  function parseASS(src) {
    var lines = String(src || '').split(/\r?\n/);
    var styles = {}, events = [], inStyles = false, inEvents = false;
    var fmtS = [], fmtE = [];
    for (var i = 0; i < lines.length; i++) {
      var t = lines[i].trim();
      if (!t || t.charAt(0) === ';') continue;
      if (/^\[/i.test(t)) {
        inStyles = /^\[v4\+?\s*styles\]/i.test(t);
        inEvents = /^\[events\]/i.test(t);
        continue;
      }
      if (inStyles && /^format:/i.test(t)) { fmtS = t.slice(6).split(',').map(function (x) { return x.trim().toLowerCase(); }); continue; }
      if (inEvents && /^format:/i.test(t)) { fmtE = t.slice(6).split(',').map(function (x) { return x.trim().toLowerCase(); }); continue; }
      if (inStyles && /^style:/i.test(t)) {
        var vals = t.slice(6).split(',').map(function (x) { return x.trim(); });
        var st = {};
        fmtS.forEach(function (k, n) { st[k] = vals[n]; });
        if (st.name) styles[st.name] = st;
        continue;
      }
      if (inEvents && /^dialogue:/i.test(t)) {
        var f = splitFields(t.slice(9), 10);
        var obj = {};
        fmtE.forEach(function (k, n) { obj[k] = f[n]; });
        var start = parseTime(obj.start), end = parseTime(obj.end);
        if (end <= start) end = start + 1;
        var parsed = parseKaraokeText(obj.text || '');
        var sub = newSubtitle(start, end, parsed.plain);
        sub.speaker = safeText(obj.name, 40);
        if (parsed.marks.length) {
          var chars = Array.from(parsed.plain), cursor = start, sylls = [];
          for (var k = 0; k < parsed.marks.length; k++) {
            var mk = parsed.marks[k];
            var next = k + 1 < parsed.marks.length ? parsed.marks[k + 1].pos : chars.length;
            var chunk = chars.slice(mk.pos, next).join('').replace(/^\s+|\s+$/g, '');
            var d = Math.min(mk.dur, Math.max(0.05, end - cursor));
            if (chunk) sylls.push({ text: chunk, start: cursor, end: cursor + d });
            cursor += d;
          }
          if (sylls.length) {
            sylls[sylls.length - 1].end = Math.max(sylls[sylls.length - 1].end, end);
            sub.syllables = sylls;
          }
        }
        sub._assStyle = obj.style;
        events.push(sub);
      }
    }
    return { subtitles: events.sort(function (a, b) { return a.start - b.start; }), styles: styles };
  }

  /* ---------- SRT ---------- */
  function parseSRT(src) {
    var txt = String(src || '').replace(/\r\n?/g, '\n');
    var blocks = txt.split(/\n{2,}/), out = [];
    for (var i = 0; i < blocks.length; i++) {
      var lines = blocks[i].split('\n').filter(function (l) { return l.trim() !== ''; });
      if (!lines.length) continue;
      var idx = /^\d+$/.test(lines[0].trim()) ? 1 : 0;
      var tl = lines[idx] || '';
      var m = tl.match(/(\S+)\s*-->\s*(\S+)/);
      if (!m) continue;
      var start = parseTime(m[1]), end = parseTime(m[2]);
      if (end <= start) end = start + 1;
      var text = lines.slice(idx + 1).join('\n').replace(/<[^>]*>/g, '');
      var sub = newSubtitle(start, end, text);
      var sp = text.match(/^\[?([^:\]]{1,12})[：:]\s*/);
      if (sp) { sub.speaker = sp[1]; sub.text = text.slice(sp[0].length); syncSyllables(sub); }
      out.push(sub);
    }
    return out.sort(function (a, b) { return a.start - b.start; });
  }
  function parseSubtitleFile(name, content) {
    var ext = (name || '').toLowerCase();
    if (/\.ass$|\.ssa$/.test(ext)) return parseASS(content).subtitles;
    if (/\.srt$/.test(ext)) return parseSRT(content);
    if (/^\[script info\]/im.test(content)) return parseASS(content).subtitles;
    return parseSRT(content);
  }

  /* ---------- 导出 ---------- */
  function toASS(p) {
    var s = Object.assign({}, DEFAULT_STYLE, p.style || {});
    var w = 1280, h = 720;
    var res = String((p.settings && p.settings.resolution) || '1280x720').split('x');
    w = num(res[0], 1280); h = num(res[1], 720);
    var lines = [];
    lines.push('[Script Info]');
    lines.push('; Generated by AbuSubtitle 工业级字幕工作站 V1.0 — portable subtitle workstation');
    lines.push('Title: ' + safeText(p.name, 80));
    lines.push('ScriptType: v4.00+');
    lines.push('PlayResX: ' + w);
    lines.push('PlayResY: ' + h);
    lines.push('ScaledBorderAndShadow: yes');
    lines.push('YCbCr Matrix: TV.601');
    lines.push('WrapStyle: 2');
    lines.push('');
    lines.push('[V4+ Styles]');
    lines.push('Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding');
    lines.push('Style: AbuSubtitle,' + normFont(s.fontFamily) + ',' +
      Math.round(s.fontSize) + ',' + cssToAss(s.primary) + ',' + cssToAss(s.secondary) + ',' +
      cssToAss(s.outline) + ',' + cssToAss(s.backColor, Math.round(255 * (1 - num(s.backAlpha) / 100))) + ',' +
      (num(s.fontWeight) >= 600 ? -1 : 0) + ',' + (s.italic ? -1 : 0) + ',0,0,100,100,' +
      num(s.spacing) + ',0,1,' + num(s.outlineWidth) + ',' + (s.shadow ? 1 : 0) + ',' +
      num(s.alignment) + ',0,0,' + Math.round(num(s.marginV)) + ',1');
    lines.push('');
    lines.push('[Events]');
    lines.push('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
    p.subtitles.forEach(function (sub) {
      var body = '';
      if (s.kind === 'karaoke' && sub.syllables && sub.syllables.length) {
        sub.syllables.forEach(function (y) {
          var cs = Math.max(1, Math.round((y.end - y.start) * 100));
          body += '{\\k' + cs + '}' + String(y.text).replace(/\n/g, '\\N');
        });
      } else {
        body = String(sub.text).replace(/\n/g, '\\N');
      }
      lines.push('Dialogue: 0,' + fmtAssTime(sub.start) + ',' + fmtAssTime(sub.end) +
        ',AbuSubtitle,' + String(sub.speaker || '').replace(/,/g, ' ') + ',0,0,0,,' + body);
    });
    return lines.join('\r\n') + '\r\n';
  }
  function toSRT(p) {
    var out = [];
    p.subtitles.forEach(function (sub, i) {
      out.push(String(i + 1));
      out.push(fmtSrtTime(sub.start) + ' --> ' + fmtSrtTime(sub.end));
      var text = String(sub.text || '');
      if (sub.speaker && p.settings.showSpeakers) text = '[' + sub.speaker + '] ' + text;
      out.push(text);
      out.push('');
    });
    return out.join('\r\n');
  }
  function toJSON(p) { return JSON.stringify(Object.assign({ _app: 'AbuSubtitleStudio', _ver: 1 }, p), null, 2); }

  /* ---------- 本地存储 ---------- */
  var KEY = 'abusub.studio.v1.current';
  var memFallback = null;
  var Store = {
    available: function () {
      try { global.localStorage.setItem('__abs_test__', '1'); global.localStorage.removeItem('__abs_test__'); return true; }
      catch (e) { return false; }
    },
    save: function (p) {
      var data = toJSON(p);
      try { global.localStorage.setItem(KEY, data); return true; }
      catch (e) { memFallback = data; return false; }
    },
    load: function () {
      try {
        var s = global.localStorage.getItem(KEY);
        return s ? normalizeProject(JSON.parse(s)) : null;
      } catch (e) {
        try { return memFallback ? normalizeProject(JSON.parse(memFallback)) : null; } catch (e2) { return null; }
      }
    },
    clear: function () { try { global.localStorage.removeItem(KEY); } catch (e) { memFallback = null; } }
  };

  /* ---------- 媒体目录句柄记忆（IndexedDB） ----------
     仅在浏览器支持 File System Access API 时可用；失败时静默降级为
     webkitdirectory 文件夹选择，不影响任何主流程。 */
  var DirStore = {
    _db: null,
    open: function () {
      var self = this;
      if (self._db) return Promise.resolve(self._db);
      return new Promise(function (resolve, reject) {
        try {
          var req = global.indexedDB.open('abusub-media-dir', 1);
          req.onupgradeneeded = function () {
            try { req.result.createObjectStore('handles'); } catch (e) { /* 已存在 */ }
          };
          req.onsuccess = function () { self._db = req.result; resolve(self._db); };
          req.onerror = function () { reject(req.error || new Error('IndexedDB 不可用')); };
        } catch (e) { reject(e); }
      });
    },
    save: function (handle) {
      return this.open().then(function (db) {
        return new Promise(function (resolve, reject) {
          try {
            var tx = db.transaction('handles', 'readwrite');
            tx.objectStore('handles').put(handle, 'media');
            tx.oncomplete = function () { resolve(true); };
            tx.onerror = function () { reject(tx.error); };
          } catch (e) { reject(e); }
        });
      });
    },
    load: function () {
      return this.open().then(function (db) {
        return new Promise(function (resolve, reject) {
          try {
            var tx = db.transaction('handles', 'readonly'), req = tx.objectStore('handles').get('media');
            req.onsuccess = function () { resolve(req.result || null); };
            req.onerror = function () { reject(req.error); };
          } catch (e) { reject(e); }
        });
      });
    },
    clear: function () {
      return this.open().then(function (db) {
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction('handles', 'readwrite');
            tx.objectStore('handles').delete('media');
            tx.oncomplete = function () { resolve(true); };
          } catch (e) { resolve(false); }
        });
      });
    }
  };

  /* ---------- 撤销 / 重做 ---------- */
  function History(limit) {
    this.limit = limit || 60;
    this.past = []; this.future = []; this.last = null;
  }
  History.prototype.snapshot = function (p) { this.last = JSON.stringify(p); return this; };
  History.prototype.push = function (p) {
    var s = JSON.stringify(p);
    if (s === this.last) return this;
    if (this.last) { this.past.push(this.last); if (this.past.length > this.limit) this.past.shift(); }
    this.future.length = 0; this.last = s; return this;
  };
  History.prototype.undo = function () {
    if (!this.past.length) return null;
    this.future.push(this.last);
    this.last = this.past.pop();
    return JSON.parse(this.last);
  };
  History.prototype.redo = function () {
    if (!this.future.length) return null;
    this.past.push(this.last);
    this.last = this.future.pop();
    return JSON.parse(this.last);
  };
  History.prototype.clear = function () { this.past = []; this.future = []; this.last = null; };

  /* ---------- 质量分析 ---------- */
  function analyze(p) {
    var subs = p.subtitles || [], totalChars = 0, maxCpm = 0, warnings = 0;
    var flagged = {};
    subs.forEach(function (s) {
      var n = Array.from(s.text || '').length, dur = Math.max(0.1, s.end - s.start);
      totalChars += n;
      var cpm = n / dur * 60;
      maxCpm = Math.max(maxCpm, cpm);
      if (cpm > 320 || n > 24) { warnings++; flagged[s.id] = true; }
    });
    var totalDur = subs.reduce(function (a, s) { return a + Math.max(0, s.end - s.start); }, 0);
    return { count: subs.length, totalChars: totalChars, maxCpm: Math.round(maxCpm), warnings: warnings, flagged: flagged, avgCpm: totalDur ? Math.round(totalChars / totalDur * 60) : 0 };
  }

  /* ---------- 媒体文件缓存（IndexedDB） ----------
     工程文件只记录媒体元信息，音频/视频本体体积大不适合写进 JSON。
     载入媒体时把 Blob 缓存进本机 IndexedDB，重新打开工程时按文件名
     自动恢复，从而做到「最近工程」打开即有声。失败时静默降级。 */
  var MediaStore = {
    _db: null,
    open: function () {
      var self = this;
      if (self._db) return Promise.resolve(self._db);
      return new Promise(function (resolve, reject) {
        try {
          var req = global.indexedDB.open('abusub-media-cache', 1);
          req.onupgradeneeded = function () {
            try { req.result.createObjectStore('files'); } catch (e) { }
          };
          req.onsuccess = function () { self._db = req.result; resolve(self._db); };
          req.onerror = function () { reject(req.error || new Error('IndexedDB 不可用')); };
        } catch (e) { reject(e); }
      });
    },
    save: function (name, blob) {
      if (!name || !blob) return Promise.resolve(false);
      return this.open().then(function (db) {
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction('files', 'readwrite');
            tx.objectStore('files').put(blob, String(name).toLowerCase());
            tx.oncomplete = function () { resolve(true); };
            tx.onerror = function () { resolve(false); };
          } catch (e) { resolve(false); }
        });
      }).catch(function () { return false; });
    },
    load: function (name) {
      if (!name) return Promise.resolve(null);
      return this.open().then(function (db) {
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction('files', 'readonly'), req = tx.objectStore('files').get(String(name).toLowerCase());
            req.onsuccess = function () { resolve(req.result || null); };
            req.onerror = function () { resolve(null); };
          } catch (e) { resolve(null); }
        });
      }).catch(function () { return null; });
    },
    clear: function () {
      return this.open().then(function (db) {
        return new Promise(function (resolve) {
          try {
            var tx = db.transaction('files', 'readwrite');
            tx.objectStore('files').clear();
            tx.oncomplete = function () { resolve(true); };
          } catch (e) { resolve(false); }
        });
      }).catch(function () { return false; });
    }
  };

  /* ---------- 导出公共 API ---------- */
  ABS.util = {
    uid: uid, clamp: clamp, num: num, deepClone: deepClone, escapeHtml: escapeHtml,
    safeText: safeText, parseTime: parseTime, fmtTime: fmtTime, fmtShort: fmtShort,
    fmtAssTime: fmtAssTime, fmtSrtTime: fmtSrtTime, fmtFrames: fmtFrames, pad: pad
  };
  ABS.DEFAULT_STYLE = DEFAULT_STYLE;
  ABS.PRESETS = PRESETS;
  ABS.newProject = newProject;
  ABS.normalizeProject = normalizeProject;
  ABS.newSubtitle = newSubtitle;
  ABS.syncSyllables = syncSyllables;
  ABS.tokenize = tokenize;
  ABS.sortSubs = sortSubs;
  ABS.activeSubs = activeSubs;
  ABS.parseASS = parseASS;
  ABS.parseSRT = parseSRT;
  ABS.parseSubtitleFile = parseSubtitleFile;
  ABS.toASS = toASS;
  ABS.normFont = normFont;
  ABS.toSRT = toSRT;
  ABS.toJSON = toJSON;
  ABS.Store = Store;
  ABS.DirStore = DirStore;
  ABS.MediaStore = MediaStore;
  ABS.History = History;
  ABS.analyze = analyze;

})(window);
