/* ============================================================
 * AbuSubtitle 花字/特效引擎（前端 canvas 侧）
 *
 * 特效配方 fx 是唯一数据源：编辑器实时预览、模板缩略图都读它；
 * 后端 build_ass 会把同一份 fx 翻译成 ASS override 标签，
 * 保证「预览 = 导出 = 烧录」同一套效果。
 *
 * fx 结构：
 *   fill     : '#rrggbb' | { grad:['#a','#b'], dir:'v'|'h' }
 *   strokes  : [{ c:'#000000', w:8 }, ...]   外→内多层描边，w 以 1080 短边为基准 px
 *   glow     : { c:'#00e5ff', blur:16 } | null
 *   shadow   : { c:'#000000', x:4, y:4, blur:6 } | null
 *   box      : { bg:'rgba(...)', border:'#rrggbb', bw:2, radius:16, pad:[16,26] } | null
 *   anim     : { type:'pop'|'fade'|'slideUp'|'bounce'|'zoom'|'spin'|'typewriter'|'blink'|'none', dur:400 }
 *   bold, italic, karaoke, fontFamily
 * ============================================================ */

export const easeOut = (p) => 1 - Math.pow(1 - p, 3);
export const easeOutBack = (p) => 1 + 2.70158 * Math.pow(p - 1, 3) + 1.70158 * Math.pow(p - 1, 2);

function hexToRgba(hex, a) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return 'rgba(255,255,255,' + a + ')';
  return 'rgba(' + parseInt(h.slice(0, 2), 16) + ',' + parseInt(h.slice(2, 4), 16) + ',' + parseInt(h.slice(4, 6), 16) + ',' + a + ')';
}

function roundRectPath(ctx, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, Math.min(w, h) / 2));
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// 计算入场动画的变换：返回 { alpha, scaleX, scaleY, offY, rot, reveal }
export function fxTransform(fx, p) {
  const t = (fx && fx.anim && fx.anim.type) || 'none';
  const e = easeOut(p);
  switch (t) {
    case 'pop': return { alpha: Math.min(1, p * 2), scaleX: 0.6 + 0.4 * easeOutBack(p), scaleY: 0.6 + 0.4 * easeOutBack(p), offY: 0, rot: 0, reveal: 1 };
    case 'fade': return { alpha: e, scaleX: 1, scaleY: 1, offY: 0, rot: 0, reveal: 1 };
    case 'slideUp': return { alpha: e, scaleX: 1, scaleY: 1, offY: (1 - e) * 46, rot: 0, reveal: 1 };
    case 'bounce': return { alpha: Math.min(1, p * 3), scaleX: 1, scaleY: 0.7 + 0.3 * easeOutBack(p), offY: 0, rot: 0, reveal: 1 };
    case 'zoom': return { alpha: e, scaleX: 0.78 + 0.22 * e, scaleY: 0.78 + 0.22 * e, offY: 0, rot: 0, reveal: 1 };
    case 'spin': return { alpha: e, scaleX: 0.7 + 0.3 * e, scaleY: 0.7 + 0.3 * e, offY: 0, rot: (1 - e) * -18, reveal: 1 };
    case 'typewriter': return { alpha: 1, scaleX: 1, scaleY: 1, offY: 0, rot: 0, reveal: Math.max(0.04, e) };
    case 'blink': return { alpha: 0.55 + 0.45 * Math.abs(Math.sin(p * Math.PI * 2)), scaleX: 1, scaleY: 1, offY: 0, rot: 0, reveal: 1 };
    default: return { alpha: 1, scaleX: 1, scaleY: 1, offY: 0, rot: 0, reveal: 1 };
  }
}

