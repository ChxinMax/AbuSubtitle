/* ============================================================
   media-export.js — 画布字幕渲染器 + MP4 烧录 / 绿幕录制
   使用浏览器原生 MediaRecorder，无外部编码器、无网络依赖。
   ============================================================ */
(function (global) {
  'use strict';
  var ABS = global.ABS;
  var U = ABS.util;

  /* ---------- 共享字幕渲染器 ---------- */
  function hexA(hex, a) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '#000000'));
    if (!m) return 'rgba(0,0,0,' + a + ')';
    var h = m[1];
    return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' + parseInt(h.slice(4, 6), 16) + ',' + a + ')';
  }
  function draw(ctx, p, time, W, H) {
    var s = p.style || {};
    var list = ABS.activeSubs(p.subtitles, time, s.maxLines, p.settings && p.settings.gapHold);
    if (!list.length) return;
    ctx.save();
    ctx.font = (s.italic ? 'italic ' : '') + U.num(s.fontWeight, 400) + ' ' + U.num(s.fontSize, 64) + 'px ' + s.fontFamily;
    ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    var marginH = W * (1 - U.num(p.settings.safeArea, 90) / 100) / 2;
    var align = U.num(s.alignment, 2);
    var horiz = (align % 3 === 1) ? marginH : (align % 3 === 2 ? W / 2 : W - marginH);
    var vert = align <= 3 ? H - U.num(s.marginV, 60) : (align <= 6 ? H / 2 : U.num(s.marginV, 60) + U.num(s.fontSize, 64));
    var lineH = U.num(s.fontSize, 64) + U.num(s.lineSpacing, 6);
    var startY = vert - (list.length - 1) * lineH;
    list.forEach(function (sub, li) {
      var tokens = (s.kind === 'karaoke' && sub.syllables && sub.syllables.length)
        ? sub.syllables : [{ text: sub.text, start: sub.start, end: sub.end }];
      var widths = tokens.map(function (y) { return ctx.measureText(String(y.text == null ? '' : y.text)).width + U.num(s.spacing, 0); });
      var total = widths.reduce(function (a, b) { return a + b; }, 0);
      var x = horiz - (align % 3 === 1 ? 0 : (align % 3 === 2 ? total / 2 : total));
      var y = startY + li * lineH;
      if (U.num(s.backAlpha) > 0) {
        ctx.fillStyle = hexA(s.backColor, U.num(s.backAlpha) / 100);
        ctx.fillRect(x - 12, y - U.num(s.fontSize) - 8, total + 24, U.num(s.fontSize) + 18);
      }
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
      tokens.forEach(function (tok, i) {
        var txt = String(tok.text == null ? '' : tok.text), tx = x; x += widths[i];
        if (!txt.trim()) return;
        var pr = s.kind === 'karaoke'
          ? (time < tok.start ? 0 : time >= tok.end ? 1 : U.clamp((time - tok.start) / Math.max(0.02, tok.end - tok.start), 0, 1))
          : 1;
        var lw = Math.max(0, U.num(s.outlineWidth) * 2);
        ctx.lineWidth = lw; ctx.strokeStyle = s.outline || '#000';
        if (lw > 0) ctx.strokeText(txt, tx, y);
        ctx.fillStyle = s.primary || '#fff'; ctx.fillText(txt, tx, y);
        if (pr > 0) {
          ctx.save();
          var cw = Math.max(1, ctx.measureText(txt).width * pr + U.num(s.outlineWidth) * 2);
          ctx.beginPath(); ctx.rect(tx - U.num(s.outlineWidth), y - U.num(s.fontSize) * 1.25, cw, U.num(s.fontSize) * 1.75); ctx.clip();
          if (s.karaokeMode === 'glow') { ctx.shadowColor = s.secondary || '#35c8ff'; ctx.shadowBlur = U.num(s.fontSize) * 0.42; }
          ctx.lineWidth = lw; ctx.strokeStyle = s.outline || '#000';
          if (lw > 0) ctx.strokeText(txt, tx, y);
          ctx.fillStyle = s.secondary || '#35c8ff'; ctx.fillText(txt, tx, y);
          ctx.restore();
        }
      });
    });
    ctx.restore();
  }
  ABS.Renderer = { draw: draw };

  /* ---------- MediaRecorder 能力探测 ---------- */
  var CANDIDATES = [
    'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
    'video/mp4;codecs="avc1.42E01E"',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm'
  ];
  function pick() {
    if (!global.MediaRecorder) return null;
    for (var i = 0; i < CANDIDATES.length; i++) {
      try { if (MediaRecorder.isTypeSupported(CANDIDATES[i])) return CANDIDATES[i]; } catch (e) { }
    }
    return '';
  }
  function encode() {
    return {
      available: !!global.MediaRecorder && !!HTMLCanvasElement.prototype.captureStream,
      mime: pick(),
      codecName: function () {
        var m = pick();
        if (!m) return '不支持';
        return /mp4/.test(m) ? 'H.264 / MP4' : 'VP9 / WebM';
      }
    };
  }
  ABS.Encoder = { probe: encode };

  /* ---------- 录制 ---------- */
  function download(blob, filename) {
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }

  function record(opts) {
    var p = opts.project, mode = opts.mode === 'green' ? 'green' : 'burn';
    var video = opts.video || null, videoHasFrame = false;
    var resolution = String(p.settings.resolution || '1280x720').split('x');
    var W = U.num(resolution[0], 1280), H = U.num(resolution[1], 720);
    var fps = U.num(p.settings.fps, 30);
    var duration = Math.max(1, U.num(opts.duration || p.duration || 10));

    var canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    var ctx = canvas.getContext('2d');
    var stream = canvas.captureStream(fps);
    var audioCtx = null, srcNode = null, destNode = null;

    // 音频轨：仅在支持时接入，失败不影响画面
    if (video && video.readyState > 0 && global.AudioContext) {
      try {
        audioCtx = new AudioContext();
        srcNode = audioCtx.createMediaElementSource(video);
        destNode = audioCtx.createMediaStreamDestination();
        srcNode.connect(destNode); srcNode.connect(audioCtx.destination);
        destNode.stream.getAudioTracks().forEach(function (t) { stream.addTrack(t); });
      } catch (e) { audioCtx = null; }
    }

    var mime = pick();
    var rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6000000 } : undefined); }
    catch (e) { return Promise.reject(new Error('无法创建录制器：' + e.message)); }

    var chunks = [], raf = 0, t0 = 0, cancelled = false, resolveFn, rejectFn;
    var promise = new Promise(function (res, rej) { resolveFn = res; rejectFn = rej; });
    var ext = /mp4/.test(rec.mimeType || mime || '') ? 'mp4' : 'webm';

    function cleanup() {
      cancelAnimationFrame(raf);
      if (video && !video.paused) { try { video.pause(); } catch (e) { } }
      if (srcNode) { try { srcNode.disconnect(); } catch (e) { } }
      if (audioCtx) { try { audioCtx.close(); } catch (e) { } }
      stream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) { } });
    }
    function frame() {
      if (cancelled) return;
      var now = performance.now();
      var t = video && video.readyState > 0 ? U.num(video.currentTime) : (now - t0) / 1000;
      if (mode === 'burn' && video && video.videoWidth) {
        try { ctx.drawImage(video, 0, 0, W, H); videoHasFrame = true; } catch (e) { }
      }
      if (mode === 'green') { ctx.fillStyle = '#00ff00'; ctx.fillRect(0, 0, W, H); }
      else if (!videoHasFrame) { ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H); }
      draw(ctx, p, t, W, H);
      var pct = U.clamp(t / duration, 0, 1);
      if (opts.onProgress) opts.onProgress(pct, t);
      if (t >= duration || (video && video.ended)) { try { rec.stop(); } catch (e) { } return; }
      raf = requestAnimationFrame(frame);
    }
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
    rec.onerror = function (e) { cancelled = true; cleanup(); rejectFn(new Error((e.error && e.error.message) || '录制失败')); };
    rec.onstop = function () {
      cancelAnimationFrame(raf);
      cleanup();
      if (cancelled) { resolveFn(null); return; }
      var blob = new Blob(chunks, { type: rec.mimeType || mime || 'video/webm' });
      var name = (p.name || '字幕').replace(/[\\/:*?"<>|]/g, '_') + (mode === 'green' ? '_绿幕' : '_烧录') + '.' + ext;
      download(blob, name);
      resolveFn({ size: blob.size, type: blob.type, name: name, codec: /mp4/.test(rec.mimeType || '') ? 'H.264/MP4' : 'WebM' });
    };
    try {
      if (video) { video.currentTime = 0; var pr = video.play(); if (pr && pr.catch) pr.catch(function () { }); }
      t0 = performance.now();
      rec.start(250);
      raf = requestAnimationFrame(frame);
    } catch (e) { cleanup(); rejectFn(e); }

    promise.cancel = function () { cancelled = true; try { rec.stop(); } catch (e) { } cleanup(); };
    return promise;
  }
  ABS.Encoder.record = record;

})(window);
