/* ============================================================
   ui.js — 界面渲染 / 编辑交互 / 预览渲染 / 播放时钟 / 输出窗口
   依赖 core.js，不依赖任何第三方库。
   ============================================================ */
(function (global) {
  'use strict';

  var ABS = global.ABS;
  var U = ABS.util;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var state = {
    project: null,
    history: new ABS.History(80),
    time: 0,
    playing: false,
    selectedId: null,
    leftTab: 'lyrics',
    rightTab: 'style',
    subTab: 'basic',
    drag: null,
    raf: 0,
    lastTick: 0,
    lastOutput: 0,
    outputWin: null,
    waveform: null,
    mediaUrl: null,
    saveTimer: 0,
    dirty: false
  };

  var el = {};
  function cache() {
    [
      'app', 'projectName', 'mediaInfo', 'saveState', 'modeHint', 'statusDot',
      'paneMedia', 'paneLyrics', 'leftPanel', 'rightPanel', 'timeline',
      'subtitleList', 'subCount', 'subEmpty', 'syllableDock', 'tapChips', 'tapLine',
      'previewCanvas', 'mediaVideo', 'previewPlaceholder', 'previewMode', 'previewTime',
      'timeDisplay', 'timeTotal', 'stageBadge', 'safeFrame',
      'paneStyle', 'paneAdvanced', 'panePresets', 'presetList', 'lineText', 'styleScope',
      'ruler', 'subTrack', 'audioTrack', 'tracksViewport', 'tracksInner', 'playhead', 'waveCanvas',
      'zoomRange', 'zoomLabel', 'statusText', 'statSubs', 'statDuration', 'statMode',
      'speedReport', 'toastHost', 'modalHost', 'filePicker', 'resolution',
      'primaryColor', 'secondaryColor', 'outlineColor', 'outlineWidth', 'fontSize', 'fontWeight',
      'fontFamily', 'fontItalic', 'shadowOn', 'shadowBlur', 'shadowColor', 'spacing', 'lineSpacing',
      'backAlpha', 'backColor', 'marginV', 'safeArea', 'alignment', 'karaokeMode', 'styleKind',
      'maxLines', 'projectNameInput', 'fps', 'durationInput', 'autoScroll', 'safeFrameOn',
      'showSpeakers', 'gapHold', 'playRate', 'timebase', 'btnSnap'
    ].forEach(function (id) { el[id] = document.getElementById(id); });
  }

  /* ---------- 通用反馈 ---------- */
  function toast(msg, type) {
    var d = document.createElement('div');
    d.className = 'toast' + (type ? ' ' + type : '');
    d.textContent = msg;
    el.toastHost.appendChild(d);
    setTimeout(function () {
      d.style.opacity = '0'; d.style.transform = 'translateY(6px)'; d.style.transition = '.2s';
      setTimeout(function () { d.remove(); }, 220);
    }, type === 'err' ? 4200 : 2600);
  }
  function modal(title, html, footerHtml) {
    var mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><div class="modal-head">' +
      U.escapeHtml(title) + '<button class="icon-btn" data-close>×</button></div><div class="modal-body">' +
      html + '</div><div class="modal-foot">' + (footerHtml || '<button class="btn btn-primary" data-close>知道了</button>') + '</div></div>';
    el.modalHost.appendChild(mask);
    function close() { mask.remove(); document.removeEventListener('keydown', esc); }
    function esc(e) { if (e.key === 'Escape') close(); }
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.hasAttribute('data-close')) close();
    });
    document.addEventListener('keydown', esc);
    var first = mask.querySelector('button');
    if (first) first.focus();
    return mask;
  }

  /* ---------- 工程变更 / 存储 ---------- */
  function P() { return state.project; }
  function selected() { return P() ? P().subtitles.find(function (s) { return s.id === state.selectedId; }) || null : null; }
  function commit(label) {
    var p = P();
    p.updatedAt = Date.now();
    ABS.sortSubs(p);
    state.history.push(p);
    state.dirty = true;
    scheduleSave();
    renderAll();
    if (label) el.statusText.textContent = label;
  }
  function refresh() { renderAll(); }
  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(function () {
      var ok = ABS.Store.save(P());
      el.saveState.textContent = ok ? '本地自动保存 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) : '本地存储不可用 · 请手动保存工程文件';
      state.dirty = false;
    }, 420);
  }
  function replaceProject(p, keepHistory) {
    var prevName = state.project && state.project.media ? state.project.media.fileName : '';
    state.project = ABS.normalizeProject(p);
    if (state.project.media.fileName && state.project.media.fileName !== prevName) {
      setTimeout(tryRestoreDir, 0);
    }
    state.selectedId = null;
    state.time = 0;
    if (!keepHistory) { state.history.clear(); state.history.snapshot(state.project); }
    else state.history.push(state.project);
    updateVideoFromProject();
    ABS.Store.save(state.project);
    renderAll();
    // 从本机媒体缓存恢复，保证「最近工程」打开即有声音
    restoreCachedMedia(state.project);
  }

  /* ---------- 渲染：信息 / 列表 ---------- */
  function renderInfo() {
    var p = P();
    el.projectName.textContent = p.name;
    el.projectNameInput.value = p.name;
    el.mediaInfo.textContent = p.media.name ? (p.media.name + (p.media.duration ? ' · ' + U.fmtShort(p.media.duration) : '')) : '未载入媒体 — 可稍后载入音频 / 视频';
    var hints = {
      karaoke: '词级时序 · 扫色动画 · 歌词动画素材输出',
      media: '校对 · 读速 · 排版 · 说话人区分 · 成片交付',
      live: '低延迟 · 即时修改 · 流式外挂输出'
    };
    el.modeHint.textContent = hints[p.mode] || hints.karaoke;
    el.statMode.textContent = ({ karaoke: '卡拉OK模式', media: '媒体制作模式', live: '实时直播模式' })[p.mode] || '卡拉OK模式';
    el.statSubs.textContent = p.subtitles.length + ' 条字幕';
    el.statDuration.textContent = U.fmtTime(Math.max(p.duration, p.subtitles.length ? p.subtitles[p.subtitles.length - 1].end : 0));
    el.app.dataset.mode = p.mode;
  }

  function renderSubList() {
    var p = P(), an = ABS.analyze(p), html = '', scroll = el.subtitleList.scrollTop;
    el.subCount.textContent = p.subtitles.length + ' 行';
    if (!p.subtitles.length) {
      el.subtitleList.innerHTML = '<div class="empty-state" id="subEmpty"><div class="empty-glyph">⌁</div><strong>暂无字幕</strong><p>导入 ASS / SRT，或点击「手打」开始</p><button class="btn btn-primary" id="btnEmptyAdd">+ 添加第一行</button></div>';
      var b = $('#btnEmptyAdd', el.subtitleList);
      if (b) b.addEventListener('click', function () { addSub(); });
      return;
    }
    for (var i = 0; i < p.subtitles.length; i++) {
      var s = p.subtitles[i];
      var cls = 'sub-row' + (s.id === state.selectedId ? ' is-active' : '') +
        (an.flagged[s.id] ? ' is-warn' : '') +
        (state.time >= s.start && state.time <= s.end ? ' is-playing' : '');
      html += '<div class="' + cls + '" data-id="' + U.escapeHtml(s.id) + '">' +
        '<div class="sub-idx">' + (i + 1) + '</div><div class="sub-body">' +
        '<div class="sub-meta">' +
        '<input class="tc-input" data-field="start" value="' + U.fmtShort(s.start) + '" title="起始时间 00:00.00">' +
        '<span>→</span>' +
        '<input class="tc-input" data-field="end" value="' + U.fmtShort(s.end) + '" title="结束时间 00:00.00">' +
        '<span class="dur">' + (s.end - s.start).toFixed(2) + 's</span>' +
        (s.speaker && p.settings.showSpeakers ? '<span class="spk">' + U.escapeHtml(s.speaker) + '</span>' : '') +
        '</div>' +
        '<input class="sub-text-input" data-field="text" value="' + U.escapeHtml(s.text) + '" spellcheck="false" title="双击编辑文本">' +
        '</div><div class="sub-actions"><button data-row="up" title="上移">↑</button><button data-row="down" title="下移">↓</button><button data-row="del" title="删除">×</button></div></div>';
    }
    el.subtitleList.innerHTML = html;
    el.subtitleList.scrollTop = scroll;
    $$('.speed-report, #speedReport').forEach(function (n) {
      n.textContent = '共 ' + an.totalChars + ' 字 · 平均 ' + an.avgCpm + ' 字/分 · 峰值 ' + an.maxCpm + ' 字/分 · ' +
        (an.warnings ? an.warnings + ' 行超出建议读速（标 ⚠）' : '读速正常');
    });
  }

  /* ---------- 渲染：时间轴 ---------- */
  function px() { return Math.max(2, U.num(P().settings.zoom, 12)); }
  function timelineWidth() {
    var p = P(), maxEnd = p.subtitles.length ? p.subtitles[p.subtitles.length - 1].end : 0;
    return Math.max(el.tracksViewport.clientWidth, Math.ceil(Math.max(p.duration, maxEnd, 30) * px()) + 120);
  }
  function tickInterval() {
    var steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    for (var i = 0; i < steps.length; i++) if (steps[i] * px() >= 78) return steps[i];
    return 1200;
  }
  function renderRuler() {
    var w = timelineWidth(), it = tickInterval(), html = '';
    for (var t = 0; t <= w / px(); t += it) {
      var x = Math.round(t * px());
      html += '<div class="ruler-tick' + (Math.abs(t % (it * 5)) < 0.01 ? ' major' : '') + '" style="left:' + x + 'px"><span>' + U.fmtShort(t) + '</span></div>';
    }
    el.ruler.innerHTML = html;
  }
  function renderClips() {
    var p = P(), an = ABS.analyze(p), s = px(), html = '', totalW;
    p.subtitles.forEach(function (sub) {
      var left = Math.round(sub.start * s), width = Math.max(4, Math.round((sub.end - sub.start) * s));
      var cls = 'clip' + (sub.id === state.selectedId ? ' is-selected' : '') +
        (state.time >= sub.start && state.time <= sub.end ? ' is-playing' : '') + (an.flagged[sub.id] ? ' warn' : '');
      html += '<div class="' + cls + '" data-id="' + U.escapeHtml(sub.id) + '" style="left:' + left + 'px;width:' + width + 'px" title="' +
        U.escapeHtml(U.fmtShort(sub.start) + ' → ' + U.fmtShort(sub.end) + '  ' + sub.text) + '">' +
        '<div class="clip-label">' + U.escapeHtml(sub.text || '（空）') + '</div>' +
        '<div class="clip-time">' + U.fmtShort(sub.start) + ' / ' + (sub.end - sub.start).toFixed(1) + 's</div>' +
        '<span class="handle l" data-h="l"></span><span class="handle r" data-h="r"></span></div>';
    });
    el.subTrack.innerHTML = html;
    totalW = timelineWidth() + 'px';
    el.tracksInner.style.width = totalW;
    el.ruler.style.width = totalW;
    el.subTrack.style.width = totalW;
    el.audioTrack.style.width = totalW;
    el.zoomLabel.textContent = s.toFixed(0) + ' px/s';
    el.zoomRange.value = Math.round(s);
    drawWaveform();
  }
  function updatePlayhead() {
    var x = state.time * px();
    el.playhead.style.left = x + 'px';
    if (P().settings.autoScroll && state.playing) {
      var vp = el.tracksViewport, target = x - vp.clientWidth * 0.72;
      if (target > vp.scrollLeft && x > vp.scrollLeft + vp.clientWidth * 0.82) vp.scrollLeft = target;
      else if (x < vp.scrollLeft) vp.scrollLeft = Math.max(0, x - 30);
    }
  }
  function drawWaveform() {
    var c = el.waveCanvas, w = timelineWidth(), h = 46, dpr = Math.min(2, global.devicePixelRatio || 1);
    c.width = Math.max(1, Math.round(w * dpr)); c.height = Math.round(h * dpr);
    var ctx = c.getContext('2d'); ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    if (!state.waveform || !state.waveform.peaks.length) {
      ctx.fillStyle = '#2a3040'; ctx.fillRect(0, h / 2 - 1, w, 2);
      ctx.fillStyle = '#3d4356'; ctx.font = '10px sans-serif';
      ctx.fillText('载入媒体后显示波形', 12, h / 2 - 8);
      return;
    }
    var peaks = state.waveform.peaks, dur = Math.max(0.1, state.waveform.duration);
    ctx.fillStyle = '#7d5fc9';
    for (var i = 0; i < peaks.length; i++) {
      var t = i / peaks.length * dur, x = t * px();
      var amp = Math.max(1, peaks[i] * (h / 2 - 4));
      ctx.fillRect(x, h / 2 - amp, Math.max(1, px() * dur / peaks.length * 0.8), amp * 2);
    }
  }

  /* ---------- 渲染：预设 ---------- */
  function renderPresets() {
    var html = '';
    ABS.PRESETS.forEach(function (pr) {
      var patch = Object.assign({}, ABS.DEFAULT_STYLE, pr.patch);
      html += '<div class="preset-card" data-preset="' + pr.id + '">' +
        '<div class="preset-swatch" style="background:' + pr.sw + '22;color:' + pr.sw + ';-webkit-text-stroke-color:#000">字</div>' +
        '<div><div class="preset-name">' + U.escapeHtml(pr.name) + '</div><div class="preset-desc">' + U.escapeHtml(pr.desc) + '</div></div></div>';
    });
    el.presetList.innerHTML = html;
  }

  /* ---------- 渲染：样式控件同步 ---------- */
  function syncStyle() {
    var s = P().style;
    el.primaryColor.value = s.primary; el.secondaryColor.value = s.secondary;
    el.outlineColor.value = s.outline; el.shadowColor.value = s.shadowColor;
    el.backColor.value = s.backColor;
    el.fontFamily.value = s.fontFamily; el.fontWeight.value = String(s.fontWeight);
    el.fontSize.value = s.fontSize; el.outlineWidth.value = s.outlineWidth;
    el.shadowBlur.value = s.shadowBlur; el.spacing.value = s.spacing;
    el.lineSpacing.value = s.lineSpacing; el.backAlpha.value = s.backAlpha;
    el.marginV.value = s.marginV; el.safeArea.value = P().settings.safeArea;
    el.karaokeMode.value = s.karaokeMode; el.styleKind.value = s.kind;
    el.maxLines.value = String(s.maxLines || 2);
    el.projectNameInput.value = P().name; el.fps.value = String(P().settings.fps);
    el.durationInput.value = Math.round(P().duration);
    el.autoScroll.checked = !!P().settings.autoScroll;
    el.safeFrameOn.checked = !!P().settings.safeFrame;
    el.showSpeakers.checked = !!P().settings.showSpeakers;
    if (el.gapHold) el.gapHold.checked = P().settings.gapHold !== false;
    el.shadowOn.checked = !!s.shadow;
    el.fontItalic.dataset.on = String(!!s.italic); el.fontItalic.textContent = s.italic ? 'On' : 'Off';
    el.outlineWidthOut = $('#outlineWidthOut'); el.fontSizeOut = $('#fontSizeOut');
    el.shadowBlurOut = $('#shadowBlurOut'); el.spacingOut = $('#spacingOut');
    el.lineSpacingOut = $('#lineSpacingOut'); el.backAlphaOut = $('#backAlphaOut');
    el.marginVOut = $('#marginVOut'); el.safeAreaOut = $('#safeAreaOut');
    if (el.fontSizeOut) el.fontSizeOut.textContent = s.fontSize;
    if (el.outlineWidthOut) el.outlineWidthOut.textContent = s.outlineWidth;
    if (el.shadowBlurOut) el.shadowBlurOut.textContent = s.shadowBlur;
    if (el.spacingOut) el.spacingOut.textContent = s.spacing;
    if (el.lineSpacingOut) el.lineSpacingOut.textContent = s.lineSpacing;
    if (el.backAlphaOut) el.backAlphaOut.textContent = s.backAlpha;
    if (el.marginVOut) el.marginVOut.textContent = s.marginV;
    if (el.safeAreaOut) el.safeAreaOut.textContent = P().settings.safeArea;
    $$('#alignGrid button').forEach(function (b) { b.classList.toggle('is-active', Number(b.dataset.align) === Number(s.alignment)); });
    var sub = selected();
    el.lineText.value = sub ? sub.text : '';
    el.styleScope.textContent = sub ? '当前行 · ' + U.fmtShort(sub.start) : '全局样式（未选中行）';
    el.resolution.value = P().settings.resolution;
    el.playRate.value = '1';
    el.timebase.value = P().settings.timebase;
    el.btnSnap.classList.toggle('is-on', !!P().settings.snap);
    el.safeFrame.style.display = P().settings.safeFrame ? '' : 'none';
    el.stageBadge.textContent = P().settings.resolution.replace('x', ' × ');
    el.previewPlaceholder.style.display = P().subtitles.length ? 'none' : '';
    var wh = P().settings.resolution.split('x');
    el.previewCanvas.width = U.num(wh[0], 1280); el.previewCanvas.height = U.num(wh[1], 720);
    el.previewCanvas.style.aspectRatio = el.previewCanvas.width + '/' + el.previewCanvas.height;
    updateSpeedReport();
  }
  function updateSpeedReport() {
    var an = ABS.analyze(P());
    if (el.speedReport) el.speedReport.textContent = '共 ' + an.totalChars + ' 字 · 平均 ' + an.avgCpm + ' 字/分 · 峰值 ' + an.maxCpm + ' 字/分 · ' +
      (an.warnings ? an.warnings + ' 行超出建议读速，已在列表标记。' : '读速正常。');
  }

  /* ---------- 画布预览渲染 ---------- */
  function activeSubs() {
    var p = P();
    return ABS.activeSubs(p.subtitles, state.time, p.style.maxLines, p.settings.gapHold);
  }
  function fontString(s) {
    return (s.italic ? 'italic ' : '') + s.fontWeight + ' ' + s.fontSize + 'px ' + s.fontFamily;
  }
  function progress(y, s, kind) {
    if (kind !== 'karaoke') return 1;
    if (state.time < y.start) return 0;
    if (state.time >= y.end) return 1;
    return U.clamp((state.time - y.start) / Math.max(0.02, y.end - y.start), 0, 1);
  }
  function drawPreview() {
    var c = el.previewCanvas, ctx = c.getContext('2d'), W = c.width, H = c.height, p = P(), s = p.style;
    ctx.clearRect(0, 0, W, H);
    var list = activeSubs();
    if (!list.length) return;
    ctx.font = fontString(s);
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round'; ctx.miterLimit = 2;
    var marginH = W * (1 - U.num(p.settings.safeArea, 90) / 100) / 2;
    var align = U.num(s.alignment, 2);
    var horiz = (align % 3 === 1) ? marginH : (align % 3 === 2 ? W / 2 : W - marginH);
    var vert = align <= 3 ? H - U.num(s.marginV, 60) : (align <= 6 ? H / 2 : U.num(s.marginV, 60) + s.fontSize);
    var lineH = s.fontSize + U.num(s.lineSpacing, 6);
    var startY = vert - (list.length - 1) * lineH;

    list.forEach(function (sub, li) {
      var tokens = (s.kind === 'karaoke' && sub.syllables && sub.syllables.length)
        ? sub.syllables : [{ text: sub.text, start: sub.start, end: sub.end }];
      var widths = tokens.map(function (y) { return ctx.measureText(String(y.text)).width + U.num(s.spacing, 0); });
      var total = widths.reduce(function (a, b) { return a + b; }, 0);
      var x = horiz - (align % 3 === 1 ? 0 : (align % 3 === 2 ? total / 2 : total));
      var y = startY + li * lineH;

      if (U.num(s.backAlpha) > 0) {
        ctx.fillStyle = hexA(s.backColor, U.num(s.backAlpha) / 100);
        ctx.fillRect(x - 12, y - s.fontSize - 8, total + 24, s.fontSize + 18);
      }
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
      tokens.forEach(function (tok, i) {
        var txt = String(tok.text == null ? '' : tok.text);
        var tx = x; x += widths[i];
        if (!txt.trim()) return;
        var pr = progress(tok, s, s.kind);
        // 底层描边 + 未唱色
        ctx.lineWidth = Math.max(0, U.num(s.outlineWidth) * 2);
        ctx.strokeStyle = s.outline;
        if (ctx.lineWidth > 0) ctx.strokeText(txt, tx, y);
        ctx.fillStyle = s.primary;
        ctx.fillText(txt, tx, y);
        // 唱过 / 扫色层
        if (pr > 0) {
          ctx.save();
          var clipW = Math.max(1, ctx.measureText(txt).width * pr + U.num(s.outlineWidth) * 2);
          ctx.beginPath(); ctx.rect(tx - U.num(s.outlineWidth), y - s.fontSize * 1.25, clipW, s.fontSize * 1.75); ctx.clip();
          if (s.karaokeMode === 'glow') { ctx.shadowColor = s.secondary; ctx.shadowBlur = s.fontSize * 0.42; }
          ctx.lineWidth = Math.max(0, U.num(s.outlineWidth) * 2);
          ctx.strokeStyle = s.outline;
          if (ctx.lineWidth > 0) ctx.strokeText(txt, tx, y);
          ctx.fillStyle = s.secondary; ctx.fillText(txt, tx, y);
          ctx.restore();
        }
      });
    });
  }
  function hexA(hex, a) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '#000000'));
    if (!m) return 'rgba(0,0,0,' + a + ')';
    var h = m[1];
    return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' + parseInt(h.slice(4, 6), 16) + ',' + a + ')';
  }

  /* ---------- 渲染：逐字打点 ---------- */
  function renderTap() {
    if (P().mode !== 'karaoke') { el.syllableDock.hidden = true; return; }
    var sub = selected();
    if (!sub) { el.syllableDock.hidden = true; return; }
    el.syllableDock.hidden = false;
    el.tapLine.textContent = U.fmtShort(sub.start) + ' ' + sub.text.slice(0, 12);
    var html = '';
    sub.syllables.forEach(function (y, i) {
      var has = y.start > sub.start + 0.005;
      var next = sub.syllables.findIndex(function (z) { return z.start > state.time + 0.005; });
      html += '<div class="tap-chip' + (has ? ' has-time' : '') + (i === next ? ' is-next' : '') + '" data-tap="' + i + '" title="点击定位到该字">' +
        U.escapeHtml(y.text) + '<small>' + U.fmtShort(y.start) + '</small></div>';
    });
    el.tapChips.innerHTML = html;
  }

  function renderAll() {
    if (!P()) return;
    renderInfo(); renderSubList(); renderRuler(); renderClips(); syncStyle(); renderPresets();
    renderTap(); drawPreview(); updatePlayhead(); updateTimeDisplay();
  }

  /* ---------- 时间显示 / 播放 ---------- */
  function updateTimeDisplay() {
    var p = P(), fps = U.num(p.settings.fps, 30);
    var txt = p.settings.timebase === 'frame' ? ('帧 ' + U.fmtFrames(state.time, fps)) : U.fmtTime(state.time);
    el.timeDisplay.textContent = txt;
    el.previewTime.textContent = U.fmtShort(state.time);
    var total = Math.max(p.duration, p.subtitles.length ? p.subtitles[p.subtitles.length - 1].end : 0);
    el.timeTotal.textContent = '/ ' + U.fmtTime(total);
  }
  function seek(t, fromVideo) {
    // 播放头不得超出工程有效范围（时长或最后一行字幕结尾），避免跳到音频之外导致画布空白
    var p = P();
    var lastEnd = p.subtitles.length ? U.num(p.subtitles[p.subtitles.length - 1].end) : 0;
    var upper = Math.max(U.num(p.duration), lastEnd, 1);
    state.time = U.clamp(U.num(t), 0, upper);
    if (!fromVideo && el.mediaVideo.readyState > 0) {
      try { el.mediaVideo.currentTime = state.time; } catch (e) { /* 忽略尚未就绪的媒体 */ }
    }
    updatePlayhead(); updateTimeDisplay(); drawPreview(); renderTap();
    pushOutput(true);
    renderSubListPlaying();
  }
  function renderSubListPlaying() {
    $$('.sub-row', el.subtitleList).forEach(function (row) {
      var sub = P().subtitles.find(function (s) { return s.id === row.dataset.id; });
      row.classList.toggle('is-playing', !!sub && state.time >= sub.start && state.time <= sub.end);
    });
    $$('.clip', el.subTrack).forEach(function (clip) {
      var sub = P().subtitles.find(function (s) { return s.id === clip.dataset.id; });
      clip.classList.toggle('is-playing', !!sub && state.time >= sub.start && state.time <= sub.end);
    });
  }
  function play() {
    if (state.playing) return;
    if (el.mediaVideo.readyState > 0) {
      var v = el.mediaVideo;
      if (v.currentTime > Math.max(P().duration, 1) + 1 || Math.abs(v.currentTime - state.time) > 0.4) v.currentTime = state.time;
      var pr = v.play();
      if (pr && pr.catch) pr.catch(function () { toast('媒体播放被浏览器阻止，可点击预览区后重试', 'warn'); });
    }
    state.playing = true; state.lastTick = performance.now();
    $('#btnPlay').textContent = '❚❚'; $('#btnPlay').classList.add('is-on');
    el.statusText.textContent = '播放中…';
    loop();
  }
  function pause() {
    if (!state.playing) return;
    state.playing = false;
    try { el.mediaVideo.pause(); } catch (e) { }
    cancelAnimationFrame(state.raf);
    $('#btnPlay').textContent = '▶'; $('#btnPlay').classList.remove('is-on');
    el.statusText.textContent = '已暂停';
    pushOutput(true);
  }
  function toggle() { state.playing ? pause() : play(); }
  function loop() {
    if (!state.playing) return;
    var now = performance.now(), dt = Math.min(0.12, (now - state.lastTick) / 1000);
    state.lastTick = now;
    var rate = U.num($('#playRate').value, 1);
    if (el.mediaVideo.readyState > 0 && !el.mediaVideo.paused) state.time = el.mediaVideo.currentTime;
    else state.time += dt * rate;
    var maxT = Math.max(P().duration, P().subtitles.length ? P().subtitles[P().subtitles.length - 1].end + 1 : 10);
    if (state.time >= maxT) { state.time = maxT; pause(); }
    updatePlayhead(); updateTimeDisplay(); drawPreview(); renderSubListPlaying(); pushOutput(false);
    state.raf = requestAnimationFrame(loop);
  }

  /* ---------- 输出窗口 ---------- */
  function buildStateMessage(force) {
    var p = P();
    return {
      type: 'ABS_STATE',
      style: p.style,
      time: state.time,
      playing: state.playing,
      mode: p.mode,
      resolution: p.settings.resolution,
      safeArea: p.settings.safeArea,
      gapHold: p.settings.gapHold,
      subtitles: p.subtitles.map(function (s) {
        return { id: s.id, start: s.start, end: s.end, text: s.text, syllables: s.syllables };
      })
    };
  }
  function pushOutput(force) {
    if (!state.outputWin || state.outputWin.closed) return;
    var now = performance.now();
    if (!force && now - state.lastOutput < 32) return;
    state.lastOutput = now;
    try { state.outputWin.postMessage(buildStateMessage(force), '*'); } catch (e) { /* 窗口已关闭 */ }
  }
  function openOutput() {
    if (state.outputWin && !state.outputWin.closed) { state.outputWin.focus(); pushOutput(true); toast('输出窗口已激活', 'ok'); return; }
    state.outputWin = global.open('output.html?bg=1', 'abusub_output', 'width=1296,height=760');
    if (!state.outputWin) { toast('输出窗口被拦截，请允许本页面的弹出窗口', 'warn'); return; }
    state.outputWin.addEventListener('load', function () { pushOutput(true); });
    toast('输出窗口已打开 · 可作为 OBS 浏览器源使用', 'ok');
  }

  /* ---------- 字幕编辑操作 ---------- */
  function addSub(atTime, text) {
    var p = P(), t = atTime === undefined ? state.time : atTime;
    var sub = ABS.newSubtitle(t, Math.min(t + 3, Math.max(t + 0.5, t + 3)), text || '');
    if (text === undefined) sub.text = '新字幕';
    ABS.syncSyllables(sub);
    p.subtitles.push(sub);
    state.selectedId = sub.id;
    if (!p.duration) p.duration = sub.end + 5;
    commit('已添加字幕 · ' + U.fmtShort(sub.start));
    var input = el.subtitleList.querySelector('.sub-row.is-active .sub-text-input');
    if (input && text === undefined) { input.focus(); input.select(); }
    return sub;
  }
  function updateSubField(id, field, value, rescaleFrom) {
    var p = P(), sub = p.subtitles.find(function (s) { return s.id === id; });
    if (!sub) return;
    if (field === 'start' || field === 'end') {
      var oldStart = sub.start, oldEnd = sub.end, nv = U.parseTime(value);
      sub[field] = Math.max(0, nv);
      if (sub.end <= sub.start) sub.end = sub.start + 0.2;
      var ratio = (sub.end - sub.start) / Math.max(0.01, oldEnd - oldStart);
      sub.syllables.forEach(function (y) {
        y.start = U.clamp(sub.start + (y.start - oldStart) * ratio, sub.start, sub.end);
        y.end = U.clamp(sub.start + (y.end - oldStart) * ratio, sub.start, sub.end);
        if (y.end <= y.start) y.end = Math.min(sub.end, y.start + 0.05);
      });
    } else if (field === 'text') {
      sub.text = U.safeText(value, 500);
      ABS.syncSyllables(sub);
    } else if (field === 'speaker') {
      sub.speaker = U.safeText(value, 40);
    }
    commit('字幕已更新');
  }
  function deleteSub(id) {
    var p = P(), i = p.subtitles.findIndex(function (s) { return s.id === id; });
    if (i < 0) return;
    p.subtitles.splice(i, 1);
    state.selectedId = p.subtitles.length ? p.subtitles[Math.min(i, p.subtitles.length - 1)].id : null;
    commit('字幕已删除');
  }
  function duplicateSub(id) {
    var p = P(), sub = p.subtitles.find(function (s) { return s.id === id; });
    if (!sub) return;
    var copy = U.deepClone(sub);
    copy.id = ABS.util.uid('sub');
    copy.start = sub.end + 0.05; copy.end = copy.start + (sub.end - sub.start);
    copy.syllables.forEach(function (y) { var d = y.end - y.start; y.start = copy.start + (y.start - sub.start); y.end = y.start + d; });
    p.subtitles.push(copy); state.selectedId = copy.id;
    commit('字幕已复制');
  }
  function splitSub(id, at) {
    var p = P(), sub = p.subtitles.find(function (s) { return s.id === id; });
    if (!sub) return;
    at = U.clamp(at === undefined ? state.time : at, sub.start + 0.05, sub.end - 0.05);
    var right = U.deepClone(sub);
    right.id = ABS.util.uid('sub'); right.start = at; right.end = sub.end;
    sub.end = at;
    sub.syllables = sub.syllables.filter(function (y) { return y.start < at; });
    right.syllables = right.syllables.filter(function (y) { return y.end > at; });
    if (right.syllables.length) right.syllables[0].start = at;
    p.subtitles.push(right); state.selectedId = right.id;
    commit('已在 ' + U.fmtShort(at) + ' 分割');
  }
  function moveSub(id, newStart) {
    var p = P(), sub = p.subtitles.find(function (s) { return s.id === id; });
    if (!sub || p.tracks[0].locked) return;
    var d = newStart - sub.start;
    sub.start = Math.max(0, newStart); sub.end = Math.max(sub.start + 0.1, sub.end + d);
    sub.syllables.forEach(function (y) { y.start += d; y.end += d; });
    commit('片段已移动');
  }
  function resizeSub(id, edge, t) {
    var p = P(), sub = p.subtitles.find(function (s) { return s.id === id; });
    if (!sub || p.tracks[0].locked) return;
    if (edge === 'l') {
      sub.start = U.clamp(t, 0, sub.end - 0.1);
      if (sub.syllables.length) sub.syllables[0].start = sub.start;
    } else {
      sub.end = Math.max(sub.start + 0.1, t);
      if (sub.syllables.length) sub.syllables[sub.syllables.length - 1].end = sub.end;
    }
    commit('片段时长已调整');
  }
  function selectSub(id, seekTo) {
    state.selectedId = id;
    var sub = selected();
    if (sub && seekTo !== false) seek(sub.start + 0.01);
    renderSubList(); renderClips(); syncStyle(); renderTap(); drawPreview();
  }
  function autoSyllables() {
    var sub = selected(); if (!sub) return;
    var tokens = ABS.tokenize(sub.text), n = tokens.length || 1;
    sub.syllables = tokens.map(function (t, i) {
      return { text: t, start: sub.start + (sub.end - sub.start) * i / n, end: sub.start + (sub.end - sub.start) * (i + 1) / n };
    });
    commit('已平均分配逐字时序');
  }
  function tapTime() {
    var sub = selected(); if (!sub) { toast('请先选中一条字幕', 'warn'); return; }
    var next = sub.syllables.find(function (y) { return y.start <= state.time + 0.001 && y.end > state.time + 0.001; });
    var idx = next ? sub.syllables.indexOf(next) : sub.syllables.findIndex(function (y) { return y.start > state.time; });
    if (idx < 0) idx = sub.syllables.length - 1;
    if (idx < 0) return;
    sub.syllables[idx].start = U.clamp(state.time, sub.start, sub.end - 0.01);
    if (idx > 0) sub.syllables[idx - 1].end = sub.syllables[idx].start;
    sub.syllables.forEach(function (y, i) { if (i > 0 && y.start < sub.syllables[i - 1].end) y.start = sub.syllables[i - 1].end; });
    commit('已打点 · ' + U.fmtShort(state.time));
  }

  /* ---------- 媒体 ---------- */
  function loadMediaFile(file) {
    if (!file) return;
    var p = P();
    if (state.mediaUrl) { try { URL.revokeObjectURL(state.mediaUrl); } catch (e) { } }
    state.mediaUrl = URL.createObjectURL(file);
    state.mediaFile = file;
    el.mediaVideo.src = state.mediaUrl;
    p.media = { name: file.name, fileName: file.name, duration: 0, type: file.type || '' };
    // 缓存媒体本体到本机，供「最近工程」重新打开时自动恢复声音
    if (ABS.MediaStore) ABS.MediaStore.save(file.name, file);
    $('#mediaName').textContent = file.name;
    $('#mediaMeta').textContent = '正在解析媒体…';
    $('#mediaCard').hidden = false; $('#mediaDrop').hidden = true;
    el.mediaVideo.onloadedmetadata = function () {
      p.media.duration = el.mediaVideo.duration || 0;
      if (!p.duration || p.duration < p.media.duration) p.duration = p.media.duration;
      $('#mediaMeta').textContent = (file.type || '媒体文件') + ' · ' + U.fmtTime(p.media.duration) + ' · ' +
        (el.mediaVideo.videoWidth ? el.mediaVideo.videoWidth + '×' + el.mediaVideo.videoHeight : '仅音频');
      commit('媒体已载入');
      buildWaveform(file);
    };
    el.mediaVideo.onerror = function () {
      $('#mediaMeta').textContent = '浏览器无法解码该文件，字幕编辑仍可继续';
      toast('浏览器无法解码该媒体，字幕功能不受影响', 'warn');
    };
    el.mediaVideo.load();
  }
  function updateVideoFromProject() {
    if (state.mediaUrl) { try { URL.revokeObjectURL(state.mediaUrl); } catch (e) { } }
    state.mediaUrl = null; state.mediaFile = null; state.waveform = null;
    el.mediaVideo.removeAttribute('src'); el.mediaVideo.load();
    $('#mediaCard').hidden = true; $('#mediaDrop').hidden = false;
  }
  function buildWaveform(file) {
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      file.arrayBuffer().then(function (buf) {
        var ac = new AC();
        return ac.decodeAudioData(buf).then(function (audio) {
          var data = audio.getChannelData(0), steps = 1400, peaks = [], block = Math.max(1, Math.floor(data.length / steps));
          for (var i = 0; i < steps; i++) {
            var max = 0, from = i * block;
            for (var j = 0; j < block && from + j < data.length; j += 4) max = Math.max(max, Math.abs(data[from + j]));
            peaks.push(max);
          }
          state.waveform = { peaks: peaks, duration: audio.duration };
          drawWaveform();
          try { ac.close(); } catch (e) { }
        });
      }).catch(function () { /* 波形为可选功能，失败不影响主流程 */ });
    } catch (e) { /* 忽略 */ }
  }

  /* ---------- 导入 / 导出 ---------- */
  function download(name, content, mime) {
    try {
      var blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob), a = document.createElement('a');
      a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      return true;
    } catch (e) { toast('文件保存失败：' + e.message, 'err'); return false; }
  }
  function safeName() { return (P().name || '字幕工程').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60); }
  function exportAss() { if (download(safeName() + '.ass', ABS.toASS(P()), 'text/plain;charset=utf-8')) toast('ASS 已导出（可直接在 Aegisub / OBS / 播放器中使用）', 'ok'); }
  function exportSrt() { if (download(safeName() + '.srt', ABS.toSRT(P()), 'text/plain;charset=utf-8')) toast('SRT 已导出', 'ok'); }
  function exportProject() { if (download(safeName() + '.absub.json', ABS.toJSON(P()), 'application/json;charset=utf-8')) toast('工程文件已导出到下载目录（可作为备份或迁移）', 'ok'); }
  function saveToLocal() {
    var ok = ABS.Store.save(P());
    state.dirty = false;
    el.saveState.textContent = ok
      ? '已保存到本机 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false })
      : '本机存储不可用 · 请用「导出工程文件」备份';
    toast(ok ? '已保存到本机 · 首页「最近工程」可直接打开' : '本机存储不可用，请改用「导出工程文件」', ok ? 'ok' : 'warn');
    return ok;
  }
  function importFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var text = String(reader.result || '');
        if (/\.absub\.json$|\.json$/i.test(file.name)) {
          replaceProject(JSON.parse(text));
          toast('工程已打开：' + P().name, 'ok');
          return;
        }
        var items = ABS.Formats.parseAny(file.name, text);
        if (!items.length) { toast('未在文件中找到可识别的字幕事件', 'warn'); return; }
        P().subtitles = items;
        state.selectedId = items[0].id;
        var last = items[items.length - 1];
        P().duration = Math.max(P().duration, last.end + 5);
        commit('已导入 ' + items.length + ' 条字幕');
        toast('已导入 ' + items.length + ' 条字幕', 'ok');
      } catch (e) { toast('导入失败：' + e.message, 'err'); }
    };
    reader.onerror = function () { toast('读取文件失败', 'err'); };
    reader.readAsText(file, 'utf-8');
  }

  /* ---------- 媒体自动识别 ---------- */
  function pathParts(s) { return String(s || '').split(/[\\/]/).filter(Boolean); }
  async function findInDir(dir, fileName, prefix, depth) {
    if (!dir || depth > 4) return null;
    var count = 0;
    try {
      var iter = dir.values ? dir.values() : null;
      if (!iter) return null;
      while (true) {
        var r = await iter.next();
        if (r.done) break;
        var entry = r.value;
        if (++count > 4000) break;
        var full = (prefix ? prefix + '/' : '') + entry.name;
        if (entry.kind === 'file' && entry.name.toLowerCase() === String(fileName).toLowerCase()) {
          return { file: await entry.getFile(), path: full };
        }
        if (entry.kind === 'directory') {
          var hit = await findInDir(entry, fileName, full, depth + 1);
          if (hit) return hit;
        }
      }
    } catch (e) { /* 目录权限或遍历失败时静默 */ }
    return null;
  }
  function showRecall(name) {
    var box = document.getElementById('mediaRecall'), path = document.getElementById('recallPath');
    if (!box || !path) return;
    path.textContent = name || '（未命名目录）';
    box.hidden = false;
  }
  async function attachFromHandle(handle, silent) {
    var target = P().media.fileName;
    if (!target) { if (!silent) toast('当前工程没有记录媒体文件名', 'warn'); return false; }
    var found = await findInDir(handle, target, handle.name || '', 0);
    if (!found) { if (!silent) toast('目录中没有找到同名媒体：' + target, 'warn'); return false; }
    loadMediaFile(found.file);
    P().media.relPath = found.path;
    showRecall(handle.name || found.path);
    if (!silent) toast('已自动识别并载入媒体：' + found.file.name, 'ok');
    return true;
  }
  async function autoAttachMedia() {
    var target = P().media.fileName;
    if (!target) { toast('请先载入一次媒体，系统会记住它的文件名', 'warn'); return; }
    if (global.showDirectoryPicker && ABS.DirStore) {
      try {
        var handle = await global.showDirectoryPicker({ id: 'abusub-media', mode: 'read' });
        try { await ABS.DirStore.save(handle); } catch (e) { }
        showRecall(handle.name);
        await attachFromHandle(handle, false);
      } catch (e) {
        if (e && e.name !== 'AbortError') toast('目录授权失败：' + e.message, 'err');
      }
      return;
    }
    // 降级方案：webkitdirectory 选择文件夹后在文件列表中匹配
    var input = document.getElementById('dirPicker');
    if (!input) return;
    input.value = '';
    input.onchange = function () {
      var files = Array.prototype.slice.call(this.files || []);
      var hit = null;
      for (var i = 0; i < files.length; i++) {
        if (String(files[i].name).toLowerCase() === String(target).toLowerCase()) { hit = files[i]; break; }
      }
      if (!hit) { toast('所选文件夹中没有找到：' + target, 'warn'); return; }
      loadMediaFile(hit);
      P().media.relPath = hit.webkitRelativePath || hit.name;
      showRecall((hit.webkitRelativePath || hit.name).split('/')[0]);
      toast('已自动识别并载入媒体：' + hit.name, 'ok');
    };
    input.click();
  }
  function restoreCachedMedia(p) {
    if (!ABS.MediaStore || !p || !p.media || !p.media.fileName) return;
    // 若媒体已通过目录句柄恢复，则不重复载入
    if (state.mediaUrl) return;
    ABS.MediaStore.load(p.media.fileName).then(function (blob) {
      if (!blob) return;
      // 工程可能已被再次切换，避免张冠李戴
      if (!P() || !P().media || P().media.fileName !== p.media.fileName) return;
      if (state.mediaUrl) return;
      loadMediaFile(new File([blob], p.media.fileName, { type: blob.type || (p.media.type || '') }));
      showRecall('本机媒体缓存');
    }).catch(function () { });
  }
  function tryRestoreDir() {
    if (!ABS.DirStore || !global.showDirectoryPicker) return;
    ABS.DirStore.load().then(function (handle) {
      if (!handle || !handle.queryPermission) return;
      handle.queryPermission({ mode: 'read' }).then(function (perm) {
        if (perm === 'granted') { attachFromHandle(handle, true); }
        else { showRecall(handle.name || '已记住的媒体目录'); }
      }).catch(function () { });
    }).catch(function () { });
  }

  /* ---------- 事件绑定 ---------- */
  function bind() {
    /* 面板切换 */
    $$('[data-left]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.leftTab = b.dataset.left;
        $$('[data-left]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        el.paneMedia.hidden = state.leftTab !== 'media';
        el.paneLyrics.hidden = state.leftTab !== 'lyrics';
      });
    });
    $$('[data-right]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.rightTab = b.dataset.right;
        $$('[data-right]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        el.paneStyle.hidden = state.rightTab !== 'style';
        el.paneAdvanced.hidden = state.rightTab !== 'advanced';
        el.panePresets.hidden = state.rightTab !== 'presets';
      });
    });
    $$('#styleSubTabs [data-sub]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.subTab = b.dataset.sub;
        $$('#styleSubTabs [data-sub]').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        $$('[data-subpane]').forEach(function (pane) { pane.hidden = pane.dataset.subpane !== state.subTab; });
      });
    });

    /* 字幕列表：选中 / 编辑 */
    el.subtitleList.addEventListener('click', function (e) {
      var row = e.target.closest('.sub-row'); if (!row) return;
      var act = e.target.closest('[data-row]');
      if (act) {
        e.stopPropagation();
        var id = row.dataset.id, idx = P().subtitles.findIndex(function (s) { return s.id === id; });
        if (act.dataset.row === 'del') deleteSub(id);
        else if (act.dataset.row === 'up' && idx > 0) { var a = P().subtitles; var t = a[idx - 1]; a[idx - 1] = a[idx]; a[idx] = t; commit('字幕已上移'); }
        else if (act.dataset.row === 'down' && idx < P().subtitles.length - 1) { var b = P().subtitles; var t2 = b[idx + 1]; b[idx + 1] = b[idx]; b[idx] = t2; commit('字幕已下移'); }
        return;
      }
      if (e.target.closest('input')) return;
      selectSub(row.dataset.id);
    });
    el.subtitleList.addEventListener('change', function (e) {
      var input = e.target.closest('[data-field]'); if (!input) return;
      var row = input.closest('.sub-row'); if (!row) return;
      updateSubField(row.dataset.id, input.dataset.field, input.value);
    });
    el.subtitleList.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur(); }
    });

    /* 时间轴：标尺定位 / 播放头拖动 / 片段拖动 */
    el.ruler.addEventListener('pointerdown', function (e) {
      var rect = el.tracksInner.getBoundingClientRect();
      seek((e.clientX - rect.left) / px());
      state.drag = { type: 'ruler' };
      el.ruler.setPointerCapture && el.ruler.setPointerCapture(e.pointerId);
    });
    el.ruler.addEventListener('pointermove', function (e) {
      if (!state.drag || state.drag.type !== 'ruler') return;
      var rect = el.tracksInner.getBoundingClientRect();
      seek((e.clientX - rect.left) / px());
    });
    el.subTrack.addEventListener('pointerdown', function (e) {
      var clip = e.target.closest('.clip'); if (!clip) return;
      var sub = P().subtitles.find(function (s) { return s.id === clip.dataset.id; });
      if (!sub) return;
      state.selectedId = sub.id;
      var handle = e.target.closest('[data-h]');
      state.drag = {
        type: handle ? handle.dataset.h : 'move', id: sub.id, x0: e.clientX,
        s0: sub.start, e0: sub.end, moved: false,
        syl0: sub.syllables.map(function (y) { return { start: y.start, end: y.end }; })
      };
      selectSub(sub.id, false);
      e.preventDefault();
    });
    document.addEventListener('pointermove', function (e) {
      var d = state.drag; if (!d || d.type === 'ruler') return;
      var delta = (e.clientX - d.x0) / px();
      if (Math.abs(delta) < 0.02) return;
      d.moved = true;
      var sub = P().subtitles.find(function (s) { return s.id === d.id; });
      if (!sub) return;
      var snap = P().settings.snap ? 0.05 : 0;
      if (d.type === 'move') {
        var ns = Math.max(0, d.s0 + delta);
        if (snap) ns = Math.round(ns / snap) * snap;
        sub.start = ns; sub.end = Math.max(ns + 0.1, d.e0 + (ns - d.s0));
        var dd = sub.start - d.s0;
        sub.syllables.forEach(function (y, i) {
          var orig = d.syl0[i] || { start: y.start, end: y.end };
          y.start = orig.start + dd; y.end = orig.end + dd;
        });
      } else if (d.type === 'l') {
        sub.start = U.clamp(Math.round((d.s0 + delta) / (snap || 1)) * (snap || 1), 0, sub.end - 0.1);
        if (sub.syllables.length) sub.syllables[0].start = sub.start;
      } else if (d.type === 'r') {
        sub.end = Math.max(sub.start + 0.1, Math.round((d.e0 + delta) / (snap || 1)) * (snap || 1));
        if (sub.syllables.length) sub.syllables[sub.syllables.length - 1].end = sub.end;
      }
      renderClips(); drawPreview(); updateTimeDisplay();
    });
    document.addEventListener('pointerup', function (e) {
      var d = state.drag;
      if (d && d.type !== 'ruler' && d.moved) { commit('时间轴片段已调整'); }
      state.drag = null;
    });
    global.addEventListener('blur', function () { state.drag = null; });
    el.tracksViewport.addEventListener('wheel', function (e) {
      if (!e.ctrlKey && !e.shiftKey) return;
      e.preventDefault();
      var z = U.clamp(px() * (e.deltaY < 0 ? 1.12 : 0.89), 2, 120);
      P().settings.zoom = z; renderClips(); updatePlayhead();
    }, { passive: false });

    /* 传输控制 */
    $('#btnPlay').addEventListener('click', toggle);
    $('#btnGoStart').addEventListener('click', function () { seek(0); });
    $('#btnStop').addEventListener('click', function () { pause(); seek(0); });
    $('#btnPrev').addEventListener('click', function () {
      var list = P().subtitles.filter(function (s) { return s.start < state.time - 0.15; });
      seek(list.length ? list[list.length - 1].start : 0);
    });
    $('#btnNext').addEventListener('click', function () {
      var list = P().subtitles.filter(function (s) { return s.start > state.time + 0.05; });
      if (list.length) seek(list[0].start);
    });
    $('#playRate').addEventListener('change', function () {
      if (el.mediaVideo.readyState > 0) el.mediaVideo.playbackRate = U.num(this.value, 1);
    });
    $('#timebase').addEventListener('change', function () { P().settings.timebase = this.value; updateTimeDisplay(); commit('时间基准已切换'); });
    el.btnSnap.addEventListener('click', function () { P().settings.snap = !P().settings.snap; commit('吸附已' + (P().settings.snap ? '开启' : '关闭')); });

    /* 左侧操作 */
    $('#btnAddSub').addEventListener('click', function () { addSub(); });
    $('#btnHandwrite').addEventListener('click', function () { addSub(); });
    $('#btnImport').addEventListener('click', function () { openPicker('.ass,.ssa,.srt,.json'); });
    $('#btnPickMedia').addEventListener('click', function () { openPicker('audio/*,video/*,.mp3,.wav,.m4a,.flac,.aac,.mp4,.webm,.mov,.mkv'); });
    $('#btnAutoMedia').addEventListener('click', autoAttachMedia);
    $('#btnReconnect').addEventListener('click', autoAttachMedia);
    $('#btnForgetDir').addEventListener('click', function () {
      if (ABS.DirStore) ABS.DirStore.clear().catch(function () { });
      document.getElementById('mediaRecall').hidden = true;
      toast('已取消记住媒体目录', 'ok');
    });
    $('#mediaDrop').addEventListener('dragover', function (e) { e.preventDefault(); this.style.borderColor = ABS.util.escapeHtml ? '#2f7cf6' : ''; });
    $('#mediaDrop').addEventListener('drop', function (e) {
      e.preventDefault(); if (e.dataTransfer.files.length) loadMediaFile(e.dataTransfer.files[0]);
    });
    $('#btnRemoveMedia').addEventListener('click', function () {
      updateVideoFromProject(); P().media = { name: '', fileName: '', duration: 0, type: '' }; commit('媒体已移除');
    });
    $('#btnRevealMedia').addEventListener('click', function () {
      toast('媒体文件：' + P().media.fileName + '（浏览器无法自动定位本地路径，请手动查找）', 'warn');
    });
    $('#btnCloseTap').addEventListener('click', function () { el.syllableDock.hidden = true; });
    $('#btnTap').addEventListener('click', tapTime);
    $('#btnTapUndo').addEventListener('click', function () {
      var sub = selected(); if (!sub) return;
      var idx = sub.syllables.findIndex(function (y) { return y.start > sub.start + 0.005; });
      if (idx < 0) return;
      sub.syllables[idx].start = idx ? sub.syllables[idx - 1].start : sub.start;
      commit('已撤销上一点');
    });
    $('#btnTapAuto').addEventListener('click', autoSyllables);
    el.tapChips.addEventListener('click', function (e) {
      var chip = e.target.closest('[data-tap]'); if (!chip) return;
      var sub = selected(); if (!sub) return;
      var y = sub.syllables[Number(chip.dataset.tap)];
      if (y) seek(y.start + 0.01);
    });

    /* 时间轴工具 */
    $('#zoomRange').addEventListener('input', function () { P().settings.zoom = U.num(this.value); renderClips(); updatePlayhead(); });
    $('#btnZoomIn').addEventListener('click', function () { P().settings.zoom = U.clamp(px() * 1.3, 2, 120); renderClips(); updatePlayhead(); });
    $('#btnZoomOut').addEventListener('click', function () { P().settings.zoom = U.clamp(px() / 1.3, 2, 120); renderClips(); updatePlayhead(); });
    $('#btnSplit').addEventListener('click', function () { if (selected()) splitSub(state.selectedId); else toast('请先选中一条字幕', 'warn'); });
    $('#btnDeleteSub').addEventListener('click', function () { if (selected()) deleteSub(state.selectedId); else toast('请先选中一条字幕', 'warn'); });
    $('#btnFitDuration').addEventListener('click', function () {
      var p = P(); p.duration = p.subtitles.length ? p.subtitles[p.subtitles.length - 1].end + 2 : 30;
      commit('工程时长已适配字幕'); toast('工程时长：' + U.fmtTime(p.duration), 'ok');
    });
    $('#btnCollapseTimeline').addEventListener('click', function () {
      el.timeline.classList.add('is-collapsed'); $('#timelineReopen').hidden = false;
    });
    $('#timelineReopen').addEventListener('click', function () {
      el.timeline.classList.remove('is-collapsed'); this.hidden = true;
    });
    $$('[data-track-toggle]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.dataset.trackToggle, p = P();
        if (k === 'sub') p.tracks[0].visible = !p.tracks[0].visible;
        if (k === 'subLock') p.tracks[0].locked = !p.tracks[0].locked;
        if (k === 'audio') p.tracks[1].visible = !p.tracks[1].visible;
        if (k === 'audioMute') { p.tracks[1].muted = !p.tracks[1].muted; el.mediaVideo.muted = p.tracks[1].muted; }
        b.classList.toggle('is-on', k === 'sub' ? p.tracks[0].visible : k === 'subLock' ? p.tracks[0].locked : k === 'audio' ? p.tracks[1].visible : p.tracks[1].muted);
        el.subTrack.style.opacity = p.tracks[0].visible ? '1' : '.3';
        el.audioTrack.style.opacity = p.tracks[1].visible ? '1' : '.3';
        commit('轨道设置已更新');
      });
    });

    /* 样式控件 */
    var styleMap = {
      primaryColor: 'primary', secondaryColor: 'secondary', outlineColor: 'outline', shadowColor: 'shadowColor',
      backColor: 'backColor', fontSize: 'fontSize', outlineWidth: 'outlineWidth', shadowBlur: 'shadowBlur',
      spacing: 'spacing', lineSpacing: 'lineSpacing', backAlpha: 'backAlpha', marginV: 'marginV',
      fontFamily: 'fontFamily', fontWeight: 'fontWeight', karaokeMode: 'karaokeMode', styleKind: 'kind'
    };
    Object.keys(styleMap).forEach(function (id) {
      var node = el[id]; if (!node) return;
      var evt = node.type === 'range' || node.tagName === 'SELECT' ? 'input' : 'change';
      node.addEventListener(evt, function () {
        P().style[styleMap[id]] = node.type === 'range' || id === 'fontWeight' ? U.num(node.value) : node.value;
        syncStyle(); drawPreview(); scheduleSave();
      });
      node.addEventListener('change', function () { commit('样式已更新'); });
    });
    ['shadowOn', 'fontItalic'].forEach(function (id) {
      el[id].addEventListener('click', function () {
        var key = id === 'shadowOn' ? 'shadow' : 'italic';
        P().style[key] = !P().style[key];
        syncStyle(); commit('样式已更新');
      });
    });
    el.safeArea.addEventListener('input', function () { P().settings.safeArea = U.num(this.value); syncStyle(); drawPreview(); scheduleSave(); });
    el.safeArea.addEventListener('change', function () { commit('安全区已更新'); });
    el.maxLines.addEventListener('change', function () { P().style.maxLines = U.num(this.value, 2); commit('显示行数已更新'); });
    $$('#alignGrid button').forEach(function (b) {
      b.addEventListener('click', function () { P().style.alignment = U.num(b.dataset.align, 2); syncStyle(); commit('对齐方式已更新'); });
    });
    el.lineText.addEventListener('input', function () {
      var sub = selected(); if (!sub) return;
      sub.text = U.safeText(this.value, 500); ABS.syncSyllables(sub);
      renderSubList(); renderClips(); drawPreview(); renderTap(); scheduleSave();
    });
    el.lineText.addEventListener('change', function () { if (selected()) commit('字幕文本已更新'); });
    el.projectNameInput.addEventListener('change', function () { P().name = U.safeText(this.value, 80) || '未命名工程'; commit('工程已重命名'); });
    el.fps.addEventListener('change', function () { P().settings.fps = U.num(this.value, 30); commit('帧率已更新'); });
    el.durationInput.addEventListener('change', function () { P().duration = Math.max(0, U.num(this.value)); commit('时长已更新'); });
    el.autoScroll.addEventListener('change', function () { P().settings.autoScroll = this.checked; commit('视图设置已更新'); });
    el.safeFrameOn.addEventListener('change', function () { P().settings.safeFrame = this.checked; syncStyle(); commit('视图设置已更新'); });
    el.showSpeakers.addEventListener('change', function () { P().settings.showSpeakers = this.checked; commit('视图设置已更新'); });
    if (el.gapHold) el.gapHold.addEventListener('change', function () { P().settings.gapHold = this.checked; commit('句间保持已' + (this.checked ? '开启' : '关闭')); });
    el.resolution.addEventListener('change', function () { P().settings.resolution = this.value; syncStyle(); drawPreview(); commit('画布分辨率已更新'); });

    /* 预设 */
    el.presetList.addEventListener('click', function (e) {
      var card = e.target.closest('[data-preset]'); if (!card) return;
      var pr = ABS.PRESETS.find(function (x) { return x.id === card.dataset.preset; });
      if (!pr) return;
      Object.assign(P().style, pr.patch);
      syncStyle(); commit('已应用预设：' + pr.name); toast('已应用预设「' + pr.name + '」', 'ok');
    });

    /* 文件选择器 / 拖放 */
    $('#btnOutput').addEventListener('click', openOutput);

    /* 主预览点击恢复焦点 */
    $('#previewStage').addEventListener('click', function () {
      if (state.playing && el.mediaVideo.paused && el.mediaVideo.readyState > 0) {
        var pr = el.mediaVideo.play(); if (pr && pr.catch) pr.catch(function () { });
      }
    });
    /* 工程在每次变更后会 420ms 自动落到 localStorage；离开时再做一次
       同步保存即可，不再触发浏览器原生的「离开此页面」确认框——
       该弹窗样式由浏览器控制、无法与界面统一，且数据并不会丢失。 */
    global.addEventListener('beforeunload', function () {
      try { ABS.Store.save(P()); state.dirty = false; } catch (err) { }
    });
    global.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'ABS_PING') pushOutput(true);
      if (e.data && e.data.type === 'ABS_SEEK') seek(e.data.time);
    });
  }

  function openPicker(accept) {
    el.filePicker.accept = accept;
    el.filePicker.value = '';
    el.filePicker.click();
  }
  /* ---------- 初始化 ---------- */
  function init() {
    cache();
    var loaded = ABS.Store.load();
    state.project = loaded || ABS.newProject();
    state.history.snapshot(state.project);
    bind();
    el.filePicker.addEventListener('change', function () {
      var f = this.files && this.files[0]; if (!f) return;
      if (/audio|video|\.mp3|\.wav|\.m4a|\.mp4|\.webm|\.mov/i.test(f.type + ' ' + f.name)) loadMediaFile(f);
      else importFile(f);
    });
    renderAll();
    scheduleSave();
    el.statusText.textContent = loaded ? '已恢复本地工程' : '就绪 · 请添加或导入字幕';
    tryRestoreDir();
    restoreCachedMedia(state.project);
  }

  /* ---------- 公共 API ---------- */
  ABS.ui = {
    init: init, P: P, state: state, selected: selected,
    commit: commit, refresh: refresh, renderAll: renderAll,
    replaceProject: replaceProject,
    seek: seek, play: play, pause: pause, toggle: toggle,
    addSub: addSub, deleteSub: deleteSub, duplicateSub: duplicateSub, splitSub: splitSub,
    updateSubField: updateSubField, selectSub: selectSub, autoSyllables: autoSyllables,
    tapTime: tapTime, moveSub: moveSub, resizeSub: resizeSub,
    importFile: importFile, exportAss: exportAss, exportSrt: exportSrt, exportProject: exportProject, saveToLocal: saveToLocal,
    loadMediaFile: loadMediaFile, openOutput: openOutput,
    toast: toast, modal: modal, download: download,
    openPicker: function (accept) { openPicker(accept || '.ass,.ssa,.srt,.json'); },
    undo: function () { var p = state.history.undo(); if (p) { replaceProject(p, true); toast('已撤销'); } },
    redo: function () { var p = state.history.redo(); if (p) { replaceProject(p, true); toast('已重做'); } },
    setMode: function (m) {
      if (!P()) return;
      P().mode = m; commit('模式已切换');
      el.syllableDock.hidden = m !== 'karaoke' || !selected();
    },
    newProject: function () { replaceProject(ABS.newProject()); toast('已新建工程', 'ok'); },
    clearProject: function () {
      modal('清空当前工程', '<p>此操作会清除当前工程中的全部字幕与样式设置，且不可撤销。</p><p>建议先导出工程文件备份。</p>',
        '<button class="btn" data-close>取消</button><button class="btn btn-primary" data-clear>确认清空</button>')
        .addEventListener('click', function (e) {
          if (!e.target.hasAttribute('data-clear')) return;
          replaceProject(ABS.newProject()); e.target.closest('.modal-mask').remove(); toast('工程已清空', 'ok');
        });
    }
  };

})(window);