function fillStyle(ctx, fill, x, yTop, yBottom) {
  if (fill && typeof fill === 'object' && fill.grad && fill.grad.length >= 2) {
    let g;
    if (fill.dir === 'h') g = ctx.createLinearGradient(x - 200, 0, x + 200, 0);
    else g = ctx.createLinearGradient(0, yTop, 0, yBottom);
    g.addColorStop(0, fill.grad[0]);
    g.addColorStop(1, fill.grad[1]);
    if (fill.grad[2]) g.addColorStop(0.5, fill.grad[2]);
    return g;
  }
  return fill || '#ffffff';
}

/** 竖排花字：逐字自上而下排布，多列自右向左；扫光按字推进。 */
function renderVerticalText(ctx, text, x, y, fontPx, f, progress, karaokeProg, S, align) {
  const chars = Array.from(String(text == null ? '' : text));
  if (!chars.length) return;
  const weight = f.bold === false ? 'normal' : 'bold';
  const family = f.fontFamily || 'sans-serif';
  const step = fontPx * 1.06;
  const highest = Math.min(chars.length, 16);          // 单列最多字数，超出换列
  const cols = Math.ceil(chars.length / highest);
  const tr = fxTransform(f, Math.max(0, Math.min(1, progress)));
  ctx.save();
  ctx.globalAlpha = tr.alpha;
  ctx.translate(x, y + tr.offY * S);
  ctx.scale(tr.scaleX, tr.scaleY);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = (f.italic ? 'italic ' : '') + weight + ' ' + fontPx + 'px ' + family;
  ctx.lineJoin = 'round';
  const strokes = f.strokes || [];
  const done = karaokeProg >= 0 ? Math.floor(karaokeProg * chars.length) : -1;
  // 列起点：以锚点 x 为基准，竖排整体向左延展
  const colW = fontPx * 1.25;
  for (let ci = 0; ci < cols; ci++) {
    const cx = x + (align === 'left' ? ci * colW : (cols - 1 - ci) * colW);
    const startIdx = ci * highest;
    for (let ri = 0; ri < highest; ri++) {
      const idx = startIdx + ri;
      if (idx >= chars.length) break;
      const ch = chars[idx];
      const cy = y - (highest - 1) * step / 2 + ri * step;
      // 气泡/发光/描边按单字绘制
      if (f.glow && f.glow.blur > 0) {
        ctx.save(); ctx.shadowColor = hexToRgba(f.glow.c || '#00e5ff', 0.95);
        ctx.shadowBlur = (f.glow.blur || 12) * S;
        ctx.fillStyle = hexToRgba(f.glow.c || '#00e5ff', 0.9);
        ctx.fillText(ch, cx, cy); ctx.restore();
      }
      strokes.forEach(st => {
        if (!(st.w > 0)) return;
        ctx.lineWidth = st.w * S; ctx.strokeStyle = st.c || '#000000';
        ctx.strokeText(ch, cx, cy);
      });
      ctx.fillStyle = (f.karaoke && idx < done) ? (f.secondary || '#35c8ff') : (fillStyle(ctx, f.fill, cx, cy - fontPx / 2, cy + fontPx / 2));
      ctx.fillText(ch, cx, cy);
    }
  }
  ctx.restore();
}

/**
 * 卡拉OK字内平滑进度：按逐字时间戳 + 字宽加权，返回 0..1 连续进度。
 * 长音（如「啊」唱 5 秒）会在自己时长内连续推进，而不是整字瞬间跳变。
 * 无逐字数据（<2 字）返回 -1，交给调用方按整句线性回退。
 */
export function karaokeSmoothProgress(ctx, syllables, time) {
  const syl = (syllables || []).filter(w => w && w.text != null && String(w.text).length);
  if (syl.length < 2) return -1;
  const widths = syl.map(w => ctx.measureText(String(w.text)).width);
  const total = widths.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  for (let i = 0; i < syl.length; i++) {
    const ws = Number(syl[i].start) || 0;
    const we = Number(syl[i].end);
    const dur = Math.max(0.001, (isFinite(we) ? we : ws) - ws);
    const p = Math.max(0, Math.min(1, (time - ws) / dur));
    acc += widths[i] * p;
  }
  return Math.max(0, Math.min(1, acc / total));
}

