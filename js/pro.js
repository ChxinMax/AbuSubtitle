/* ============================================================
   pro.js — 新建项目四步向导 + 专业导出中心
   ============================================================ */
(function (global) {
  'use strict';
  var ABS = global.ABS, U = ABS.util, F = ABS.Formats;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var ui = null;

  function host() { return document.getElementById('modalHost'); }
  function close(node) { if (node) node.remove(); }
  function esc(s) { return U.escapeHtml(s); }

  /* =========================================================
     一、新建字幕项目向导
     ========================================================= */
  var wz = null;
  var asrState = { busy: false, result: null, progress: 0, msg: '', model: 'base' };
  function openWizard() {
    ui = ui || ABS.ui;
    wz = {
      step: 0, file: null, kind: '', lyricMode: '', lyricText: '', style: 'ktv', imported: []
    };
    asrState = { busy: false, result: null, progress: 0, msg: '', model: 'base' };
    var mask = document.createElement('div');
    mask.className = 'modal-mask wz-mask';
    mask.innerHTML =
      '<div class="wz" role="dialog" aria-modal="true">' +
      '  <div class="wz-head"><div><h2>新建字幕项目</h2><p>四步从零素材到字幕工程，可随时跳过</p></div>' +
      '     <button class="icon-btn" data-close title="关闭">×</button></div>' +
      '  <div class="wz-steps">' +
      '    <button data-step="0" class="is-active"><i>1</i>导入素材</button>' +
      '    <button data-step="1"><i>2</i>歌词来源</button>' +
      '    <button data-step="2"><i>3</i>视频风格</button>' +
      '    <button data-step="3"><i>4</i>开始创作</button>' +
      '  </div>' +
      '  <div class="wz-body" id="wzBody"></div>' +
      '  <div class="wz-foot"><span class="wz-note" id="wzNote"></span>' +
      '    <button class="btn" data-wz="prev">上一步</button>' +
      '    <button class="btn" data-wz="skip">跳过向导</button>' +
      '    <button class="btn btn-primary" data-wz="next">下一步 →</button>' +
      '  </div>' +
      '  <input type="file" id="wzFile" hidden>' +
      '</div>';
    host().appendChild(mask);
    mask.__wz = wz;
    renderWizardStep(mask);
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.hasAttribute('data-close')) { close(mask); return; }
      var st = e.target.closest('[data-step]');
      if (st) { wz.step = Number(st.dataset.step); renderWizardStep(mask); return; }
      var card = e.target.closest('[data-card]');
      if (card) { handleWizardCard(mask, card); return; }
      var act = e.target.closest('[data-wz]');
      if (act) { handleWizardAction(mask, act.dataset.wz); }
    });
    $('#wzFile', mask).addEventListener('change', function () {
      var f = this.files && this.files[0]; if (!f) return;
      if (wz.step === 0) {
        wz.file = f;
        wz.kind = /\.(mp4|mov|webm|mkv|avi|m4v)$/i.test(f.name) ? 'video' : 'audio';
        renderWizardStep(mask);
        ui.toast('已选择素材：' + f.name, 'ok');
      } else if (wz.step === 1) {
        var reader = new FileReader();
        reader.onload = function () {
          try {
            wz.imported = F.parseAny(f.name, String(reader.result || ''));
            wz.lyricMode = 'import';
            renderWizardStep(mask);
            ui.toast('已解析 ' + wz.imported.length + ' 条歌词', 'ok');
          } catch (err) { ui.toast('歌词解析失败：' + err.message, 'err'); }
        };
        reader.readAsText(f, 'utf-8');
      }
    });
    // 输入框在后续步骤才渲染，用事件委托确保任意时刻输入都能捕获
    mask.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'wzLyrics') wz.lyricText = e.target.value;
    });
    var wm = $('#wzModel', mask);
    if (wm) wm.addEventListener('change', function () { asrState.model = this.value; });
    return mask;
  }

  function handleWizardCard(mask, card) {
    var key = card.dataset.card;
    if (wz.step === 0) {
      var input = $('#wzFile', mask);
      input.accept = key === 'audio' ? 'audio/*,.mp3,.wav,.m4a,.flac,.aac' : 'video/*,.mp4,.mov,.webm,.mkv,.m4v';
      input.value = ''; input.click();
    } else if (wz.step === 1) {
      if (key === 'import') { var inp = $('#wzFile', mask); inp.accept = '.ass,.ssa,.srt,.vtt,.lrc,.ksc,.ttml,.xml,.json'; inp.value = ''; inp.click(); }
      else { wz.lyricMode = key; renderWizardStep(mask); }
    } else if (wz.step === 2) {
      wz.style = key; renderWizardStep(mask);
    }
  }
  function handleWizardAction(mask, act) {
    if (act === 'asrStart') { startWizardASR(mask); return; }
    if (act === 'prev') { wz.step = Math.max(0, wz.step - 1); renderWizardStep(mask); return; }
    if (act === 'skip') { close(mask); ui.newProject(); ui.toast('已创建空白工程，可在左侧「媒体」面板随时载入素材', 'ok'); return; }
    if (act === 'next') {
      if (wz.step < 3) { wz.step++; renderWizardStep(mask); return; }
      finishWizard(mask);
    }
  }
  function startWizardASR(mask) {
    if (!ABS.ASR.ready()) {
      ui.toast('请关闭程序，改为双击「启动工作站.bat」运行后使用 AI 识别', 'err');
      return;
    }
    if (!wz.file) { ui.toast('请先在第 1 步选择音频或视频', 'warn'); return; }
    var sel = $('#wzModel', mask);
    asrState.model = sel ? sel.value : 'base';
    asrState.busy = true;
    asrState.progress = 0;
    asrState.msg = '正在检查模型文件…';
    renderWizardStep(mask);
    // 先探测 ONNX 权重能否被当前服务提供。预览面板的静态服务对大文件返回 404，
    // 会在加载阶段永远卡住；这里提前拦截并给出明确指引。
    ABS.ASR.probeWeights(asrState.model).then(function (ok) {
      if (!ok) throw new Error('当前预览环境无法加载模型文件（大文件被拦截）。请关闭预览，双击「启动工作站.bat」打开程序后再识别。');
      asrState.msg = '载入本地模型…';
      renderWizardStep(mask);
      return ABS.ASR.transcribe(wz.file, {
        model: asrState.model,
        language: 'chinese',
        onProgress: function (pct, label) {
          asrState.progress = Math.max(0, Math.min(100, pct || 0));
          asrState.msg = label || '正在识别';
          var bar = $('.wz-asr-bar i', mask), msg = $('.wz-asr-msg', mask);
          if (bar) bar.style.width = asrState.progress + '%';
          if (msg) msg.textContent = asrState.progress + '% · ' + asrState.msg;
        }
      });
    }).then(function (result) {
      asrState.busy = false;
      asrState.result = result;
      asrState.progress = 100;
      asrState.msg = '识别完成，共 ' + result.subtitles.length + ' 行';
      renderWizardStep(mask);
      ui.toast('本地识别完成：' + result.subtitles.length + ' 行词级字幕', 'ok');
    }).catch(function (err) {
      asrState.busy = false;
      asrState.progress = 0;
      asrState.msg = '识别失败：' + (err && err.message ? err.message : err);
      renderWizardStep(mask);
      ui.toast('识别失败：' + asrState.msg, 'err');
    });
  }

  function finishWizard(mask) {
    var p = ui.P();
    if (wz.file) ui.loadMediaFile(wz.file);
    if (wz.imported.length) {
      p.subtitles = wz.imported.map(function (s) { return U.deepClone(s); });
      p.duration = Math.max(p.duration, p.subtitles[p.subtitles.length - 1].end + 3);
    } else if (asrState.result && asrState.result.subtitles.length) {
      p.subtitles = asrState.result.subtitles.map(function (s) { return U.deepClone(s); });
      p.duration = Math.max(p.duration, asrState.result.duration || 0);
      p.style.kind = 'karaoke';
    } else if (wz.lyricMode === 'paste' && wz.lyricText.trim()) {
      var lines = wz.lyricText.split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      var dur = Math.max(10, p.duration || 30), step = dur / Math.max(1, lines.length);
      p.subtitles = lines.map(function (t, i) { return ABS.newSubtitle(i * step, (i + 1) * step - 0.08, t); });
    }
    var patch = {
      ktv: { kind: 'karaoke', primary: '#ffffff', secondary: '#35c8ff', outlineWidth: 3.5, karaokeMode: 'sweep', fontSize: 64 },
      mv: { kind: 'karaoke', primary: '#ffffff', secondary: '#ff5fa2', outlineWidth: 3, karaokeMode: 'glow', fontSize: 66, shadowBlur: 14 },
      dialogue: { kind: 'normal', primary: '#f2f5f9', secondary: '#f2f5f9', outlineWidth: 2, fontSize: 48, backAlpha: 35, marginV: 48 }
    }[wz.style];
    if (patch) Object.assign(p.style, patch);
    p.name = wz.file ? wz.file.name.replace(/\.[^.]+$/, '') : p.name;
    ui.commit('向导创建完成');
    close(mask);
    ui.toast('项目已创建：' + p.name + ' · ' + p.subtitles.length + ' 行歌词', 'ok');
  }

  function renderWizardStep(mask) {
    var body = $('#wzBody', mask), note = $('#wzNote', mask), html = '';
    $$('.wz-steps button', mask).forEach(function (b) {
      var i = Number(b.dataset.step);
      b.classList.toggle('is-active', i === wz.step);
      b.classList.toggle('is-done', i < wz.step);
    });
    if (wz.step === 0) {
      html = '<h3>先放一首音乐，或一段视频</h3>' +
        '<div class="wz-grid">' +
        wzCard('audio', '⇪', '导入音频', 'MP3 / WAV / M4A / FLAC', wz.kind === 'audio') +
        wzCard('video', '▣', '导入视频', 'MP4 / MOV / WebM / MKV', wz.kind === 'video') +
        '</div>' +
        (wz.file ? '<div class="wz-selected">✓ 已选择：<b>' + esc(wz.file.name) + '</b> · ' + (wz.file.size / 1048576).toFixed(2) + ' MB</div>' : '');
      note.textContent = wz.file ? '素材已就绪，下一步选择歌词来源' : '也可以跳过，之后在「媒体」面板载入';
    } else if (wz.step === 1) {
      html = '<h3>歌词从哪里来？</h3>' +
        '<div class="wz-grid three">' +
        wzCard('ai', '✧', 'AI 识别', '本地语音识别（需模型）', wz.lyricMode === 'ai') +
        wzCard('paste', '✎', '粘贴歌词', '直接从剪贴板录入', wz.lyricMode === 'paste') +
        wzCard('import', '⇩', '导入 ASS / SRT', '兼容 VTT / LRC / KSC / TTML', wz.lyricMode === 'import') +
        '</div>';
      if (wz.lyricMode === 'ai') {
        var A = ABS.ASR;
        var modelOpts = '';
        Object.keys(A.MODELS).forEach(function (k) {
          modelOpts += '<option value="' + k + '"' + (k === asrState.model ? ' selected' : '') + '>' +
            esc(A.MODELS[k].name + ' · ' + A.MODELS[k].size + ' · ' + A.MODELS[k].note) + '</option>';
        });
        html += '<div class="wz-asr">' +
          '<div class="wz-asr-row"><label>识别模型</label><select id="wzModel">' + modelOpts + '</select>' +
          '<button class="btn btn-primary" data-wz="asrStart"' + (asrState.busy || !wz.file ? ' disabled' : '') + '>' +
          (asrState.busy ? '识别中…' : (asrState.result ? '重新识别' : '开始本地识别')) + '</button></div>' +
          '<div class="wz-asr-bar"><i style="width:' + asrState.progress + '%"></i></div>' +
          '<div class="wz-asr-msg">' + esc(asrState.msg || (!wz.file ? '请先返回第 1 步选择音频或视频素材' :
            (A.ready() ? '模型与运行时全部本地载入 · 不联网 · 首次载入约需数十秒' : '请通过「启动工作站.bat」打开，才能使用本地语音识别')) ) + '</div>' +
          (asrState.result ? '<div class="wz-asr-result">✓ 已识别 ' + asrState.result.subtitles.length + ' 行 · ' +
            esc(asrState.result.text.slice(0, 120)) + '</div>' : '') +
          '</div>';
      }
      if (wz.lyricMode === 'paste') {
        html += '<textarea id="wzLyrics" class="wz-lyrics" rows="6" placeholder="每行一句歌词，例如：\n我在等待一个答案\n风吹过窗外的夜晚">' + esc(wz.lyricText) + '</textarea>';
      }
      if (wz.imported.length) html += '<div class="wz-selected">✓ 已解析 ' + wz.imported.length + ' 行歌词，点击「下一步」继续</div>';
      note.textContent = '内部统一为词级 JSON，所有格式可互相转换';
    } else if (wz.step === 2) {
      html = '<h3>选一个起始风格</h3>' +
        '<div class="wz-grid three">' +
        wzCard('ktv', '<span class="wz-big">唱</span>', '经典KTV', '白字 · 青蓝扫色', wz.style === 'ktv') +
        wzCard('mv', '<span class="wz-big">MV</span>', 'MV 花字', '发光扫色 · 强调节奏', wz.style === 'mv') +
        wzCard('dialogue', '<span class="wz-big">对白</span>', '影视对白', '半透明底 · 克制排版', wz.style === 'dialogue') +
        '</div><div class="wz-tip">风格仅作为起点，全部参数可在右侧「样式 / 花字 / 位置」里继续修改。</div>';
      note.textContent = '可在编辑器中随时更换预设';
    } else {
      html = '<h3>准备就绪</h3><div class="wz-summary">' +
        '<div><span>音频 / 视频</span><b>' + esc(wz.file ? wz.file.name : '未选择（可稍后载入）') + '</b></div>' +
        '<div><span>歌词来源</span><b>' + (wz.lyricMode === 'ai'
          ? (asrState.result ? '本地 AI 识别 · ' + asrState.result.subtitles.length + ' 行' : '本地 AI 识别（未执行）')
          : ({ paste: '粘贴歌词', import: '导入字幕文件' }[wz.lyricMode] || '空白工程')) + '</b></div>' +
        '<div><span>风格</span><b>' + ({ ktv: '经典KTV', mv: 'MV 花字', dialogue: '影视对白' }[wz.style] || '默认') + '</b></div>' +
        '</div><div class="wz-tip">点击「开始创作」后，你已选择的所有选项会一次配齐，全部选项都可编辑。</div>';
      $('[data-wz="next"]', mask).textContent = '开始创作';
      note.textContent = '点击开始创作以应用全部设置';
    }
    if (wz.step < 3) $('[data-wz="next"]', mask).textContent = '下一步 →';
    body.innerHTML = html;
  }
  function wzCard(key, icon, title, desc, selected) {
    return '<button class="wz-card' + (selected ? ' is-selected' : '') + '" data-card="' + key + '">' +
      '<span class="wz-ico">' + icon + '</span><strong>' + esc(title) + '</strong><small>' + esc(desc) + '</small>' +
      (selected ? '<span class="wz-check">✓</span>' : '') + '</button>';
  }

  /* =========================================================
     二、导出中心
     ========================================================= */
  var CATEGORIES = [
    {
      id: 'short', name: '短视频创作者', desc: 'SRT / VTT / 烧录 MP4',
      items: [
        { key: 'srt', name: 'SRT', badge: '通用', desc: '剪辑软件、短视频平台广泛支持' },
        { key: 'vtt', name: 'WebVTT', badge: '网页', desc: 'H5 播放器原生字幕格式' },
        { key: 'burn', name: '烧录 MP4', badge: '成片', desc: '字幕直接压进画面，拿到即可发布' }
      ]
    },
    {
      id: 'ktv', name: '卡拉OK / MV', desc: 'ASS 主力 / LRC / KSC / 绿幕',
      items: [
        { key: 'ass', name: 'ASS', badge: '主力', desc: '词级扫色动画，Aegisub / OBS / 播放器通用' },
        { key: 'lrc', name: 'LRC', badge: '歌词', desc: '音乐播放器同步歌词' },
        { key: 'ksc', name: 'KSC 兼容', badge: '兼容', desc: '卡拉OK 词级分隔格式' },
        { key: 'green', name: '绿幕 MP4', badge: '合成', desc: '纯绿底字幕视频，供剪辑软件抠像合成' }
      ]
    },
    {
      id: 'broadcast', name: '流媒体 / 广电', desc: 'TTML / IMSC / H5 词级 JSON',
      items: [
        { key: 'ttml', name: 'TTML / IMSC', badge: '广电', desc: 'EBU-TT / IMSC1 兼容时间文本' },
        { key: 'bundle', name: 'WebVTT + 词级 JSON', badge: 'H5', desc: '给前端 JS 做逐字高亮动画的完整素材包' }
      ]
    },
    {
      id: 'project', name: '工程与协作', desc: '可再次编辑 / 数据交换',
      items: [
        { key: 'project', name: '工程文件', badge: '备份', desc: '保留样式、逐字时序与全部设置' },
        { key: 'words', name: '词级 JSON', badge: '内核', desc: '统一中间格式，便于系统间交换' }
      ]
    }
  ];

  function openExportCenter() {
    ui = ui || ABS.ui;
    var mask = document.createElement('div');
    mask.className = 'modal-mask ex-mask';
    mask.innerHTML =
      '<div class="ex" role="dialog" aria-modal="true">' +
      '  <div class="ex-head"><div><h2>导出中心</h2><p>统一词级 JSON 内核 → 多格式交付</p></div><button class="icon-btn" data-close>×</button></div>' +
      '  <div class="ex-body"><div class="ex-cats" id="exCats"></div><div class="ex-items" id="exItems"></div></div>' +
      '  <div class="ex-foot"><span id="exProbe"></span><button class="btn" data-close>关闭</button></div>' +
      '</div>';
    host().appendChild(mask);
    var cat = 'short';
    var probe = ABS.Encoder.probe();
    $('#exProbe', mask).textContent = '本机视频编码：' + probe.codecName() + (probe.available ? '' : '（当前浏览器不支持录制，文字格式不受影响）');
    function drawCats() {
      $('#exCats', mask).innerHTML = CATEGORIES.map(function (c) {
        return '<button class="ex-cat' + (c.id === cat ? ' is-active' : '') + '" data-excat="' + c.id + '"><b>' + esc(c.name) + '</b><small>' + esc(c.desc) + '</small></button>';
      }).join('');
    }
    function drawItems() {
      var c = CATEGORIES.find(function (x) { return x.id === cat; });
      $('#exItems', mask).innerHTML = '<h3>' + esc(c.name) + '</h3><div class="ex-grid">' + c.items.map(function (it) {
        return '<button class="ex-item" data-exitem="' + it.key + '"><span class="ex-badge">' + esc(it.badge) + '</span><b>' + esc(it.name) + '</b><small>' + esc(it.desc) + '</small></button>';
      }).join('') + '</div>';
    }
    drawCats(); drawItems();
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.hasAttribute('data-close')) { close(mask); return; }
      var c = e.target.closest('[data-excat]');
      if (c) { cat = c.dataset.excat; drawCats(); drawItems(); return; }
      var it = e.target.closest('[data-exitem]');
      if (it) { runExport(mask, it.dataset.exitem); }
    });
  }

  function runExport(mask, key) {
    var p = ui.P();
    if (key === 'burn' || key === 'green') { close(mask); openEncodeDialog(key === 'green' ? 'green' : 'burn'); return; }
    if (key === 'bundle') {
      ui.download('subtitles.vtt', F.exporters.vtt(p), 'text/vtt;charset=utf-8');
      ui.download('words.json', F.exporters.words(p), 'application/json;charset=utf-8');
      ui.modal('H5 前端高亮素材包', '<p>已下载 <code>subtitles.vtt</code> 与 <code>words.json</code>。下面是最小前端 JS 示例，用 <code>video.currentTime</code> 驱动逐字高亮：</p>' +
        '<pre class="code-block">' + esc(F.h5Snippet()) + '</pre>');
      return;
    }
    var ex = F.exporters[key];
    if (!ex) return;
    var name = (p.name || '字幕').replace(/[\\/:*?"<>|]/g, '_') + '.' + ex.ext;
    if (ui.download(name, ex.run(p), ex.mime || 'text/plain;charset=utf-8')) ui.toast('已导出 ' + ex.name + '：' + name, 'ok');
  }

  function openEncodeDialog(mode) {
    var p = ui.P(), probe = ABS.Encoder.probe();
    var mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML =
      '<div class="modal" role="dialog" aria-modal="true"><div class="modal-head">' +
      (mode === 'green' ? '导出绿幕 MP4' : '导出烧录 MP4') + '<button class="icon-btn" data-close>×</button></div>' +
      '<div class="modal-body">' +
      '<p>' + (mode === 'green' ? '生成纯绿底 + 字幕的视频，导入剪辑软件后用色度键抠像叠加。' : '将字幕直接压入画面，导出后即可发布，无需播放器外挂字幕。') + '</p>' +
      '<div class="enc-info"><div><span>画布</span><b>' + esc(p.settings.resolution) + '</b></div><div><span>时长</span><b>' + U.fmtTime(p.duration) + '</b></div>' +
      '<div><span>编码</span><b>' + probe.codecName() + '</b></div><div><span>字幕行</span><b>' + p.subtitles.length + '</b></div></div>' +
      '<div class="enc-progress"><div class="enc-bar" id="encBar"></div></div><p class="enc-status" id="encStatus">准备就绪</p>' +
      '<div class="wz-tip">录制为实时渲染，耗时约等于视频时长。导出时请勿切换或最小化标签页。</div>' +
      '</div><div class="modal-foot"><button class="btn" data-close>取消</button><button class="btn btn-primary" id="encStart">开始导出</button></div></div>';
    host().appendChild(mask);
    mask.addEventListener('click', function (e) {
      if (e.target === mask || e.target.hasAttribute('data-close')) {
        if (mask.__job) mask.__job.cancel();
        close(mask);
      }
    });
    $('#encStart', mask).addEventListener('click', function () {
      if (!probe.available) { ui.toast('当前浏览器不支持画布录制，请使用 Chrome / Edge', 'err'); return; }
      this.disabled = true;
      var bar = $('#encBar', mask), st = $('#encStatus', mask);
      var job = ABS.Encoder.record({
        project: p, mode: mode, video: document.getElementById('mediaVideo'), duration: p.duration,
        onProgress: function (pct, t) { bar.style.width = (pct * 100).toFixed(1) + '%'; st.textContent = '正在渲染 ' + U.fmtShort(t) + ' / ' + U.fmtShort(p.duration); }
      });
      mask.__job = job;
      job.then(function (r) {
        if (r) { st.textContent = '导出完成：' + r.name + ' · ' + (r.size / 1048576).toFixed(1) + ' MB'; ui.toast('MP4 导出完成', 'ok'); }
        else st.textContent = '已取消';
        $('#encStart', mask).disabled = false;
      }).catch(function (e) { st.textContent = '导出失败：' + e.message; ui.toast('导出失败：' + e.message, 'err'); $('#encStart', mask).disabled = false; });
    });
  }

  /* =========================================================
     三、已载入媒体的本地 AI 识别
     ========================================================= */
  function openASR() {
    ui = ui || ABS.ui;
    var st = ui.state;
    if (!ABS.ASR.ready()) {
      ui.toast('请关闭程序，改为双击「启动工作站.bat」运行后使用 AI 识别', 'err');
      return;
    }
    var file = st.mediaFile;
    if (!file) { ui.toast('请先在「媒体」面板载入音频或视频', 'warn'); return; }
    var mask = ui.modal('本地 AI 语音识别',
      '<p>使用内置 Whisper 模型在电脑上完成识别，不上传音频、不访问网络。结果将带词级时间戳写入当前工程。</p>' +
      '<div class="wz-asr-row"><label>识别模型</label><select id="asrModel">' +
      Object.keys(ABS.ASR.MODELS).map(function (k) {
        return '<option value="' + k + '"' + (k === 'base' ? ' selected' : '') + '>' +
          esc(ABS.ASR.MODELS[k].name + ' · ' + ABS.ASR.MODELS[k].size + ' · ' + ABS.ASR.MODELS[k].note) + '</option>';
      }).join('') + '</select></div>' +
      '<div class="wz-asr-row"><label>语言</label><select id="asrLang">' +
      '<option value="chinese">中文</option><option value="english">英语</option><option value="japanese">日语</option>' +
      '<option value="">自动检测</option></select></div>' +
      '<div class="wz-asr-bar"><i id="asrBar"></i></div><div class="wz-asr-msg" id="asrStatus">等待开始</div>',
      '<button class="btn" data-close>取消</button><button class="btn btn-primary" id="asrGo">开始识别</button>');
    $('#asrGo', mask).addEventListener('click', function () {
      var btn = this;
      btn.disabled = true;
      var bar = $('#asrBar', mask), status = $('#asrStatus', mask);
      var modelKey = $('#asrModel', mask).value;
      status.textContent = '正在检查模型文件…';
      ABS.ASR.probeWeights(modelKey).then(function (ok) {
        if (!ok) throw new Error('当前预览环境无法加载模型文件（大文件被拦截）。请关闭预览，双击「启动工作站.bat」打开程序后再识别。');
        status.textContent = '载入本地模型…';
        return ABS.ASR.transcribe(file, {
          model: modelKey,
          language: $('#asrLang', mask).value,
          onProgress: function (pct, label) {
            bar.style.width = (pct || 0) + '%';
            status.textContent = (pct || 0) + '% · ' + (label || '');
          }
        });
      }).then(function (result) {
        var p = ui.P();
        p.subtitles = result.subtitles.map(function (s) { return U.deepClone(s); });
        p.duration = Math.max(p.duration || 0, result.duration || 0);
        p.style.kind = 'karaoke';
        ui.commit('AI 识别完成 · ' + result.subtitles.length + ' 行');
        ui.toast('识别完成：' + result.subtitles.length + ' 行词级字幕', 'ok');
        close(mask);
      }).catch(function (err) {
        status.textContent = '失败：' + (err && err.message ? err.message : err);
        btn.disabled = false;
        ui.toast('识别失败：' + (err && err.message ? err.message : err), 'err');
      });
    });
  }

  ABS.Pro = { openWizard: openWizard, openExportCenter: openExportCenter, openASR: openASR };

})(window);
