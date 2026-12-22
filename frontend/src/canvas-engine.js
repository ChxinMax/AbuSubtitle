// frontend/src/canvas-engine.js · AbuSubtitle 工业级字幕工作站 V1.0
import { DEFAULT_STYLE, canvasOf, modeOf } from './constants.js';
import { api } from './api.js';
import { isPunched } from './helpers.js';
import { renderFxText, karaokeSmoothProgress } from './fx-engine.js';
import { allRenderTracks, trackStyle, trackSubs, mainTrackExclusions } from './track-model.js';
import { normalizeFont } from './font-utils.js';
import { karaTiming, remapSyllablesForDelay } from './karaoke-timing.js';
import { cardVisibleAt } from './card-timing.js';

export function parseAssEffect(raw, t, s, dur) {
  const fx = { pos: null, fade: 1, fontSize: null, align: null, color: null, move: null };
  const src = String(raw || '');
  const pos = src.match(/\\pos\(\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/i);
  if (pos) fx.pos = [parseFloat(pos[1]), parseFloat(pos[2])];
  const mv = src.match(/\\move\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (mv) fx.move = [parseFloat(mv[1]), parseFloat(mv[2]), parseFloat(mv[3]), parseFloat(mv[4])];
  const fad = src.match(/\\fad\(\s*(\d+)\s*,\s*(\d+)\s*\)/i);
  if (fad) {
    const fi = parseInt(fad[1]) / 1000, fo = parseInt(fad[2]) / 1000;
    const el = t - s.start;
    fx.fade = Math.max(0, Math.min(1, el / Math.max(0.001, fi), (dur - el) / Math.max(0.001, fo)));
  }
  const fs = src.match(/\\fs(\d+)/i); if (fs) fx.fontSize = parseInt(fs[1]);
  const an = src.match(/\\an([1-9])/i); if (an) fx.align = parseInt(an[1]);
  const c = src.match(/\\c&H([0-9A-Fa-f]{6})/i);
  if (c) { const h = c[1]; fx.color = '#' + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2); }
  // \t 简单支持：只取 \t(0,1000,\fs40) 类内最后一个 \fs 值做线性插值
  const tt = src.match(/\\t\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,([^)]*)\)/i);
  if (tt) {
    const t1 = parseFloat(tt[1]) / 1000, t2 = parseFloat(tt[2]) / 1000;
    const inner = tt[3];
    const tfs = inner.match(/\\fs(\d+)/i);
    if (tfs) {
      const p = Math.max(0, Math.min(1, (t - s.start - t1) / Math.max(0.001, t2 - t1)));
      fx.fontSize = Math.round((fx.fontSize || 54) * (1 - p) + parseInt(tfs[1]) * p);
    }
  }
  return fx;
}

