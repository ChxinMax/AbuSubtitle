/* ============================================================
   qc.js — 帧级时间码（SMPTE）+ 字幕质量检查（QC）
   挂到 window.ABS.QC，复用 core.js 的 ABS.util。
   纯函数，无副作用，可在浏览器 / Node(stub window)测试。
   ============================================================ */
(function (global) {
  'use strict';
  var ABS = global.ABS = global.ABS || {};
  var U = ABS.util || { num: function (v, d) { var n = parseFloat(v); return isFinite(n) ? n : (d || 0); } };

  var QC = ABS.QC = {};

  /* ---------------- 帧率工具 ---------------- */
  // 常见帧率：真实帧率 -> 名义帧率 + 是否 drop-frame
  var FPS_TABLE = {
    '23.976': { real: 24000 / 1001, nominal: 24, drop: false },
    '24': { real: 24, nominal: 24, drop: false },
    '25': { real: 25, nominal: 25, drop: false },
    '29.97': { real: 30000 / 1001, nominal: 30, drop: true },
    '30': { real: 30, nominal: 30, drop: false },
    '50': { real: 50, nominal: 50, drop: false },
    '59.94': { real: 60000 / 1001, nominal: 60, drop: true },
    '60': { real: 60, nominal: 60, drop: false }
  };
  QC.fpsInfo = function (fps) {
    var key = String(fps);
    if (FPS_TABLE[key]) return FPS_TABLE[key];
    // 浮点近似匹配（如 29.970028）
    var n = U.num(fps, 30);
    var best = null, diff = 1e9;
    Object.keys(FPS_TABLE).forEach(function (k) {
      var d = Math.abs(FPS_TABLE[k].real - n);
      if (d < diff) { diff = d; best = FPS_TABLE[k]; }
    });
    return best || FPS_TABLE['30'];
  };

  function pad2(n) { return String(Math.floor(n)).padStart(2, '0'); }

  /* 秒 -> SMPTE 时间码 HH:MM:SS:FF
     drop-frame 用标准丢帧换算（29.97/59.94），其余用非丢帧。 */
  QC.secToTC = function (sec, fps) {
    var info = QC.fpsInfo(fps);
    sec = Math.max(0, U.num(sec));
    var nominal = info.nominal;
    var totalFrames = Math.round(sec * info.real);
    var df = totalFrames; // 名义帧号（用于拆分）
    if (info.drop) {
      // SMPTE drop-frame：真实帧号 -> 显示时间码帧号。
      // 每10分钟跳 9 对帧、其余每分钟跳 1 对帧（29.97 每对=2帧，59.94 每对=4帧）。
      var dropFrames = Math.round(info.nominal * 0.066666);          // 29.97->2, 59.94->4
      var framesPerMin = Math.round(info.nominal * 60) - dropFrames; // 1798 / 3596
      var framesPer10Min = framesPerMin * 10 + dropFrames;           // 17982 / 35998
      var d = Math.floor(df / framesPer10Min);
      var m = df % framesPer10Min;
      // 基础补偿（前 d 个完整 10 分钟，每分钟跳 1 对）无条件加；
      // 当前 10 分钟内按已过分钟数追加跳帧。
      df += dropFrames * 9 * d;
      if (m >= dropFrames) {
        df += dropFrames * Math.floor(m / framesPerMin);
      }
    }
    var ff = df % nominal;
    var totalSec = Math.floor(df / nominal);
    var ss = totalSec % 60;
    var mm = Math.floor(totalSec / 60) % 60;
    var hh = Math.floor(totalSec / 3600);
    return pad2(hh) + ':' + pad2(mm) + ':' + pad2(ss) + ':' + pad2(ff);
  };

  /* SMPTE 时间码 -> 秒（与 secToTC 严格互逆） */
  QC.tcToSec = function (tc, fps) {
    var info = QC.fpsInfo(fps);
    var m = String(tc || '').match(/(\d{1,3}):(\d{1,2}):(\d{1,2})[:;](\d{1,2})/);
    if (!m) return NaN;
    var hh = +m[1], mm = +m[2], ss = +m[3], ff = +m[4];
    var nominal = info.nominal;
    var df = ((hh * 60 + mm) * 60 + ss) * nominal + ff;
    if (info.drop) {
      var dropFrames = Math.round(nominal * 0.066666);
      var framesPerMin = Math.round(nominal * 60);
      var totalMin = 60 * hh + mm;
      df -= dropFrames * (totalMin - Math.floor(totalMin / 10));
    }
    return df / info.real;
  };

  /* 秒 -> 帧号（对齐到帧网格） */
  QC.secToFrame = function (sec, fps) { return Math.round(U.num(sec) * QC.fpsInfo(fps).real); };
  /* 帧号 -> 秒 */
  QC.frameToSec = function (frame, fps) { return U.num(frame) / QC.fpsInfo(fps).real; };
  /* 把秒吸附到最近帧边界，返回秒 */
  QC.snapToFrame = function (sec, fps) { return QC.frameToSec(QC.secToFrame(sec, fps), fps); };

  /* ---------------- QC 检查规则 ---------------- */
  // 默认阈值（可被调用方覆盖）
  var DEFAULT_RULES = {
    cpmMax: 300,          // 中文：字符/分钟上限（广播常用 240~300）
    wpmMax: 180,          // 英文：词/分钟上限
    maxCharsPerLine: 20,  // 单行最大字符数（中文）
    minDur: 0.8,          // 最短显示时长（秒）
    maxDur: 7.0,          // 最长显示时长（秒）
    minGap: 0.08,         // 相邻字幕最小间隔（秒），小于则视为重叠
    safeAreaPx: 90,       // 底部安全区（像素，720p 基准）
    checkBreak: true      // 断句/标点检查
  };
  QC.defaultRules = function () { return JSON.parse(JSON.stringify(DEFAULT_RULES)); };

  function isCJK(s) { return /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(String(s || '')); }
  function charCount(s) { return Array.from(String(s || '').replace(/\s/g, '')).length; }
  function wordCount(s) { var m = String(s || '').trim().match(/[A-Za-z0-9']+/g); return m ? m.length : 0; }

  /**
   * 检查工程字幕，返回结构化问题列表。
   * @param {object} project 工程对象（subtitles / settings / style）
   * @param {object} rules 覆盖阈值（可选）
   * @returns {object} { ok, issues:[{level,code,lineId,time,message}], summary:{...}, fpsInfo }
   */
  QC.check = function (project, rules) {
    var r = Object.assign(DEFAULT_RULES, rules || {});
    var subs = (project && project.subtitles) || [];
    var fps = (project && project.settings && project.settings.fps) || 30;
    var info = QC.fpsInfo(fps);
    var issues = [];
    function add(level, code, lineId, time, message) {
      issues.push({ level: level, code: code, lineId: lineId || '', time: U.num(time), message: message });
    }

    subs.forEach(function (s, i) {
      // 监听打点模式：时间为空 = 尚未打点，单独告警，不参与时间类检查
      if (s.start == null || s.end == null || !U.num(s.end)) {
        add('warn', 'NOT_PUNCHED', s.id, 0,
          '第 ' + (i + 1) + ' 行尚未打点（时间为空），进入监听模式后按空格或红点记入起止');
        return;
      }
      var txt = String(s.text || '');
      var dur = Math.max(0, U.num(s.end) - U.num(s.start));
      var cjk = isCJK(txt);
      var cpm = dur > 0 ? (cjk ? charCount(txt) / dur * 60 : wordCount(txt) / dur * 60) : 0;
      var limit = cjk ? r.cpmMax : r.wpmMax;
      var unit = cjk ? '字符/分钟(CPM)' : '词/分钟(WPM)';

      // 阅读速度过快
      if (cpm > limit) {
        add('warn', 'SPEED_HIGH', s.id, s.start,
          '阅读速度 ' + Math.round(cpm) + ' ' + unit + '，超过上限 ' + limit + '（第 ' + (i + 1) + ' 行）');
      }
      // 单行字数
      var cc = charCount(txt);
      if (cc > r.maxCharsPerLine) {
        add('warn', 'LINE_LONG', s.id, s.start,
          '单行 ' + cc + ' 字符，超过建议的 ' + r.maxCharsPerLine + '（第 ' + (i + 1) + ' 行）');
      }
      // 时长过短 / 过长
      if (dur > 0 && dur < r.minDur) {
        add('warn', 'TOO_SHORT', s.id, s.start,
          '显示时长 ' + dur.toFixed(2) + 's 短于 ' + r.minDur + 's，观众可能来不及读（第 ' + (i + 1) + ' 行）');
      }
      if (dur > r.maxDur) {
        add('warn', 'TOO_LONG', s.id, s.start,
          '显示时长 ' + dur.toFixed(2) + 's 超过 ' + r.maxDur + 's，建议拆分（第 ' + (i + 1) + ' 行）');
      }
      // 帧对齐：起止时间是否落在帧网格上（容差 1/4 帧）
      var tol = 0.25 / info.real;
      if (Math.abs(QC.snapToFrame(s.start, fps) - U.num(s.start)) > tol) {
        add('info', 'OFF_FRAME', s.id, s.start,
          '起点 ' + Number(s.start).toFixed(3) + 's 未对齐帧网格（' + QC.secToTC(s.start, fps) + '）');
      }
      // 断句：行尾出现标点（中文句号/逗号在句尾通常应去掉）或行首异常符号
      if (r.checkBreak && /[，。、；：,;:]$/.test(txt.trim())) {
        add('info', 'TRAILING_PUNCT', s.id, s.start,
          '行尾标点「' + txt.trim().slice(-1) + '」建议移除（第 ' + (i + 1) + ' 行）');
      }
      // 相邻重叠（跳过尚未打点的上一行，避免误报）
      if (i > 0) {
        var prev = subs[i - 1];
        if (prev && prev.start != null && prev.end != null) {
          var gap = U.num(s.start) - U.num(prev.end);
          if (gap < r.minGap) {
            add('error', 'OVERLAP', s.id, s.start,
              '与上一行重叠 ' + Math.abs(gap).toFixed(3) + 's（上一行结束 ' + Number(prev.end).toFixed(3) + 's）');
          }
        }
      }
      // 时间倒挂
      if (U.num(s.end) <= U.num(s.start)) {
        add('error', 'BAD_TIME', s.id, s.start, '结束时间不晚于开始时间（第 ' + (i + 1) + ' 行）');
      }
    });

    // 安全区检查：style.safeArea 或 settings.safeArea 小于阈值
    var st = (project && project.style) || {};
    var se = (project && project.settings) || {};
    var safe = U.num(st.safeArea != null ? st.safeArea : se.safeArea, 0);
    if (safe > 0 && safe < r.safeAreaPx) {
      add('warn', 'SAFE_AREA', '', 0, '底部安全区 ' + safe + 'px 小于建议的 ' + r.safeAreaPx + 'px，字幕可能贴近画面边缘');
    }

    var errors = issues.filter(function (x) { return x.level === 'error'; }).length;
    var warns = issues.filter(function (x) { return x.level === 'warn'; }).length;
    var infos = issues.filter(function (x) { return x.level === 'info'; }).length;
    return {
      ok: errors === 0 && warns === 0,
      issues: issues,
      summary: {
        lines: subs.length, errors: errors, warnings: warns, infos: infos,
        fps: info.nominal, dropFrame: info.drop,
        durationTC: QC.secToTC(project ? project.duration : 0, fps)
      }
    };
  };

  /* 把 QC 报告导出为文本（便于存档/交付） */
  QC.reportText = function (result, project) {
    var s = result.summary;
    var out = [
      '字幕质量检查报告',
      '工程：' + ((project && project.name) || '未命名'),
      '时间码：' + s.fps + ' fps' + (s.dropFrame ? ' (drop-frame)' : ' (non-drop)') + ' · 时长 ' + s.durationTC,
      '字幕行数：' + s.lines + ' · 错误 ' + s.errors + ' · 警告 ' + s.warnings + ' · 提示 ' + s.infos,
      '----------------------------------------'
    ];
    if (!result.issues.length) out.push('未发现问题。');
    result.issues.forEach(function (x, i) {
      out.push((i + 1) + '. [' + x.level.toUpperCase() + '] ' + QC.secToTC(x.time, s.fps) + '  ' + x.message);
    });
    return out.join('\n');
  };

})(typeof window !== 'undefined' ? window : globalThis);