/**
 * 在 canvas 上绘制一行花字。
 * opts: { ctx, text, x, y, fontPx, fx, progress, karaokeProg, S, align, direction, warp, syllables, time }
 *   x,y 为文字锚点；S 为短边缩放（1080 基准）；progress 0..1 入场动画进度
 *   align: 'center' | 'left' | 'right' 控制以锚点为何种对齐，默认 center
 *   direction: 'h' 横排 | 'v' 竖排（逐字自上而下，多列自右向左）
 *   warp: 'none'|'slant'|'arch'|'wave' 变形字体近似（canvas transform 实现）
 *   syllables + time：逐字时间戳，用于字内平滑扫光；缺省时退回 karaokeProg
 */
export function renderFxText(opts) {
  const { ctx, text, x, y, fontPx, fx = {}, progress = 1, karaokeProg = -1, S = 1, align = 'center', direction = 'h', warp = 'none', syllables = null, time = 0 } = opts;
  const f = fx || {};
  if (direction === 'v') {
    renderVerticalText(ctx, text, x, y, fontPx, f, progress, karaokeProg, S, align);
    return;
  }
  const tr = fxTransform(f, Math.max(0, Math.min(1, progress)));
  const strokes = f.strokes || [];
  const weight = f.bold === false ? 'normal' : 'bold';
  const styleItalic = f.italic ? 'italic ' : '';
  const family = f.fontFamily || 'sans-serif';
  const visible = String(text == null ? '' : text).slice(0, Math.max(1, Math.ceil(String(text || '').length * tr.reveal)));

  ctx.save();
  ctx.globalAlpha = tr.alpha;
  ctx.translate(x, y + tr.offY * S);
  ctx.rotate(tr.rot * Math.PI / 180);
  ctx.scale(tr.scaleX, tr.scaleY);
  // 变形字体近似：斜切 / 拱形拉伸 / 波浪起伏（ASS 侧用 \fax 等近似）
  if (warp === 'slant') ctx.transform(1, 0, -0.22, 1, 0, 0);
  else if (warp === 'arch') ctx.transform(1, 0, 0, 1.12, 0, 0);
  else if (warp === 'wave') ctx.transform(1, 0, 0.12, 1, 0, 0);
  ctx.textAlign = align === 'left' ? 'left' : align === 'right' ? 'right' : 'center';
  ctx.textBaseline = 'middle';
  ctx.font = styleItalic + weight + ' ' + fontPx + 'px ' + family;
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  // 气泡底
  if (f.box) {
    const m = ctx.measureText(visible || '字');
    const bw = Math.min(ctx.canvas.width * 0.92, m.width + (f.box.pad ? f.box.pad[0] * 2 : 44) * S);
    const bh = fontPx * 1.5;
    // 气泡矩形相对锚点的水平偏移：对齐 left/right 时贴住文字，而非居中跨越锚点
    const boxShift = align === 'left' ? bw / 2 : align === 'right' ? -bw / 2 : 0;
    const bx = boxShift - bw / 2, by = -bh / 2 - fontPx * 0.04;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 12 * S; ctx.shadowOffsetY = 4 * S;
    roundRectPath(ctx, bx, by, bw, bh, (f.box.radius || 14) * S);
    ctx.fillStyle = f.box.bg || 'rgba(0,0,0,0.55)';
    ctx.fill();
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    if (f.box.border && (f.box.bw || 0) > 0) {
      ctx.lineWidth = (f.box.bw || 2) * S;
      ctx.strokeStyle = f.box.border;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 发光（用 shadow 模拟，绘制一层与填充同形的字）
  if (f.glow && f.glow.blur > 0) {
    ctx.save();
    ctx.shadowColor = hexToRgba(f.glow.c || '#00e5ff', 0.95);
    ctx.shadowBlur = (f.glow.blur || 12) * S;
    ctx.fillStyle = hexToRgba(f.glow.c || '#00e5ff', 0.9);
    ctx.fillText(visible, 0, 0);
    ctx.restore();
  }

  // 投影（偏移的实心字）
  if (f.shadow) {
    ctx.save();
    ctx.fillStyle = hexToRgba(f.shadow.c || '#000000', 0.8);
    if (f.shadow.blur) { ctx.shadowColor = hexToRgba(f.shadow.c || '#000000', 0.7); ctx.shadowBlur = (f.shadow.blur || 4) * S; }
    ctx.fillText(visible, (f.shadow.x || 3) * S, (f.shadow.y || 3) * S);
    ctx.restore();
  }

  // KTV 走字：填充从左到右扫过（未唱=主填充白，已唱=secondary 高亮）。
  // 描边两遍都保留原色托底，不随变色——与导出 libass 的 \3c 固定描边一致。
  // 若把描边也染成 secondary，暗色唱过色（如深绿）在红/深底上会糊成一团看不清。
  // 用两遍绘制 + clip 实现：先画未唱态整行，再用 clip 露出已唱态部分。
  const karaActive = f.karaoke && karaokeProg >= 0;
  const smooth = karaActive && direction !== 'v' ? karaokeSmoothProgress(ctx, syllables, time) : -1;
  let kp = karaActive ? Math.max(0, Math.min(1, karaokeProg)) : 0;
  if (smooth >= 0) kp = smooth;

  const paintOutline = (overrideColor) => {
    strokes.forEach((s) => {
      if (!(s.w > 0)) return;
      ctx.lineWidth = s.w * S;
      ctx.strokeStyle = overrideColor || s.c || '#000000';
      ctx.strokeText(visible, 0, 0);
    });
  };

  if (karaActive) {
    const sec = f.secondary || '#35c8ff';
    // 第一遍：未唱态（主填充 + 原描边色），整行
    paintOutline(null);
    ctx.fillStyle = fillStyle(ctx, f.fill, 0, -fontPx * 0.6, fontPx * 0.6);
    ctx.fillText(visible, 0, 0);
    // 第二遍：已唱态（secondary 填充 + 原描边托底），clip 从左到右露出
    const m = ctx.measureText(visible);
    const left = align === 'left' ? 0 : align === 'right' ? -m.width : -m.width / 2;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left - strokes.reduce((a, s) => a + (s.w || 0), 0) * S - 4 * S,
             -fontPx, m.width * kp + (strokes.reduce((a, s) => a + (s.w || 0), 0) * 2 + 8) * S, fontPx * 2);
    ctx.clip();
    paintOutline(null);   // 描边保持原色托底，不染 secondary
    ctx.fillStyle = sec;
    ctx.fillText(visible, 0, 0);
    ctx.restore();
  } else {
    // 多层描边：外→内，逐层 strokeText，内层覆盖外层形成彩色描边环
    paintOutline(null);
    // 填充（纯色或渐变）
    ctx.fillStyle = fillStyle(ctx, f.fill, 0, -fontPx * 0.6, fontPx * 0.6);
    ctx.fillText(visible, 0, 0);
  }
  ctx.restore();
}

/** 缩略图：把某个 fx 画进小 canvas（静态完成态），无需任何图片资源 */
export function paintFxSample(ctx, fx, w, h, sample) {
  ctx.clearRect(0, 0, w, h);
  const S = Math.min(w, h) / 120;
  const fontPx = Math.max(13, Math.min(30, h * 0.34));
  renderFxText({
    ctx, text: sample || '花字', x: w / 2, y: h / 2, fontPx,
    fx: { ...(fx || {}), anim: { type: 'none' } }, progress: 1, karaokeProg: fx && fx.karaoke ? 0.55 : -1, S
  });
}

/**
 * 排版模板缩略图：在迷你画布上按「位置 + 对齐 + 行距」画出多行真实排版。
 * tpl 字段：position(top/center/bottom) alignH(left/center/right) fontSize lineGap dual fx sample
 * 画一个示意安全框，让位置关系一眼可见。
 */
export function paintLayoutSample(ctx, tpl, w, h) {
  ctx.clearRect(0, 0, w, h);
  // 背景与安全区示意
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.strokeRect(w * 0.08, h * 0.08, w * 0.84, h * 0.84);
  ctx.setLineDash([]);

  const S = Math.min(w, h) / 120;
  const fontPx = Math.max(12, Math.min(26, (tpl.fontSize || 60) / 1080 * Math.min(w, h) * 1.9));
  const lines = (tpl.sample && tpl.sample.length) ? tpl.sample : ['字幕排版', '第二行'];
  const gap = fontPx * (tpl.lineGap || 1.4);
  const pos = tpl.position || 'bottom';
  const ah = tpl.alignH || 'center';
  // 基准 y：多行作为一个整体块定位
  const blockH = gap * (lines.length - 1);
  let baseY;
  if (pos === 'top') baseY = h * 0.2;
  else if (pos === 'center') baseY = h / 2 - blockH / 2;
  else baseY = h * 0.82 - blockH;
  const ax = ah === 'left' ? w * 0.16 : ah === 'right' ? w * 0.84 : w / 2;
  ctx.textAlign = ah === 'left' ? 'left' : ah === 'right' ? 'right' : 'center';

  const fx = { ...(tpl.fx || {}), anim: { type: 'none' } };
  lines.forEach((txt, i) => {
    // 双语：第二行用副色、稍小，体现主副关系
    let lineFx = fx;
    let fpx = fontPx;
    if (tpl.dual && i > 0) {
      lineFx = { ...fx, fill: fx.secondary || '#35c8ff', glow: null, strokes: fx.strokes };
      fpx = fontPx * 0.82;
    }
    renderFxText({
      ctx, text: txt, x: ax, y: baseY + i * gap, fontPx: fpx,
      fx: lineFx, progress: 1, karaokeProg: fx.karaoke ? 0.55 : -1, S
    });
  });
  ctx.textAlign = 'center';
}

/**
 * 场景模板缩略图：按 tpl.tracks[] 画出多轨叠加的布局示意（安全框 + 各轨文字）。
 * 每轨读 filter/subs/style，位置由 position/alignH/anchor 决定，体现真实多轨关系。
 */
export function paintSceneSample(ctx, tpl, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.14)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.strokeRect(w * 0.08, h * 0.08, w * 0.84, h * 0.84);
  ctx.setLineDash([]);
  const S = Math.min(w, h) / 120;
  (tpl.tracks || []).forEach((tr, ti) => {
    const st = tr.style || {};
    const sample = (tr.subs && tr.subs[0] && tr.subs[0].text) || TRACK_SAMPLE[ti % TRACK_SAMPLE.length];
    const fs = Math.max(9, Math.min(20, (st.fontSize || 54) / 1080 * Math.min(w, h) * 1.7));
    const color = st.color || '#ffffff';
    const fx = { ...(st.fx || {}), fill: color, anim: { type: 'none' } };
    let x = w / 2, y = h * 0.82;
    if (st.anchor) { x = st.anchor[0] * w; y = st.anchor[1] * h; }
    else if (st.position === 'top') y = h * 0.2;
    else if (st.position === 'center') y = h * 0.5;
    const ah = st.alignH || 'center';
    if (!st.anchor) x = ah === 'left' ? w * 0.16 : ah === 'right' ? w * 0.84 : w / 2;
    renderFxText({
      ctx, text: sample, x, y, fontPx: fs, fx,
      progress: 1, karaokeProg: fx.karaoke ? 0.5 : -1, S,
      align: ah, direction: st.direction || 'h', warp: st.warp || 'none'
    });
  });
}
const TRACK_SAMPLE = ['男声歌词', '女声歌词', '歌名 · 演唱者', '主持口播', '标注 A', '标注 B'];
