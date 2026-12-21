/* ============================================================
   main.js — 顶层菜单 / 模式切换 / 全局快捷键 / 面板控制
   ============================================================ */
(function (global) {
  'use strict';

  var ABS = global.ABS;
  var ui = null;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var SHORTCUTS = [
    ['空格', '播放 / 暂停'], ['← / →', '上一条 / 下一条字幕'],
    ['Shift + ← / →', '后退 / 前进 1 秒'], ['Enter', '逐字打点（卡拉OK）'],
    ['Ctrl + N', '新建工程'], ['Ctrl + O', '打开工程 / 导入字幕'],
    ['Ctrl + S', '保存工程文件'], ['Ctrl + Z / Y', '撤销 / 重做'],
    ['Ctrl + D', '复制当前字幕'], ['Insert', '添加字幕'],
    ['Delete', '删除当前字幕'], ['Ctrl + 滚轮', '时间轴缩放'],
    ['Esc', '关闭菜单 / 弹窗']
  ];

  function isTyping(e) {
    var t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  function bindMenus() {
    $$('.menu-trigger').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var menu = btn.parentElement, was = menu.classList.contains('is-open');
        $$('.menu').forEach(function (m) { m.classList.remove('is-open'); });
        if (!was) menu.classList.add('is-open');
      });
    });
    document.addEventListener('click', function (e) {
      if (!e.target.closest('.menu')) $$('.menu').forEach(function (m) { m.classList.remove('is-open'); });
    });
    $$('.dropdown button[data-act]').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        $$('.menu').forEach(function (m) { m.classList.remove('is-open'); });
        action(btn.dataset.act);
      });
    });
  }

  function action(act) {
    var p = ui.P();
    switch (act) {
      case 'new': ABS.Pro.openWizard(); break;
      case 'open': ui.openPicker('.absub.json,.json,.ass,.ssa,.srt,.vtt,.lrc,.ksc,.ttml,.xml'); break;
      case 'import': ui.openPicker('.ass,.ssa,.srt,.vtt,.lrc,.ksc,.ttml,.xml,.json'); break;
      case 'exportCenter': ABS.Pro.openExportCenter(); break;
      case 'exportAss': ui.exportAss(); break;
      case 'exportSrt': ui.exportSrt(); break;
      case 'saveLocal': ui.saveToLocal(); break;
      case 'exportProject': ui.exportProject(); break;
      case 'reset': ui.clearProject(); break;
      case 'undo': ui.undo(); break;
      case 'redo': ui.redo(); break;
      case 'addSub': ui.addSub(); break;
      case 'duplicate': if (ui.selected()) ui.duplicateSub(ui.selected().id); else ui.toast('请先选中一条字幕', 'warn'); break;
      case 'delete': if (ui.selected()) ui.deleteSub(ui.selected().id); else ui.toast('请先选中一条字幕', 'warn'); break;
      case 'selectAll': if (p.subtitles.length) { ui.selectSub(p.subtitles[0].id, false); ui.toast('已选中第一条字幕；按住 Shift 点击列表可批量查看', 'ok'); } break;
      case 'toggleLeft': togglePanel('left'); break;
      case 'toggleRight': togglePanel('right'); break;
      case 'toggleTimeline': toggleTimeline(); break;
      case 'zoomFit':
        p.settings.zoom = Math.max(2, Math.min(120, Math.floor(($('#tracksViewport').clientWidth - 60) / Math.max(5, p.subtitles.length ? p.subtitles[p.subtitles.length - 1].end : 10))));
        ui.commit('时间轴已适配全部'); break;
      case 'zoomIn': p.settings.zoom = ABS.util.clamp(p.settings.zoom * 1.3, 2, 120); ui.commit('时间轴已放大'); break;
      case 'zoomOut': p.settings.zoom = ABS.util.clamp(p.settings.zoom / 1.3, 2, 120); ui.commit('时间轴已缩小'); break;
      case 'shortcuts': showShortcuts(); break;
      case 'guide': showGuide(); break;
      case 'about': showAbout(); break;
      default: break;
    }
  }

  function togglePanel(which) {
    var panel = which === 'left' ? $('#leftPanel') : $('#rightPanel');
    var reopen = which === 'left' ? $('#leftReopen') : $('#rightReopen');
    panel.hidden = !panel.hidden;
    reopen.hidden = !panel.hidden;
  }
  function initPanels() {
    $('#leftReopen').addEventListener('click', function () { togglePanel('left'); });
    $('#rightReopen').addEventListener('click', function () { togglePanel('right'); });
    $('#btnCollapseLeft').addEventListener('click', function () { togglePanel('left'); });
    $('#btnCollapseRight').addEventListener('click', function () { togglePanel('right'); });
  }
  function toggleTimeline() {
    var t = $('#timeline'), r = $('#timelineReopen');
    t.classList.toggle('is-collapsed'); r.hidden = !t.classList.contains('is-collapsed');
  }

  function bindModes() {
    $$('.mode-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('.mode-btn').forEach(function (x) { x.classList.toggle('is-active', x === b); });
        ui.setMode(b.dataset.mode);
        var messages = {
          karaoke: '卡拉OK模式：使用「逐字打点」按 Enter 记录每个字的起始时刻，导出 ASS 即带扫色动画。',
          media: '媒体制作模式：检查读速与排版，可为每条字幕填写说话人后导出 SRT / ASS。',
          live: '实时直播模式：点击「输出窗口」，把弹出的窗口作为 OBS 浏览器源即可获得透明外挂字幕。'
        };
        ui.toast(messages[b.dataset.mode], 'ok');
      });
    });
    // 恢复工程时同步模式按钮
    var observer = setInterval(function () {
      var m = ui.P() && ui.P().mode;
      if (m) {
        $$('.mode-btn').forEach(function (x) { x.classList.toggle('is-active', x.dataset.mode === m); });
        clearInterval(observer);
      }
    }, 60);
  }

  function bindKeys() {
    document.addEventListener('keydown', function (e) {
      var typing = isTyping(e), ctrl = e.ctrlKey || e.metaKey;
      if (e.key === 'Escape') {
        $$('.menu').forEach(function (m) { m.classList.remove('is-open'); });
        var mask = $('.modal-mask'); if (mask) mask.remove();
        return;
      }
      if (ctrl) {
        var k = e.key.toLowerCase();
        if (k === 'n') { e.preventDefault(); ABS.Pro.openWizard(); return; }
        if (k === 'e') { e.preventDefault(); ABS.Pro.openExportCenter(); return; }
        if (k === 'o') { e.preventDefault(); ui.openPicker('.absub.json,.json,.ass,.ssa,.srt,.vtt,.lrc,.ksc,.ttml,.xml'); return; }
        if (k === 's') { e.preventDefault(); ui.saveToLocal(); return; }
        if (k === 'z') { e.preventDefault(); e.shiftKey ? ui.redo() : ui.undo(); return; }
        if (k === 'y') { e.preventDefault(); ui.redo(); return; }
        if (k === 'd' && ui.selected()) { e.preventDefault(); ui.duplicateSub(ui.selected().id); return; }
        return;
      }
      if (typing) return;
      if (e.code === 'Space') { e.preventDefault(); ui.toggle(); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); if (e.shiftKey) ui.seek(ui.state.time - 1); else step(-1); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); if (e.shiftKey) ui.seek(ui.state.time + 1); else step(1); return; }
      if (e.key === 'Enter') { e.preventDefault(); if (ui.P().mode === 'karaoke') ui.tapTime(); else ui.toggle(); return; }
      if (e.key === 'Insert') { e.preventDefault(); ui.addSub(); return; }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (ui.selected()) ui.deleteSub(ui.selected().id); return; }
    });
  }
  function step(dir) {
    var subs = ui.P().subtitles, t = ui.state.time;
    if (dir < 0) {
      var prev = subs.filter(function (s) { return s.start < t - 0.15; });
      ui.seek(prev.length ? prev[prev.length - 1].start : 0);
    } else {
      var next = subs.filter(function (s) { return s.start > t + 0.05; });
      if (next.length) ui.seek(next[0].start);
    }
  }

  function showShortcuts() {
    var rows = SHORTCUTS.map(function (x) {
      return '<div><span>' + x[1] + '</span><kbd>' + x[0] + '</kbd></div>';
    }).join('');
    ui.modal('快捷键一览', '<div class="shortcut-grid">' + rows + '</div>');
  }
  function showGuide() {
    ui.modal('使用指南', '' +
      '<h3>1 · 卡拉OK模式（扫色字幕）</h3>' +
      '<p>导入带 <code>{\\k}</code> 标签的 ASS，或导入 SRT / 手打文字；选中一行后打开「逐字打点」，播放歌曲并在每个字开始时按 <code>Enter</code>。导出 ASS 后即可在 Aegisub、OBS、KTV 播放器或支持 ASS 的播放器中显示扫色效果。</p>' +
      '<h3>2 · 媒体制作模式（成片交付）</h3>' +
      '<p>载入音视频作为时间参考；在左侧列表中直接编辑起止时间与文本，右侧「高级」查看读速统计，标 ⚠ 的行表示字数偏多或时长过短。导出中心提供 SRT / WebVTT / 烧录 MP4，以及 TTML / IMSC、词级 JSON 等格式。</p>' +
      '<h3>3 · 实时直播模式（外挂字幕）</h3>' +
      '<p>点击右上角「输出窗口」。将弹出的窗口设为 OBS 的「浏览器」来源，勾选本地文件并指向本目录下的 <code>output.html</code>。主界面输入或修改字幕后，输出画面会低延迟同步；输出窗口背景默认透明。</p>' +
      '<h3>4 · 统一词级 JSON 内核</h3>' +
      '<p>所有格式都先归一化为 <code>words.json</code>（每行含 words:[{text,start,end}]），再转换成目标格式。可在导出中心输出「WebVTT + 词级 JSON」素材包，直接给前端 JS 做逐字高亮动画。</p>' +
      '<h3>5 · 本地 AI 语音识别</h3>' +
      '<p>新建项目向导里选「AI 识别」，或载入媒体后点顶部「AI 识别」。内置 Whisper Base 量化模型与 ONNX WASM 运行时，全部文件在本目录内，识别过程不联网、不上传音频。识别结果自带词级时间戳，可直接做逐字扫色。首次载入模型约需数十秒。</p>' +
      '<h3>6 · 启动方式（重要）</h3>' +
      '<p>要使用 AI 识别，请双击 <code>启动工作站.bat</code>（Windows 自带 PowerShell 起本机临时服务，无需安装）。浏览器禁止从 <code>file://</code> 加载 WASM 模型，因此直接双击 <code>index.html</code> 时仅 AI 识别不可用，其余字幕编辑、格式转换、MP4 导出功能照常可用。</p>' +
      '<h3>7 · 拷贝与迁移</h3>' +
      '<p>整个目录可直接复制到任意磁盘或电脑。需要 AI 识别时运行 <code>启动工作站.bat</code>；不需要时可双击 <code>index.html</code>。无需安装、无需联网、无需构建。<code>Ctrl+S</code> 保存到本机（首页「最近工程」可打开，媒体会自动缓存在本机以便重新打开时有声音）；「导出工程文件」才下载 <code>.json</code> 到下载目录，用于备份或迁移。</p>');
  }
  function showAbout() {
    ui.modal('关于 AbuSubtitle Studio', '' +
      '<p><b>AbuSubtitle Studio</b> — 面向字幕制作与直播的离线工作站。</p>' +
      '<ul><li>三种工作模式：卡拉OK / 媒体制作 / 实时直播</li><li>逐字时序与三种扫色渲染方式</li><li>ASS / SRT 双向导入导出</li><li>本地自动保存 + 工程文件备份</li><li>透明输出窗口，可作为 OBS 浏览器源</li></ul>' +
      '<p>版本 1.1 · 内置离线语音识别 · 纯本地运行 · 无网络请求 · 数据只保存在你的电脑上。</p>');
  }

  function boot() {
    ui = ABS.ui;
    // 最后一道防线：任何未捕获异常都只影响当前操作，不阻断整个工作站
    global.addEventListener('error', function (e) {
      var msg = (e && e.message) || '未知错误';
      var bar = document.getElementById('statusText');
      if (bar) bar.textContent = '运行提示：' + msg;
      if (ui) ui.toast('操作未完成：' + msg, 'err');
    });
    global.addEventListener('unhandledrejection', function (e) {
      var msg = (e && e.reason && e.reason.message) || '异步操作失败';
      if (ui) ui.toast('异步提示：' + msg, 'warn');
    });
    ui.init();
    bindMenus();
    bindModes();
    bindKeys();
    initPanels();
    document.getElementById('btnNewProject').addEventListener('click', function () { ABS.Pro.openWizard(); });
    document.getElementById('btnExport').addEventListener('click', function () { ABS.Pro.openExportCenter(); });
    document.getElementById('btnASR').addEventListener('click', function () { ABS.Pro.openASR(); });

    // 首页深链：#help 打开帮助；?new=1 打开新建向导；?template=ktv|mv|dialogue 套用模板
    if (global.location.hash === '#help') setTimeout(showGuide, 120);
    try {
      var params = new URLSearchParams(global.location.search);
      if (params.get('new') === '1') setTimeout(function () { ABS.Pro.openWizard(); }, 120);
      var template = params.get('template');
      if (template === 'ktv' || template === 'mv') ui.setMode('karaoke');
      else if (template === 'dialogue') ui.setMode('media');
    } catch (e) { }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})(window);