// 渲染单轨的一行字幕（含花字/竖排/飘动/变形），返回是否绘制了内容
export function drawOneTrack(ctx, W, H, S, st, subs, time, excluded, track) {
  const direction = st.direction || 'h';
  const warp = st.warp || 'none';
  const ah = st.alignH || 'center';
  // 严格按字幕块时间显示：播放头落在句间空隙时不显示任何字幕（hold 为 0 时行为不变）。
  // hold>0 时允许唱完后多停留一段时间，ASS 导出同样延长 Dialogue 出点。
  let vis = subs.filter((s, idx) => {
    if (!isPunched(s)) return false;
    const kt = karaTiming(s, st);
    return time >= kt.start - 0.001 && time <= kt.visibleEnd + 0.001
      && !(excluded && excluded.has(s._srcIndex != null ? s._srcIndex : idx));
  });
  vis = vis.slice(0, Math.max(1, st.maxLines || 2));
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  let painted = false;
  vis.forEach((s, i) => {
    painted = true;
    const kt = karaTiming(s, st);
    const dur = Math.max(0.1, s.end - s.start);
    const karaSyllables = remapSyllablesForDelay(s.syllables, kt);
    const ass = parseAssEffect(s.effect, time, s, dur);
    const baseFs = ass.fontSize || st.fontSize || 60;
    let fontSize = baseFs * S;
    const lineGap = st.lineGap || 1.4;
    const posAlign = ass.align || ({ top: 8, center: 5, bottom: 2 })[st.position] || 2;
    let x = ah === 'left' ? W * 0.16 : ah === 'right' ? W * 0.84 : W / 2;
    let y = H - 130 * S - i * (fontSize * lineGap);
    if (ass.pos) { x = ass.pos[0] * W / 1280; y = ass.pos[1] * H / 720; }
    else if (ass.move) {
      const p = Math.max(0, Math.min(1, (time - s.start) / dur));
      x = (ass.move[0] + (ass.move[2] - ass.move[0]) * p) * W / 1280;
      y = (ass.move[1] + (ass.move[3] - ass.move[1]) * p) * H / 720;
    }
    if (ass.align === 8) y = 90 * S + i * (fontSize * lineGap);
    else if (ass.align === 5 || ass.align === 4 || ass.align === 6) y = H / 2 - (i ? i * fontSize * lineGap : 0);
    else if (!ass.pos && !ass.move && posAlign === 8) y = 90 * S + i * (fontSize * lineGap);
    else if (!ass.pos && !ass.move && posAlign === 5) y = H / 2 - (i ? i * fontSize * lineGap : 0);
    // 轨道锚点（归一化 0..1）覆盖默认位置
    if (st.anchor && Array.isArray(st.anchor)) {
      x = st.anchor[0] * W; y = st.anchor[1] * H;
    }
    // 飘动：从 from 到 to 按行时长插值
    if (st.motion && st.motion.from && st.motion.to) {
      const p = Math.max(0, Math.min(1, (time - s.start) / Math.max(0.1, st.motion.dur || dur)));
      const e = 1 - Math.pow(1 - p, 3);
      x = (st.motion.from[0] + (st.motion.to[0] - st.motion.from[0]) * e) * W;
      y = (st.motion.from[1] + (st.motion.to[1] - st.motion.from[1]) * e) * H;
    }
    x += (st.dx || 0) * S; y += (st.dy || 0) * S;
    // 行级画布编辑框：归一化中心坐标 + 字号倍率（画布所见即所得，导出由 ASS \pos/\fs 同步）
    if (s.box && typeof s.box === 'object') {
      x = (s.box.x ?? 0.5) * W; y = (s.box.y ?? 0.5) * H;
      fontSize *= (s.box.scale || 1);
    }
    const full = s.text || '';
    const fx = st.fx;
    if (fx && fx.constructor === Object) {
      const animMs = (fx.anim && fx.anim.dur) || 420;
      const animP = Math.max(0, Math.min(1, (time - s.start) * 1000 / animMs));
      let kProg = -1;
      if (fx.karaoke) {
        // 连续插值：优先用逐字时间戳（已按变色延迟压缩到扫色窗口），否则整句线性
        const syl = karaSyllables;
        if (syl.length > 1) {
          const last = syl[syl.length - 1];
          kProg = Math.max(0, Math.min(1, (time - (syl[0].start ?? kt.sweepStart)) /
            Math.max(0.001, (last.end ?? kt.end) - (syl[0].start ?? kt.sweepStart))));
        } else kProg = Math.max(0, Math.min(1, (time - kt.sweepStart) / Math.max(0.001, kt.end - kt.sweepStart)));
      }
      const fxColor = st.color || (typeof fx.fill === 'string' ? fx.fill : null);
      renderFxText({
        ctx, text: full, x, y, fontPx: fontSize,
        fx: { ...fx, fill: fxColor || fx.fill || st.primary, secondary: fx.secondary || st.secondary },
        progress: fx.anim && fx.anim.type !== 'none' ? animP : 1,
        karaokeProg: kProg, S, align: ah, direction, warp,
        syllables: karaSyllables, time
      });
    } else {
      ctx.globalAlpha = ass.fade;
      ctx.font = (st.fontWeight || 'bold') + ' ' + fontSize + 'px ' + (st.fontFamily || 'sans-serif');
      const ow = st.outlineWidth > 0 ? st.outlineWidth * S : 0;
      const baseOutline = st.outline === 'transparent' ? 'transparent' : (st.outline || '#000');
      if (st.kind === 'karaoke') {
        // KTV 走字：唱前=primary 白填充，唱过=secondary 高亮填充；
        // 两遍都保留原描边色（黑）托底，与导出 libass 的 \3c 黑描边一致。
        // 否则暗色唱过色（如深绿）在红/深底上描边与填充同色，字会糊成一团看不清。
        let prog = Math.max(0, Math.min(1, (time - kt.sweepStart) / Math.max(0.001, kt.end - kt.sweepStart)));
        const smooth = karaokeSmoothProgress(ctx, karaSyllables, time);
        if (smooth >= 0) prog = smooth;
        const base = ass.color || st.color || st.primary || '#fff';   // 唱前色（白）
        const sec = st.secondary || '#35c8ff';                        // 唱过色（高亮）
        // 第一遍：未唱态整行 = 白填充 + 原描边
        if (ow > 0) { ctx.lineWidth = ow; ctx.lineJoin = 'round'; ctx.strokeStyle = baseOutline; ctx.strokeText(full, x, y); }
        ctx.fillStyle = base; ctx.fillText(full, x, y);
        // 第二遍：已唱态（clip 从左到右露出）= 高亮填充 + 原描边托底（不随变色）
        const tm = ctx.measureText(full);
        const tx = ah === 'left' ? x : ah === 'right' ? x - tm.width : x - tm.width / 2;
        ctx.save(); ctx.beginPath(); ctx.rect(tx - ow - 4 * S, y - fontSize, tm.width * prog + (ow * 2 + 8 * S), fontSize * 2); ctx.clip();
        if (ow > 0) { ctx.lineWidth = ow; ctx.lineJoin = 'round'; ctx.strokeStyle = baseOutline; ctx.strokeText(full, x, y); }
        ctx.fillStyle = sec; ctx.fillText(full, x, y); ctx.restore();
      } else {
        if (ow > 0) { ctx.lineWidth = ow; ctx.lineJoin = 'round'; ctx.strokeStyle = baseOutline; ctx.strokeText(full, x, y); }
        ctx.fillStyle = ass.color || st.color || st.primary || '#fff'; ctx.fillText(full, x, y);
      }
      ctx.globalAlpha = 1;
    }
  });
  return painted;
}

