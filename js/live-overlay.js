/* AbuSubtitle 实时直播字幕 OBS 浏览器源
 * 连接后端 /ws/live，以透明画布渲染 partial/final 字幕。
 * 全部样式可由 URL 参数覆盖，便于在 OBS 浏览器源里直接调。
 */
(function () {
  'use strict';

  var qs = new URLSearchParams(location.search);
  if (qs.get('bg') === '1' || qs.get('opaque') === '1') document.body.classList.add('opaque');
  if (qs.get('hud') === '1') document.body.classList.add('show-hud');

  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d');
  var statusEl = document.getElementById('status');

  var cfg = {
    session: qs.get('session') || '',
    token: qs.get('token') || '',
    size: clamp(parseFloat(qs.get('size')), 18, 180, 60),
    family: qs.get('family') || 'Microsoft YaHei, sans-serif',
    weight: qs.get('weight') || 'bold',
    color: safeColor(qs.get('color'), '#ffffff'),
    active: safeColor(qs.get('active'), '#35c8ff'),
    outline: safeColor(qs.get('outline'), '#000000'),
    outlineWidth: clamp(parseFloat(qs.get('outlineWidth')), 0, 12, 4),
    marginV: clamp(parseFloat(qs.get('marginV')), 0, 500, 90),
    spacing: clamp(parseFloat(qs.get('spacing')), 0, 20, 0),
    maxLines: clamp(parseInt(qs.get('maxLines'), 10), 1, 4, 2),
    hold: clamp(parseFloat(qs.get('hold')), 0, 20000, 2200),
    bgAlpha: clamp(parseFloat(qs.get('bgAlpha')), 0, 100, 0),
    bgColor: safeColor(qs.get('bgColor'), '#000000'),
    glow: qs.get('glow') === '1'
  };

  var state = {
    subtitles: [],
    partial: null,
    partialAt: 0,
    lastFinal: null,
    lastFinalAt: 0,
    running: false,
    error: ''
  };
  var ws = null;
  var retry = null;

  function clamp(v, lo, hi, d) {
    v = Number(v);
    if (!isFinite(v)) return d;
    return Math.max(lo, Math.min(hi, v));
  }
  function safeColor(v, d) {
    return /^#[0-9a-fA-F]{3,8}$/.test(String(v || '')) ? v : d;
  }
  function hexA(hex, a) {
    var h = String(hex || '').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return 'rgba(0,0,0,' + a + ')';
    return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' +
      parseInt(h.slice(4, 6), 16) + ',' + a + ')';
  }
  function setStatus(txt) {
    if (statusEl) statusEl.textContent = txt;
  }

  async function bootstrap() {
    try {
      if (!cfg.token) {
        var r = await fetch('/api/config', { cache: 'no-store' });
        var j = await r.json();
        cfg.token = j.token || '';
      }
      if (!cfg.session) {
        var r2 = await fetch('/api/live/sessions', { cache: 'no-store' });
        var j2 = await r2.json();
        var list = (j2.sessions || []).filter(function (s) { return s.running; });
        if (!list.length) list = j2.sessions || [];
        if (list.length) cfg.session = list[0].id;
      }
      if (!cfg.session) {
        setStatus('等待直播会话…');
        retry = setTimeout(bootstrap, 2000);
        return;
      }
      connect();
    } catch (e) {
      setStatus('连接后端失败，重试中…');
      retry = setTimeout(bootstrap, 2000);
    }
  }

  function connect() {
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    clearTimeout(retry);
    var proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    var url = proto + '//' + location.host + '/ws/live?session=' + encodeURIComponent(cfg.session) +
      '&role=viewer&token=' + encodeURIComponent(cfg.token);
    ws = new WebSocket(url);
    setStatus('连接中 · ' + cfg.session);
    ws.onopen = function () { setStatus('已连接 · ' + cfg.session); };
    ws.onmessage = function (ev) {
      var m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      onMessage(m);
    };
    ws.onclose = function () {
      ws = null;
      setStatus('断开，重连中…');
      retry = setTimeout(connect, 1200);
    };
    ws.onerror = function () { /* onclose 会负责重连 */ };
  }

  function onMessage(m) {
    if (m.type === 'hello') {
      state.subtitles = Array.isArray(m.subtitles) ? m.subtitles : [];
      state.running = !!m.running;
    } else if (m.type === 'partial') {
      state.partial = m.text ? m : null;
      state.partialAt = performance.now();
      if (m.text) state.lastFinal = null;
    } else if (m.type === 'final') {
      state.subtitles = Array.isArray(m.subtitles) ? m.subtitles : state.subtitles;
      state.lastFinal = m.subtitle || null;
      state.lastFinalAt = performance.now();
      state.partial = null;
    } else if (m.type === 'reset') {
      state.subtitles = [];
      state.partial = null;
      state.lastFinal = null;
    } else if (m.type === 'status') {
      state.running = !!m.running;
      state.error = m.error || '';
      setStatus(m.running ? ('直播中 · ' + (m.device || m.engine || 'CPU')) :
        (state.error ? ('识别错误：' + state.error.slice(0, 30)) : '已就绪 · 等待主播开始'));
    }
  }

  function displayTokens(now) {
    if (state.partial && state.partial.text) {
      var words = (state.partial.words || []).filter(function (w) { return w && w.text; });
      if (!words.length) words = [{ text: state.partial.text }];
      var prog = Math.min(1, (now - state.partialAt) / Math.max(500, words.length * 260));
      var activeN = Math.ceil(prog * words.length);
      return words.map(function (w, i) {
        return { text: String(w.text), active: i < activeN };
      });
    }
    if (state.lastFinal && now - state.lastFinalAt < cfg.hold) {
      var sy = state.lastFinal.syllables || [{ text: state.lastFinal.text }];
      return sy.map(function (w) { return { text: String(w.text || ''), active: false }; });
    }
    return null;
  }

  function wrap(tokens, maxWidth) {
    var lines = [];
    var line = [];
    var width = 0;
    tokens.forEach(function (t) {
      var tw = ctx.measureText(t.text).width + cfg.spacing;
      if (line.length && width + tw > maxWidth) {
        lines.push({ tokens: line, width: width });
        line = []; width = 0;
      }
      line.push({ text: t.text, active: t.active, width: tw });
      width += tw;
    });
    if (line.length) lines.push({ tokens: line, width: width });
    return lines;
  }

  function render() {
    var now = performance.now();
    var W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    var tokens = displayTokens(now);
    if (!tokens || !tokens.length) { requestAnimationFrame(render); return; }

    ctx.font = cfg.weight + ' ' + cfg.size + 'px ' + cfg.family;
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';
    var lines = wrap(tokens, W * 0.86).slice(-cfg.maxLines);
    var lineH = cfg.size * 1.35;
    var baseY = H - cfg.marginV - cfg.size * 0.25;
    var startY = baseY - (lines.length - 1) * lineH;

    lines.forEach(function (ln, li) {
      var x = (W - ln.width) / 2;
      var y = startY + li * lineH;
      if (cfg.bgAlpha > 0) {
        ctx.fillStyle = hexA(cfg.bgColor, cfg.bgAlpha / 100);
        ctx.fillRect(x - 14, y - cfg.size - 10, ln.width + 28, cfg.size + 24);
      }
      ln.tokens.forEach(function (t) {
        if (!t.text) return;
        ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
        if (cfg.outlineWidth > 0) {
          ctx.lineWidth = cfg.outlineWidth * 2;
          ctx.strokeStyle = cfg.outline;
          ctx.strokeText(t.text, x, y);
        }
        if (t.active && cfg.glow) {
          ctx.shadowColor = cfg.active;
          ctx.shadowBlur = cfg.size * 0.45;
        }
        ctx.fillStyle = t.active ? cfg.active : cfg.color;
        ctx.fillText(t.text, x, y);
        ctx.shadowBlur = 0;
        x += t.width;
      });
    });
    requestAnimationFrame(render);
  }

  bootstrap();
  requestAnimationFrame(render);
})();
