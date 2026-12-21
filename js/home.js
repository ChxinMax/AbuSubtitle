/* ============================================================
   home.js — 落地页逻辑：主题 / 最近工程 / 模板入口
   依赖：core.js（ABS.Store / ABS.newProject）
   ============================================================ */
(function (global) {
  'use strict';

  var ABS = global.ABS;
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var THEME_KEY = 'abusub.home.theme';

  var TEMPLATES = [
    { key: 'ktv', tag: '唱', cls: '', name: '经典 KTV', desc: '白字 · 青蓝扫色', style: 'ktv' },
    { key: 'mv', tag: 'MV', cls: 'mv', name: 'MV 花字', desc: '发光扫色 · 强调节奏', style: 'mv' },
    { key: 'dialogue', tag: '演', cls: 'dialogue', name: '影视对白', desc: '半透明底 · 克制排版', style: 'dialogue' }
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 主题 ---------- */
  function setTheme(t) {
    document.body.setAttribute('data-theme', t);
    try { global.localStorage.setItem(THEME_KEY, t); } catch (e) { }
  }
  function initTheme() {
    var saved = 'dark';
    try { saved = global.localStorage.getItem(THEME_KEY) || 'dark'; } catch (e) { }
    setTheme(saved === 'light' ? 'light' : 'dark');
    var btn = $('#themeToggle');
    if (btn) btn.addEventListener('click', function () {
      setTheme(document.body.getAttribute('data-theme') === 'light' ? 'dark' : 'light');
    });
  }

  /* ---------- 最近工程 / 模板 ---------- */
  function readCurrent() {
    if (!ABS || !ABS.Store) return null;
    try {
      var p = ABS.Store.load();
      return p && p.subtitles && p.subtitles.length ? p : null;
    } catch (e) { return null; }
  }

  function renderProjects() {
    var grid = $('#projGrid');
    if (!grid) return;
    var p = readCurrent();
    var html = '';

    // 有真实工程时，第一张卡片显示它；否则三张都是模板（与参考图一致）
    if (p) {
      var kind = p.style && p.style.kind ? p.style.kind : 'karaoke';
      var tag = kind === 'live' ? '播' : (kind === 'media' ? '演' : '唱');
      var cls = kind === 'media' ? 'dialogue' : '';
      html += '<a class="proj-card" href="index.html">' +
        '<span class="proj-tag ' + cls + '">' + tag + '</span>' +
        '<span class="proj-info"><span class="proj-name">' + esc(p.name || '未命名工程') + '</span>' +
        '<span class="proj-meta">' + p.subtitles.length + ' 行字幕</span></span></a>';
    }

    TEMPLATES.forEach(function (t) {
      html += '<a class="proj-card" href="index.html?template=' + t.key + '" data-tpl="' + t.key + '">' +
        '<span class="proj-tag ' + t.cls + '">' + esc(t.tag) + '</span>' +
        '<span class="proj-info"><span class="proj-name">' + esc(t.name) + '</span>' +
        '<span class="proj-meta">' + esc(t.desc) + '</span></span></a>';
    });

    grid.innerHTML = html;
    grid.addEventListener('click', function (e) {
      var a = e.target.closest('[data-tpl]');
      if (!a || !ABS || !ABS.Store) return; // 让深链自行跳转
      var t = TEMPLATES.filter(function (x) { return x.key === a.getAttribute('data-tpl'); })[0];
      if (!t) return;
      var np = ABS.newProject(t.name);
      np.style.kind = t.style;
      ABS.Store.save(np);
    });
  }

  /* ---------- 左侧导航折叠 ---------- */
  function initRail() {
    var rail = $('#rail');
    var btn = $('#railCollapse');
    if (!rail || !btn) return;
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      rail.classList.toggle('collapsed');
    });
  }

  /* ---------- 启动 ---------- */
  function boot() {
    initTheme();
    renderProjects();
    initRail();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(window);