// 片头/片尾卡片：主/副标题分层、字体字形、对齐、描边阴影、入场动画、背景遮罩。
// 与后端 build_ass 的 card_dialogue 对齐（同一份 card 字段）。
// 卡片装饰图缓存：同一 mediaId 只加载一次，加载完成后回调触发预览重绘
export const CARD_IMG_CACHE = new Map();
export function cardImageOf(mid, onReady) {
  if (!mid) return null;
  const hit = CARD_IMG_CACHE.get(mid);
  if (hit) return hit.complete && hit.naturalWidth ? hit : null;
  const img = new Image();
  CARD_IMG_CACHE.set(mid, img);
  img.onload = () => { if (onReady) onReady(); };
  img.onerror = () => { CARD_IMG_CACHE.delete(mid); };
  img.src = '/api/media/download?id=' + encodeURIComponent(mid);
  return null;
}

export function drawCard(ctx, W, H, S, w, time, onImgReady) {
  const { card, start, end } = w;
  const lines = String(card.text || '').split(/\r?\n/).filter(x => x.trim() !== '');
  if (!lines.length && !card.image) return;
  const sublines = String(card.subtitle || '').split(/\r?\n/).filter(x => x.trim() !== '');
  const fs = Math.max(8, (Number(card.fontSize) || 64) * S);
  const sfs = Math.max(8, (Number(card.subFontSize) || 34) * S);
  const fade = Math.max(0, Number(card.fade) || 0);
  const anim = card.anim || 'fade';
  // 淡入淡出基础透明度
  let alpha = 1;
  if (fade > 0) alpha = Math.max(0, Math.min(1, (time - start) / fade, (end - time) / fade));
  // 入场动画叠加：zoom 从 72% 放大，slide 从下方 6% 滑入
  let scale = 1, slideY = 0;
  const prog = fade > 0 ? Math.max(0, Math.min(1, (time - start) / fade)) : 1;
  if (anim === 'zoom') scale = 0.72 + 0.28 * prog;
  if (anim === 'slide') slideY = H * 0.06 * (1 - prog);
  // 对齐：左/中/右 + 上/中/下
  const posv = card.position || 'center', posh = card.alignH || 'center';
  const xf = posh === 'left' ? 0.08 : posh === 'right' ? 0.92 : 0.5;
  const yf = posv === 'top' ? 0.22 : posv === 'bottom' ? 0.8 : 0.5;
  const cx = W * xf, cy = H * yf + slideY;
  const family = normalizeFont(card.fontFamily || DEFAULT_STYLE.fontFamily || 'sans-serif');
  const weight = card.bold === false ? 'normal' : 'bold';
  const style = card.italic ? 'italic ' : '';
  const owRaw = card.outlineWidth == null || card.outlineWidth === '' ? DEFAULT_STYLE.outlineWidth : Number(card.outlineWidth);
  const ow = Math.max(0, (Number(owRaw) || 0) * S);
  const outline = card.outlineColor || DEFAULT_STYLE.outline || '#000';
  const shadow = Math.max(0, (Number(card.shadow) || 0) * S);
  const spacing = (Number(card.letterSpacing) || 0) * S;

  const paint = (text, x, y, size, color) => {
    ctx.font = style + weight + ' ' + size + 'px ' + family;
    if (ctx.letterSpacing !== undefined) ctx.letterSpacing = spacing + 'px';
    if (shadow > 0) {
      ctx.save(); ctx.fillStyle = 'rgba(0,0,0,' + alpha + ')';
      ctx.fillText(text, x + shadow, y + shadow); ctx.restore();
    }
    if (ow > 0) { ctx.lineWidth = ow; ctx.lineJoin = 'round'; ctx.strokeStyle = outline; ctx.strokeText(text, x, y); }
    ctx.fillStyle = color; ctx.fillText(text, x, y);
  };

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = posh === 'left' ? 'left' : posh === 'right' ? 'right' : 'center';
  ctx.textBaseline = 'middle';
  // 背景遮罩：全屏矩形，最底层
  if (card.bgColor) {
    ctx.save(); ctx.globalAlpha = alpha * Math.max(0, Math.min(1, Number(card.bgOpacity) || 0));
    ctx.fillStyle = card.bgColor; ctx.fillRect(0, 0, W, H); ctx.restore();
  }
  // 装饰图片：铺在遮罩之上、文字之下，与文字共用同一淡入淡出透明度
  if (card.image) {
    const img = cardImageOf(card.image, onImgReady);
    if (img) {
      const iw = Math.max(0, Number(card.imageW ?? 1)) * W;
      const ih = Math.max(0, Number(card.imageH ?? 1)) * H;
      const ix = Number(card.imageX ?? 0.5) * W - iw / 2;
      const iy = Number(card.imageY ?? 0.5) * H - ih / 2;
      ctx.save();
      ctx.globalAlpha = alpha * Math.max(0, Math.min(1, Number(card.imageOpacity ?? 0.9)));
      ctx.drawImage(img, ix, iy, iw, ih);
      ctx.restore();
    }
  }
  // 缩放围绕锚点
  if (scale !== 1) { ctx.translate(cx, cy); ctx.scale(scale, scale); ctx.translate(-cx, -cy); }
  const lh = fs * 1.25;
  const top = cy - (lines.length - 1) * lh / 2;
  lines.forEach((ln, i) => paint(ln, cx, top + i * lh, fs, card.color || '#fff'));
  if (sublines.length) {
    const subTop = top + lines.length * lh * 0.92;
    sublines.forEach((ln, i) => paint(ln, cx, subTop + i * sfs * 1.25, sfs, card.subColor || '#d8dee9'));
  }
  ctx.restore();
}

export function drawSubtitleCanvas(canvas, project, time, onImgReady) {
  const ctx = canvas.getContext('2d');
  const cv = canvasOf(project);
  const W = canvas.width = cv.w, H = canvas.height = cv.h;
  const S = Math.min(W, H) / 1080;
  ctx.clearRect(0, 0, W, H);
  if (!project) return;
  const excluded = mainTrackExclusions(project);
  const tracks = allRenderTracks(project);
  for (const tr of tracks) {
    const st = trackStyle(project, tr);
    let subs;
    if (tr._main) {
      subs = (project.subtitles || []).map((s, i) => ({ ...s, _srcIndex: i }));
    } else {
      subs = trackSubs(project, tr);
    }
    drawOneTrack(ctx, W, H, S, st, subs, time, tr._main ? excluded : null, tr);
  }
  // 片头/片尾在字幕之上叠加（卡拉OK模式）
  if (modeOf(project) === 'karaoke') {
    const intro = cardVisibleAt(project, 'intro', time);
    const outro = cardVisibleAt(project, 'outro', time);
    if (intro) drawCard(ctx, W, H, S, intro, time, onImgReady);
    if (outro) drawCard(ctx, W, H, S, outro, time, onImgReady);
  }
}

// 字幕画布编辑层：V（选择）/ T（文字）工具激活时叠加在预览画布上，所见即所得新增/点选/移动/缩放字幕
