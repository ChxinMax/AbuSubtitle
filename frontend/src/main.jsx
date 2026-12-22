import React, { useState, useEffect, useCallback, useRef, useContext } from 'react';
import { createRoot } from 'react-dom/client';
import { api, wordsToSubtitles, parseSubtitleText } from './api.js';
import { renderFxText, paintFxSample, paintLayoutSample, paintSceneSample, karaokeSmoothProgress } from './fx-engine.js';
import { FX_TEMPLATES, FX_CATEGORIES, FX_TAGS, FX_BY_ID, fxToStyle, fxCatsForMode, fxDefaultCat, fxAllowedForMode } from './fx-presets.js';
import { LAYOUT_PRESETS, LAYOUT_CATEGORIES, LAYOUT_BY_ID, layoutToStyle } from './layout-presets.js';
import { allRenderTracks, trackStyle, trackSubs, mainTrackExclusions, SCENE_TEMPLATES, SCENE_CATEGORIES, SCENE_BY_ID, applySceneTemplate, TRACK_ROLES, TRACK_COLORS, makeTrack, ensureDefaultTracks, AUX_TRACK_ID } from './track-model.js';
import { normalizeFont, fontLabel, fontInstalled, isBundledFont, loadBundledFonts, configureFontMappings, DEFAULT_FONT } from './font-utils.js';
import { karaTiming, remapSyllablesForDelay } from './karaoke-timing.js';
import { DEFAULT_INTRO, DEFAULT_OUTRO, cardOf, cardDuration, cardWindow, cardVisibleAt,
  CARD_CATEGORIES, CARD_TEMPLATES, CARD_TEMPLATES_BY_WHICH, applyCardTemplate } from './card-timing.js';
import './style.css';
import { AppCtx } from './app-context.js';
import { fmt, formatDur, isPunched } from './helpers.js';
import { QCPage, BilingualPage, ReviewPage, ExportCenter } from './pages.jsx';

/* ============ hash 路由 ============ */
// hash 形如 #/new?mode=media：拆出 path 供路由匹配，query 供页面读取
function parseHash() {
  const raw = (location.hash || '#/AbuSubtitle').replace(/^#/, '') || '/AbuSubtitle';
  const qi = raw.indexOf('?');
  const path = qi < 0 ? raw : raw.slice(0, qi);
  const params = {};
  if (qi >= 0) new URLSearchParams(raw.slice(qi + 1)).forEach((v, k) => { params[k] = v; });
  return { path, params };
}
function useHashRoute() {
  const [route, setRoute] = useState(() => parseHash().path);
  useEffect(() => {
    const on = () => setRoute(parseHash().path);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const go = useCallback((p) => { location.hash = p; }, []);
  return [route, go];
}

// 侧边栏导航：tone 决定图标色调，tag 是右侧小标签，help 触发帮助弹窗，focus 跳导出中心并定位区块
const NAV = [
  { group: '创作中心', items: [
    { path: '/AbuSubtitle', icon: '⌂', label: '工作台首页', tone: 'amber' },
    { path: '/new',        icon: '＋', label: '新建项目',   tone: 'amber' },
    { path: '/projects',  icon: '▣', label: '工程库',     tone: 'amber' },
    { path: '/asr',        icon: '◎', label: '字幕识别',   tone: 'blue', tag: 'AI' },
  ]},
  { group: '字幕工作台', items: [
    { path: '/editor',    icon: '▤', label: '字幕编辑器', tone: 'blue',  blank: true },
    { path: '/qc',        icon: '✓', label: '质检 QC',    tone: 'green', tag: 'QC' },
    { path: '/bilingual', icon: '文', label: '双语翻译',   tone: 'violet' },
    { path: '/review',    icon: '审', label: '审阅批注',   tone: 'cyan' },
    { path: '/export',    icon: '⇩', label: '导出中心',   tone: 'amber', tag: '22' },
  ]},
  { group: '输出', items: [
    { path: '/live',   icon: '●', label: '实时直播字幕', tone: 'green' },
    { path: '/output', icon: '◉', label: '输出窗口 / OBS', tone: 'blue' },
  ]},
  { group: '系统运维', items: [
    { icon: '◈', label: '系统诊断', tone: 'cyan',   help: 'diagnostics' },
    { icon: '⛃', label: '数据备份', tone: 'violet', focus: 'backup' },
    { icon: '≡', label: '任务中心', tone: 'green',  focus: 'tasks' },
  ]},
  { group: '支持', items: [
    { path: '/help',  icon: '?',  label: '帮助',             tone: 'amber' },
    { path: '/about', icon: 'ⓘ', label: '关于 AbuSubtitle', tone: 'amber' },
  ]},
];

const DEFAULT_STYLE = {
  // 具体字体名，不用 CSS 通用族名——保证浏览器预览与 ASS Fontname/烧录 libass 用同一个字体
  kind: 'karaoke', fontSize: 60, fontFamily: DEFAULT_FONT, fontWeight: 'bold',
  primary: '#ffffff', secondary: '#35c8ff', outline: '#000000', outlineWidth: 3,
  maxLines: 2, gapHold: true, karaokeMode: 'sweep',
  karaokeDelay: 0, karaokeHold: 0
};

// 字体下拉：value 同时用于 CSS font-family（预览）与 ASS Fontname（导出/烧录），保证两边一致
// 只列 Windows 常见中文字体；跨平台的苹方/思源若本机已装会出现在 systemFonts 枚举里，不在此硬编码。
const FONT_OPTIONS = [
  { v: 'sans-serif', label: '系统默认' },
  { v: 'Microsoft YaHei', label: '微软雅黑' },
  { v: 'SimHei', label: '黑体' },
  { v: 'SimSun', label: '宋体' },
  { v: 'KaiTi', label: '楷体' },
  { v: 'FangSong', label: '仿宋' },
  { v: 'DengXian', label: '等线' },
];

// 画布规格：横屏 / 竖屏 / 方屏 / 自定义。写入 settings.canvas，全链路（预览·安全区·WYSIWYG·导出）共用
const CANVAS_PRESETS = [
  { id: 'landscape-1080p', name: '横屏 1920×1080', w: 1920, h: 1080, orientation: 'landscape' },
  { id: 'portrait-1080p', name: '竖屏 1080×1920', w: 1080, h: 1920, orientation: 'portrait' },
  { id: 'square-1080', name: '方屏 1080×1080', w: 1080, h: 1080, orientation: 'square' },
  { id: 'custom', name: '自定义', w: 1280, h: 720, orientation: 'custom' },
];
const DEFAULT_CANVAS = { preset: 'landscape-1080p', w: 1920, h: 1080, orientation: 'landscape' };

// 工程级帧率：时间轴刻度 / 时间码 SMPTE / 逐帧微调 / SCC·EDL·MicroDVD 帧码导出全链路共用（后端从 settings.fps 读）
const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 60];
// 时间码显示格式：smpte=HH:MM:SS:FF（帧级），seconds=MM:SS.cc（厘秒）
const TIMECODE_FORMATS = [['smpte', 'SMPTE 帧码 (HH:MM:SS:FF)'], ['seconds', '秒 · 厘秒 (MM:SS.cc)']];
// 预览底色：预设键 black/green/red 或任意 #RRGGBB 自定义色，同时作为纯色背景 MP4 的导出底色
const PREVIEW_BG = [['black', '黑色', '#000000'], ['green', '绿幕', '#00b40a'], ['red', '红幕', '#d32f2f']];
const isHexColor = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
const previewBgColor = (v) => (PREVIEW_BG.find(([k]) => k === v)?.[2]) || (isHexColor(v) ? String(v).toLowerCase() : '#000000');
const previewBgName = (v) => (PREVIEW_BG.find(([k]) => k === v)?.[1]) || (isHexColor(v) ? String(v).toUpperCase() : '黑色');

// 老工程兼容：从 settings 还原 canvas（新版读 settings.canvas，旧版读 resolution 字符串）
function canvasOf(project) {
  const s = (project && project.settings) || {};
  const c = s.canvas;
  if (c && c.w && c.h) {
    return { preset: c.preset || 'custom', w: Number(c.w) || 1920, h: Number(c.h) || 1080, orientation: c.orientation || 'custom' };
  }
  const m = String(s.resolution || '').match(/(\d+)\s*[x×]\s*(\d+)/i);
  if (m) {
    const w = Number(m[1]), h = Number(m[2]);
    const preset = CANVAS_PRESETS.find(p => p.w === w && p.h === h);
    return { preset: preset ? preset.id : 'custom', w, h, orientation: preset ? preset.orientation : (w > h ? 'landscape' : h > w ? 'portrait' : 'square') };
  }
  return { ...DEFAULT_CANVAS };
}
function canvasRes(c) { return c.w + 'x' + c.h; }
// 工程模式归一化：老工程 mode 里可能是 presetId（cinema/gold/...），统一收敛到 karaoke/media/live
function modeOf(project) {
  const m = project && project.mode;
  if (m === 'media' || m === 'live' || m === 'karaoke') return m;
  return 'karaoke';
}

// 系统样式模板库：按模式分组，与工程分离；项目存 templateId + style 覆盖值
const BUILTIN_TEMPLATES = [
  { id: 'karaoke-blue', mode: 'karaoke', name: '蓝白扫光', desc: '经典逐词 · 蓝白', style: { ...DEFAULT_STYLE, kind: 'karaoke', primary: '#ffffff', secondary: '#35c8ff', outlineWidth: 3 } },
  { id: 'karaoke-gold', mode: 'karaoke', name: '鎏金歌词', desc: '金字扫光 · 典雅', style: { ...DEFAULT_STYLE, kind: 'karaoke', primary: '#ffe9a8', secondary: '#ffffff', outline: '#3a2400', outlineWidth: 4 } },
  { id: 'karaoke-neon', mode: 'karaoke', name: '霓虹舞台', desc: '青粉渐变 · 动感', style: { ...DEFAULT_STYLE, kind: 'karaoke', primary: '#7dfff0', secondary: '#ff5ec8', outline: '#12002a', outlineWidth: 3 } },
  { id: 'media-cinema', mode: 'media', name: '电影字幕', desc: '白字黑边 · 稳重', style: { ...DEFAULT_STYLE, kind: 'plain', fontSize: 54, primary: '#ffffff', outline: '#000000', outlineWidth: 4 } },
  { id: 'media-minimal', mode: 'media', name: '极简白', desc: '细字无描边 · 干净', style: { ...DEFAULT_STYLE, kind: 'plain', fontSize: 48, fontWeight: 'normal', outlineWidth: 0, outline: 'transparent', primary: '#ffffff' } },
  { id: 'media-bilingual', mode: 'media', name: '双语对白', desc: '主白副青 · 清晰', style: { ...DEFAULT_STYLE, kind: 'plain', fontSize: 50, primary: '#ffffff', secondary: '#8fd9ff', outlineWidth: 3 } },
  { id: 'live-caption', mode: 'live', name: '直播字幕', desc: '高对比 · 快读', style: { ...DEFAULT_STYLE, kind: 'plain', fontSize: 46, primary: '#ffffff', outline: '#000000', outlineWidth: 4, maxLines: 2 } },
];

// 把一个工程的 style 画到 canvas（向导预览与编辑器共用，保证所见即所得）
// 解析 ASS override 标签（基础子集）：\pos(x,y) \fad(i,o) \t(t1,t2,...) \fs<n> \an<n> \c&H.. \move(x1,y1,x2,y2)
function parseAssEffect(raw, t, s, dur) {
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
function drawOneTrack(ctx, W, H, S, st, subs, time, excluded, track) {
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
const CARD_IMG_CACHE = new Map();
function cardImageOf(mid, onReady) {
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

function drawCard(ctx, W, H, S, w, time, onImgReady) {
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

function drawSubtitleCanvas(canvas, project, time, onImgReady) {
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
function CanvasTextLayer({ project, time, cv, track, tool, onCreateAt, onPatchBox, onText }) {
  const frameRef = React.useRef(null);
  const dragRef = React.useRef(null);             // 拖动实时状态（ref 避免闭包读旧值）
  const [drag, setDrag] = React.useState(null);   // 仅用于渲染 dragging 高亮
  const [editing, setEditing] = React.useState(null); // {id,val}
  const st = trackStyle(project, track);
  const W = cv.w, H = cv.h, S = Math.min(W, H) / 1080;
  const list = (track ? trackSubs(project, track) : (project.subtitles || []))
    .filter(s => isPunched(s) && time >= s.start - 0.001 && time <= s.end + 0.001)
    .slice(0, Math.max(1, st.maxLines || 2));
  const measureCtx = React.useMemo(() => { try { return document.createElement('canvas').getContext('2d'); } catch (e) { return null; } }, []);
  const rectOf = (s) => {
    const ass = parseAssEffect(s.effect, time, s, Math.max(0.1, s.end - s.start));
    const baseFs = ass.fontSize || st.fontSize || 60;
    let fs = baseFs * S, cx, cy;
    if (s.box && typeof s.box === 'object') {
      cx = (s.box.x ?? 0.5) * W; cy = (s.box.y ?? 0.5) * H; fs *= (s.box.scale || 1);
    } else {
      const ah = st.alignH || 'center';
      cx = ah === 'left' ? W * 0.16 : ah === 'right' ? W * 0.84 : W / 2;
      const pos = st.position || 'bottom';
      cy = pos === 'top' ? 90 * S : pos === 'center' ? H / 2 : H - 130 * S;
      if (st.anchor && Array.isArray(st.anchor)) { cx = st.anchor[0] * W; cy = st.anchor[1] * H; }
      if (ass.pos) { cx = ass.pos[0] * W / 1280; cy = ass.pos[1] * H / 720; }
    }
    const text = s.text || '';
    let tw = Array.from(text).length * fs;
    if (measureCtx) { measureCtx.font = (st.fontWeight || 'bold') + ' ' + fs + 'px ' + (st.fontFamily || 'sans-serif'); tw = measureCtx.measureText(text).width || tw; }
    const bx = s.box && typeof s.box === 'object' ? (s.box.scale || 1) : 1;
    return { cx, cy, w: Math.max(24 * bx, tw + 18 * S * bx), h: fs * 1.35, fs };
  };
  const beginDrag = (e, s, mode) => {
    e.stopPropagation(); e.preventDefault();
    if (mode === 'move') setEditing(null);
    const r = rectOf(s);
    const orig = s.box && typeof s.box === 'object' ? { x: s.box.x ?? 0.5, y: s.box.y ?? 0.5, scale: s.box.scale || 1 }
      : { x: r.cx / W, y: r.cy / H, scale: 1 };
    const fr0 = frameRef.current.getBoundingClientRect();
    const dragState = { id: s.id, mode, sx: e.clientX, sy: e.clientY, orig,
      cx: fr0.left + r.cx / W * fr0.width, cy: fr0.top + r.cy / H * fr0.height }; // 中心点屏幕坐标
    dragRef.current = dragState;
    setDrag(dragState);
    const move = (ev) => {
      const d = dragRef.current; if (!d) return;
      const fr = frameRef.current ? frameRef.current.getBoundingClientRect() : fr0;
      if (d.mode === 'move') {
        const nx = d.orig.x + (ev.clientX - d.sx) / Math.max(1, fr.width);
        const ny = d.orig.y + (ev.clientY - d.sy) / Math.max(1, fr.height);
        onPatchBox(d.id, { x: +Math.max(0, Math.min(1, nx)).toFixed(4), y: +Math.max(0, Math.min(1, ny)).toFixed(4) });
      } else {
        // 沿角点径向投影计算倍率：向外拖放大、向内拖缩小，拖过中心也不会反向放大
        const vx = d.sx - d.cx, vy = d.sy - d.cy;
        const r0 = Math.hypot(vx, vy);
        const ux = vx / Math.max(1, r0), uy = vy / Math.max(1, r0);
        const delta = (ev.clientX - d.sx) * ux + (ev.clientY - d.sy) * uy;
        const sc = Math.max(0.25, Math.min(5, d.orig.scale * ((r0 + delta) / Math.max(20, r0))));
        onPatchBox(d.id, { scale: +sc.toFixed(3) });
      }
    };
    const up = () => { dragRef.current = null; setDrag(null); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  const onFrameDown = (e) => {
    if (e.button !== 0) return;
    const fr = frameRef.current.getBoundingClientRect();
    const nx = (e.clientX - fr.left) / Math.max(1, fr.width);
    const ny = (e.clientY - fr.top) / Math.max(1, fr.height);
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
    setEditing(null);
    // 文字工具在空白处单击新增；选择工具只取消编辑，不误增字幕行
    if (tool !== 'text') return;
    const id = onCreateAt(+nx.toFixed(4), +ny.toFixed(4));
    // 创建会触发 project 更新与重渲染，延迟一帧再进入编辑态，避免被 null 覆盖
    if (id) setTimeout(() => setEditing({ id, val: '' }), 0);
  };
  const commitEdit = () => {
    if (editing) { onText(editing.id, editing.val); setEditing(null); }
  };
  return <div className="canvas-text-layer" ref={frameRef} onMouseDown={onFrameDown}>
    <div className="canvas-layer-tip">{tool === 'text'
      ? '文字工具：空白单击新增 · 双击改文字 · 拖框移动 · 拖角点缩放文字'
      : '选择工具：拖动字幕移动/缩放 · 双击改文字 · 按 T 在空白处新增'}</div>
    {list.map(s => {
      const r = rectOf(s);
      const sc = s.box && typeof s.box === 'object' ? (s.box.scale || 1) : 1;
      const isEditing = editing && editing.id === s.id;
      return <div key={s.id}
        className={'canvas-sub-box' + (isEditing ? ' editing' : '') + (drag && drag.id === s.id ? ' dragging' : '')}
        style={{ left: ((r.cx - r.w / 2) / W * 100) + '%', top: ((r.cy - r.h / 2) / H * 100) + '%',
          width: (r.w / W * 100) + '%', height: (r.h / H * 100) + '%' }}
        onMouseDown={e => beginDrag(e, s, 'move')}
        onDoubleClick={e => { e.stopPropagation(); setEditing({ id: s.id, val: s.text || '' }); }}>
        <span className="canvas-sub-size" style={{ fontSize: Math.max(11, Math.min(44, 12 * sc)) + 'px' }}>
          字号 {Math.round(r.fs)} · {sc.toFixed(2)}×
        </span>
        {isEditing
          ? <input className="canvas-sub-input" autoFocus value={editing.val}
              onMouseDown={e => e.stopPropagation()}
              onChange={e => setEditing({ ...editing, val: e.target.value })}
              onBlur={commitEdit}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitEdit(); } if (e.key === 'Escape') setEditing(null); }} />
          : (!s.text && <span className="canvas-sub-text" style={{ fontSize: Math.max(12, Math.min(48, 12 * sc)) + 'px' }}>双击输入文字</span>)}
        {['lt', 't', 'rt', 'l', 'r', 'lb', 'b', 'rb'].map(k =>
          <span key={k} className={'canvas-handle ' + k} onMouseDown={e => beginDrag(e, s, 'scale')}></span>)}
      </div>;
    })}
  </div>;
}


/* ============ 花字/特效模板库 ============ */
function FxThumb({ fx, sample }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const W = 240, H = 100;
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    paintFxSample(ctx, fx, W, H, sample || '花字');
  }, [fx, sample]);
  return <canvas ref={ref} className="fx-thumb-canvas" />;
}

function FxLibrary({ activeId, onApply, onSave, compact, mode, onlyCats = null }) {
  // onlyCats 用于右侧「动画 / 花字 / 特效库」独立入口：每个入口只看自己的分类
  const cats = onlyCats
    ? FX_CATEGORIES.filter(c => onlyCats.includes(c.id))
    : fxCatsForMode(mode);
  const [cat, setCat] = useState(() => onlyCats ? (cats[0]?.id || '') : fxDefaultCat(mode));
  const [tag, setTag] = useState('');
  const [q, setQ] = useState('');
  // 模式切换时：默认分类跳到该模式主类，并清掉可能已失效的 tag，避免空列表
  useEffect(() => {
    setCat(onlyCats ? (cats[0]?.id || '') : fxDefaultCat(mode));
    setTag('');
  }, [mode, onlyCats?.join(',')]);
  const allowed = onlyCats || fxAllowedForMode(mode);
  const list = FX_TEMPLATES.filter(t =>
    allowed.includes(t.cat) &&                            // 只显示当前模式允许的分类
    (cat ? t.cat === cat : true) &&
    (!tag || t.tag === tag) &&
    (!q || t.name.includes(q) || t.desc.includes(q) || t.tag.includes(q))
  );
  const sampleByCat = { text: '字幕', anim: '绽放', bubble: '对白', flower: '花字' };
  return <div className={'fx-lib' + (compact ? ' compact' : '')}>
    <div className="fx-cats">
      {cats.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
    </div>
    <div className="fx-toolbar">
      <div className="fx-tags">
        <button className={!tag ? 'on' : ''} onClick={() => setTag('')}>全部</button>
        {FX_TAGS.map(t => <button key={t} className={tag === t ? 'on' : ''} onClick={() => setTag(t)}>{t}</button>)}
      </div>
      <input className="fx-search" placeholder="搜索特效…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="fx-grid">
      {list.map(t => <button key={t.id} className={'fx-card' + (activeId === t.id ? ' on' : '')} onClick={() => onApply(t)} title={t.desc}>
        <div className="fx-thumb">
          <FxThumb fx={t.fx} sample={sampleByCat[t.cat] || '花字'} />
          {t.vip && <span className="fx-vip" title="精选特效">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="应用此特效">应用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.tag}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的特效，换个分类或关键词试试</div>}
    </div>
    {onSave && <button className="fx-save" onClick={onSave}>＋ 把当前字幕样式保存到我的模板</button>}
  </div>;
}

/* ============ 排版模板库（成品版式，一键套用到字幕组） ============ */
function LayoutThumb({ tpl }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const W = 260, H = 108;
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    paintLayoutSample(ctx, tpl, W, H);
  }, [tpl]);
  return <canvas ref={ref} className="layout-thumb-canvas" />;
}

function LayoutLibrary({ activeId, onApply, onSave, mode }) {
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const list = LAYOUT_PRESETS.filter(t =>
    (cat === 'all' || t.cat === cat) &&
    (!q || t.name.includes(q) || t.desc.includes(q))
  );
  return <div className="layout-lib">
    <div className="layout-hint">选一个成品版式，一键套用到全片字幕：位置 · 对齐 · 字号 · 行距 · 花字 · 双语都一起变。</div>
    <div className="fx-cats">
      {LAYOUT_CATEGORIES.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
    </div>
    <div className="fx-toolbar">
      <div className="fx-tags"><span className="layout-count">{list.length} 套排版</span></div>
      <input className="fx-search" placeholder="搜索排版…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="layout-grid">
      {list.map(t => <button key={t.id} className={'layout-card' + (activeId === t.id ? ' on' : '')} onClick={() => onApply(t)} title={t.desc}>
        <div className="layout-thumb">
          <LayoutThumb tpl={t} />
          {t.vip && <span className="fx-vip" title="精选版式">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="套用此版式">套用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.desc}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的排版，换个分类或关键词试试</div>}
    </div>
    {onSave && <button className="fx-save" onClick={onSave}>＋ 把当前排版保存到我的模板</button>}
  </div>;
}

function SceneThumb({ tpl }) {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    c.width = 220; c.height = 92;
    paintSceneSample(c.getContext('2d'), tpl, c.width, c.height);
  }, [tpl]);
  return <canvas ref={ref} className="fx-thumb-canvas" />;
}

function SceneLibrary({ activeId, onApply }) {
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const list = SCENE_TEMPLATES.filter(t =>
    (cat === 'all' || t.cat === cat) &&
    (!q || t.name.includes(q) || t.desc.includes(q))
  );
  return <div className="layout-lib">
    <div className="layout-hint">场景模板 = 一整套多轨布局（对唱分轨 / 歌名+歌词+口播 / 竖排 / 飘动）。套用后自动建立轨道，主字幕数据不变。</div>
    <div className="fx-cats">
      {SCENE_CATEGORIES.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
    </div>
    <div className="fx-toolbar">
      <div className="fx-tags"><span className="layout-count">{list.length} 套场景</span></div>
      <input className="fx-search" placeholder="搜索场景…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="layout-grid">
      {list.map(t => <button key={t.id} className={'layout-card' + (activeId === t.id ? ' on' : '')} onClick={() => onApply(t)} title={t.desc}>
        <div className="layout-thumb">
          <SceneThumb tpl={t} />
          {t.vip && <span className="fx-vip" title="精选">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="套用此场景">套用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.desc}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的场景</div>}
    </div>
  </div>;
}

function CardThumb({ tpl }) {
  const ref = useRef(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    c.width = 320; c.height = 180;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, c.width, c.height);
    const card = { ...tpl.card, text: tpl.sampleText || '', subtitle: tpl.sampleSubtitle || '' };
    const dur = Number(card.duration) || 3;
    drawCard(ctx, c.width, c.height, c.height / 1080,
      { card, start: 0, end: dur }, dur / 2, () => setTick(t => t + 1));
  }, [tpl, tick]);
  return <canvas ref={ref} className="fx-thumb-canvas" />;
}

function CardTemplateLibrary({ which, builtins, customs, activeId, replaceText, onReplaceText, onApply, onSave }) {
  const [cat, setCat] = useState('all');
  const [q, setQ] = useState('');
  const list = [...builtins, ...customs].filter(t =>
    (cat === 'all' || t.cat === cat) &&
    (!q || t.name.includes(q) || t.desc.includes(q))
  );
  const label = which === 'intro' ? '片头' : '片尾';
  return <div className="layout-lib card-tpl-lib">
    <div className="layout-hint">{list.length} 套{label}模板 · 点缩略图一键套用外观与时长，默认保留已填文字</div>
    <div className="card-tpl-bar">
      <div className="fx-cats">
        {CARD_CATEGORIES.map(c => <button key={c.id} className={cat === c.id ? 'on' : ''} onClick={() => setCat(c.id)}>{c.name}</button>)}
      </div>
      <input className="fx-search" placeholder="搜索…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <div className="layout-grid">
      {list.map(t => <button key={t.id} className={'layout-card' + (activeId === t.id ? ' on' : '')}
        onClick={() => onApply(t, replaceText)} title={t.desc}>
        <div className="layout-thumb">
          <CardThumb tpl={t} />
          {t._custom && <span className="fx-vip" title="我的模板">◆</span>}
          {activeId === t.id && <span className="fx-active" title="当前使用">✓</span>}
          <span className="fx-apply" title="套用此模板">套用</span>
        </div>
        <div className="fx-card-meta"><b>{t.name}</b><small>{t.desc}</small></div>
      </button>)}
      {!list.length && <div className="fx-empty">没有匹配的{label}模板</div>}
    </div>
    <label className="studio-check card-tpl-replace"><input type="checkbox" checked={replaceText} onChange={e => onReplaceText(e.target.checked)} /> 套用时同时填入示例文字</label>
    {onSave && <button className="fx-save" onClick={onSave}>＋ 把当前{label}保存到我的模板</button>}
  </div>;
}

/* ============ 外壳 ============ */
function Shell({ go, children }) {
  const { health, collapsed, setCollapsed, createDraft } = useContext(AppCtx);
  const route = (location.hash || '#/AbuSubtitle').replace(/^#/, '');
  const active = '/' + (route.split('/').filter(Boolean)[0] || 'AbuSubtitle');
  // 「字幕编辑器」是工具入口：点它新建干净的空白工程，而不是恢复最近工程。
  // 继续上次编辑请走「工程库」或首页「最近工程」。
  // help 走帮助弹窗事件；focus 先跳导出中心再滚动定位；blank 新建空白工程。
  const activateNav = (it) => {
    if (it.help) { window.dispatchEvent(new CustomEvent('abusub:help', { detail: it.help })); return; }
    if (it.focus) { sessionStorage.setItem('abusub.focus', it.focus); go('/export'); return; }
    if (it.blank) { createDraft(); return; }
    go(it.path);
  };
  return (
    <div className={'app ' + (collapsed ? 'collapsed' : '')}>
      <aside className="rail">
        <div className="brand" onClick={() => go('/AbuSubtitle')} title="返回工作台首页">
          <span className="logo">A</span>
          {!collapsed && <span className="brand-txt">AbuSubtitle<small>工业级字幕工作站 · v2.1</small></span>}
        </div>
        <button className="fold" onClick={() => setCollapsed(c => !c)} title="折叠/展开导航">{collapsed ? '»' : '«'}</button>
        <nav>
          {NAV.map(g => (
            <div className="nav-group" key={g.group}>
              {!collapsed && <div className="nav-title">{g.group}</div>}
              {g.items.map((it, idx) => (
                <button key={it.path || it.label} className={'nav-item tone-' + (it.tone || 'amber') + (active && active === it.path ? ' on' : '')}
                  onClick={() => activateNav(it)} title={it.blank ? '新建空白工程并打开编辑器' : it.label}>
                  <span className="nav-ico">{it.icon}</span>
                  {!collapsed && <span className="nav-label">{it.label}</span>}
                  {!collapsed && it.tag && <span className="nav-tag">{it.tag}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="rail-foot">
          <span className={'dot ' + (health?.gpu === 'cuda' ? 'green' : '')}></span>
          {!collapsed && <span>{health ? (health.gpu === 'cuda' ? 'GPU 加速就绪' : 'CPU 模式') : '连接中…'}</span>}
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}

/* ============ 三种主模式 ============ */
const MODES = [
  { id: 'karaoke', name: '卡拉 OK 模式', desc: '逐词扫光 · 歌词级时间轴', icon: '♫', path: '/new' },
  { id: 'media', name: '媒体制作模式', desc: '影视字幕 · 双语 · QC · 成片', icon: '▤', path: '/new' },
  { id: 'live', name: '实时直播模式', desc: '麦克风流式识别 · OBS 透明输出', icon: '●', path: '/live' },
];

function ModeTabs({ active = 'karaoke', onSelect }) {
  return (
    <div className="mode-tabs">
      {MODES.map(m => (
        <button key={m.id} className={'mode-tab ' + (active === m.id ? 'on' : '')}
          onClick={() => onSelect && onSelect(m)}>
          <span className="mode-ico">{m.icon}</span>
          <span className="mode-copy"><b>{m.name}</b><small>{m.desc}</small></span>
        </button>
      ))}
    </div>
  );
}

/* ============ 桌面工作站外壳 ============ */
// 面板布局尺寸 clamp：非法值回退默认，合法值限制在范围内
const clampLayout = (v, min, max, fallback) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
// 默认布局基准：三栏 + 底部时间轴的黄金比例（编辑区/预览区均衡，属性区略窄，时间轴留足高度）
// 数值取自 1680px 宽窗口的实测渲染尺寸（左 613 / 右 410 / 底 292，中间预览自适应≈613）
const DEFAULT_LAYOUT = { leftW: 613, rightW: 410, bottomH: 292 };

function StudioFrame({ project, dirty, mode, onModeChange, go, health, left, right, bottom, children, onSave, onSaveAs, onClose, onExport, onEditAction = null, onCanvasChange = null, onRename = null, onUndo = null, canUndo = false, onRedo = null, canRedo = false }) {
  const p = project;
  // ===== 可拖拽面板布局：左栏宽 / 右栏宽 / 底部时间轴高（持久化到 localStorage） =====
  const [layout, setLayout] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('abusub.layout.v1') || '{}');
      return {
        leftW: clampLayout(s.leftW, 140, 620, DEFAULT_LAYOUT.leftW),
        rightW: clampLayout(s.rightW, 120, 560, DEFAULT_LAYOUT.rightW),
        bottomH: clampLayout(s.bottomH, 110, 460, DEFAULT_LAYOUT.bottomH),
      };
    } catch { return { ...DEFAULT_LAYOUT }; }
  });
  const startResize = (dir, e) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const base = { ...layout };
    const onMove = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      const next = { ...base };
      if (dir === 'left') next.leftW = clampLayout(base.leftW + dx, 140, Math.min(620, window.innerWidth - base.rightW - 120));
      if (dir === 'right') next.rightW = clampLayout(base.rightW - dx, 120, Math.min(560, window.innerWidth - base.leftW - 260));
      if (dir === 'bottom') next.bottomH = clampLayout(base.bottomH - dy, 110, Math.min(460, window.innerHeight - 200));
      setLayout(next);
    };
    const cls = dir === 'bottom' ? 'abusub-resizing-h' : 'abusub-resizing-v';
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove(cls);
      setLayout(cur => { try { localStorage.setItem('abusub.layout.v1', JSON.stringify(cur)); } catch {} return cur; });
    };
    document.body.classList.add(cls);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  // 时间轴右侧竖条：拖动直接伸缩时间轴高度（与顶部 splitter 共用同一套逻辑）
  const resizeBottomRef = useRef(null);
  resizeBottomRef.current = (e) => startResize('bottom', e);
  useEffect(() => {
    const onResize = (e) => { if (resizeBottomRef.current) resizeBottomRef.current(e.detail); };
    window.addEventListener('abusub-resize-bottom', onResize);
    return () => window.removeEventListener('abusub-resize-bottom', onResize);
  }, []);
  const layoutStyle = {
    '--left-w': layout.leftW + 'px',
    '--right-w': layout.rightW + 'px',
    '--bottom-h': layout.bottomH + 'px',
  };
  const [modeMenu, setModeMenu] = useState(false);
  const [canvasMenu, setCanvasMenu] = useState(false);   // 顶栏画布规格下拉
  const [renaming, setRenaming] = useState(false);       // studio-meta 行：工程名重命名
  const [nameDraft, setNameDraft] = useState('');
  const beginRename = () => { if (!onRename) return; setNameDraft(p?.name || '未命名工程'); setRenaming(true); };
  const commitRename = async () => {
    setRenaming(false);
    const name = nameDraft.trim();
    if (!name || name === p?.name) return;
    if (onRename) await onRename(name);
  };
  const [openMenu, setOpenMenu] = useState(null);   // 当前展开的顶级菜单 label
  const [helpView, setHelpView] = useState(null);   // 诊断弹窗（关于已独立为 /about 页面）
  const [logText, setLogText] = useState('');
  const [logFile, setLogFile] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [diagInfo, setDiagInfo] = useState(null);
  const menuRef = useRef(null);
  const modeRef = useRef(null);   // 模式切换下拉容器（独立于菜单 nav，需一起判定"点击内部"）
  const canvasRef = useRef(null); // 画布规格下拉容器
  // 点击菜单/模式/画布下拉外部才关闭；点下拉内部不关，避免 mousedown 卸载 DOM 导致 click 落空
  useEffect(() => {
    const onDoc = (e) => {
      const inMenu = menuRef.current && menuRef.current.contains(e.target);
      const inMode = modeRef.current && modeRef.current.contains(e.target);
      const inCanvas = canvasRef.current && canvasRef.current.contains(e.target);
      if (!inMenu && !inMode && !inCanvas) { setOpenMenu(null); setModeMenu(false); setCanvasMenu(false); }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  const openHelp = (kind) => {
    setHelpView(kind);
    if (kind === 'diagnostics') {
      setDiagInfo(null);
      setLogOpen(false); setLogText(''); setLogLoading(false);
      api.diagnostics().then(setDiagInfo).catch(e => setDiagInfo({ error: e.message }));
    }
  };
  // 运行日志只在系统诊断内按需展开，不作为普通用户的一级菜单
  const toggleDiagLog = () => {
    const next = !logOpen;
    setLogOpen(next);
    if (next && !logText) {
      setLogLoading(true);
      api.logs(300).then(r => { setLogText(r.lines.join('')); setLogFile(r.file); })
        .catch(e => setLogText('读取日志失败：' + e.message))
        .finally(() => setLogLoading(false));
    }
  };
  // 首页能力矩阵等子组件通过事件请求打开帮助弹窗（如系统诊断）
  useEffect(() => {
    const onHelp = (e) => openHelp(e.detail);
    window.addEventListener('abusub:help', onHelp);
    return () => window.removeEventListener('abusub:help', onHelp);
  }, []);
  // 菜单项：[label, action, opts]；action '-' 为分隔线，其余走 runAction
  const runAction = (action, opts = {}) => {
    setOpenMenu(null);
    switch (action) {
      case 'help:diagnostics': openHelp('diagnostics'); break;
      case 'focus:backup': sessionStorage.setItem('abusub.focus', 'backup'); go('/export'); break;
      case 'focus:tasks': sessionStorage.setItem('abusub.focus', 'tasks'); go('/export'); break;
      case 'save': if (onSave) onSave(); break;
      case 'saveas': if (onSaveAs) onSaveAs(); break;
      case 'undo': if (onUndo) onUndo(); break;
      case 'redo': if (onRedo) onRedo(); break;
      case 'close': if (onClose) onClose(); break;
      case 'resetLayout': {
        // 恢复到工程默认布局（与首次打开的黄金比例一致），并同步持久化
        const d = { ...DEFAULT_LAYOUT };
        setLayout(d);
        try { localStorage.setItem('abusub.layout.v1', JSON.stringify(d)); } catch {}
        break;
      }
      default:
        // 编辑器注入的自定义动作（轨道/贴纸等），返回 true 表示已处理
        if (onEditAction && onEditAction(action)) break;
        // 工具栏类动作只在编辑器内生效，非编辑器页面点选时不要误跳路由
        if (action && action.startsWith('act:')) break;
        if (action) go(action); // 路由路径
    }
  };
  const renderMenuItems = (items) => items.map((it, i) => {
    if (it[0] === '-') return <div className="studio-menu-sep" key={'sep' + i}></div>;
    const [label, action, opts] = it;
    return <button key={label + i} disabled={!!(opts && opts.disabled)}
      onClick={() => runAction(action, opts)}>{label}</button>;
  });
  // 模式切换：主编辑器传了 onModeChange 就原地切工程；直播/空编辑器等无回调页面按模式跳对应入口
  const changeMode = (m) => {
    if (onModeChange) { onModeChange(m); return; }
    if (m === 'live') { go('/live'); return; }
    go('/new?mode=' + m);
  };
  // 菜单按行业惯例分组：文件=工程生命周期；编辑=内容改动；视图=工作区呈现；
  // 工具=作用于当前工程的加工；工作区=跨页面的场景/运维入口；帮助=排障与说明。
  // 每个入口只出现一次，避免"字幕识别"在文件和识别里各挂一份这类重复。
  const menus = [
    { label: '文件', items: [
      ['新建项目', '/new'],
      ['打开工程库', '/projects'],
      '-',
      ...(onEditAction ? [
        ['导入音频 / 视频…', 'act:importMedia'],
        ['导入字幕文件…', 'act:importSubtitle'],
        '-',
      ] : []),
      ...(onSave ? [['保存', 'save'], ['另存为（副本）', 'saveas']] : []),
      '-',
      ...(onEditAction ? [['项目设置', 'act:openCanvas']] : []),
      '-',
      ['导出中心', '/export'],
      '-',
      ...(onClose ? [['关闭项目', 'close']] : []),
      ['返回首页', '/AbuSubtitle'],
    ] },
    { label: '编辑', items: [
      ...(onUndo ? [
        ['↶ 撤销 (Ctrl+Z)', 'undo', { disabled: !canUndo }],
        ['↷ 重做 (Ctrl+Shift+Z)', 'redo', { disabled: !canRedo }],
      ] : []),
      ...(onEditAction ? [
        '-',
        // 剪贴板：Premiere 编辑菜单核心三件套
        ['剪切 (Ctrl+X)', 'act:cut'],
        ['复制 (Ctrl+C)', 'act:copy'],
        ['粘贴到播放头 (Ctrl+V)', 'act:paste'],
        '-',
        // 字幕行编辑
        ['＋ 新增字幕行', 'act:addSub'],
        ['删除选中行 (Delete)', 'act:delSub'],
        ['合并到下一行', 'act:mergeNext'],
        ['从中间拆分', 'act:splitAt'],
        '-',
        ['查找 / 批量替换…', 'act:findReplace'],
      ] : []),
      ...(onUndo && onEditAction ? ['-'] : []),
      ...(onEditAction ? [
        // 轨道结构：真正改变工程结构的动作留在这里；面板/模板入口归到「视图」与属性面板
        ['＋ 新建字幕轨', 'act:addCaptionTrack'],
        ['＋ 添加图片 / 视频轨', 'act:addImageTrack'],
      ] : []),
      ...(onEditAction || onUndo ? [] : [['在编辑器中打开', '/editor']]),
    ] },
    { label: '视图', items: [
      ['恢复默认布局', 'resetLayout'],
      ...(onEditAction ? [
        '-',
        ['全屏预览', 'act:fullscreen'],
        ['轨道与贴纸面板', 'act:openTrackMgr'],
      ] : []),
    ] },
    { label: '工具', items: [
      // 编辑器内即时加工，按「打轴 → 校准 → 逐词 → 质检」的加工流水线顺序
      ...(onEditAction ? [
        ['⚡ 自动打轴', 'act:autoTiming'],
        ['时间校准（偏移 / 两点 / 多点）', 'act:timeCalib'],
        ['逐词编辑器', 'act:inspectorWord'],
        ['快速质检', 'act:inspectorQc'],
        '-',
      ] : []),
      // 独立流程页面
      ['字幕识别', '/asr'],
      ['质检 QC', '/qc'],
      ['双语翻译', '/bilingual'],
      ['审阅批注', '/review'],
    ] },
    { label: '工作区', items: [
      // 系统运维组：自检 → 队列 → 数据，与左侧导航「系统运维」组对齐
      ['系统诊断', 'help:diagnostics'],
      ['任务中心', 'focus:tasks'],
      ['数据备份', 'focus:backup'],
      '-',
      // 输出场景：工作流终点，收尾
      ['输出窗口', '/output'],
    ] },
    { label: '帮助', items: [
      ['使用帮助', '/help'],
      ...(onEditAction ? [['键盘快捷键', 'act:shortcuts']] : []),
      '-',
      ['关于 AbuSubtitle', '/about'],
    ] },
  ];
  return (
    <>
    <div className="studio" style={layoutStyle}>
      <header className="studio-top">
        <div className="studio-brand" onClick={() => go('/AbuSubtitle')} title="返回首页">
          <span className="studio-logo">A</span>
          <span className="studio-brand-name">AbuSubtitle<em>STUDIO</em></span>
        </div>
        <div className="studio-mode-badge-wrap" ref={modeRef}>
          <button className="studio-mode-badge" title="当前项目模式 · 点击切换" onClick={() => setModeMenu(v => !v)}>
            <span className="studio-mode-dot"></span>{MODES.find(m => m.id === mode)?.name.replace('模式', '') || '卡拉 OK'}<span className="studio-mode-caret">▾</span>
          </button>
          {modeMenu && <div className="studio-mode-menu">
            <div className="studio-mode-menu-title">切换项目模式</div>
            {MODES.map(m => <button key={m.id} className={mode === m.id ? 'on' : ''}
              onClick={() => { setModeMenu(false); changeMode(m.id); }}>
              <span className="studio-mode-ico">{m.icon}</span>
              <span><b>{m.name}</b><small>{m.desc}</small></span>
              {mode === m.id && <span className="studio-mode-check">✓</span>}
            </button>)}
          </div>}
        </div>
        <nav className="studio-menu" ref={menuRef}>
          {menus.map(m => <div className={'studio-menu-item' + (openMenu === m.label ? ' open' : '')} key={m.label}>
            <button onClick={() => { setModeMenu(false); setOpenMenu(v => v === m.label ? null : m.label); }}>{m.label}</button>
            <div className="studio-menu-pop">
              {renderMenuItems(m.items)}
            </div>
          </div>)}
        </nav>
        <div className="studio-top-right">
          {onCanvasChange && <div className="studio-canvas-wrap" ref={canvasRef}>
            <button className="studio-canvas-btn" title="切换画布规格（预览·安全区·导出全链路共用）"
              onClick={() => { setModeMenu(false); setOpenMenu(null); setCanvasMenu(v => !v); }}>
              <span className="studio-canvas-ico">▣</span>{p ? canvasRes(canvasOf(p)).replace('x', '×') : '1920×1080'}<span className="studio-mode-caret">▾</span>
            </button>
            {canvasMenu && <div className="studio-canvas-menu">
              <div className="studio-mode-menu-title">画布规格 · 全链路共用</div>
              {CANVAS_PRESETS.map(c => {
                const cur = canvasOf(p || {});
                const on = cur.w === c.w && cur.h === c.h;
                return <button key={c.id} className={on ? 'on' : ''}
                  onClick={() => { setCanvasMenu(false); onCanvasChange({ preset: c.id, w: c.w, h: c.h, orientation: c.orientation }); }}>
                  <span className="studio-canvas-ico">{c.orientation === 'portrait' ? '▯' : c.orientation === 'square' ? '□' : '▭'}</span>
                  <b>{c.name}</b>
                  {on && <span className="studio-mode-check">✓</span>}
                </button>;
              })}
            </div>}
          </div>}
          <span className={'studio-status ' + (health?.gpu === 'cuda' ? 'ok' : '')}
            title={health?.gpuDetail ? '推理设备：' + health.gpuDetail + '\n引擎：' + (health?.engine || 'idle') : '本地推理引擎状态'}>
            <i className="studio-status-dot"></i>{health?.gpu === 'cuda' ? 'GPU 加速' : 'CPU 模式'} · {health?.engine || '待命'}
          </span>
          {onSave && <button className="studio-action" onClick={onSave}>保存{dirty ? ' •' : ''}</button>}
          {onExport && <button className="studio-action primary" onClick={onExport}>导出</button>}
        </div>
      </header>
      <div className="studio-main">
        <div className="studio-work">
          <div className="studio-meta">
            {renaming
              ? <input className="proj-rename-input" autoFocus value={nameDraft}
                  onChange={e => setNameDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={e => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(false); }} />
              : <span className={'proj-rename' + (onRename ? '' : ' readonly')} title={onRename ? '点击重命名工程' : ''} onClick={beginRename}>
                  项目名称：{p?.name || '未命名工程'}{onRename && <span className="proj-rename-pen">✎</span>}{dirty && <i className="studio-dirty" title="有未保存修改">●</i>}
                </span>}
          </div>
          <div className="studio-body">
            <aside className="studio-left">{left}</aside>
            <div className="studio-splitter studio-splitter-v" title="拖动调整左侧面板宽度" onMouseDown={e => startResize('left', e)}><i></i></div>
            <main className="studio-center">{children}</main>
          </div>
        </div>
        <div className="studio-splitter studio-splitter-v studio-splitter-right" title="拖动调整属性面板宽度" onMouseDown={e => startResize('right', e)}><i></i></div>
        <aside className="studio-right">{right}</aside>
      </div>
      <div className="studio-splitter studio-splitter-h" title="拖动调整时间轴高度" onMouseDown={e => startResize('bottom', e)}><i></i></div>
      <footer className="studio-bottom">{bottom}</footer>
    </div>
    {helpView && <div className="wysiwyg-modal help-modal" onClick={() => setHelpView(null)}>
      <div className="help-modal-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head">
          <b>系统诊断</b>
          <button onClick={() => setHelpView(null)}>✕</button>
        </div>
        <div className="help-modal-body">
          {helpView === 'diagnostics' && <div className="help-version">
            {diagInfo ? <>
              <div className="help-version-row"><span>总体状态</span><b className={diagInfo.ok ? 'ok-text' : 'err-text'}>{diagInfo.ok ? '就绪' : '异常'}</b></div>
              <div className="help-version-row"><span>格式 / QC 引擎</span><b>{diagInfo.engines?.subtitleFormats || 0} 种字幕格式 · {diagInfo.engines?.qc || '—'}</b></div>
              <div className="help-version-row"><span>ffmpeg</span><b>{diagInfo.ffmpegReady ? '可用' : '未找到'}</b></div>
              <div className="help-version-row"><span>前端产物</span><b>{diagInfo.frontendBuilt ? '已构建' : '缺失'}</b></div>
              <div className="help-version-row"><span>内置字体</span><b>{diagInfo.bundledFonts} 个文件</b></div>
              <div className="help-version-row"><span>GPU / 引擎</span><b>{diagInfo.gpu || 'cpu'} · {diagInfo.engine || '—'}</b></div>
              <div className="help-version-row"><span>模型</span><b>{diagInfo.activeModel || '—'} · {diagInfo.models?.length || 0} 个可用</b></div>
              <div className="help-version-row"><span>Schema</span><b>v{diagInfo.schemaVersion || 1}</b></div>
              <div className="help-version-row"><span>磁盘可用</span><b>{diagInfo.disk?.free != null ? (diagInfo.disk.free / 1073741824).toFixed(1) + ' GB' : '—'}</b></div>
              <div className="help-version-row"><span>任务队列</span><b>排队 {diagInfo.tasks?.queued || 0} · 运行 {diagInfo.tasks?.running || 0} · 失败 {diagInfo.tasks?.error || 0}</b></div>
              <div className="hint-block" style={{ marginTop: 10 }}>
                {diagInfo.ffmpegReady && diagInfo.frontendBuilt ? '关键链路自检通过。若导出异常，可展开下方运行日志。' : '存在未就绪项，请按提示检查 ffmpeg 或重建前端产物。'}
              </div>
              <div className="help-log-toggle">
                <button onClick={toggleDiagLog}>{logOpen ? '▾ 收起运行日志' : '▸ 运行日志（排障）'}</button>
                {logOpen && <div className="help-log-wrap">
                  <div className="help-log-path">{logFile || '后端日志文件'}</div>
                  <pre className="help-log">{logLoading ? '正在读取日志…' : (logText || '暂无日志内容')}</pre>
                </div>}
              </div>
            </> : <div className="studio-empty">{diagInfo?.error ? '读取诊断失败：' + diagInfo.error : '正在运行系统自检…'}</div>}
          </div>}
        </div>
        <div className="help-modal-foot"><button className="btn primary" onClick={() => setHelpView(null)}>完成</button></div>
      </div>
    </div>}
    </>
  );
}

// 逐字时间小块：把行的 syllables 按各自 start/end 归一化到整句块宽度内铺开。
// 每个字块右边缘是一条可拖分界线：拖它改左边字的时长，后面各字按原比例分摊剩余时长，整句首尾不动。
function SylStrip({ s, onSylDown, onGapDown, dragK, dragGap }) {
  const arr = (s.syllables || []).filter(w => w && isFinite(w.start) && isFinite(w.end));
  if (!arr.length || !isFinite(s.start) || !isFinite(s.end) || s.end <= s.start) return null;
  const span = s.end - s.start;
  const pct = (t) => Math.max(0, Math.min(100, (t - s.start) / span * 100));
  return <span className="tl-syl-strip">{arr.map((w, i) => {
    const l = pct(w.start), r = pct(w.end);
    const gapL = i > 0 ? pct(arr[i - 1].end) : 0;
    return <React.Fragment key={i}>
      {/* 字与字之间的红色空隙：中段可拖，调整这段停顿的长短（整句长度不变）；
          两端各让 3px 给相邻分界线手柄，避免抢走逐字边界的操作 */}
      {i > 0 && onGapDown && l - gapL > 0.4 && <i className={'tl-syl-gap' + (dragGap === i ? ' active' : '')}
        style={{ left: 'calc(' + gapL + '% + 3px)', width: 'calc(' + (l - gapL) + '% - 6px)' }}
        title={'字间停顿 ' + (arr[i].start - arr[i - 1].end).toFixed(2) + 's\n拖动调整这段停顿（整句长度不变，后面的字按比例分摊）'}
        onMouseDown={e => onGapDown(e, i)} />}
      <i className="tl-syl-cell" style={{ left: l + '%', width: Math.max(0.4, r - l) + '%' }}
        title={(w.text || '') + '  ' + w.start.toFixed(2) + '–' + w.end.toFixed(2) + 's\n拖动调整这个字的时长（整句长度不变，后面的字按比例分摊）'}
        onMouseDown={onSylDown ? (e) => onSylDown(e, i + 1) : undefined}>{w.text}</i>
      {onSylDown && <i className={'tl-syl-sep' + (dragK === i + 1 ? ' active' : '')}
        style={{ left: r + '%' }} title={i === arr.length - 1 ? '整句出点：拖动改整句长度（逐字时间等比缩放）' : '拖动调整逐字时长（整句长度不变，后面的字按比例分摊）'}
        onMouseDown={e => onSylDown(e, i + 1)} />}
    </React.Fragment>;
  })}</span>;
}

// 变色时机青色三段带：左浅=预留变色前(karaDelay)，中青=变色过程，右浅=变色后停留(karaHold)。
// 三段按占句长的比例铺满块宽：delay : (句长-delay-hold) : hold。
// 左浅/中青交界可拖 → 调 delay；中青/右浅交界可拖 → 调 hold。
function KaraBand({ s, delay, hold, onDelayDown, onHoldDown, dragEdge }) {
  const span = Math.max(0.001, Number(s.end) - Number(s.start));
  const d = Math.max(0, Math.min(span, Number(delay) || 0));
  const h = Math.max(0, Math.min(span - d, Number(hold) || 0));
  const mid = Math.max(0.001, span - d - h);
  const pct = (v) => (v / span * 100);
  // 青带边界手柄钳制在左右伸缩手柄内侧，避免 hold=0 / delay=0 时贴边抢走整句伸缩
  const pad = 'min(12px, 22%)';
  const clampLeft = (v) => `clamp(${pad}, ${Math.max(0, Math.min(100, v))}%, calc(100% - ${pad}))`;
  return <span className="tl-kara-band">
    <i className="tl-kara-seg pre" style={{ width: pct(d) + '%' }}
      title={'预留变色前 ' + d.toFixed(2) + 's\n歌词出现后先保持白色，到变色起点才开始扫色'} />
    <i className="tl-kara-seg sweep" style={{ width: pct(mid) + '%' }}
      title={'变色过程 ' + mid.toFixed(2) + 's\n按逐字时间依次点亮'} />
    <i className="tl-kara-seg post" style={{ width: pct(h) + '%' }}
      title={'全部变色后停留 ' + h.toFixed(2) + 's\n扫色完成后保持高亮多久再消失'} />
    {onDelayDown && <i className={'tl-kara-edge left' + (dragEdge === 'delay' ? ' active' : '')}
      style={{ left: clampLeft(pct(d)) }} title={'预留变色前 ' + d.toFixed(2) + 's\n拖动调整变色起点（往右=白色保持更久）'}
      onMouseDown={e => onDelayDown(e)} />}
    {onHoldDown && <i className={'tl-kara-edge right' + (dragEdge === 'hold' ? ' active' : '')}
      style={{ left: clampLeft(pct(d + mid)) }} title={'变色后停留 ' + h.toFixed(2) + 's\n拖动调整停留时长（往右=停留更短）'}
      onMouseDown={e => onHoldDown(e)} />}
  </span>;
}

// ⑥时间轴工具条统一图标：24 网格、currentColor，线条粗细一致，避免字符图标大小与风格不一
function TlIcon({ kind }) {
  const common = { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
  switch (kind) {
    case 'select': return <svg {...common}><path d="M5 3l15 9.8-6.7 1.1-2.9 6.6z" fill="currentColor" strokeWidth="1.2" /></svg>;
    case 'hand': return <svg {...common}><path d="M8 12V6a1.5 1.5 0 0 1 3 0v5m0-6V5a1.5 1.5 0 0 1 3 0v6m0-5.5a1.5 1.5 0 0 1 3 0V12m0-3.5a1.5 1.5 0 0 1 3 0V15c0 3.2-2.6 5.8-5.8 5.8h-1.7c-2 0-3.7-1-4.8-2.5L5.2 14a1.5 1.5 0 0 1 2.3-1.9L8 13" /></svg>;
    case 'zoom': return <svg {...common}><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5L21 21M10.5 7.6v5.8M7.6 10.5h5.8" /></svg>;
    case 'cut': return <svg {...common}><circle cx="6.2" cy="17.8" r="2.6" /><circle cx="17.8" cy="17.8" r="2.6" /><path d="M8.1 15.9L19.6 4.4M15.9 15.9L4.4 4.4" /></svg>;
    case 'text': return <svg {...common}><path d="M4 5.5h16M12 5.5v13M8.5 18.5h7" strokeWidth="2.4" /></svg>;
    default: return null;
  }
}

function Timeline({ subtitles = [], time = 0, duration = 0, onSeek, fps = 30, live = false, waveform = null, onRegion = null, filmstrip = [], onAddTrack = null, tracks = [], activeTrackId = '__main__', selectedId = null, onSelectTrack = null, onClipSelect = null, onClipChange = null, onSylChange = null, onClipCut = null, onClipMove = null, onKaraDelayChange = null, karaDelayDefault = 0, onKaraHoldChange = null, karaHoldDefault = 0, tool = 'select', setTool = null, spectrum = null, meter = 0, seekDisabled = false, cards = [], onCardClick = null, onCardEdit = null }) {
  const dur = Math.max(1, duration || 0);
  const [drag, setDrag] = React.useState(null);      // 拖拽选区 {a,b}
  const [clipDrag, setClipDrag] = React.useState(null); // 字幕块拖拽预览 {id,trackId,start,end}
  const [sylDrag, setSylDrag] = React.useState(null);  // 逐字分界线拖拽预览 {id,trackId,k,rt,start,end,syllables}
  const [gapDrag, setGapDrag] = React.useState(null);  // 字间空隙拖拽预览 {id,trackId,gap,start,end,syllables}
  const [karaDelayDrag, setKaraDelayDrag] = React.useState(null); // 变色起点小箭头拖拽预览 {id,trackId,delay}
  const [karaHoldDrag, setKaraHoldDrag] = React.useState(null); // 消失时机小箭头拖拽预览 {id,trackId,hold}
  const [snap, setSnap] = React.useState(true);      // 吸附到帧边界
  const [zoom, setZoom] = React.useState(1);         // 时间轴缩放：1=全长，越大窗口越窄
  const [scrollT, setScrollT] = React.useState(0);   // 视图起点（秒），由底部滚动条控制；播放头出界时自动跟随
  const setToolSafe = setTool || (() => {});         // 工具状态由 Editor 持有，画布层共用
  const laneRef = React.useRef(null);
  // 垂直滚动：轨道多了在右侧滚动查看，不遮挡时间轴内容
  const [scrollY, setScrollY] = React.useState(0);
  const [viewportH, setViewportH] = React.useState(200);
  // 轨道高度默认自动填满时间轴：拉高时间轴 → 每行变高 → 字幕块起止手柄变大好拖
  const [rowOverride, setRowOverride] = React.useState(null); // null=自动填满
  // 「片头片尾」轨：启用片头或片尾时由系统自动插入 1 轨（34px），两块未启用时自动收起
  const CARD_ROW_TOP = 44, CARD_ROW_H = 34;
  const activeCards = cards.filter(c => c.enabled);
  const showCardRow = activeCards.length > 0;
  const MAIN_ROW_TOP = showCardRow ? CARD_ROW_TOP + CARD_ROW_H : CARD_ROW_TOP;
  const autoRowH = Math.max(34, Math.min(240, Math.floor((viewportH - MAIN_ROW_TOP - 8) / Math.max(1, tracks.length + 1))));
  // 选中某句时把行高提到至少 72px，让整句/变色青带/逐字三层都清晰；未选中保持紧凑自动高
  const rowH = rowOverride != null ? rowOverride : (selectedId ? Math.max(72, autoRowH) : autoRowH);
  const setRowH = (updater) => setRowOverride(prev => {
    const cur = prev != null ? prev : autoRowH;
    const next = typeof updater === 'function' ? updater(cur) : updater;
    return Math.max(30, Math.min(240, next));
  });
  const contentH = 60 + (showCardRow ? CARD_ROW_H : 0) + (tracks.length + 1) * rowH + 40;   // 片头片尾轨 44~78，主轨紧随其后
  const maxScrollY = Math.max(0, contentH - viewportH);
  const sy = Math.max(0, Math.min(maxScrollY, scrollY));
  React.useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    const measure = () => setViewportH(el.clientHeight || 200);
    measure();
    let ro = null;
    if (window.ResizeObserver) { ro = new ResizeObserver(measure); ro.observe(el); }
    window.addEventListener('resize', measure);
    return () => { if (ro) ro.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  // 轨道区滚轮滚动
  React.useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    const onWheel = (e) => {
      if (maxScrollY <= 0) return;
      e.preventDefault();
      setScrollY(v => Math.max(0, Math.min(maxScrollY, v + e.deltaY)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [maxScrollY]);
  // 拖动轨道行之间的水平分隔条，调整轨道行高度（30~240px，与工具栏 ↕＋/↕－ 共用 setRowH）
  const beginRowResize = (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const y0 = e.clientY, h0 = rowH;
    const move = (ev) => setRowH(h0 + (ev.clientY - y0));
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const scrollManualRef = React.useRef(false); // 用户正拖底部滑块时暂停自动跟随，避免缩放锚点被拽走
  const viewDur = dur / zoom;                        // 当前可见时间窗口长度
  const maxStart = Math.max(0, dur - viewDur);
  const viewStart = Math.max(0, Math.min(maxStart, scrollT));
  const viewEnd = viewStart + viewDur;
  // 播放头走到视图右边界外 -> 向前滚动跟随；用户手动往前滚时不拽回（播放头在左侧外是正常的）
  React.useEffect(() => {
    if (zoom <= 1 || scrollManualRef.current) return;
    if (time > viewEnd) {
      setScrollT(Math.max(0, Math.min(maxStart, time - viewDur / 2)));
    }
  }, [time, viewStart, viewEnd, viewDur, maxStart, zoom]);
  const changeZoom = (z) => {
    const nz = Math.max(1, Math.min(16, z));
    const center = viewStart + viewDur / 2;
    setZoom(nz);
    const nd = dur / nz;
    setScrollT(Math.max(0, Math.min(Math.max(0, dur - nd), center - nd / 2)));
  };
  // 缩放工具：以点击点为锚点放大/缩小（Alt+点击缩小），保持该点在视图中的相对位置
  const zoomAt = (clientX, out) => {
    const t = timeAt(clientX);
    const frac = (t - viewStart) / Math.max(0.001, viewDur);
    const nz = Math.max(1, Math.min(16, zoom * (out ? 1 / 1.5 : 1.5)));
    setZoom(nz);
    const nd = dur / nz;
    setScrollT(Math.max(0, Math.min(Math.max(0, dur - nd), t - frac * nd)));
  };
  // 底部标准水平滚动条：滑块拖动 / 点轨道 / 左右箭头，平移视图窗口（缩放交给顶部工具栏）
  const scrollTrackRef = React.useRef(null);
  const beginScrollDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const track = scrollTrackRef.current;
    if (!track) return;
    scrollManualRef.current = true;
    const r = track.getBoundingClientRect();
    const thumbW = Math.max(24, r.width * viewDur / dur);
    const x0 = e.clientX, vs0 = viewStart;
    const move = (ev) => {
      const dx = ev.clientX - x0;
      const frac = dx / Math.max(1, r.width - thumbW);
      setScrollT(Math.max(0, Math.min(maxStart, vs0 + frac * maxStart)));
    };
    const up = () => {
      scrollManualRef.current = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const onScrollTrackDown = (e) => {
    if (e.button !== 0 || (e.target.closest && e.target.closest('.tl-scroll-window'))) return;
    const track = scrollTrackRef.current;
    if (!track) return;
    const r = track.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)));
    setScrollT(Math.max(0, Math.min(maxStart, frac * dur - viewDur / 2)));
  };
  const hScrollStep = (dir) => setScrollT(v => Math.max(0, Math.min(maxStart, v + dir * viewDur * 0.5)));
  // 底部滚动条两端圆形手柄：拖动缩放时间轴（Premiere 风格），锚定另一端不动
  const beginZoomGrip = (e, side) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const track = scrollTrackRef.current;
    if (!track) return;
    scrollManualRef.current = true;
    const r = track.getBoundingClientRect();
    const left0 = viewStart / dur;
    const right0 = (viewStart + viewDur) / dur;
    const move = (ev) => {
      const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width)));
      let nl, nr;
      if (side === 'right') { nl = left0; nr = Math.max(left0 + 0.02, f); }
      else { nr = right0; nl = Math.min(right0 - 0.02, f); }
      const nd = Math.max(0.02, nr - nl) * dur;
      const nz = Math.max(1, Math.min(16, dur / nd));
      setZoom(nz);
      setScrollT(Math.max(0, Math.min(Math.max(0, dur - dur / nz), nl * dur)));
    };
    const up = () => {
      scrollManualRef.current = false;
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  // 工具快捷键 V/H/C/T/Z（输入框聚焦时不拦截）
  React.useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'v') setToolSafe('select');
      else if (k === 'h') setToolSafe('hand');
      else if (k === 'c') setToolSafe('cut');
      else if (k === 't') setToolSafe('text');
      else if (k === 'z') setToolSafe('zoom');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const posOf = (t) => Math.max(0, Math.min(1, (t - viewStart) / Math.max(0.001, viewDur)));
  const snapT = (t) => snap ? Math.round(t * fps) / fps : t; // 吸附到帧
  const ticks = Array.from({ length: 13 }, (_, i) => viewStart + i / 12 * viewDur);
  const timeAt = (clientX) => {
    const r = laneRef.current.getBoundingClientRect();
    const frac = (clientX - r.left - 64) / Math.max(1, r.width - 64);
    return Math.max(0, Math.min(dur, viewStart + frac * viewDur));
  };
  const seek = (e) => {
    if (tool === 'zoom') { zoomAt(e.clientX, e.altKey); return; }
    if (seekDisabled) return;
    onSeek && onSeek(timeAt(e.clientX));
  };
  const realPeaks = waveform && waveform.peaks && waveform.peaks.length ? waveform.peaks : null;
  const waveDur = waveform && waveform.duration > 0 ? waveform.duration : dur;
  // 波形条数对齐可视窗像素密度：密集细条才是声波包络，且线性映射保留动态起伏
  // 没有真实峰值就不画波形：未挂载音源时音频轨保持空，绝不伪造锯齿占位
  const WAVE_BARS = 1400;
  const bars = realPeaks ? Array.from({ length: WAVE_BARS }, (_, i) => {
    const t = viewStart + viewDur * i / WAVE_BARS;
    if (t > waveDur) return null; // 超出音频实际时长不画，避免尾段被最后一根峰值拉平
    // 线性插值取样：缩放/滚动时相邻条高度平滑过渡，避免 floor 索引造成的阶梯平顶
    const pos = waveDur > 0 ? (t / waveDur) * realPeaks.length : 0;
    const i0 = Math.max(0, Math.min(realPeaks.length - 1, Math.floor(pos)));
    const i1 = Math.min(realPeaks.length - 1, i0 + 1);
    const a = realPeaks[i0], b = realPeaks[i1];
    const peak = a + (b - a) * (pos - i0);
    // 线性高度映射：不抬高小振幅，静音段贴近中轴、瞬态段冲高，保留真实动态
    const h = Math.max(1, peak * 100);
    return <i key={i} style={{ height: h + '%' }} />;
  }).filter(Boolean) : [];
  const onDown = (e) => {
    if (!onRegion || e.button !== 0) return;
    // 手型工具：拖动平移视图
    if (tool === 'hand') {
      const sx = e.clientX, base = scrollT;
      const move = (ev) => setScrollT(Math.max(0, Math.min(maxStart, base - (ev.clientX - sx) / Math.max(1, (laneRef.current?.clientWidth || 1) - 64) * viewDur)));
      const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
      return;
    }
    // 文字工具：单击新增 2 秒字幕
    if (tool === 'text') {
      const a = snapT(timeAt(e.clientX));
      onRegion(a, Math.min(dur, a + 2));
      return;
    }
    // 缩放工具：点击以该点为中心放大，Alt+点击缩小
    if (tool === 'zoom') {
      zoomAt(e.clientX, e.altKey);
      return;
    }
    const t = timeAt(e.clientX);
    setDrag({ a: t, b: t });
    const move = (ev) => setDrag(d => d ? { ...d, b: timeAt(ev.clientX) } : d);
    const up = (ev) => {
      const b = snapT(timeAt(ev.clientX));
      const a = snapT(t);
      if (Math.abs(b - a) > 0.08) onRegion(Math.min(a, b), Math.max(a, b));
      else onSeek && onSeek(a);
      setDrag(null);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const spkColor = (sp) => {
    const n = parseInt(String(sp || '').replace(/\D/g, ''), 10);
    return ['#f0b429', '#35c8ff', '#7ed957', '#ff6b9d'][(isFinite(n) ? n : 0) % 4];
  };
  // 字幕块拖拽：中间=整体平移，左右边缘=伸缩入/出点。松手一次性提交（吸附到帧）
  // 跨轨：拖动中按鼠标 Y 命中的轨道判定目标轨，松手时若换轨则把该行移到目标轨、时间段保持不变
  const beginClipDrag = (e, s, trackId) => {
    if (e.button !== 0) return;
    if (tool === 'zoom') { e.stopPropagation(); zoomAt(e.clientX, e.altKey); return; }
    e.stopPropagation(); e.preventDefault();
    // 剃刀工具：单击块即剪断；手型/文字工具：交给 lane 处理，不在块上拖动
    if (tool === 'cut') { if (onClipCut) onClipCut(trackId, s.id); return; }
    if (tool === 'hand' || tool === 'text') return;
    if (!onClipChange) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // 边缘判定宽度与 CSS .tl-clip-handle 的 min(12px, 22%) 严格一致，避免点在手柄上却判成平移
    const edge = Math.min(12, rect.width * 0.22);
    const offX = e.clientX - rect.left;
    // 极窄块（<28px）放不下左右手柄+中间平移区：左半改入点、右半改出点，绝不把"拉长"误判成"平移"
    const mode = rect.width < 28 ? (offX <= rect.width / 2 ? 'left' : 'right')
      : offX <= edge ? 'left' : offX >= rect.width - edge ? 'right' : 'move';
    const t0 = timeAt(e.clientX);
    const orig = { start: s.start, end: s.end };
    const minLen = 1 / fps;
    const compute = (cx) => {
      const dt = timeAt(cx) - t0;   // 像素→秒，与 t0 同单位
      let a = orig.start, b = orig.end;
      if (mode === 'move') { a = orig.start + dt; b = orig.end + dt; }
      else if (mode === 'left') { a = Math.min(orig.start + dt, orig.end - minLen); }
      else { b = Math.max(orig.end + dt, orig.start + minLen); }
      a = Math.max(0, a); b = Math.max(minLen, b);
      return { start: a, end: b };
    };
    // 鼠标 Y 落在哪条轨道（含主轨与所有辅轨）；用 elementFromPoint 命中 data-track-id
    const hitTrack = (cy) => {
      const el = document.elementFromPoint(e.clientX, cy);
      const lane = el && el.closest ? el.closest('[data-track-id]') : null;
      return lane ? lane.getAttribute('data-track-id') : trackId;
    };
    let targetTrack = trackId;
    const move = (ev) => {
      targetTrack = hitTrack(ev.clientY) || trackId;
      setClipDrag({ id: s.id, trackId, targetTrack, ...compute(ev.clientX) });
    };
    const up = (ev) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setClipDrag(null);
      // 零位移=点选，不写回也不记撤销（否则吸附帧会把"选中"变成一条空撤销）
      if (Math.abs(ev.clientX - e.clientX) < 2 && Math.abs(ev.clientY - e.clientY) < 2) return;
      const landed = hitTrack(ev.clientY) || trackId;
      // 跨轨移动：只切归属，时间段不动（only 中间拖动模式，边缘伸缩不跨轨）
      if (mode === 'move' && onClipMove && landed && landed !== trackId) {
        onClipMove(trackId, landed, s.id, orig.start, orig.end);
        return;
      }
      const r = compute(ev.clientX);
      const a = +snapT(r.start).toFixed(4), b = +snapT(r.end).toFixed(4);
      if (Math.abs(a - orig.start) > 0.0001 || Math.abs(b - orig.end) > 0.0001) {
        onClipChange(trackId, s.id, a, b);
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  // 逐字分界线拖拽：拖第 k 个字的右边缘 → 改该字时长，整句首尾保持不动。
  // 后面的字按各自原时长比例分摊被挤掉/腾出的时间，字间无缝；末字右边界视为整句出点，拖动改整句长度。
  const beginSylDrag = (e, s, trackId, k) => {
    if (e.button !== 0) return;
    if (tool === 'hand' || tool === 'cut' || tool === 'text' || tool === 'zoom') return; // 这些工具交给整块/其它逻辑
    if (!onSylChange) return;
    e.stopPropagation(); e.preventDefault();
    const arr = (s.syllables || []).filter(w => w && isFinite(w.start) && isFinite(w.end));
    if (!arr.length || k < 1 || k > arr.length) return;
    const orig = arr.map(w => ({ ...w }));
    const kIdx = k - 1;
    const bound = orig[kIdx].end;          // 这条分界线的原位置
    const origEnd = orig[orig.length - 1].end;
    const t0 = timeAt(e.clientX);
    const minLen = 1 / fps;
    const compute = (cx) => {
      const dt = timeAt(cx) - t0;
      // 末字右边界 = 整句出点：拖动只改末字出点（整句长度），前面的字不动
      if (kIdx === orig.length - 1) {
        const nb = Math.max(orig[kIdx].start + minLen, Math.max(0, bound + dt));
        const nbSnap = snapT(nb);
        const syl = orig.map((w, i) => i === kIdx ? { ...w, end: +nbSnap.toFixed(4) } : { ...w });
        return { k, syllables: syl, start: syl[0].start, end: syl[syl.length - 1].end };
      }
      // 内部分界线：后续每个字至少保留一帧，整句出点始终等于 origEnd
      const tail = orig.slice(k);
      const maxNb = origEnd - tail.length * minLen;
      const nbRaw = Math.max(orig[kIdx].start + minLen, Math.max(0, bound + dt));
      const nb = Math.min(maxNb, Math.max(orig[kIdx].start + minLen, snapT(nbRaw)));
      const tailSpan = Math.max(0.0001, origEnd - bound);
      const newTailSpan = Math.max(tail.length * minLen, origEnd - nb);
      const syl = orig.map((w, i) => {
        if (i < kIdx) return { ...w };
        if (i === kIdx) return { ...w, end: +nb.toFixed(4) };
        const st = nb + (w.start - bound) / tailSpan * newTailSpan;
        const en = nb + (w.end - bound) / tailSpan * newTailSpan;
        return { ...w, start: +st.toFixed(4), end: +en.toFixed(4) };
      });
      return { k, syllables: syl, start: syl[0].start, end: +origEnd.toFixed(4) };
    };
    const move = (ev) => setSylDrag({ id: s.id, trackId, ...compute(ev.clientX) });
    const up = (ev) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (Math.abs(ev.clientX - e.clientX) < 2) { setSylDrag(null); return; } // 零位移=点选，不记撤销
      const r = compute(ev.clientX);
      setSylDrag(null);
      const changed = r.syllables.some((w, i) =>
        Math.abs(w.start - orig[i].start) > 0.0001 || Math.abs(w.end - orig[i].end) > 0.0001);
      if (changed) onSylChange(trackId, s.id, r.start, r.end, r.syllables);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  // 字间红色空隙拖拽：拖动第 i-1 与第 i 字之间的停顿 → 空隙变宽/变窄，后面所有字整体平移并按比例分摊。
  // 整句首尾始终不动：空隙占掉的时间从后面字的跨度里等比挤出/让出，保证出点 = 原末字出点。
  const beginGapDrag = (e, s, trackId, gapIdx) => {
    if (e.button !== 0) return;
    if (tool === 'hand' || tool === 'cut' || tool === 'text' || tool === 'zoom') return;
    if (!onSylChange) return;
    e.stopPropagation(); e.preventDefault();
    const arr = (s.syllables || []).filter(w => w && isFinite(w.start) && isFinite(w.end));
    const n = arr.length;
    if (n < 2 || gapIdx < 1 || gapIdx >= n) return;
    const orig = arr.map(w => ({ ...w }));
    const leftEnd = orig[gapIdx - 1].end;     // 空隙左边界（前一字出点，固定）
    const rightStart = orig[gapIdx].start;    // 空隙右边界（后一字入点，随拖动移动）
    const gapLen0 = Math.max(0, rightStart - leftEnd);
    const origEnd = orig[n - 1].end;          // 整句出点（固定）
    const tailCount = n - gapIdx;             // 空隙后面的字数
    const tailSpan0 = Math.max(0.0001, origEnd - rightStart);
    const minLen = 1 / fps;
    const maxGap = gapLen0 + tailSpan0 - tailCount * minLen; // 后面每字至少保留一帧
    const t0 = timeAt(e.clientX);
    const compute = (cx) => {
      const dt = timeAt(cx) - t0;
      const gapLen = Math.max(0, Math.min(Math.max(0, maxGap), snapT(gapLen0 + dt)));
      const newRightStart = leftEnd + gapLen;
      const newTailSpan = Math.max(tailCount * minLen, origEnd - newRightStart);
      const syl = orig.map((w, j) => {
        if (j < gapIdx) return { ...w };
        const st = newRightStart + (w.start - rightStart) / tailSpan0 * newTailSpan;
        const en = newRightStart + (w.end - rightStart) / tailSpan0 * newTailSpan;
        return { ...w, start: +st.toFixed(4), end: +en.toFixed(4) };
      });
      return { gap: gapIdx, syllables: syl, start: syl[0].start, end: +origEnd.toFixed(4) };
    };
    const move = (ev) => setGapDrag({ id: s.id, trackId, ...compute(ev.clientX) });
    const up = (ev) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (Math.abs(ev.clientX - e.clientX) < 2) { setGapDrag(null); return; } // 零位移=点选
      const r = compute(ev.clientX);
      setGapDrag(null);
      const changed = r.syllables.some((w, j) =>
        Math.abs(w.start - orig[j].start) > 0.0001 || Math.abs(w.end - orig[j].end) > 0.0001);
      if (changed) onSylChange(trackId, s.id, r.start, r.end, r.syllables);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  // 青带左边界：往右拖=预留变色前更久（delay 增大，0=出现即唱，整句默认取 style.karaokeDelay）
  const beginKaraDelayDrag = (e, s, trackId) => {
    if (e.button !== 0 || !onKaraDelayChange || tool !== 'select') return;
    e.stopPropagation(); e.preventDefault();
    const span = Math.max(1 / fps, (s.end || 0) - (s.start || 0));
    const maxDelay = Math.max(0, span - 1 / fps);
    const origDelay = Math.max(0, Math.min(maxDelay, Number(s.karaDelay ?? karaDelayDefault) || 0));
    const compute = (cx) => Math.max(0, Math.min(maxDelay, snapT(timeAt(cx)) - (s.start || 0)));
    const move = (ev) => setKaraDelayDrag({ id: s.id, trackId, delay: compute(ev.clientX) });
    const up = (ev) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setKaraDelayDrag(null);
      if (Math.abs(ev.clientX - e.clientX) < 2) return;
      const d = +compute(ev.clientX).toFixed(4);
      if (Math.abs(d - origDelay) > 0.0001) onKaraDelayChange(trackId, s.id, d);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const karaDelayOf = (s) => karaDelayDrag && karaDelayDrag.id === s.id
    ? karaDelayDrag.delay : Math.max(0, Number(s.karaDelay ?? karaDelayDefault) || 0);
  // 青带右边界：往左拖=停留更久（右浅段变宽），往右拖=停留更短。hold 是句末之后的停留。
  const beginHoldDrag = (e, s, trackId) => {
    if (e.button !== 0 || !onKaraHoldChange || tool !== 'select') return;
    e.stopPropagation(); e.preventDefault();
    const origHold = Math.max(0, Number(s.karaHold ?? karaHoldDefault) || 0);
    const t0 = timeAt(e.clientX);
    const compute = (cx) => Math.max(0, Math.min(10, snapT(origHold - (timeAt(cx) - t0))));
    const move = (ev) => setKaraHoldDrag({ id: s.id, trackId, hold: compute(ev.clientX) });
    const up = (ev) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setKaraHoldDrag(null);
      if (Math.abs(ev.clientX - e.clientX) < 2) return;
      const d = +compute(ev.clientX).toFixed(4);
      if (Math.abs(d - origHold) > 0.0001) onKaraHoldChange(trackId, s.id, d);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const karaHoldOf = (s) => karaHoldDrag && karaHoldDrag.id === s.id
    ? karaHoldDrag.hold : Math.max(0, Number(s.karaHold ?? karaHoldDefault) || 0);
  // 一行的青色三段带：delay/hold 取拖拽预览值；两个交界手柄分别调 delay 与 hold
  const karaBand = (s, trackId) => <KaraBand s={s}
    delay={karaDelayOf(s)} hold={karaHoldOf(s)}
    dragEdge={karaDelayDrag && karaDelayDrag.id === s.id ? 'delay'
      : (karaHoldDrag && karaHoldDrag.id === s.id ? 'hold' : null)}
    onDelayDown={onKaraDelayChange ? (e => beginKaraDelayDrag(e, s, trackId)) : null}
    onHoldDown={onKaraHoldChange ? (e => beginHoldDrag(e, s, trackId)) : null} />;
  const sylPreview = (s) => (sylDrag && sylDrag.id === s.id) ? sylDrag : (gapDrag && gapDrag.id === s.id ? gapDrag : null);
  const clipStyle = (s) => {
    const d = clipDrag && clipDrag.id === s.id ? clipDrag : null;
    const sd = sylPreview(s);
    const a = d ? d.start : (sd ? sd.start : s.start), b = d ? d.end : (sd ? sd.end : s.end);
    return { left: (posOf(a) * 100) + '%', width: Math.max(0.5, (b - a) / viewDur * 100) + '%',
      fontSize: Math.min(13, Math.max(9, Math.round(rowH * 0.32))) + 'px',
      borderLeftColor: s.speaker ? spkColor(s.speaker) : undefined,
      borderLeftWidth: s.speaker ? 3 : undefined,
      cursor: d ? 'grabbing' : undefined };
  };
  return (
    <div className="tl">
      <div className="tl-toolbar">
        <span className="tl-title">{live ? '直播字幕轨' : '时间轴'}</span>
        <span className="tl-tc">{fmt(time)} / {fmt(dur)}</span>
        <span className="tl-meta">{fps} fps{realPeaks ? ' · 波形' : ''}{zoom > 1 ? ' · ' + zoom.toFixed(1) + '×' : ''}</span>
        <span className="tl-spacer"></span>
        <button className={'tl-tool' + (snap ? ' on' : '')} title="吸附：拖拽打点对齐到帧边界" onClick={() => setSnap(v => !v)}>吸附</button>
        <span className="tl-tool-sep" aria-hidden="true"></span>
        <button className={'tl-tool' + (rowOverride == null ? ' on' : '')} title="轨道高度自动填满时间轴（拉高时间轴后字幕块与起止手柄一起变大）" onClick={() => setRowOverride(null)}>填满</button>
        <button className="tl-tool" title="放大轨道高度（手动，字幕块与起止手柄一起变大）" onClick={() => setRowH(v => Math.min(240, v + 8))}>↕＋</button>
        <button className="tl-tool" title="缩小轨道高度" onClick={() => setRowH(v => Math.max(30, v - 8))}>↕－</button>
        <span className="tl-tool-sep" aria-hidden="true"></span>
        <button className="tl-tool" title="缩小时间轴" disabled={zoom <= 1} onClick={() => changeZoom(zoom / 1.5)}>缩小 −</button>
        <button className="tl-tool" title="放大时间轴" disabled={zoom >= 16} onClick={() => changeZoom(zoom * 1.5)}>放大 ＋</button>
        {zoom > 1 && <button className="tl-tool" title="重置为全长" onClick={() => { setZoom(1); setScrollT(0); }}>全长</button>}
      </div>
      <div className="tl-body">
        <div className="tl-toolrail">
          <button className={'tl-toolbtn' + (tool === 'select' ? ' on' : '')} title="选择工具 (V)：时间轴拖块移动/伸缩；预览点选/拖动/双击改文字" onClick={() => setToolSafe('select')}><TlIcon kind="select" /></button>
          <button className={'tl-toolbtn' + (tool === 'hand' ? ' on' : '')} title="手型工具 (H)：拖动平移视图" onClick={() => setToolSafe('hand')}><TlIcon kind="hand" /></button>
          <button className={'tl-toolbtn' + (tool === 'zoom' ? ' on' : '')} title="缩放工具 (Z)：点击时间轴放大 / Alt+点击缩小" onClick={() => setToolSafe('zoom')}><TlIcon kind="zoom" /></button>
          <button className={'tl-toolbtn' + (tool === 'cut' ? ' on' : '')} title="剃刀工具 (C)：单击块剪断" onClick={() => setToolSafe('cut')}><TlIcon kind="cut" /></button>
          <button className={'tl-toolbtn' + (tool === 'text' ? ' on' : '')} title="文字工具 (T)：在预览画布空白处单击新增字幕；点选/拖动/双击改文字" onClick={() => setToolSafe('text')}><TlIcon kind="text" /></button>
        </div>
        <div className="tl-track-area" style={{ '--tl-headw': '64px' }}>
      <div className={'tl-ruler' + (tool === 'hand' ? ' pan' : tool === 'cut' ? ' cut' : tool === 'text' ? ' txt' : tool === 'zoom' ? ' zoom' : '')} onClick={seek}>
        <div className="tl-ruler-ticks" aria-hidden="true">
          {Array.from({ length: 121 }, (_, i) => <i key={i}
            className={i % 10 === 0 ? 'major' : i % 5 === 0 ? 'mid' : 'minor'}
            style={{ left: (i / 120 * 100) + '%' }} />)}
        </div>
        {ticks.map((t, i) => <span key={i} className={i === 0 ? 'ruler-first' : i === 12 ? 'ruler-last' : ''}
          style={{ left: i === 0 ? 'var(--tl-headw)' : i === 12 ? '100%' : 'calc(var(--tl-headw) + (100% - var(--tl-headw)) * ' + (i / 12) + ')' }}>{fmt(t)}</span>)}
      </div>
      <div className={'tl-lanes' + (tracks.length ? ' has-extra' : '') + (tool === 'hand' ? ' pan' : tool === 'zoom' ? ' zoom' : '')} ref={laneRef} onMouseDown={onDown}>
        {filmstrip.length > 0 && <div className="tl-filmstrip">
          {filmstrip.map((src, i) => {
            const t0 = i / filmstrip.length * dur;
            const t1 = (i + 1) / filmstrip.length * dur;
            if (t1 < viewStart || t0 > viewEnd) return null;
            return <img key={i} src={src} alt="" style={{ left: (posOf(t0) * 100) + '%',
              width: Math.max(0.5, (t1 - t0) / viewDur * 100) + '%' }} />;
          })}
        </div>}
        {realPeaks && <div className="tl-wave">{bars}</div>}
        <div className="tl-audio-label">音频</div>
        <div className="tl-lanes-inner" style={{ transform: 'translateY(' + (-sy) + 'px)' }}>
        {showCardRow && <>
        <div className="tl-card-label" style={{ top: CARD_ROW_TOP + 'px', height: CARD_ROW_H + 'px' }} onMouseDown={e => e.stopPropagation()}>片头片尾</div>
        <div className="tl-card-lane" style={{ top: CARD_ROW_TOP + 'px', height: CARD_ROW_H + 'px' }} onMouseDown={e => e.stopPropagation()}>
          {activeCards.map(c => {
            const a = posOf(c.start), b = posOf(c.end);
            if (b <= 0 || a >= 1) return null;
            const label = c.which === 'intro' ? '片头' : '片尾';
            return <button key={c.which} type="button"
              className={'tl-card-clip' + (!c.visible ? ' placeholder' : '') + (c.visible && time >= c.start && time <= c.end ? ' on' : '')}
              style={{ left: Math.max(0, a) * 100 + '%', width: Math.max(1.2, (b - Math.max(0, a)) * 100) + '%' }}
              title={c.visible
                ? `${label}卡片 · ${fmt(c.start)} → ${fmt(c.end)}\n单击定位到卡片中点预览 · 双击编辑文字与时间`
                : `${label}已启用，尚未填写主文字\n单击前往填写主文字`}
              onMouseDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); onCardClick && onCardClick(c.which, c.visible); }}
              onDoubleClick={e => { e.stopPropagation(); onCardEdit && onCardEdit(c.which); }}>
              <b>{label}</b> {c.visible ? c.text : '待填主文字'}
            </button>;
          })}
        </div>
        </>}
        <div className={'tl-track-label' + (activeTrackId === '__main__' ? ' on' : '')} style={{ top: MAIN_ROW_TOP + 'px', height: rowH + 'px' }} onMouseDown={e => e.stopPropagation()} onClick={() => onSelectTrack && onSelectTrack('__main__')}>主字幕</div>
        <div className={'tl-track' + (clipDrag && clipDrag.targetTrack === '__main__' && clipDrag.trackId !== '__main__' ? ' drop-target' : '')} data-track-id="__main__" style={{ top: MAIN_ROW_TOP + 'px', height: rowH + 'px' }} onMouseDown={e => e.stopPropagation()} onClick={() => onSelectTrack && onSelectTrack('__main__')}>
          {subtitles.filter(isPunched).map(s => <div key={s.id} role="button" tabIndex={0}
            className={'tl-clip ' + (time >= s.start && time <= s.end ? 'on' : '') + (clipDrag && clipDrag.id === s.id ? ' dragging' : '') + (activeTrackId === '__main__' && selectedId === s.id ? ' expanded' : '')}
            style={clipStyle(s)}
            title={(s.speaker ? s.speaker + ' · ' : '') + s.text + '\n拖动中间移动 · 拖左右边缘伸缩 · 拖青带左右边界设变色时机 · 拖蓝字块调时长 · 拖字间红空隙调停顿 · 双击剪断'}
            onMouseDown={e => beginClipDrag(e, s, '__main__')}
            onDoubleClick={e => { e.stopPropagation(); if (onClipCut) onClipCut('__main__', s.id); }}
            onClick={e => { e.stopPropagation(); onClipSelect && onClipSelect('__main__', s.id); }}>
            <span className="tl-clip-handle left"></span>
            <span className="tl-clip-label"><b>{s.text}</b></span>
            {karaBand(s, '__main__')}
            <SylStrip s={sylPreview(s) ? { ...s, ...sylPreview(s) } : s}
              dragK={sylPreview(s) ? sylPreview(s).k : null}
              dragGap={gapDrag && gapDrag.id === s.id ? gapDrag.gap : null}
              onSylDown={(ev, k) => beginSylDrag(ev, s, '__main__', k)}
              onGapDown={(ev, k) => beginGapDrag(ev, s, '__main__', k)} />
            <span className="tl-clip-handle right"></span>
          </div>)}
        </div>
        {tracks.length > 0 && <div className="tl-row-resizer" style={{ top: (MAIN_ROW_TOP + rowH) + 'px' }} title="拖动调整轨道行高度" onMouseDown={beginRowResize}><i></i></div>}
        {tracks.map((t, i) => {
          const top = MAIN_ROW_TOP + 8 + rowH + i * rowH;
          const on = activeTrackId === t.id;
          return <React.Fragment key={t.id}>
            <button className={'tl-extra-label' + (on ? ' on' : '')} style={{ top: top + 'px', height: rowH + 'px' }}
              title={t.name} onMouseDown={e => e.stopPropagation()}
              onClick={() => onSelectTrack && onSelectTrack(t.id)}>{t.name}</button>
            <div className={'tl-extra-lane' + (on ? ' on' : '') + (clipDrag && clipDrag.targetTrack === t.id && clipDrag.trackId !== t.id ? ' drop-target' : '')} data-track-id={t.id} style={{ top: top + 'px', height: rowH + 'px' }}
              onMouseDown={e => e.stopPropagation()} onClick={() => onSelectTrack && onSelectTrack(t.id)}>
              {(t.subs || []).filter(isPunched).map(s => <div key={s.id} role="button" tabIndex={0}
                className={'tl-extra-clip' + (clipDrag && clipDrag.id === s.id ? ' dragging' : '') + (activeTrackId === t.id && selectedId === s.id ? ' expanded' : '')}
                style={clipStyle(s)}
                title={s.text + '\n拖动中间移动 · 拖左右边缘伸缩 · 拖青带左右边界设变色时机 · 拖蓝字块调时长 · 拖字间红空隙调停顿 · 双击剪断'}
                onMouseDown={e => beginClipDrag(e, s, t.id)}
                onDoubleClick={e => { e.stopPropagation(); if (onClipCut) onClipCut(t.id, s.id); }}
                onClick={e => { e.stopPropagation(); onClipSelect && onClipSelect(t.id, s.id); }}>
                <span className="tl-clip-handle left"></span>
                <span className="tl-clip-label"><b>{s.text}</b></span>
                {karaBand(s, t.id)}
                <SylStrip s={sylPreview(s) ? { ...s, ...sylPreview(s) } : s}
                  dragK={sylPreview(s) ? sylPreview(s).k : null}
                  dragGap={gapDrag && gapDrag.id === s.id ? gapDrag.gap : null}
                  onSylDown={(ev, k) => beginSylDrag(ev, s, t.id, k)}
                  onGapDown={(ev, k) => beginGapDrag(ev, s, t.id, k)} />
                <span className="tl-clip-handle right"></span>
              </div>)}
              {!(t.subs || []).length && <span className="tl-extra-empty">点此轨道查看 / 编辑</span>}
            </div>
            <div className="tl-row-resizer" style={{ top: (top + rowH) + 'px' }} title="拖动调整轨道行高度" onMouseDown={beginRowResize}><i></i></div>
          </React.Fragment>;
        })}
        {drag && <div className="tl-region" style={{ left: 'calc(var(--tl-headw) + (100% - var(--tl-headw)) * ' + (posOf(Math.min(drag.a, drag.b))) + ')',
          width: 'calc((100% - var(--tl-headw)) * ' + (Math.abs(drag.b - drag.a) / viewDur) + ')' }}></div>}
        <div className="tl-playhead" style={{ left: 'calc(var(--tl-headw) + (100% - var(--tl-headw)) * ' + (posOf(time)) + ')' }}></div>
        </div>
        {onAddTrack && <button className="tl-add-track" title="添加轨道（多轨默认开启）" onMouseDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onAddTrack(); }}>＋轨道</button>}
      </div>
        <div className="tl-scrollbar">
          <button className="tl-scroll-arrow" title="向左滚动" onClick={() => hScrollStep(-1)} disabled={viewStart <= 0}>◀</button>
          <div className={'tl-scroll-track' + (scrollManualRef.current ? ' active' : '')} ref={scrollTrackRef} onMouseDown={onScrollTrackDown}
            title="拖动中间滑块左右平移；拖动两端圆形手柄缩放时间轴">
            <div className="tl-scroll-window" style={{ left: (viewStart / dur * 100) + '%', width: (viewDur / dur * 100) + '%' }}
              onMouseDown={beginScrollDrag}>
              <span className="tl-scroll-grip left" title="拖动缩放（左侧）" onMouseDown={e => beginZoomGrip(e, 'left')}></span>
              <span className="tl-scroll-grip right" title="拖动缩放（右侧）" onMouseDown={e => beginZoomGrip(e, 'right')}></span>
            </div>
          </div>
          <button className="tl-scroll-arrow" title="向右滚动" onClick={() => hScrollStep(1)} disabled={viewStart >= maxStart - 0.001}>▶</button>
        </div>
        </div>
        <div className="tl-meter" title="音频电平">
          <div className="tl-meter-chs">
            {[meter || 0, (meter || 0) * 0.9].map((lv, i) => (
              <div className="tl-meter-ch" key={i}>
                <span className={'tl-meter-peak' + (lv > 0.85 ? ' hot' : '')}></span>
                <div className="tl-meter-track">
                  <span className="tl-meter-fill" style={{ height: Math.round(lv * 100) + '%' }}></span>
                </div>
                <span className="tl-meter-base"></span>
                <span className="tl-meter-s">S</span>
              </div>
            ))}
          </div>
          <div className="tl-meter-db">
            <span>0</span><span>-6</span><span>-12</span><span>-18</span><span>-24</span>
            <span>-30</span><span>-36</span><span>-42</span><span>-48</span><span>-54</span><em>dB</em>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============ 工作台首页 ============ */
function Dashboard({ go }) {
  const { health } = useContext(AppCtx);
  const [overview, setOverview] = useState(null);
  useEffect(() => { api.overview().then(setOverview).catch(() => {}); }, []);
  const checks = overview?.checks || {};
  const gpuOk = (overview?.gpu || health?.gpu) === 'cuda';
  const hasChecks = Object.keys(checks).length > 0;
  const allChecksOk = hasChecks && ['ffmpeg', 'frontend', 'models', 'fonts'].every(k => checks[k]);

  return (
    <div className="page dash">
      {/* 顶部：品牌 + 实时状态条 */}
      <div className="hero dash-hero">
        <div className="hero-badge">ABUSUBTITLE STATION · 工业级 v2.1</div>
        <h1>影视级字幕<span>工作站</span></h1>
        <p>逐字时间轴 · 本机离线推理 · 编辑与成片像素级一致 — 为付稿交付而生的字幕工作站</p>
        <div className="hero-actions">
          <button className="btn primary lg" onClick={() => go('/new')}>＋ 新建项目</button>
          <button className="btn lg" onClick={() => go('/asr')}>◎ AI 语音识别</button>
          <button className="btn ghost lg" onClick={() => go('/projects')}>打开工程库</button>
        </div>
        <div className="dash-statusbar">
          <span className={'status-chip ' + (gpuOk ? 'ok' : 'warn')}>
            <i className="chip-dot" />{gpuOk ? 'GPU 加速就绪' : 'CPU 模式'}
          </span>
          <span className={'status-chip ' + (!hasChecks ? '' : allChecksOk ? 'ok' : 'warn')}>
            <i className={'chip-dot' + (!hasChecks ? ' muted' : '')} />
            {!hasChecks ? '系统自检中…' : allChecksOk ? '系统自检通过' : '部分自检未通过'}
          </span>
          <span className="status-chip"><i className="chip-dot muted" />后端服务已连接</span>
        </div>
      </div>

      {/* 工作场景：三种模式是进来第一个要做的决策，属于场景入口而非能力罗列 */}
      <section className="dash-section">
        <div className="sec-title">工作场景 <span className="count">选一种开始</span></div>
        <ModeTabs active="" onSelect={(m) => go(m.id === 'live' ? '/live' : '/new?mode=' + m.id)} />
      </section>

      <Projects limit={8} />
      <div className="dash-foot">
        <span>AbuSubtitle 工业级字幕工作站 v2.1 · 本机离线推理</span>
        <button onClick={() => go('/about')}>关于 AbuSubtitle</button>
      </div>
    </div>
  );
}

/* ============ 工程库 ============ */
// limit：首页只展示前 N 个工程，其余到工程库查看/打开；工程库页不传 limit，展示全部
function Projects({ limit }) {
  const { go, openProject, deleteProject } = useContext(AppCtx);
  const [list, setList] = useState([]);
  const [confirmId, setConfirmId] = useState(null);
  useEffect(() => { api.projects().then(setList).catch(() => {}); }, []);
  const doDelete = async (id) => {
    try { await deleteProject(id); setConfirmId(null); setList(await api.projects()); }
    catch (e) { setConfirmId(null); alert('删除失败：' + e.message); }
  };
  const shown = limit ? list.slice(0, limit) : list;
  return (
    <section className="recent">
      <div className="sec-title">最近工程 <span className="count">{list.length}</span></div>
      {list.length === 0 ? (
        <div className="empty">还没有工程。点「新建项目」或「字幕识别」开始 — 工程会真正保存到本机后端。</div>
      ) : (
        <>
          <div className="proj-list">
            {shown.map(p => (
              <div className="proj-card" key={p.id}>
                <button className="proj-open" onClick={() => openProject(p.id).then(() => go('/editor'))}>
                  <span className="proj-ico">▤</span>
                  <span className="proj-info"><b>{p.name}</b><small>{p.subtitleCount} 行字幕 · {formatDur(p.duration)}</small></span>
                  <span className="proj-arrow">→</span>
                </button>
                {confirmId === p.id
                  ? <span className="proj-del-confirm"><button onClick={() => doDelete(p.id)}>确认删除</button><button onClick={() => setConfirmId(null)}>取消</button></span>
                  : <button className="proj-del" title="删除此工程" onClick={() => setConfirmId(p.id)}>✕</button>}
              </div>
            ))}
          </div>
          {limit && (
            <div className="proj-more">
              <button onClick={() => go('/projects')}>更多 <span>›</span></button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* ============ AI 识别 ============ */
function ASR() {
  const { go, setProject, discardDraft, health } = useContext(AppCtx);
  const [sourceMode, setSourceMode] = useState('asr');   // asr 语音识别 | paste 粘贴字幕
  const [pasteText, setPasteText] = useState('');
  const [file, setFile] = useState(null);
  const [lang, setLang] = useState('auto');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ pct: 0, label: '' });
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [models, setModels] = useState([]);
  const [modelKey, setModelKey] = useState('base');
  const [hotwords, setHotwords] = useState('');
  const [postRulesText, setPostRulesText] = useState('');   // 每行「错词=>对词」
  const [rulesSaved, setRulesSaved] = useState(false);
  const [diarize, setDiarize] = useState(true);
  const [advanced, setAdvanced] = useState(false);

  useEffect(() => {
    api.asrModels().then(r => {
      setModels(r.models || []);
      const act = (r.models || []).find(m => m.active);
      if (act) setModelKey(act.key);
    }).catch(() => {});
    api.config().then(c => {
      if (c.hotwords) setHotwords(c.hotwords);
      if (Array.isArray(c.postRules) && c.postRules.length) {
        setPostRulesText(c.postRules.map(r => (r[0] || '') + '=>' + (r[1] || '')).join('\n'));
      }
    }).catch(() => {});
  }, []);

  const savePostRules = async () => {
    const rules = postRulesText.split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => { const i = l.indexOf('=>'); return i >= 0 ? [l.slice(0, i).trim(), l.slice(i + 2).trim()] : [l, '']; })
      .filter(r => r[0] && r[1]);
    try { await api.setPostRules(rules); setRulesSaved(true); setTimeout(() => setRulesSaved(false), 2000); }
    catch (e) { setError(e.message); }
  };

  const switchModel = async (key) => {
    setModelKey(key);
    try { await api.setModel(key); } catch (e) { setError(e.message); }
  };

  const run = async () => {
    if (!file) { setError('请先选择音频文件'); return; }
    setBusy(true); setError(''); setResult(null);
    try {
      const data = await api.transcribe(file, lang, (pct, label) => setProgress({ pct, label }),
        diarize, modelKey, hotwords || null);
      const subs = wordsToSubtitles(data.words, data.duration);
      setResult({ ...data, subs });
      // 素材上传后端，供视频烧录使用（失败不影响识别主流程）
      let uploaded = null;
      try { uploaded = await api.uploadMedia(file); } catch (e) { /* 忽略：无素材时烧录退化为黑底 */ }
      const p = {
        version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
        name: file.name.replace(/\.[^.]+$/, ''), mode: 'karaoke',
        createdAt: Date.now(), updatedAt: Date.now(), duration: data.duration,
        media: { name: file.name, fileName: file.name, duration: data.duration, type: file.type,
                 mediaId: uploaded ? uploaded.id : '' },
        settings: { fps: 30, resolution: '1280x720', safeArea: 90, gapHold: true, maxLines: 2 },
        style: DEFAULT_STYLE, subtitles: subs, selectedId: null
      };
      const full = ensureDefaultTracks(p); // 识别文本留在主轨，同时默认建一条辅字幕轨
      await api.saveProject(full);
      setProject(full);
      discardDraft();   // 识别结果落盘为正式工程，退出草稿态
      sessionStorage.setItem('abusub.current', full.id);
    } catch (e) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const runPaste = async () => {
    if (!pasteText.trim()) { setError('请先粘贴字幕内容'); return; }
    setBusy(true); setError(''); setResult(null);
    try {
      let lines = [];
      const parseAny = window.ABS?.Formats?.parseAny;
      if (parseAny) lines = parseAny('pasted.txt', pasteText) || [];
      if (!lines.length) lines = parseSubtitleText(pasteText, 0);
      if (!lines.length) { setError('没有解析出字幕，请检查粘贴的内容是否为空或格式有误'); setBusy(false); return; }
      const dur = Math.max(0, ...lines.map(l => l.end), 5);
      setResult({ source: 'paste', subs: lines, duration: dur });
      const p = {
        version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
        name: '粘贴字幕工程', mode: 'karaoke',
        createdAt: Date.now(), updatedAt: Date.now(), duration: dur,
        media: {},
        settings: { fps: 30, resolution: '1280x720', safeArea: 90, gapHold: true, maxLines: 2 },
        style: DEFAULT_STYLE, subtitles: lines, selectedId: null
      };
      const full = ensureDefaultTracks(p); // 识别文本留在主轨，同时默认建一条辅字幕轨
      await api.saveProject(full);
      setProject(full);
      discardDraft();   // 粘贴字幕落盘为正式工程，退出草稿态
      sessionStorage.setItem('abusub.current', full.id);
    } catch (e) { setError(e.message || String(e)); }
    finally { setBusy(false); }
  };

  const activeModel = models.find(m => m.key === modelKey);
  return (
    <div className="page asr-page">
      <div className="page-head"><h2>字幕识别</h2><p>AI 从音频识别词级时间戳，或直接粘贴现成字幕——两种方式都由本机处理</p></div>
      <div className="panel">
        <div className={'asr-layout' + (sourceMode === 'paste' ? ' asr-single' : '')}>
        <div className="asr-col">
        <div className="field"><span>字幕来源</span>
          <div className="wiz-style-tabs">
            <button type="button" className={sourceMode === 'asr' ? 'on' : ''} onClick={() => { setSourceMode('asr'); setError(''); }}>◎ AI 语音识别</button>
            <button type="button" className={sourceMode === 'paste' ? 'on' : ''} onClick={() => { setSourceMode('paste'); setError(''); }}>✎ 复制粘贴字幕</button>
          </div>
        </div>
        {sourceMode === 'asr' ? <>
        <div className="asr-row">
          <label className="field"><span>音频文件</span>
            <input type="file" accept="audio/*,video/*" onChange={e => setFile(e.target.files[0] || null)} />
          </label>
          <label className="field"><span>识别语言</span>
            <select value={lang} onChange={e => setLang(e.target.value)}>
              <option value="auto">自动检测</option>
              <option value="zh">中文</option><option value="en">英文</option>
              <option value="ja">日文</option><option value="ko">韩文</option>
            </select>
          </label>
        </div>
        <button className="btn ghost mini" onClick={() => setAdvanced(v => !v)}>{advanced ? '▾ 收起高级选项' : '▸ 高级选项（热词 / 说话人）'}</button>
        {advanced && <div className="asr-advanced">
          <label className="field"><span>热词表（专有名词/人名，空格分隔，提升识别率）</span>
            <input value={hotwords} onChange={e => setHotwords(e.target.value)}
              placeholder="例如：自然资源 实干争先  Xamarin" />
          </label>
          <button className="btn mini" onClick={async () => { try { await api.setHotwords(hotwords); } catch (e) { setError(e.message); } }}>保存热词</button>
          <label className="field"><span>后处理纠错规则（每行「错词=&gt;对词」，识别后自动替换）</span>
            <textarea value={postRulesText} onChange={e => setPostRulesText(e.target.value)} rows={3}
              placeholder={"例如：\n人工知能=>人工智能\n周杰伦=>周杰轮"} />
          </label>
          <button className="btn mini" onClick={savePostRules}>{rulesSaved ? '✓ 已保存' : '保存纠错规则'}</button>
          <label className="field inline asr-diar-toggle">
            <input type="checkbox" checked={diarize} onChange={e => setDiarize(e.target.checked)} />
            <span>启用说话人区分（自动检测人数，多人访谈/会议适用）</span>
          </label>
        </div>}
        <button className="btn primary" onClick={run} disabled={busy || !file}>{busy ? '识别中…' : '◎ 开始识别'}</button>
        </> : <>
        <label className="field"><span>粘贴字幕内容</span>
          <textarea value={pasteText} onChange={e => setPasteText(e.target.value)} rows={10}
            placeholder={'每行一句字幕，或直接粘贴 SRT / VTT / ASS / LRC 格式：\n\n00:00:01,000 --> 00:00:03,000\n第一句字幕\n\n00:00:03,500 --> 00:00:06,000\n第二句字幕'} />
          <small className="field-hint">支持 ASS / SSA / SRT / VTT / LRC / KSC / TTML / 词级 JSON / 纯文本；ASS 卡拉OK 与词级 JSON 的逐字时间戳完整还原。</small>
        </label>
        <button className="btn primary" onClick={runPaste} disabled={busy || !pasteText.trim()}>{busy ? '解析中…' : '◎ 解析并创建工程'}</button>
        </>}
        </div>
        {sourceMode === 'asr' && <div className="asr-col">
          <div className="field"><span>识别模型</span>
            <div className="asr-models asr-models-side">
              {models.length === 0 && <span className="hint">加载模型列表…</span>}
              {models.map(m => (
                <button key={m.key} disabled={!m.available}
                  className={'asr-model-card ' + (modelKey === m.key ? 'on ' : '') + (m.available ? '' : 'missing')}
                  onClick={() => switchModel(m.key)}>
                  <b>{m.label}</b>
                  <small>{m.available ? m.note + ' · ' + m.sizeMB + 'MB' : '未下载'}</small>
                  {modelKey === m.key && <i className="asr-model-check">✓</i>}
                </button>
              ))}
            </div>
          </div>
        </div>}
        </div>
        {busy && sourceMode === 'asr' && <div className="progress"><div className="bar" style={{ width: progress.pct + '%' }}></div><span>{progress.pct}% {progress.label}</span></div>}
        {error && <div className="alert err">{error}</div>}
        {result && (
          <div className="result">
            <div className="alert ok">{result.source === 'paste' ? '解析完成' : '识别完成'}：{result.subs.length} 行字幕
              {result.source === 'paste' ? ' · 来源 粘贴文本' : ' · 语言 ' + result.language + ' · 设备 ' + result.device + '/' + result.compute + (activeModel ? ' · 模型 ' + activeModel.label : '') + (result.speakers && result.speakers.length ? ' · 说话人 ' + new Set(result.speakers.map(s => s.speaker)).size + ' 位' : '')}</div>
            <div className="sub-preview">
              {result.subs.slice(0, 12).map(s => (
                <div key={s.id} className="sub-row"><span className="sub-time">{fmt(s.start)} → {fmt(s.end)}</span>
                  {s.speaker && <span className="spk-tag">{s.speaker}</span>}<b>{s.text}</b></div>
              ))}
            </div>
            <button className="btn primary" onClick={() => go('/editor')}>进入编辑器精修 →</button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================
   时间校准：锚点分段线性映射（Subtitle Edit 两点/多点同步同款）
   anchors: [{from: 字幕原时间, to: 实际正确时间}]，按 from 排序。
   区间内线性插值；区间外按首/末段斜率外推，保证整体连续。
   ============================================================ */
function mapTimeByAnchors(t, anchors) {
  const a = (anchors || []).filter(x => isFinite(x.from) && isFinite(x.to)).slice().sort((x, y) => x.from - y.from);
  if (a.length < 2) return t;
  const slope = (p, q) => (q.to - p.to) / ((q.from - p.from) || 1);
  if (t <= a[0].from) return a[0].to + (t - a[0].from) * slope(a[0], a[1]);
  for (let i = 0; i < a.length - 1; i++) {
    if (t <= a[i + 1].from) return a[i].to + (t - a[i].from) * slope(a[i], a[i + 1]);
  }
  return a[a.length - 1].to + (t - a[a.length - 1].from) * slope(a[a.length - 2], a[a.length - 1]);
}

/* ============ 字幕编辑器 ============ */
function Editor() {
  const { project, go, saveCurrent, setProject, isDraft, discardDraft, health, customTemplates, saveTemplate } = useContext(AppCtx);
  const [notice, setNotice] = useState('');         // 居中提示框（替代原生 alert）
  const noticeAlert = (msg) => setNotice(String(msg));
  const [cardImgTick, setCardImgTick] = useState(0); // 片头/片尾装饰图异步加载完成后触发预览重绘
  const [replaceCardText, setReplaceCardText] = useState(false); // 套用片头/片尾模板时是否填入示例文字
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [editId, setEditId] = useState(null);      // 正在编辑的字幕行 id
  const [dirty, setDirty] = useState(false);       // 未保存修改标记
  const [inspector, setInspector] = useState('template');
  const [tplView, setTplView] = useState('layout'); // 模板库子视图：layout 字幕模板 / scene 场景模板 / intro 片头模板 / outro 片尾模板
  const [styleScope, setStyleScope] = useState('main'); // ③样式页作用域：intro 片头 / main 片中字幕 / outro 片尾
  const [activeTrackId, setActiveTrackId] = useState('__main__'); // 当前编辑轨道
  const [tool, setTool] = useState('select');      // 时间轴工具：select / hand / cut / text（画布层共用）
  const [showStickers, setShowStickers] = useState(false); // 贴纸面板
  const [activeStickerId, setActiveStickerId] = useState(null);
  const [leftTab, setLeftTab] = useState('lyrics'); // 左侧面板：文本 / 素材 / 样式（字幕已并入文本）
  const [lyricDraft, setLyricDraft] = useState(''); // 文本工作台：粘贴框内容
  const [pasteCollapsed, setPasteCollapsed] = useState(false); // 粘贴文本区是否折叠（默认展开）
  const [lyricMsg, setLyricMsg] = useState('');     // 文本工作台：导入提示
  const [autoTimingBusy, setAutoTimingBusy] = useState(false); // 自动打轴进行中
  const lyricTimerRef = React.useRef(null);         // 文本工作台：粘贴防抖定时器
  const [subFilter, setSubFilter] = useState('');   // 字幕列表搜索/筛选
  const [wordRowId, setWordRowId] = useState(null); // 词级微调：当前选中的字幕行 id
  const [showShortcuts, setShowShortcuts] = useState(false); // 快捷键帮助面板
  const [showCanvas, setShowCanvas] = useState(false); // 工程设置弹窗（文件菜单入口）
  const [settingsTab, setSettingsTab] = useState('canvas'); // 工程设置分组：canvas / time / preview
  const [showAddTrack, setShowAddTrack] = useState(false); // 新增轨道弹窗（时间轴 ＋轨道 入口）
  const [newTrackRole, setNewTrackRole] = useState('caption');
  const [newTrackName, setNewTrackName] = useState('');
  const [dragOver, setDragOver] = useState(false);   // 预览区拖拽高亮
  const [filmstrip, setFilmstrip] = useState([]);   // 视频缩略帧（真实抽帧）
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(false);          // 循环播放
  const [previewZoom, setPreviewZoom] = useState(1); // 预览区缩放（1/2 · 1/1 · 2/1），只改画面显示尺寸不动底层数据
  const [fitMode, setFitMode] = useState('fit');     // 画面适配：适合(保持比例) / 填充(铺满)
  const [previewBg, setPreviewBg] = useState(() => (project?.settings?.previewBg || 'black')); // 预览底色：预设键或任意 #RRGGBB（纯色幕布，同时作为「纯色背景 MP4」导出底色）
  // 切换工程时同步预览底色；工程里没有该字段时沿用当前值（默认黑）
  useEffect(() => { if (project?.settings?.previewBg) setPreviewBg(project.settings.previewBg); }, [project?.id]);
  const [bgHexDraft, setBgHexDraft] = useState(() => previewBgColor(previewBg));
  useEffect(() => { setBgHexDraft(previewBgColor(previewBg)); }, [previewBg]);
  // 激活文字工具时自动切到属性面板「属性」页，直接露出本行字号与位置控件
  useEffect(() => { if (tool === 'text') setInspector('sub'); }, [tool]);
  const [showSafe, setShowSafe] = useState(true);       // 安全框显示开关
  const stageCanvasRef = useRef(null);                  // 预览画布容器，全屏目标
  const [waveform, setWaveform] = useState(null);
  const [systemFonts, setSystemFonts] = useState([]);  // 本机已安装字体族名（样式面板字体下拉）
  const [bundledFonts, setBundledFonts] = useState([]); // 内置字体族名（随软件分发，换电脑不丢）
  // 专业工具：批量替换 / 合并拆分 / 时码平移 / WYSIWYG 校验
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [shiftFrames, setShiftFrames] = useState(0);
  // 时间校准：syncMode 'shift'固定偏移 | 'two'两点同步 | 'multi'多点同步
  const [syncMode, setSyncMode] = useState('shift');
  const [syncAnchors, setSyncAnchors] = useState([{ from: 0, to: 0 }, { from: 0, to: 0 }]); // from=字幕原时间, to=实际正确时间
  const [syncInfo, setSyncInfo] = useState('');
  // QC 实时检查：基于当前工程，随 p 变化重算
  const [qcRefresh, setQcRefresh] = useState(0);
  const [showWysiwyg, setShowWysiwyg] = useState(false);
  const [wysiwygVideo, setWysiwygVideo] = useState(false);
  const canvasRef = React.useRef(null);
  const mediaRef = React.useRef(null);
  const localUrlRef = React.useRef('');
  const timeRef = React.useRef(0);
  const loopRef = React.useRef(false);
  const stopAtRef = React.useRef(null);   // 播放选区终点：到达后自动暂停（选区反复听用）
  // 音频时钟不可用时（自动播放被拦截 / 加载失败）降级为虚拟走码，保证播放始终可用
  const audioClockFailedRef = React.useRef(false);
  const pendingKickRef = React.useRef(null);   // 音频加载超时兜底定时器
  const [meter, setMeter] = useState(0);           // 音频电平 0~1（驱动电平表）
  const [spectrum, setSpectrum] = useState(null);  // 实时频谱 16 段 0~100（驱动时间轴右侧频谱）
  const audioGraphRef = React.useRef(null);         // {ctx, analyser, src} 复用，避免重复接管媒体元素
  const audioEnsureRef = React.useRef(null);        // 供全局手势解锁调用：创建/resume 音频图
  // 统一的 Web Audio 图构造：createMediaElementSource 会劫持媒体音频，此后出声全靠这个 ctx。
  // 浏览器自动播放策略要求 resume 必须在用户手势的同步栈里，故提取出来供手势监听与电平表共用。
  const ensureAudioGraph = React.useCallback(() => {
    const el = mediaRef.current;
    if (!el || !mediaUrl) return null;
    let g = audioGraphRef.current;
    if (g && g.el === el) {
      if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
      return g;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      const ctx = new AC();
      const src = ctx.createMediaElementSource(el);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      analyser.connect(ctx.destination); // 必须接回扬声器，否则接管后静音
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      g = { ctx, src, analyser, buf: new Uint8Array(analyser.fftSize), el };
      audioGraphRef.current = g;
      return g;
    } catch (e) { return null; }
  }, [mediaUrl]);
  audioEnsureRef.current = ensureAudioGraph;
  // 全局手势解锁：任意 pointerdown/keydown 时创建并 resume AudioContext（同步栈内，浏览器认可）。
  // 覆盖播放按钮、空格、耳机开关、S/D 播放句等所有入口，彻底避免接管后因 suspended 静音。
  useEffect(() => {
    const unlock = () => {
      const g = audioEnsureRef.current && audioEnsureRef.current();
      if (g && g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
    };
    const opts = { capture: true, passive: true };
    window.addEventListener('pointerdown', unlock, opts);
    window.addEventListener('keydown', unlock, opts);
    window.addEventListener('click', unlock, opts);
    return () => {
      window.removeEventListener('pointerdown', unlock, opts);
      window.removeEventListener('keydown', unlock, opts);
      window.removeEventListener('click', unlock, opts);
    };
  }, []);
  const undoRef = React.useRef([]);      // 撤销/重做栈：保存字幕快照
  const redoRef = React.useRef([]);
  const lyricEditRef = React.useRef({ id: null, at: 0 }); // 文本行改字：连续输入合并为一条 undo
  const kbRef = React.useRef(null);      // 键盘快捷键：始终持有最新闭包
  const p = project;
  const projRef = React.useRef(p); projRef.current = p; // 始终指向最新工程，供工程设置 undo 使用
  const fps = (p && p.settings && p.settings.fps) || 30;
  const tcFormat = (p && p.settings && p.settings.tcFormat) || 'smpte';
  const cv = canvasOf(p);
  const projectMode = modeOf(p);
  const QC = (window.ABS && window.ABS.QC) || null;
  // 时间码显示：SMPTE 帧码（帧级）/ 秒.厘秒；受工程设置 settings.tcFormat 控制
  const tc = (sec) => tcFormat === 'seconds' ? fmt(sec)
    : (QC && QC.secToTC ? QC.secToTC(sec, fps) : fmt(sec));
  const duration = p ? (p.duration || Math.max(0, ...(p.subtitles || []).map(s => s.end))) : 0;
  const _mediaNameLower = (p && (p.media?.name || p.media?.fileName) || '').toLowerCase();
  const _isVideo = !!((p && p.media?.type || '').startsWith('video') || /\.(mp4|mov|mkv|webm|avi)$/.test(_mediaNameLower));

  // 素材源：工程 mediaId -> 后端下载接口；本地临时绑定用 blob URL
  useEffect(() => {
    const mid = p && p.media && p.media.mediaId;
    if (mid) {
      if (localUrlRef.current) { URL.revokeObjectURL(localUrlRef.current); localUrlRef.current = ''; }
      setMediaUrl('/api/media/download?id=' + encodeURIComponent(mid));
      setMediaError('');
    } else if (!localUrlRef.current) {
      setMediaUrl('');
    }
  }, [p && p.id, p && p.media && p.media.mediaId]);

  // 系统字体：从后端枚举本机真实字体，同时拿到随软件分发的内置字体清单
  useEffect(() => {
    let alive = true;
    api.fontsFull().then(({ fonts, bundled, aliases, labels }) => {
      if (!alive) return;
      // 字体别名/标签以后端为单一真源；未下发时用 font-utils 内置兜底值
      if (aliases || labels) configureFontMappings({ aliases, labels });
      if (fonts.length) setSystemFonts(fonts);
      if (bundled.length) setBundledFonts(bundled);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // 波形数据：挂载音源后异步加载，供时间轴真实波形与选区打点
  useEffect(() => {
    if (!mediaUrl) { setWaveform(null); return; }
    const mid = p && p.media && p.media.mediaId;
    if (!mid) { setWaveform(null); return; }
    let alive = true;
    api.waveform(mid).then(w => {
      if (!alive) return;
      setWaveform(w);
      // 空工程挂载音频后，时间轴总长跟随音频实际时长，避免只显示默认 60 秒
      const cur = projRef.current;
      const wd = w && w.duration;
      const hasSubs = cur && ((cur.subtitles || []).length > 0 || (cur.tracks || []).some(t => (t.subs || []).length));
      if (cur && wd > 0 && !hasSubs && (!cur.duration || Math.abs(cur.duration - 60) < 0.01 || cur.duration < wd)) {
        const next = { ...cur, duration: wd, media: { ...(cur.media || {}), duration: wd } };
        setProject(next);
        if (!isDraft) { api.saveProject(next).then(() => setDirty(false)).catch(() => {}); }
      }
    }).catch(() => { if (alive) setWaveform(null); });
    return () => { alive = false; };
    // mediaUrl 由上面的 effect 异步设置：首次挂载时为空会导致本 effect 提前 return，
    // 必须把它加入依赖，等音源就绪后重新触发，否则真实波形永远加载不到
  }, [p && p.media && p.media.mediaId, mediaUrl]);

  // 视频缩略胶片条：离屏 video 抽 N 帧，与字幕轨同步；无视频时清空
  useEffect(() => {
    if (!_isVideo || !mediaUrl || !duration) { setFilmstrip([]); return; }
    let alive = true;
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    const N = 16;
    v.src = mediaUrl;
    const grab = () => {
      if (!alive) return;
      const frames = [];
      const c = document.createElement('canvas');
      const w = 96, h = 54; c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      let i = 0;
      const step = () => {
        if (!alive) return;
        if (i >= N || v.duration && i / N * v.duration > v.duration) { if (alive) setFilmstrip(frames); return; }
        const t = Math.min((v.duration || duration) - 0.05, i / N * (v.duration || duration));
        const onSeek = () => {
          try { ctx.drawImage(v, 0, 0, w, h); frames.push(c.toDataURL('image/jpeg', 0.5)); } catch (e) {}
          i++; seekNext();
        };
        const seekNext = () => {
          if (!alive || i >= N) { if (alive) setFilmstrip(frames); return; }
          const nt = Math.min((v.duration || duration) - 0.05, i / N * (v.duration || duration));
          v.onseeked = null; v.onseeked = onSeek;
          try { v.currentTime = nt; } catch (e) { setFilmstrip(frames); }
        };
        v.onseeked = onSeek;
        try { v.currentTime = t; } catch (e) { setFilmstrip(frames); }
      };
      step();
    };
    if (v.readyState >= 2) grab();
    else v.onloadeddata = () => { if (alive) grab(); };
    return () => { alive = false; v.onseeked = null; v.onloadeddata = null; try { v.src = ''; } catch (e) {} };
  }, [_isVideo, mediaUrl, duration]);

  useEffect(() => { timeRef.current = time; }, [time]);
  useEffect(() => { loopRef.current = loop; }, [loop]);

  // 播放：以媒体时钟为准；先 seek 到走码线位置，seeked 后再 play，保证音画同步
  useEffect(() => {
    if (!playing) return;
    const el = mediaRef.current;
    const hasMedia = !!(el && mediaUrl);
    let raf = 0, last = performance.now();
    let mediaReady = !hasMedia;
    let cancelled = false;
    audioClockFailedRef.current = false;   // 每次开始播放先假定音频时钟可用

    const begin = () => {
      if (cancelled) return;
      mediaReady = true;
      last = performance.now();
      if (el) {
        try { el.volume = muted ? 0 : volume; } catch (e) {}
        // 出声前确保 Web Audio 图已建立并 resume（若电平表 effect 尚未建图）
        const g = audioEnsureRef.current && audioEnsureRef.current();
        if (g && g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
        const pr = el.play();
        // 自动播放被拦截时不要卡死：切到虚拟时钟继续走码，打点照常可用（只是没声音）
        if (pr && pr.catch) pr.catch(() => {
          audioClockFailedRef.current = true;
          last = performance.now();
          setMediaError('浏览器阻止了音频自动播放，已切换为无声走码；点播放键重试出声');
        });
      }
    };
    const doSeek = () => {
      const dur = (el && isFinite(el.duration)) ? el.duration : 0;
      const target = Math.max(0, Math.min(timeRef.current || 0, dur ? dur - 0.02 : 1e9));
      if (!el || Math.abs(el.currentTime - target) <= 0.02) { begin(); return; }
      const onSeeked = () => { el.removeEventListener('seeked', onSeeked); begin(); };
      el.addEventListener('seeked', onSeeked, { once: true });
      try { el.currentTime = target; }
      catch (e) { el.removeEventListener('seeked', onSeeked); begin(); }
    };
    if (hasMedia) {
      if (el.readyState < 1) el.addEventListener('loadedmetadata', doSeek, { once: true });
      else doSeek();
      // 音频元数据迟迟不来（素材损坏/加载失败）：兜底切虚拟时钟，别让打点卡在 0
      const kick = setTimeout(() => {
        if (!cancelled && !mediaReady) {
          audioClockFailedRef.current = true;
          mediaReady = true;
          last = performance.now();
          setMediaError('音频加载超时，已切换为无声走码');
        }
      }, 600);
      pendingKickRef.current = kick;
    }

    const tick = (now) => {
      if (cancelled) return;
      const dt = (now - last) / 1000; last = now;
      if (!mediaReady) { raf = requestAnimationFrame(tick); return; } // seek 未就绪，不推进时间
      // 音频时钟不可用（被拦截/加载失败）时用虚拟时钟推进，避免播放头卡在 0 导致打点失效
      const useVirtual = !hasMedia || audioClockFailedRef.current || (el && el.paused);
      let t = useVirtual ? timeRef.current + dt : (el.currentTime || 0);
      if (duration > 0 && t >= duration) {
        if (loopRef.current) {
          // 循环：媒体与走码线一起回到 0 继续播
          t = 0;
          timeRef.current = 0;
          if (hasMedia) { try { el.currentTime = 0; } catch (e) {} }
        } else {
          setPlaying(false); return;
        }
      }
      timeRef.current = t;
      setTime(t);
      // 选区播放：到达终点即停，不依赖循环开关
      const stopAt = stopAtRef.current;
      if (stopAt != null && t >= stopAt) {
        stopAtRef.current = null;
        setPlaying(false);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      if (pendingKickRef.current) { clearTimeout(pendingKickRef.current); pendingKickRef.current = null; }
      if (el) { el.pause(); el.removeEventListener('seeked', doSeek); el.removeEventListener('loadedmetadata', doSeek); }
    };
  }, [playing, duration, mediaUrl]);

  // 暂停状态下拖动/逐帧 -> 同步素材播放位置；素材异步加载完成后再对齐一次
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !mediaUrl) return;
    const sync = () => {
      if (playing) return;
      const t = timeRef.current || 0;
      if (Math.abs(el.currentTime - t) > 0.05) {
        try { el.currentTime = t; } catch (e) {}
      }
    };
    sync();
    if (el.readyState < 1) el.addEventListener('loadedmetadata', sync, { once: true });
    return () => el.removeEventListener('loadedmetadata', sync);
  }, [time, playing, mediaUrl]);

  useEffect(() => { const el = mediaRef.current; if (el) el.volume = muted ? 0 : volume; }, [volume, muted]);

  // 音频电平表：Web Audio AnalyserNode 接媒体元素，播放时采样 RMS。一个元素只能接管一次，故缓存 graph。
  useEffect(() => {
    if (!playing || !mediaUrl) { setMeter(0); setSpectrum(null); return; }
    const el = mediaRef.current;
    if (!el) return;
    let raf = 0, alive = true;
    try {
      const g = ensureAudioGraph();
      if (!g) return;
      if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
      if (!g.freqBuf) g.freqBuf = new Uint8Array(g.analyser.frequencyBinCount);
      g.tick = 0;
      const sample = () => {
        if (!alive) return;
        // 兜底：一旦 ctx 因浏览器策略挂起，持续尝试 resume（配合全局手势解锁，确保接管后不静音）
        if (g.ctx.state === 'suspended') g.ctx.resume().catch(() => {});
        g.analyser.getByteTimeDomainData(g.buf);
        let sum = 0;
        for (let i = 0; i < g.buf.length; i++) { const v = (g.buf[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / g.buf.length);
        setMeter(Math.min(1, Math.max(0, rms * 3.2)));
        // 频谱：对数分 16 段，每 2 帧更新一次，避免高频 setState 拖慢时间轴
        if (++g.tick % 2 === 0) {
          g.analyser.getByteFrequencyData(g.freqBuf);
          const bars = [];
          for (let i = 0; i < 16; i++) {
            const lo = Math.floor(Math.pow(i / 16, 2) * 96);
            const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / 16, 2) * 96));
            let mx = 0;
            for (let j = lo; j < hi; j++) mx = Math.max(mx, g.freqBuf[j] || 0);
            bars.push(Math.round(mx / 255 * 100));
          }
          setSpectrum(bars);
        }
        raf = requestAnimationFrame(sample);
      };
      raf = requestAnimationFrame(sample);
    } catch (e) { /* 某些环境不允许接管，电平表保持静默，不影响播放 */ }
    return () => { alive = false; cancelAnimationFrame(raf); setMeter(0); setSpectrum(null); };
  }, [playing, mediaUrl, ensureAudioGraph]);

  // 编辑器内直接导入音频/视频：先本地可播，再上传后端写回工程，保证重开工程仍有声音
  const bindLocalMedia = async (file) => {
    if (!file) return;
    setMediaError('');
    if (localUrlRef.current) URL.revokeObjectURL(localUrlRef.current);
    const url = URL.createObjectURL(file);
    localUrlRef.current = url;
    setMediaUrl(url);
    try {
      const up = await api.uploadMedia(file);
      const updated = { ...p, media: { ...(p.media || {}), name: file.name, fileName: file.name,
        type: file.type, duration: p.duration || 0, mediaId: up.id } };
      setProject(updated);
      if (!isDraft) { await api.saveProject(updated); setDirty(false); }
      // 草稿态只更新内存/草稿快照，不落盘；显式保存时才成为正式工程
    } catch (e) {
      setMediaError('本地可播放；上传后端失败，重开工程后会丢失声音：' + e.message);
    }
  };

  // 内置字体通过 @font-face 加载进浏览器后，canvas 预览才能识别它们；
  // 加载完成触发一次重绘，避免首帧还停留在回退字体。
  const [fontsReady, setFontsReady] = useState(false);
  useEffect(() => {
    loadBundledFonts().then(() => setFontsReady(true));
  }, []);

  useEffect(() => {
    const c = canvasRef.current; if (!c || !p) return;
    drawSubtitleCanvas(c, p, time, () => setCardImgTick(t => t + 1));
  }, [time, p, fontsReady, cardImgTick]);

  // 从 QC 跳转定位
  useEffect(() => {
    if (!p) return;
    const t = sessionStorage.getItem('abusub.jump');
    if (t != null) {
      setTime(Number(t) || 0); setPlaying(false);
      sessionStorage.removeItem('abusub.jump');
    }
  }, [p && p.id]);

  // ---- 字幕编辑（跟随当前轨道：主轨写 subtitles，副轨写 tracks[].subs）----
  const curTrack = () => activeTrackId === '__main__' ? null : (p.tracks || []).find(t => t.id === activeTrackId);
  const subsFor = (trackId) => trackId === '__main__' ? (p.subtitles || [])
    : ((p.tracks || []).find(t => t.id === trackId)?.subs || []);
  const isProjTrack = () => { const t = curTrack(); return !!(t && t.filter && !(t.subs || []).length); };
  const activeSubs = () => subsFor(activeTrackId);
  const setSubsOn = (trackId, subs) => {
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(t => t.id === trackId ? { ...t, subs } : t) });
  };
  const patchSubs = (fn, record = true) => {
    if (isProjTrack()) return; // 投影轨字幕归主轨，不在本轨就地改
    const trackId = activeTrackId;
    const before = subsFor(trackId);
    const subs = fn(before);
    if (record) { undoRef.current.push({ trackId, subs: before }); if (undoRef.current.length > 60) undoRef.current.shift(); redoRef.current = []; }
    setSubsOn(trackId, subs);
    setDirty(true);
  };
  const undo = () => {
    if (!undoRef.current.length) return;
    const snap = undoRef.current.pop();
    if (snap.settings) { // 工程设置快照
      redoRef.current.push({ settings: { ...(projRef.current?.settings || {}) } });
      applySettings(snap.settings);
      return;
    }
    redoRef.current.push({ trackId: snap.trackId, subs: subsFor(snap.trackId) });
    setSubsOn(snap.trackId, snap.subs);
    setDirty(true);
  };
  const redo = () => {
    if (!redoRef.current.length) return;
    const snap = redoRef.current.pop();
    if (snap.settings) { // 工程设置快照
      undoRef.current.push({ settings: { ...(projRef.current?.settings || {}) } });
      applySettings(snap.settings);
      return;
    }
    undoRef.current.push({ trackId: snap.trackId, subs: subsFor(snap.trackId) });
    setSubsOn(snap.trackId, snap.subs);
    setDirty(true);
  };
  // 应用一份工程设置快照（不改 undo 栈，供 undo/redo 直接恢复）
  const applySettings = (settings) => {
    const next = { ...(projRef.current?.settings || {}), ...settings };
    setProject(prev => ({ ...prev, settings: next }));
    if ('previewBg' in next) setPreviewBg(next.previewBg || 'black');
    setDirty(true);
  };
  const settingsDragRef = React.useRef(null); // 连续拖动（range）合并为一条 undo
  // 工程设置修改：record 控制是否进撤销栈；live 用于 range 连续拖动
  const patchSettings = (patch, opts = {}) => {
    const live = opts.live === true;
    const record = opts.record !== false;
    if (live && !settingsDragRef.current) settingsDragRef.current = { ...(projRef.current?.settings || {}) };
    if (record && !live) {
      undoRef.current.push({ settings: { ...(projRef.current?.settings || {}) } });
      if (undoRef.current.length > 60) undoRef.current.shift();
      redoRef.current = [];
    }
    const next = { ...(projRef.current?.settings || {}), ...patch };
    setProject(prev => ({ ...prev, settings: next }));
    if ('previewBg' in patch) setPreviewBg(patch.previewBg);
    setDirty(true);
  };
  const commitSettingsDrag = () => {
    if (!settingsDragRef.current) return;
    undoRef.current.push({ settings: settingsDragRef.current });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    settingsDragRef.current = null;
  };
  const patchStyle = (patch) => {
    const cur = { ...DEFAULT_STYLE, ...(p.style || {}) };
    const next = { ...cur, ...patch };
    // 有特效配方时，把基础调节同步回 fx，保证预览=导出=烧录一致
    if (cur.fx && cur.fx.constructor === Object) {
      const fx = { ...cur.fx };
      if ('primary' in patch) fx.fill = patch.primary;
      if ('secondary' in patch) fx.secondary = patch.secondary;
      if ('outline' in patch || 'outlineWidth' in patch) {
        const strokes = (fx.strokes || []).map((s, i) => ({ ...s }));
        if (!strokes.length) strokes.push({ c: patch.outline || '#000000', w: patch.outlineWidth != null ? patch.outlineWidth : 4 });
        else {
          if ('outline' in patch) strokes[0].c = patch.outline;
          if ('outlineWidth' in patch) strokes[0].w = patch.outlineWidth;
        }
        fx.strokes = strokes;
      }
      if ('kind' in patch) fx.karaoke = patch.kind === 'karaoke';
      if ('fontFamily' in patch) fx.fontFamily = patch.fontFamily;
      if ('fontWeight' in patch) fx.bold = patch.fontWeight !== 'normal';
      next.fx = fx;
    }
    setProject({ ...p, style: next });
    setDirty(true);
  };
  const patchCanvas = (patch) => {
    const next = { ...cv, ...patch };
    patchSettings({ canvas: next, resolution: canvasRes(next) });
  };
  // 片头/片尾卡片：只改工程字段，预览与导出都从同一份数据读
  const patchCard = (which, patch) => {
    const base = which === 'intro' ? DEFAULT_INTRO : DEFAULT_OUTRO;
    const next = { ...base, ...(p[which] || {}), ...patch };
    setProject({ ...p, [which]: next });
    setDirty(true);
  };
  const applyTemplate = (tpl) => {
    const next = { ...DEFAULT_STYLE, ...tpl.style };
    // 基础模板写入 style 时同步 fx 的字体，避免预览走 fx.fontFamily、导出走 style.fontFamily 不同步
    if (next.fx && next.fx.constructor === Object) {
      next.fx = { ...next.fx, fontFamily: next.fontFamily };
    }
    setProject({ ...p, templateId: tpl.id, style: next });
    setDirty(true);
  };
  const applyFx = (tpl) => {
    const nextStyle = fxToStyle(tpl);
    setProject({ ...p, templateId: tpl.id, style: { ...DEFAULT_STYLE, ...nextStyle } });
    setDirty(true);
  };
  const applyLayout = (tpl) => {
    // 排版模板 = 一整套成品版式参数，写入 style；预览与导出共用同一份
    const nextStyle = layoutToStyle(tpl);
    setProject({ ...p, templateId: tpl.id, style: { ...DEFAULT_STYLE, ...nextStyle } });
    setDirty(true);
    if (tpl.dual && !(p.subtitles || []).some(s => s.translation)) {
      // 双语模板提示去填写译文（不阻塞套用）
      setTimeout(() => { if (window.confirm('这是双语排版。当前工程还没有译文，是否打开「双语翻译」填写？')) go('/bilingual'); }, 80);
    }
  };
  // ===== 多轨 / 场景模板操作 =====
  const applyScene = (tpl) => {
    const next = applySceneTemplate(p, tpl.id);
    setProject(next); setDirty(true);
    setActiveTrackId(next.tracks[0] ? next.tracks[0].id : '__main__');
  };
  const patchTrack = (id, patch) => {
    setProject({ ...p, tracks: (p.tracks || []).map(t => t.id === id ? { ...t, ...patch } : t) });
    setDirty(true);
  };
  const patchTrackStyle = (id, patch) => {
    setProject({ ...p, tracks: (p.tracks || []).map(t => t.id === id
      ? { ...t, style: { ...(t.style || {}), ...patch } } : t) });
    setDirty(true);
  };
  const openAddTrackDialog = (role = 'caption') => {
    setNewTrackRole(role); setNewTrackName(''); setShowAddTrack(true);
  };
  const confirmAddTrack = () => {
    const fallback = newTrackRole === 'sticker' ? '图片 / 视频轨' : '字幕轨';
    const name = newTrackName.trim() || (fallback + ' ' + ((p.tracks || []).length + 1));
    const t = makeTrack({ name, role: newTrackRole });
    setProject({ ...p, multiTrack: true, tracks: [...(p.tracks || []), t] });
    setActiveTrackId(t.id); setEditId(null); setLeftTab('lyrics');
    setShowAddTrack(false);
    setDirty(true);
  };
  const removeTrack = (id) => {
    if (!window.confirm('删除这条轨道？主字幕数据不受影响。')) return;
    setProject({ ...p, tracks: (p.tracks || []).filter(t => t.id !== id) });
    if (activeTrackId === id) setActiveTrackId('__main__');
    setDirty(true);
  };
  // ===== 贴纸（图片标识）=====
  const uploadSticker = async (file) => {
    if (!file) return;
    try {
      const up = await api.uploadMedia(file);
      const stk = { id: 'stk-' + Date.now().toString(36), mediaId: up.id, name: file.name,
        x: 0.5, y: 0.2, w: 0.16, h: 0, start: 0, end: Math.max(5, duration || 5), opacity: 1, enabled: true };
      setProject({ ...p, stickers: [...(p.stickers || []), stk] });
      setActiveStickerId(stk.id); setDirty(true);
    } catch (e) { alert('贴纸上传失败：' + (e.message || e)); }
  };
  const patchSticker = (id, patch) => {
    setProject({ ...p, stickers: (p.stickers || []).map(s => s.id === id ? { ...s, ...patch } : s) });
    setDirty(true);
  };
  const removeSticker = (id) => {
    setProject({ ...p, stickers: (p.stickers || []).filter(s => s.id !== id) });
    if (activeStickerId === id) setActiveStickerId(null);
    setDirty(true);
  };
  // 编辑菜单注入的轨道/贴纸动作；返回 true 表示已处理（不再按路由跳转）
  const stickerFileRef = React.useRef(null);
  const mediaImportRef = React.useRef(null);
  const subtitleImportRef = React.useRef(null);
  // 文件 > 导入字幕文件：优先走后端单一真源（自产格式全部可回读），旧 parseAny 仅离线降级兜底
  const importSubtitleFile = async (file) => {
    if (!file) return;
    try {
      const txt = await file.text();
      let rows = [], source = '';
      try {
        rows = await api.parseSubtitle(file.name, txt, fps || 30);
        if (rows.length) source = '后端引擎';
      } catch (e) { /* 后端不可用/不支持：落到前端降级 */ }
      if (!rows.length) {
        const parseAny = window.ABS?.Formats?.parseAny;
        if (parseAny) rows = parseAny(file.name, txt) || [];
        source = '本地引擎';
      }
      if (!rows.length) rows = parseSubtitleText(txt, duration);
      if (!rows.length) { setLyricMsg('未能从文件中解析出字幕：' + file.name); return; }
      patchSubs(() => rows, true);
      setWordRowId(rows[0].id); setTime(0); setPlaying(false);
      setLyricMsg('已导入字幕文件 ' + file.name + ' · ' + rows.length + ' 行（' + (source || '本地解析')
        + '，保留原时间码与逐字时间戳）');
    } catch (e) { setLyricMsg('字幕文件解析失败：' + (e.message || e)); }
  };
  const handleEditAction = (act) => {
    // 编辑 > 剪贴板 / 行编辑：与键盘快捷键走同一组函数
    if (act === 'act:copy') { copyRow(); return true; }
    if (act === 'act:cut') { cutRow(); return true; }
    if (act === 'act:paste') { pasteRow(); return true; }
    if (act === 'act:addSub') { addSub(); return true; }
    if (act === 'act:delSub') { if (editId) delSub(editId); return true; }
    if (act === 'act:mergeNext') { if (editId) mergeWithNext(editId); return true; }
    if (act === 'act:splitAt') { if (editId) splitAt(editId); return true; }
    if (act === 'act:findReplace') { setInspector('tools'); return true; }
    if (act === 'act:addCaptionTrack') { openAddTrackDialog('caption'); return true; }
    if (act === 'act:addImageTrack') { openAddTrackDialog('sticker'); return true; }
    if (act === 'act:openTrackMgr') { setInspector('track'); return true; }
    if (act === 'act:openCanvas') { setShowCanvas(true); return true; }
    // 文件 > 导入：触发隐藏文件选择器，绑定既有处理逻辑
    if (act === 'act:importMedia') { mediaImportRef.current?.click(); return true; }
    if (act === 'act:importSubtitle') { subtitleImportRef.current?.click(); return true; }
    // 顶部「工具」菜单：在右侧属性区单独显示对应可编辑内容
    if (act === 'act:inspectorWord') { setInspector('mode'); return true; }
    if (act === 'act:timeCalib') { setInspector('tools'); return true; }
    if (act === 'act:inspectorQc') { setInspector('qc'); return true; }
    if (act === 'act:shortcuts') { setShowShortcuts(true); return true; }
    if (act === 'act:autoTiming') { autoTiming(); return true; }
    if (act === 'act:fullscreen') { toggleStageFullscreen(); return true; }
    return false;
  };
  const saveAsTemplate = async () => {
    const name = window.prompt('给这个样式模板起个名字：', (p.name || '我的样式') + ' · ' + MODES.find(m => m.id === projectMode)?.name.replace('模式', ''));
    if (!name) return;
    const tpl = { id: 'user-' + Math.random().toString(36).slice(2, 10), mode: projectMode,
      name: name.slice(0, 40), desc: '自定义模板', style: { ...DEFAULT_STYLE, ...(p.style || {}) } };
    try { await saveTemplate(tpl); alert('已保存到系统模板库'); }
    catch (e) { alert('保存模板失败：' + e.message); }
  };
  const allTemplates = [...BUILTIN_TEMPLATES.filter(t => t.mode === projectMode), ...customTemplates.filter(t => t.mode === projectMode)];
  const switchMode = (m) => {
    if (m === 'live') { go('/live'); return; }
    if (m === projectMode) return;
    setProject({ ...p, mode: m });
    setDirty(true);
  };
  const switchTrack = (id) => { setActiveTrackId(id); setEditId(null); setSubFilter(''); };
  // 点击时间轴字幕片段：切到所在轨道、选中该行，右侧属性区显示这行的属性（而非轨道管理）
  const selectClip = (trackId, id) => {
    if (trackId !== activeTrackId) setActiveTrackId(trackId);
    setEditId(id);
    setInspector('sub');
    const row = (trackId === '__main__' ? (p.subtitles || []) : ((p.tracks || []).find(t => t.id === trackId)?.subs || []))
      .find(s => s.id === id);
    if (row) { setTime(row.start + 0.01); setPlaying(false); }
  };
  const editText = (id, text) => patchSubs(ss => ss.map(s => s.id === id ? { ...s, text } : s));
  const editTime = (id, field, val) => patchSubs(ss => ss.map(s => {
    if (s.id !== id) return s;
    const v = Math.max(0, Number(val) || 0);
    const next = { ...s, [field]: v };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4); // 保证最短一帧
    return next;
  }));
  const nudge = (id, field, frames) => patchSubs(ss => ss.map(s => {
    if (s.id !== id) return s;
    const v = Math.max(0, s[field] + frames / fps);
    const next = { ...s, [field]: +v.toFixed(4) };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4);
    return next;
  }));
  const addSub = () => {
    const st = Math.min(time, duration);
    const s = { id: 's-' + Math.random().toString(36).slice(2, 8), start: +st.toFixed(4),
      end: +(st + 2).toFixed(4), text: '新字幕', syllables: [] };
    patchSubs(ss => [...ss, s].sort((a, b) => a.start - b.start));
    setEditId(s.id);
  };
  const delSub = (id) => { patchSubs(ss => ss.filter(s => s.id !== id)); if (editId === id) setEditId(null); };
  // ===== 字幕行剪贴板（Ctrl+X / C / V，与 Premiere 编辑菜单一致）=====
  // 存完整行深拷贝（含逐字时间戳 / 双语 / speaker / 特效），粘贴时按播放头重新定位并整体平移时间
  const clipRef = React.useRef(null);
  const targetRow = () => activeSubs().find(s => s.id === editId) || null;
  const copyRow = () => {
    const s = targetRow();
    if (!s) return false;
    clipRef.current = JSON.parse(JSON.stringify(s));
    return true;
  };
  const cutRow = () => {
    const s = targetRow();
    if (!s) return false;
    clipRef.current = JSON.parse(JSON.stringify(s));
    patchSubs(ss => ss.filter(x => x.id !== s.id)); // 一次 undo 记录：删除即剪切
    setEditId(null);
    return true;
  };
  const pasteRow = () => {
    const c = clipRef.current;
    if (!c) return false;
    const at = Math.min(time, duration);
    const len = Math.max(1 / fps, (Number(c.end) || 0) - (Number(c.start) || 0));
    const delta = at - (Number(c.start) || 0);
    const shift = (t) => t == null ? t : +Math.max(0, (Number(t) || 0) + delta).toFixed(4);
    const row = {
      ...JSON.parse(JSON.stringify(c)),
      id: 's-' + Math.random().toString(36).slice(2, 10),
      start: +at.toFixed(4),
      end: +Math.max(at + 1 / fps, at + len).toFixed(4),
      syllables: (c.syllables || []).map(w => ({ ...w, start: shift(w.start), end: shift(w.end) })),
    };
    patchSubs(ss => [...ss, row].sort((a, b) => (a.start || 0) - (b.start || 0)));
    setEditId(row.id);
    setTime(at);
    return true;
  };
  // 转到当前字幕期间的入点/出点：优先选中行，其次播放头所在行
  const currentRow = () => {
    const subs = activeSubs();
    if (!subs.length) return null;
    const t = timeRef.current;
    return subs.find(s => s.id === editId)
      || subs.find(s => t >= (Number(s.start) || 0) && t <= (Number(s.end) || 0))
      // 兜底：播放头之前最近一行的结束 / 之后第一行，保证按钮始终可用
      || [...subs].reverse().find(s => t > (Number(s.end) || 0))
      || subs[0]
      || null;
  };
  const gotoIn = () => {
    const row = currentRow(); if (!row) return;
    const t = Math.max(0, +row.start || 0);
    setPlaying(false); timeRef.current = t; setTime(t);
  };
  const gotoOut = () => {
    const row = currentRow(); if (!row) return;
    const t = Math.min(duration || 1e9, +row.end || 0);
    setPlaying(false); timeRef.current = t; setTime(t);
  };
  // 选区播放：从 from 播到 to 自动停。反复听当前句 / 行尾用。
  const playRegion = (from, to) => {
    const a = Math.max(0, +from || 0);
    const b = Math.min(duration || 1e9, Math.max(a + 0.05, +to || a + 1));
    stopAtRef.current = +b.toFixed(4);
    timeRef.current = a;
    setTime(a);
    setPlaying(true);
  };
  // 播放当前行 / 行尾 500ms / 前后微调，供快捷键与按钮共用
  const playCurrentLine = () => {
    const subs = activeSubs();
    const row = subs.find(s => s.id === editId) || subs.find(s => timeRef.current >= s.start && timeRef.current <= s.end);
    if (!row) return;
    playRegion(Math.max(0, row.start - 0.05), Number(row.end) + 0.05);
  };
  const playLineTail = () => {
    const subs = activeSubs();
    const row = subs.find(s => s.id === editId) || subs.find(s => timeRef.current >= s.start && timeRef.current <= s.end);
    if (!row) return;
    playRegion(Math.max(0, Number(row.end) - 0.5), Number(row.end) + 0.05);
  };
  const nudgeTime = (delta) => {
    const t = +Math.max(0, Math.min(duration || 1e9, timeRef.current + delta)).toFixed(4);
    stopAtRef.current = null; timeRef.current = t; setTime(t); setPlaying(false);
  };
  // 波形选区打点：在时间轴拖拽一段 -> 新增字幕行，文字留空待填
  const addSubFromRegion = (a, b) => {
    const s = { id: 's-' + Math.random().toString(36).slice(2, 8), start: +a.toFixed(4),
      end: +Math.max(b, a + 1 / fps).toFixed(4), text: '', effect: '', speaker: '', syllables: [] };
    patchSubs(ss => [...ss, s].sort((x, y) => x.start - y.start));
    setEditId(s.id); setTime(a + 0.01); setPlaying(false);
  };
  // 画布文字工具：在当前时间点、点击位置新建字幕（带归一化 box）
  const createSubOnCanvas = (x, y) => {
    if (isProjTrack()) return null;
    const a = +time.toFixed(4);
    const s = { id: 's-' + Math.random().toString(36).slice(2, 8), start: a,
      end: +Math.max(a + 2, a + 2).toFixed(4), text: '', effect: '', speaker: '', syllables: [],
      box: { x, y, scale: 1 } };
    patchSubs(ss => [...ss, s].sort((p, q) => p.start - q.start));
    setEditId(s.id); setPlaying(false);
    return s.id;
  };
  // 画布文字工具：改字幕 box（函数式更新，避免拖动时闭包捕获旧 project）
  const patchSubBox = (id, patch) => {
    setProject(prev => {
      if (!prev) return prev;
      const apply = arr => (arr || []).map(s => s.id === id
        ? { ...s, box: { x: 0.5, y: 0.5, scale: 1, ...(s.box || {}), ...patch } } : s);
      if (activeTrackId === '__main__') return { ...prev, subtitles: apply(prev.subtitles) };
      return { ...prev, tracks: (prev.tracks || []).map(t => t.id === activeTrackId ? { ...t, subs: apply(t.subs) } : t) };
    });
    setDirty(true);
  };
  // 画布文字工具：改字幕文字
  const setSubTextOnCanvas = (id, text) => patchSubs(ss => ss.map(s => s.id === id ? { ...s, text } : s));
  // ===== 逐字时间数据（按字均分 / 数值微调，写 syllables，预览/导出自动跟随）=====
  const autoSplitSyllables = (row) => {
    const chars = Array.from(row.text || '');
    if (!chars.length) return [];
    const st = Number(row.start) || 0;
    const en = Math.max(st + 0.1, Number(row.end) || st + 1);
    const step = (en - st) / chars.length;
    return chars.map((c, i) => ({ text: c, start: +(st + i * step).toFixed(4), end: +(st + (i + 1) * step).toFixed(4) }));
  };
  // 文本工作台：粘贴后时间留空，等「自动打轴」配时间；自带时间码的 SRT/VTT/LRC 保留原时间
  const importLyrics = (text, auto = false) => {
    let rows = parseSubtitleText(text, duration);
    if (!rows.length) { if (!auto) setLyricMsg('没解析出文本，请按每行一句填写'); return; }
    const hasClock = /\d{1,2}:\d{1,2}/.test(text);
    rows = hasClock
      ? rows.map(r => ({ ...r, syllables: (r.syllables || []).length > 1 ? r.syllables : autoSplitSyllables(r) }))
      : rows.map(r => ({ ...r, start: null, end: null, syllables: [] }));
    patchSubs(() => rows, !auto); // 自动导入不记入 undo 栈，避免每敲一个字都产生一条历史
    setLyricMsg('已导入 ' + rows.length + ' 行' + (hasClock ? '（保留原时间码）' : '（时间留空，点「⚡ 自动打轴」配时间）'));
    if (!auto) { setWordRowId(rows[0].id); setTime(0); setPlaying(false); }
  };
  // 自动打轴：歌词文本 + 已挂载音频 -> 后端识别并对齐出每行/每字时间，写回当前轨道
  const autoTiming = async () => {
    // 从工具菜单触发时先回到「文本」页并展开粘贴区，保证进度与结果提示可见
    setLeftTab('lyrics'); setPasteCollapsed(false);
    if (autoTimingBusy) { noticeAlert('自动打轴正在运行中，请等待完成'); return; }
    const fail = (msg) => { setLyricMsg(msg); noticeAlert(msg); };
    if (isProjTrack()) { fail('投影轨不单独打轴，请在主字幕轨操作'); return; }
    const rows = activeSubs();
    if (!rows.length) { fail('请先粘贴文本（或先用「AI 语音识别」听写），再点自动打轴'); return; }
    const mid = p && p.media && p.media.mediaId;
    if (!mid) { fail('请先点「导入音频」挂载素材，再自动打轴'); return; }
    setAutoTimingBusy(true);
    setLyricMsg('自动打轴中：正在识别音频并对齐歌词…');
    try {
      const data = await api.alignLyrics(p.id,
        rows.map(s => ({ id: s.id, text: s.text || '' })),
        null, null, (pct, label) => setLyricMsg(label || '自动打轴中…'));
      const byId = {};
      (data.lines || []).forEach(l => { if (l.id != null) byId[l.id] = l; });
      let filled = 0;
      const next = rows.map(s => {
        const l = byId[s.id];
        if (!l || l.start == null || l.end == null) return s;
        filled++;
        return { ...s, start: l.start, end: l.end,
          syllables: (l.syllables || []).map(w => ({ ...w })) };
      });
      if (filled) { patchSubs(() => next, true); const msg = '自动打轴完成：' + filled + ' 行已写入时间，可继续手动微调'; setLyricMsg(msg); noticeAlert(msg); }
      else { const msg = '自动打轴未匹配到歌词，请检查音频与文本是否对应'; setLyricMsg(msg); noticeAlert(msg); }
    } catch (e) {
      const msg = '自动打轴失败：' + (e.message || String(e)); setLyricMsg(msg); noticeAlert(msg);
    } finally {
      setAutoTimingBusy(false);
    }
  };
  // 文本工作台：就地改字，字数不变时保留已打好的逐字时间，字数变了才按新字均分；未打点的行保持留空
  const editLyricText = (id, text) => {
    // 同一行 800ms 内的连续敲字合并为一条 undo：首次记录改前快照，后续沿用，不每敲一字压一条
    const now = Date.now();
    const last = lyricEditRef.current;
    const merge = last.id === id && (now - last.at) < 800;
    lyricEditRef.current = { id, at: now };
    patchSubs(ss => ss.map(s => {
      if (s.id !== id) return s;
      const chars = Array.from(text || '');
      if (!isPunched(s)) return { ...s, text, syllables: [] }; // 未打点/半打点行：只改字，不动已记的时间
      const old = s.syllables || [];
      if (old.length === chars.length && old.length) return { ...s, text, syllables: old.map((w, i) => ({ ...w, text: chars[i] })) };
      const st = Number(s.start) || 0, en = Math.max(st + 0.1, Number(s.end) || st + 1);
      const step = (en - st) / Math.max(1, chars.length);
      return { ...s, text, syllables: chars.map((c, i) => ({ text: c, start: +(st + i * step).toFixed(4), end: +(st + (i + 1) * step).toFixed(4) })) };
    }), !merge);
  };
  // 改逐字后联动行时间：行 start/end 自动取首字起点、末字终点（用户要的"时间码读取打点结果"）
  const patchSyllables = (rowId, fn) => patchSubs(ss => ss.map(s => {
    if (s.id !== rowId) return s;
    const syl = fn((s.syllables || []).length ? s.syllables : autoSplitSyllables(s), s);
    if (!syl || !syl.length) return { ...s, syllables: syl };
    const first = Math.min(...syl.map(w => Number(w.start) || 0));
    const last = Math.max(...syl.map(w => Number(w.end) || 0));
    return { ...s, start: +first.toFixed(4), end: +Math.max(first + 1 / fps, last).toFixed(4), syllables: syl };
  }));
  const splitRowSyllables = (rowId) => patchSyllables(rowId, (syl, s) => autoSplitSyllables(s));
  const editWordTime = (rowId, idx, field, val) => patchSyllables(rowId, syl => syl.map((w, i) => {
    if (i !== idx) return w;
    const next = { ...w, [field]: Math.max(0, Number(val) || 0) };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4);
    return next;
  }));
  const nudgeWord = (rowId, idx, field, frames) => patchSyllables(rowId, syl => syl.map((w, i) => {
    if (i !== idx) return w;
    const next = { ...w, [field]: +Math.max(0, (Number(w[field]) || 0) + frames / fps).toFixed(4) };
    if (next.end <= next.start) next.end = +(next.start + 1 / fps).toFixed(4);
    return next;
  }));
  const addWordAt = (rowId, idx) => patchSyllables(rowId, syl => {
    const next = syl.map(w => ({ ...w }));
    const at = Math.min(Math.max(0, idx + 1), next.length);
    const base = next[Math.max(0, at - 1)];
    const st = base ? Number(base.end) || 0 : 0;
    next.splice(at, 0, { text: '字', start: +st.toFixed(4), end: +(st + 0.5).toFixed(4) });
    return next;
  });
  const removeWordAt = (rowId, idx) => patchSyllables(rowId, syl => syl.filter((_, i) => i !== idx));
  const editWordText = (rowId, idx, text) => patchSyllables(rowId, syl => syl.map((w, i) => i === idx ? { ...w, text } : w));
  // 时间轴块拖拽：按块所属轨道写回（ projector 轨拒绝就地改），逐字时间按比例拉伸以保持卡拉OK对齐
  const editClipTime = (trackId, id, start, end) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return; // 投影轨的字幕归主轨
    const key = trackId === '__main__' ? 'subtitles' : 'tracks';
    const before = subsFor(trackId);
    const oldS = before.find(s => s.id === id);
    if (!oldS) return;
    const oLen = Math.max(1 / fps, (oldS.end || 0) - (oldS.start || 0));
    const nLen = Math.max(1 / fps, end - start);
    const subs = before.map(s => {
      if (s.id !== id) return s;
      const syl = (s.syllables || []).map(w => ({
        ...w,
        start: +Math.max(start, start + ((w.start || 0) - (oldS.start || 0)) / oLen * nLen).toFixed(4),
        end: +Math.max(start, start + ((w.end || 0) - (oldS.start || 0)) / oLen * nLen).toFixed(4),
      }));
      return { ...s, start, end, syllables: syl };
    });
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 逐字分界线拖拽写回：更新 syllables 与整句 start/end，记 undo
  const editSylTrim = (trackId, id, start, end, syllables) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return; // 投影轨拒绝就地改
    const before = subsFor(trackId);
    const oldS = before.find(s => s.id === id);
    if (!oldS) return;
    const subs = before.map(s => s.id === id ? { ...s, start, end, syllables } : s);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 变色起点：只改这一行的 karaDelay，记 undo；不影响字幕时间段与逐字时间
  const editKaraDelay = (trackId, id, delay) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return;
    const before = subsFor(trackId);
    if (!before.some(s => s.id === id)) return;
    const subs = before.map(s => s.id === id ? { ...s, karaDelay: +Number(delay).toFixed(4) } : s);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 消失时机：只改这一行的 karaHold，记 undo；不影响字幕时间段与逐字时间
  const editKaraHold = (trackId, id, hold) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return;
    const before = subsFor(trackId);
    if (!before.some(s => s.id === id)) return;
    const subs = before.map(s => s.id === id ? { ...s, karaHold: +Number(hold).toFixed(4) } : s);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true);
  };
  // 跨轨拖动：把某行字幕从源轨移到目标轨，时间段与逐字时间保持不变（只改归属）
  const moveClipToTrack = (fromTrackId, toTrackId, id, start, end) => {
    if (!toTrackId || fromTrackId === toTrackId) return;
    const fromSubs = subsFor(fromTrackId);
    const clip = fromSubs.find(s => s.id === id);
    if (!clip) return;
    const toSubs = subsFor(toTrackId);
    if (toSubs.some(s => s.id === id)) return; // 目标轨已有同行，避免重复
    const moved = { ...clip, start: +start.toFixed(4), end: +end.toFixed(4) };
    // 记 undo：两轨都要还原
    undoRef.current.push({ trackId: fromTrackId, subs: fromSubs });
    undoRef.current.push({ trackId: toTrackId, subs: toSubs });
    if (undoRef.current.length > 60) undoRef.current.splice(0, undoRef.current.length - 60);
    redoRef.current = [];
    const setTrackSubs = (arr, tid, subs) => tid === '__main__'
      ? { ...arr, subtitles: subs }
      : { ...arr, tracks: (arr.tracks || []).map(t => t.id === tid ? { ...t, subs } : t) };
    const readSubs = (proj, tid) => tid === '__main__' ? (proj.subtitles || []) : ((proj.tracks || []).find(t => t.id === tid)?.subs || []);
    setProject(prev => {
      let next = { ...prev,
        subtitles: (prev.subtitles || []).slice(),
        tracks: (prev.tracks || []).map(t => ({ ...t, subs: (t.subs || []).slice() })) };
      next = setTrackSubs(next, fromTrackId, readSubs(next, fromTrackId).filter(s => s.id !== id));
      next = setTrackSubs(next, toTrackId, [...readSubs(next, toTrackId), moved].sort((a, b) => (a.start || 0) - (b.start || 0)));
      return next;
    });
    setDirty(true);
  };
  // 按逐字单元把原文本切成两半：匹配 syllables 里每个字/词在原文本里的位置，
  // 保留中间空格/标点的原有归属，避免剪断后出现「上层整句、下层只剩半句字」的错配。
  const textForSyllablePart = (text, syl, side) => {
    const chars = Array.from(text || '');
    const marks = [];
    let ci = 0;
    (syl || []).forEach(w => {
      const target = Array.from(w?.text || '');
      if (!target.length) return;
      let found = -1;
      for (let i = ci; i <= chars.length - target.length; i++) {
        let ok = true;
        for (let j = 0; j < target.length; j++) { if (chars[i + j] !== target[j]) { ok = false; break; } }
        if (ok) { found = i; break; }
      }
      if (found < 0) found = Math.min(ci, Math.max(0, chars.length - target.length));
      const end = Math.min(chars.length, found + target.length);
      marks.push({ start: found, end });
      ci = end;
    });
    if (!marks.length) return chars.join('');
    return side === 'left' ? chars.slice(0, marks[marks.length - 1].end).join('') : chars.slice(marks[0].start).join('');
  };
  // 剪断点按字的中心归属；若落在字缝外（全在左/全在右），收敛到最近的字边界，
  // 保证两边都至少有一个完整字，且整句首尾与逐字时间严丝合缝。
  const splitAtSyllables = (s, at0) => {
    const arr = (s.syllables || []).filter(w => w && isFinite(Number(w.start)) && isFinite(Number(w.end)));
    if (arr.length < 2) return { at: at0, left: arr, right: [], canSplit: false };
    let at = at0;
    let left = arr.filter(w => (Number(w.start) + Number(w.end)) / 2 <= at);
    let right = arr.filter(w => (Number(w.start) + Number(w.end)) / 2 > at);
    if (!left.length || !right.length) {
      let best = 1, bestD = Infinity;
      for (let i = 1; i < arr.length; i++) {
        const d = Math.abs(Number(arr[i - 1].end) - at0);
        if (d < bestD) { bestD = d; best = i; }
      }
      at = +Number(arr[best - 1].end).toFixed(4);
      left = arr.slice(0, best);
      right = arr.slice(best);
    }
    if (left.length && right.length) {
      left = left.map((w, i) => i === left.length - 1
        ? { ...w, end: +Math.max(Number(w.start), Math.min(at, Number(w.end))).toFixed(4) } : { ...w });
      right = right.map((w, i) => i === 0
        ? { ...w, start: +Math.min(Number(w.end), Math.max(at, Number(w.start))).toFixed(4) } : { ...w });
    }
    return { at: +at.toFixed(4), left, right, canSplit: left.length > 0 && right.length > 0 };
  };
  // 时间轴双击剪断：按播放头所在位置切开，文字与逐字时间一起切，两边各自完整
  const cutClipAt = (trackId, id) => {
    const t = trackId === '__main__' ? null : (p.tracks || []).find(x => x.id === trackId);
    if (t && t.filter && !(t.subs || []).some(s => s.id === id)) return;
    const before = subsFor(trackId);
    const idx = before.findIndex(s => s.id === id);
    if (idx < 0) return;
    const s = before[idx];
    let at = +time.toFixed(4);
    if (at <= s.start + 1 / fps || at >= s.end - 1 / fps) at = +((s.start + s.end) / 2).toFixed(4); // 播放头不在块内则取中点
    const cut = splitAtSyllables(s, at);
    at = cut.at;
    let textL = s.text, textR = s.text;
    if (cut.canSplit) {
      textL = textForSyllablePart(s.text, cut.left, 'left');
      textR = textForSyllablePart(s.text, cut.right, 'right');
    } else {
      const chars = Array.from(s.text || '');
      const mid = Math.max(1, Math.floor(chars.length / 2));
      textL = chars.slice(0, mid).join(''); textR = chars.slice(mid).join('');
    }
    const a = { ...s, end: at, text: textL, syllables: cut.left };
    const b = { ...s, id: 's-' + Math.random().toString(36).slice(2, 8), start: at, text: textR,
      syllables: cut.right };
    const subs = before.slice(); subs.splice(idx, 1, a, b);
    undoRef.current.push({ trackId, subs: before });
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    if (trackId === '__main__') setProject({ ...p, subtitles: subs });
    else setProject({ ...p, tracks: (p.tracks || []).map(x => x.id === trackId ? { ...x, subs } : x) });
    setDirty(true); setEditId(b.id); setTime(at);
  };
  // 批量替换：支持正则、大小写敏感开关（默认全局）
  const batchReplace = () => {
    if (!findText) { alert('请输入要查找的文字'); return; }
    let re, count = 0;
    try {
      re = useRegex ? new RegExp(findText, 'g') : null;
    } catch (e) { alert('正则表达式无效：' + e.message); return; }
    patchSubs(ss => ss.map(s => {
      const before = s.text || '';
      const after = re ? before.replace(re, replaceText)
        : before.split(findText).join(replaceText);
      if (after !== before) count++;
      // 同步 syllables 里的文字
      const syllables = (s.syllables || []).map(w => {
        const b = w.text || '';
        const a = re ? b.replace(re, replaceText) : b.split(findText).join(replaceText);
        return a !== b ? { ...w, text: a } : w;
      });
      return { ...s, text: after, syllables };
    }));
    alert('已替换 ' + count + ' 行字幕');
  };
  // 合并选中行与下一行：入点取前者，出点取后者，文字拼接
  const mergeWithNext = (id) => patchSubs(ss => {
    const i = ss.findIndex(s => s.id === id);
    if (i < 0 || i >= ss.length - 1) return ss;
    const a = ss[i], b = ss[i + 1];
    const merged = { ...a, end: b.end, text: (a.text || '') + (b.text || ''),
      syllables: [...(a.syllables || []), ...(b.syllables || [])] };
    const out = ss.slice(); out.splice(i, 2, merged); return out;
  });
  // 拆分选中行为两行：在中点切分，按字数分配文字
  const splitAt = (id) => patchSubs(ss => {
    const i = ss.findIndex(s => s.id === id);
    if (i < 0) return ss;
    const s = ss[i], mid = (s.start + s.end) / 2;
    const text = s.text || '', cut = Math.ceil(text.length / 2);
    const a = { ...s, end: +mid.toFixed(4), text: text.slice(0, cut) };
    const b = { ...s, id: 's-' + Math.random().toString(36).slice(2, 8), start: +mid.toFixed(4),
      text: text.slice(cut), syllables: [] };
    const out = ss.slice(); out.splice(i, 1, a, b); return out;
  });
  // 全部字幕时码整体平移 N 帧（可为负）
  const shiftAll = () => {
    if (!shiftFrames) return;
    const delta = shiftFrames / fps;
    patchSubs(ss => ss.map(s => ({
      ...s, start: Math.max(0, +(s.start + delta).toFixed(4)),
      end: Math.max(1 / fps, +(s.end + delta).toFixed(4))
    })).sort((a, b) => a.start - b.start));
    setShiftFrames(0);
  };
  // 时间校准：把整轨字幕时间按锚点映射，逐字时间同步跟随（保持卡拉OK对齐）
  // 两点同步：字幕原 A/B → 正确 A'/B'，线性缩放平移；多点同步：分段线性 mapTimeByAnchors。
  const applyTimeSync = () => {
    const valid = syncAnchors.filter(a => isFinite(a.from) && isFinite(a.to));
    if (valid.length < 2) { setSyncInfo('至少需要两个有效锚点'); return; }
    if (Math.abs(valid[0].from - valid[valid.length - 1].from) < 0.001) { setSyncInfo('两个锚点的「字幕原时间」不能相同'); return; }
    const map = (t) => {
      const v = mapTimeByAnchors(t, valid);
      return +Math.max(0, v).toFixed(4);
    };
    patchSubs(ss => ss.map(s => ({
      ...s,
      start: map(s.start),
      end: Math.max(map(s.start) + 1 / fps, map(s.end)),
      syllables: (s.syllables || []).map(w => ({ ...w, start: map(w.start), end: Math.max(map(w.start), map(w.end)) }))
    })).sort((a, b) => a.start - b.start));
    setSyncInfo(`已校准 ${valid.length} 个锚点 · ${activeSubs().length} 行 · 可撤销`);
  };
  // 抓取播放头到指定锚点（from=字幕原时间 / to=实际正确时间）
  const grabAnchor = (idx, field) => {
    const t = +timeRef.current.toFixed(4);
    setSyncAnchors(arr => arr.map((a, i) => i === idx ? { ...a, [field]: t } : a));
  };
  const addAnchor = () => setSyncAnchors(arr => [...arr, { from: +timeRef.current.toFixed(4), to: +timeRef.current.toFixed(4) }]);
  const removeAnchor = (idx) => setSyncAnchors(arr => arr.length <= 2 ? arr : arr.filter((_, i) => i !== idx));
  // QC：实时结果（useMemo 语义，用 qcRefresh 强制刷新）
  const qcResult = React.useMemo(() => {
    if (!QC || !QC.check || !p) return null;
    try { return QC.check(p); } catch (e) { return null; }
  }, [p, qcRefresh, QC]);
  // QC 修复：按 issue code 逐条修复；返回 {fixed, remain}
  const qcFixIssue = (issue) => {
    if (!issue || !issue.lineId) return;
    const f = fps;
    if (issue.code === 'BAD_TIME') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId ? { ...s, end: +(s.start + 1 / f).toFixed(4) } : s));
    } else if (issue.code === 'OFF_FRAME') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId ? {
        ...s, start: +QC.snapToFrame(s.start, f).toFixed(4), end: +QC.snapToFrame(s.end, f).toFixed(4)
      } : s));
    } else if (issue.code === 'OVERLAP') {
      // 把本行起点拉到上一行结束 + 最小间隔
      patchSubs(ss => ss.map((s, i) => {
        if (s.id !== issue.lineId || i === 0) return s;
        const prev = ss[i - 1];
        const want = +(Number(prev.end) + 0.1).toFixed(4);
        return Number(s.start) < want ? { ...s, start: want } : s;
      }).sort((a, b) => a.start - b.start));
    } else if (issue.code === 'TRAILING_PUNCT') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId
        ? { ...s, text: String(s.text || '').replace(/[，。、；：,;:]+$/, '') } : s));
    } else if (issue.code === 'TOO_SHORT') {
      patchSubs(ss => ss.map(s => s.id === issue.lineId
        ? { ...s, end: +(s.start + QC.defaultRules().minDur).toFixed(4) } : s));
    }
    setQcRefresh(v => v + 1);
  };
  const qcJump = (issue) => {
    if (!issue || !issue.lineId) return;
    setEditId(issue.lineId); setWordRowId(issue.lineId);
    setTime(Math.max(0, (Number(issue.time) || 0) - 0.3)); setPlaying(false);
  };
  // WYSIWYG：当前时间点的真实烧录帧 URL
  const wysiwygUrl = p ? api.previewFrameUrl(p.id, time, wysiwygVideo) : '';
  const save = async () => {
    try { await saveCurrent(); setDirty(false); noticeAlert('已保存到本机工程库'); }
    catch (e) { noticeAlert('保存失败：' + e.message); }
  };
  // 项目名称重命名：由 StudioFrame 的 studio-meta 行触发，这里负责保存；草稿态只改内存不落盘
  const renameProject = async (name) => {
    const updated = { ...p, name };
    setProject(updated);
    if (isDraft) return;
    try { await api.saveProject(updated); } catch (e) { console.warn('重命名保存失败', e); }
  };
  // 另存为副本：复制当前工程为新 id、新名字，不覆盖原工程
  const saveAsCopy = async () => {
    if (!p) { noticeAlert('请先打开一个工程'); return; }
    const base = (p.name || '未命名工程').replace(/（副本(?: \d+)?）$/, '');
    const name = window.prompt('另存为副本，输入新名称：', base + '（副本）');
    if (!name) return;
    try {
      const copy = { ...p, id: 'prj-' + Math.random().toString(36).slice(2, 10), name,
        createdAt: Date.now(), updatedAt: Date.now() };
      delete copy.selectedId;
      await api.saveProject(copy);
      sessionStorage.setItem('abusub.current', copy.id);
      setProject(copy); setDirty(false); discardDraft();
      noticeAlert('已另存为副本：' + name);
    } catch (e) { noticeAlert('另存为失败：' + e.message); }
  };
  // 关闭项目：回到空工程工作区（不删工程，工程仍在工程库）；草稿未保存则提示，丢弃不落盘
  const closeProject = () => {
    if (isDraft && !window.confirm('当前是未保存草稿，关闭后将丢弃且无法恢复。确定关闭吗？')) return;
    if (isDraft) discardDraft();
    sessionStorage.setItem('abusub.closed', '1');
    sessionStorage.removeItem('abusub.current');
    setProject(null);
    go('/editor');
  };

  // 行业习惯键盘快捷键：handler 用 ref 持有最新闭包，effect 只绑定一次
  kbRef.current = { time, duration, playing, fps, editId, subs: p ? (p.subtitles || []) : [],
    setTime, setPlaying, delSub, save, undo, redo, addSub, setEditId, setShowShortcuts, undoRef, redoRef,
    playCurrentLine, playLineTail, nudgeTime, copyRow, cutRow, pasteRow };
  useEffect(() => {
    const onKey = (e) => {
      const h = kbRef.current; if (!h) return;
      const tag = (e.target && e.target.tagName) || '';
      const typing = /INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      // Ctrl+S 全局保存（即使输入框聚焦）
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); h.save(); return; }
      if (typing) return;
      // 字幕行剪贴板：Ctrl+X / C / V（输入框内让浏览器原生复制文本）
      if (mod && ['x', 'c', 'v'].includes(e.key.toLowerCase())) {
        const k = e.key.toLowerCase();
        const done = k === 'x' ? h.cutRow() : k === 'c' ? h.copyRow() : h.pasteRow();
        if (done) e.preventDefault();
        return;
      }
      const step = e.shiftKey ? 1 : 1 / h.fps;
      switch (e.key) {
        case ' ': e.preventDefault(); h.setPlaying(v => !v); break; // 空格=播放/暂停
        case 's': case 'S': e.preventDefault(); h.playCurrentLine(); break; // 播放当前句（反复听，到行尾自动停）
        case 'd': case 'D': e.preventDefault(); h.playLineTail(); break; // 播放行尾 500ms（找结束点）
        case 'q': case 'Q': e.preventDefault(); h.nudgeTime(-0.5); break; // 播放头退 0.5s
        case 'e': case 'E': e.preventDefault(); h.nudgeTime(0.5); break;  // 播放头进 0.5s
        case ',': e.preventDefault(); h.nudgeTime(-1 / h.fps); break;     // 退一帧
        case '.': e.preventDefault(); h.nudgeTime(1 / h.fps); break;      // 进一帧
        case 'ArrowLeft': e.preventDefault(); h.setTime(Math.max(0, h.time - step)); h.setPlaying(false); break;
        case 'ArrowRight': e.preventDefault(); h.setTime(Math.min(h.duration, h.time + step)); h.setPlaying(false); break;
        case 'Home': e.preventDefault(); h.setTime(0); h.setPlaying(false); break;
        case 'End': e.preventDefault(); h.setTime(h.duration); h.setPlaying(false); break;
        case 'Delete': case 'Backspace':
          if (h.editId) { e.preventDefault(); h.delSub(h.editId); } break;
        case 'ArrowUp': case 'ArrowDown': {
          if (!h.subs.length) break;
          e.preventDefault();
          const idx = h.subs.findIndex(s => s.id === h.editId);
          const next = e.key === 'ArrowDown' ? Math.min(h.subs.length - 1, idx + 1) : Math.max(0, idx - 1);
          const s = h.subs[next < 0 ? 0 : next];
          if (s) { h.setEditId(s.id); h.setTime(s.start + 0.01); h.setPlaying(false); } break;
        }
        case 'i': case 'I': { // 入点：当前时间写为选中行入点
          if (h.editId) { e.preventDefault(); window.dispatchEvent(new CustomEvent('abusub-set-time', { detail: { id: h.editId, field: 'start', v: h.time } })); } break;
        }
        case 'o': case 'O': { // 出点
          if (h.editId) { e.preventDefault(); window.dispatchEvent(new CustomEvent('abusub-set-time', { detail: { id: h.editId, field: 'end', v: h.time } })); } break;
        }
        case '?': e.preventDefault(); h.setShowShortcuts(v => !v); break;
        case 'z': case 'Z':
          if (mod) { e.preventDefault(); (e.shiftKey ? h.redo : h.undo)(); } break;
        case 'y': case 'Y':
          if (mod) { e.preventDefault(); h.redo(); } break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // I/O 打点：由键盘事件派发，交给已在作用域内的 editTime
  useEffect(() => {
    const onSetTime = (e) => { const d = e.detail; if (d && d.id) editTime(d.id, d.field, d.v); };
    window.addEventListener('abusub-set-time', onSetTime);
    return () => window.removeEventListener('abusub-set-time', onSetTime);
  }, [editTime]);

  if (!p) return <StudioFrame project={null} mode="media" go={go} health={health}
    left={<div className="studio-empty">未打开工程</div>}
    right={<div className="studio-empty">工程属性</div>}
    bottom={<div className="studio-empty">时间轴</div>}>
    <div className="studio-empty">还没有打开工程。<button className="btn mini" onClick={() => go('/new')}>新建项目</button><button className="btn mini" onClick={() => go('/projects')}>打开工程库</button></div>
  </StudioFrame>;

  const subList = activeSubs();
  const activeIdx = subList.findIndex(s => isPunched(s) && time >= s.start && time <= s.end);
  const style = { ...DEFAULT_STYLE, ...(p.style || {}) };
  const mediaNameLower = _mediaNameLower;
  const isVideo = _isVideo;
  const searchQ = subFilter.trim().toLowerCase();
  const shownSubs = subList.map((s, i) => ({ s, i })).filter(({ s }) =>
    !searchQ || (s.text || '').toLowerCase().includes(searchQ) || (s.speaker || '').toLowerCase().includes(searchQ));
  const cpmOf = (s) => { const d = Math.max(0.1, (s.end || 0) - (s.start || 0)); return Math.round(Array.from(s.text || '').length / d * 60); };
  const spkColor = (sp) => { const n = parseInt(String(sp || '').replace(/\D/g, ''), 10); return ['#f0b429', '#35c8ff', '#7ed957', '#ff6b9d'][(isFinite(n) ? n : 0) % 4]; };
  // 片头/片尾卡片外观字段：统一归③「样式」页的片头/片尾段编辑，卡片 tab 只管内容与时间
  // onPatch 由样式段传入：外观改动时若卡片已生效而播放头不在窗口内，自动定位到卡片窗口所见即所得
  const cardStyleFields = (which, onPatch) => {
    const patchCard = onPatch;
    const card = cardOf(p, which);
    const bundled = bundledFonts.length ? bundledFonts : ['思源黑体', '思源宋体 CN'];
    const isBundled = n => isBundledFont(n, bundled);
    const fontAll = [...new Set([...FONT_OPTIONS.map(f => f.v), ...(systemFonts.length ? systemFonts : []), ...(card.fontFamily ? [card.fontFamily] : [])])];
    const fontOpt = n => <option key={n} value={n}>{fontLabel(n)}</option>;
    const posGrid = [['top','left'],['top','center'],['top','right'],['center','left'],['center','center'],['center','right'],['bottom','left'],['bottom','center'],['bottom','right']];
    return <>
      <div className="style-group-title">字体与排版</div>
      <label className="studio-field"><span>字体（留空=跟随全片样式）</span>
        <select value={card.fontFamily || ''} onChange={e => patchCard(which, { fontFamily: e.target.value ? normalizeFont(e.target.value) : '' })}>
          <option value="">跟随全片样式</option>
          {fontAll.filter(n => isBundled(n)).length > 0 && <optgroup label="内置字体 · 随工程走（推荐）">{fontAll.filter(n => isBundled(n)).map(fontOpt)}</optgroup>}
          <optgroup label="本机 / 其它字体">{fontAll.filter(n => !isBundled(n)).map(fontOpt)}</optgroup>
        </select></label>
      <div className="studio-field"><span>主字号 {card.fontSize} px</span>
        <input type="range" min="24" max="160" step="2" value={card.fontSize} onChange={e => patchCard(which, { fontSize: +e.target.value })} /></div>
      <div className="studio-field"><span>副标题字号 {card.subFontSize} px</span>
        <input type="range" min="16" max="120" step="2" value={card.subFontSize} onChange={e => patchCard(which, { subFontSize: +e.target.value })} /></div>
      <label className="studio-field"><span>主文字颜色</span>
        <input type="color" value={card.color} onChange={e => patchCard(which, { color: e.target.value })} /></label>
      <label className="studio-field"><span>副标题颜色</span>
        <input type="color" value={card.subColor || '#d8dee9'} onChange={e => patchCard(which, { subColor: e.target.value })} /></label>
      <div className="card-inline">
        <label className="studio-check"><input type="checkbox" checked={card.bold !== false} onChange={e => patchCard(which, { bold: e.target.checked })} /> 粗体</label>
        <label className="studio-check"><input type="checkbox" checked={!!card.italic} onChange={e => patchCard(which, { italic: e.target.checked })} /> 斜体</label>
      </div>
      <div className="studio-field"><span>字间距 {card.letterSpacing || 0} px</span>
        <input type="range" min="0" max="20" step="1" value={card.letterSpacing || 0} onChange={e => patchCard(which, { letterSpacing: +e.target.value })} /></div>
      <div className="studio-field"><span>位置（九宫格）</span><div className="pos-grid">
        {posGrid.map(([v, h]) => {
          const on = (card.position || 'center') === v && (card.alignH || 'center') === h;
          return <button key={v + h} className={on ? 'on' : ''} title={'位置：' + ({ top: '上', center: '中', bottom: '下' })[v] + ' · ' + ({ left: '左', center: '中', right: '右' })[h]}
            onClick={() => patchCard(which, { position: v, alignH: h })}>{({ top: '上', center: '中', bottom: '下' })[v][0] + ({ left: '左', center: '中', right: '右' })[h][0]}</button>;
        })}
      </div></div>
      <div className="style-group-title">描边与阴影</div>
      <div className="studio-field"><span>描边宽度 {card.outlineWidth == null ? '跟随全片' : card.outlineWidth + ' px'}</span>
        <input type="range" min="0" max="12" step="1" value={card.outlineWidth == null ? (style.outlineWidth || 3) : card.outlineWidth}
          onChange={e => patchCard(which, { outlineWidth: +e.target.value })} />
        {card.outlineWidth != null && <button className="studio-mini" onClick={() => patchCard(which, { outlineWidth: null })}>跟随全片</button>}</div>
      <label className="studio-field"><span>描边颜色（留空=跟随全片）</span>
        <input type="color" value={card.outlineColor || style.outline || '#000000'} onChange={e => patchCard(which, { outlineColor: e.target.value })} /></label>
      <div className="studio-field"><span>阴影 {card.shadow || 0} px</span>
        <input type="range" min="0" max="12" step="1" value={card.shadow || 0} onChange={e => patchCard(which, { shadow: +e.target.value })} /></div>
      <div className="style-group-title">动画与背景</div>
      <label className="studio-field"><span>入场动画</span>
        <select value={card.anim || 'fade'} onChange={e => patchCard(which, { anim: e.target.value })}>
          <option value="fade">淡入淡出</option><option value="zoom">缩放放大</option>
          <option value="slide">下方滑入</option><option value="none">无动画</option>
        </select></label>
      <div className="studio-field"><span>淡入淡出 {Number(card.fade).toFixed(1)} 秒</span>
        <input type="range" min="0" max="3" step="0.1" value={card.fade} onChange={e => patchCard(which, { fade: +e.target.value })} /></div>
      <label className="studio-check"><input type="checkbox" checked={!!card.bgColor} onChange={e => patchCard(which, { bgColor: e.target.checked ? '#000000' : '' })} /> 背景遮罩</label>
      {!!card.bgColor && <>
        <label className="studio-field"><span>背景颜色</span>
          <input type="color" value={card.bgColor} onChange={e => patchCard(which, { bgColor: e.target.value })} /></label>
        <div className="studio-field"><span>不透明度 {Math.round((Number(card.bgOpacity) || 0.55) * 100)}%</span>
          <input type="range" min="0.1" max="1" step="0.05" value={card.bgOpacity || 0.55} onChange={e => patchCard(which, { bgOpacity: +e.target.value })} /></div>
      </>}
    </>;
  };
  // 片头/片尾模板共用逻辑：③「样式」与⑤「模板」两处入口共用同一套模板数据与套用/另存行为
  const cardTplCtx = (which) => {
    const label = which === 'intro' ? '片头' : '片尾';
    const card = cardOf(p, which);
    const builtins = CARD_TEMPLATES_BY_WHICH[which];
    const customs = customTemplates.filter(t => t.type === 'card' && t.which === which)
      .map(t => ({ ...t, cat: t.card?.image ? 'image' : 'text', _custom: true }));
    const sameTpl = (t) => Object.keys(t.card).every(k =>
      k === 'enabled' || k === 'text' || k === 'subtitle' ||
      String(card[k] ?? '') === String(t.card[k] ?? ''));
    const activeTpl = [...builtins, ...customs].find(sameTpl);
    const applyTpl = (tpl, replaceText) => {
      const next = applyCardTemplate(p, which, tpl, replaceText);
      setProject(next);
      setDirty(true);
      const nw = cardWindow(next, which);
      if (nw.visible) { setTime((nw.start + nw.end) / 2); setPlaying(false); }
    };
    const saveCurrentAsTpl = async () => {
      const name = window.prompt(`给当前${label}起个模板名：`, (p.name || '我的工程') + ' · ' + label);
      if (!name) return;
      try {
        await saveTemplate({
          id: 'card-' + Math.random().toString(36).slice(2, 10),
          type: 'card', which, name: name.slice(0, 40),
          desc: '我的' + label + '模板', cat: card.image ? 'image' : 'text',
          sampleText: card.text || '', sampleSubtitle: card.subtitle || '',
          card: { ...card },
        });
        noticeAlert('已保存到系统模板库');
      } catch (e) { noticeAlert('保存模板失败：' + e.message); }
    };
    return { label, builtins, customs, activeTpl, applyTpl, saveCurrentAsTpl };
  };
  // ③「样式 → 片头 / 片尾」内的模板选择区：直接选模板后仍可在当前面板微调外观
  const renderCardTemplatePicker = (which) => {
    const { label, builtins, customs, activeTpl, applyTpl, saveCurrentAsTpl } = cardTplCtx(which);
    return <>
      <div className="style-group-title style-group-title-row">{label}模板 · 选择
        <button className="studio-mini" onClick={() => { setInspector('template'); setTplView(which); }}>打开{label}模板库 →</button>
      </div>
      <CardTemplateLibrary key={'style-' + which} which={which} builtins={builtins} customs={customs}
        activeId={activeTpl?.id || null} replaceText={replaceCardText} onReplaceText={setReplaceCardText}
        onApply={applyTpl} onSave={saveCurrentAsTpl} />
    </>;
  };
  const left = <div className="studio-panel">
    <div className="studio-panel-head">
      <b>编辑工作台</b>
      {leftTab === 'lyrics' && !isProjTrack() && <button className="studio-mini" onClick={addSub}>＋ 新增</button>}
    </div>
    <div className="studio-tabs">
      <button className={leftTab === 'media' ? 'on' : ''} onClick={() => setLeftTab('media')}>素材</button>
      <button className={leftTab === 'lyrics' ? 'on' : ''} onClick={() => setLeftTab('lyrics')}>文本 <em>{subList.length}</em></button>
      <button className={leftTab === 'style' ? 'on' : ''} onClick={() => setLeftTab('style')}>样式</button>
      {projectMode === 'karaoke' && <>
        <button className={leftTab === 'intro' ? 'on' : ''} onClick={() => setLeftTab('intro')}>片头</button>
        <button className={leftTab === 'outro' ? 'on' : ''} onClick={() => setLeftTab('outro')}>片尾</button>
      </>}
    </div>
    {leftTab === 'media' && <div className="studio-media">
      <div className="studio-panel-head"><b>当前素材</b></div>
      <label className="studio-mini file-label studio-media-import">＋ 导入音频 / 视频
        <input type="file" accept="audio/*,video/*" hidden onChange={e => bindLocalMedia(e.target.files[0] || null)} />
      </label>
      <div className="studio-media-item">
        {p.media?.name || '无素材'}
        <small>{p.media?.mediaId || localUrlRef.current ? '● 已挂载音源' : '○ 未挂载音源 · 点「导入音频」'}</small>
      </div>
      {mediaError && <div className="studio-media-error">{mediaError}</div>}
      <div className="studio-media-meta">
        <span><i>时长</i>{formatDur(duration)}</span>
        <span><i>帧率</i>{fps} fps</span>
        <span><i>画布</i>{canvasRes(cv)}</span>
      </div>
    </div>}
    {leftTab === 'lyrics' && <div className="lyrics-workbench">
      {/* 粘贴文本 + 自动打轴：卡拉OK主入口 */}
      {!isProjTrack() && <div className={'lyric-paste' + (pasteCollapsed ? ' collapsed' : '')}>
        <div className="lyric-paste-head">
          <button className="lyric-fold-btn" title={pasteCollapsed ? '展开粘贴文本' : '折叠粘贴文本'} onClick={() => setPasteCollapsed(v => !v)}>{pasteCollapsed ? '▸' : '▾'}</button>
          <b>粘贴文本</b><small>每行一句，也认 SRT / VTT / LRC</small>
        </div>
        {!pasteCollapsed && <>
        <textarea value={lyricDraft} onChange={e => {
          const v = e.target.value; setLyricDraft(v);
          if (lyricTimerRef.current) clearTimeout(lyricTimerRef.current);
          if (!v.trim()) return;
          lyricTimerRef.current = setTimeout(() => importLyrics(v, true), 700);
        }} rows={3} placeholder={'第一行文本\n第二行文本\n…（停止输入即导入，时间留空）'} />
        <div className="lyric-paste-actions">
          <button disabled={!lyricDraft.trim()} onClick={() => {
            if (lyricTimerRef.current) clearTimeout(lyricTimerRef.current);
            importLyrics(lyricDraft); setLyricDraft('');
          }}>重新导入 {lyricDraft.split('\n').filter(l => l.trim()).length} 行</button>
          <button className="lyric-auto-btn" disabled={autoTimingBusy || !subList.length} title="用已挂载音频自动识别并对齐歌词，生成每行/每字时间轴"
            onClick={autoTiming}>{autoTimingBusy ? '打轴中…' : '⚡ 自动打轴'}</button>
          {lyricMsg && <span className="lyric-paste-msg">{lyricMsg}</span>}
        </div>
        </>}
      </div>}
      {/* 轨道切换（原字幕 tab 能力） */}
      <div className="studio-track-switch">
        <button className={activeTrackId === '__main__' ? 'on' : ''} onClick={() => switchTrack('__main__')}>主字幕</button>
        {(p.tracks || []).map(t => <button key={t.id} className={activeTrackId === t.id ? 'on' : ''} onClick={() => switchTrack(t.id)}>{t.name}</button>)}
      </div>
      {isProjTrack() && <div className="layout-hint">本轨字幕来自主轨筛选，请到「主字幕」编辑对应的行。<button onClick={() => switchTrack('__main__')}>前往主字幕 →</button></div>}
      {/* 搜索（原字幕 tab 能力） */}
      <div className="studio-sub-search">
        <span>⌕</span><input value={subFilter} onChange={e => setSubFilter(e.target.value)} placeholder="搜索文字 / 说话人…" />
        {subFilter && <button title="清除筛选" onClick={() => setSubFilter('')}>✕</button>}
      </div>
      {/* 统一列表：粘贴导入 → 自动打轴 → 就地显示时间 → 点行展开属性（原字幕 tab 的完整编辑） */}
      <div className="studio-sub-list">
      {shownSubs.map(({ s, i }) => {
        const editing = editId === s.id;
        const cpm = cpmOf(s);
        const hasTime = s.start != null && s.end != null;
        const textChars = Array.from(String(s.text || '').replace(/\s/g, '')).length;
        const sylCount = (s.syllables || []).length;
        const sylMissing = Math.max(0, textChars - sylCount);
        return <div key={s.id} className={'studio-sub' + (i === activeIdx ? ' active' : '') + (editing ? ' editing' : '')}>
          <div className="studio-sub-head" onClick={() => {
            setEditId(editing ? null : s.id);
            setWordRowId(s.id);
            const t = hasTime ? (Number(s.start) + 0.01)
              : (duration > 0 ? duration * (i / Math.max(1, subList.length)) : 0);
            setTime(Math.max(0, t)); setPlaying(false);
          }}>
            <span className="studio-sub-no">{String(i + 1).padStart(2, '0')}</span>
            {s.speaker && <span className="studio-sub-spk" style={{ background: spkColor(s.speaker) }} title={'说话人 ' + s.speaker}>{s.speaker.replace(/\D/g, '') || 'S'}</span>}
            <span className="studio-sub-tc">
              {hasTime ? `${tc(s.start)} → ${tc(s.end)}` : '--:--:--:-- → --:--:--:--'}
              {hasTime && cpm >= 280 && <em className="studio-cpm hot" title={'密度 ' + cpm + ' CPM · 偏快'}>{cpm}</em>}
              {hasTime && cpm < 280 && <em className="studio-cpm" title={'密度 ' + cpm + ' CPM'}>{cpm}</em>}
            </span>
            <div className="studio-sub-text" onClick={e => e.stopPropagation()}>
              {!isProjTrack()
                ? <input className="lyric-inline-edit" value={s.text || ''} placeholder="输入文本…"
                    onChange={e => editLyricText(s.id, e.target.value)} onFocus={() => setWordRowId(s.id)} />
                : ((s.syllables || []).length > 1
                    ? s.syllables.map((w, j) => <span key={j} className="studio-lyric-word">{w.text}</span>)
                    : (s.text || '空文本'))}
            </div>
            {!isProjTrack() && <button title={editing ? '收起属性' : '展开属性'} onClick={e => { e.stopPropagation(); setEditId(editing ? null : s.id); setWordRowId(s.id); }}>{editing ? '收起' : '✎'}</button>}
          </div>
          {editing && <div className="studio-sub-edit" onClick={e => e.stopPropagation()}>
            <label><span>文字</span><textarea value={s.text || ''} onChange={e => editText(s.id, e.target.value)} rows={2} /></label>
            {s.speaker && <div className="studio-speaker-tag" style={{ borderLeftColor: ['#f0b429','#35c8ff','#7ed957','#ff6b9d'][(parseInt(s.speaker.replace(/\D/g,''),10)||0)%4] }}>
              说话人 {s.speaker}</div>}
            <label><span>特效标签（ASS）</span>
              <input value={s.effect || ''} placeholder="如 \pos(640,120) \fad(300,300) \fs60"
                onChange={e => patchSubs(ss => ss.map(x => x.id === s.id ? { ...x, effect: e.target.value } : x))} />
            </label>
            <div className="studio-sub-times">
              <label><span>入点</span><input type="number" step={1 / fps} min="0" value={s.start ?? ''} onChange={e => editTime(s.id, 'start', e.target.value)} /></label>
              <label><span>出点</span><input type="number" step={1 / fps} min="0" value={s.end ?? ''} onChange={e => editTime(s.id, 'end', e.target.value)} /></label>
            </div>
            <div className="studio-frame-row">
              <button onClick={() => nudge(s.id, 'start', -1)}>−1f</button><button onClick={() => nudge(s.id, 'start', 1)}>+1f</button>
              <span>{hasTime ? `${tc(s.start)} → ${tc(s.end)} · ${((s.end - s.start) * fps).toFixed(0)} 帧` : '未打点'}</span>
              <button onClick={() => nudge(s.id, 'end', -1)}>−1f</button><button onClick={() => nudge(s.id, 'end', 1)}>+1f</button>
            </div>
            <div className="sub-word-times">
              <div className="sub-word-head"><b>逐字时长</b>
                {sylMissing > 0 && <span className="syl-warn" title={'文字有 ' + textChars + ' 个字，逐字只有 ' + sylCount + ' 个；点「按字均分」可补齐'}>⚠ 少 {sylMissing} 字</span>}
                <button onClick={() => splitRowSyllables(s.id)}>按字均分</button>
                <button onClick={() => addWordAt(s.id, ((s.syllables || []).length - 1))}>＋ 加字</button>
              </div>
              {(s.syllables || []).length ? s.syllables.map((w, j) => {
                const wd = Math.max(0, (Number(w.end) || 0) - (Number(w.start) || 0));
                return <div key={j} className="sub-word-row">
                  <input className="sw-text" value={w.text} title="改这个字" onChange={e => editWordText(s.id, j, e.target.value)} />
                  <span className="sw-tc">{tc(w.start)}→{tc(w.end)}</span>
                  <label className="sw-dur" title="这个字的时长（秒）">时长<input type="number" step={1 / fps} min="0" value={+wd.toFixed(4)}
                    onChange={e => { const nd = Math.max(1 / fps, Number(e.target.value) || 1 / fps); editWordTime(s.id, j, 'end', (Number(w.start) || 0) + nd); }} /></label>
                  <button className="sw-nudge" title="出点 −1 帧" onClick={() => nudgeWord(s.id, j, 'end', -1)}>−1f</button>
                  <button className="sw-nudge" title="出点 +1 帧" onClick={() => nudgeWord(s.id, j, 'end', 1)}>+1f</button>
                  <button className="sw-del" title="删除这个字" onClick={() => removeWordAt(s.id, j)}>✕</button>
                </div>;
              }) : <div className="studio-empty">这一行还没有逐字时间，点「按字均分」生成后设定每个字的时长。</div>}
            </div>
            <div className="studio-sub-actions"><button onClick={() => delSub(s.id)}>删除此行</button><button onClick={() => { const t = hasTime ? (Number(s.start) + 0.01) : 0; setTime(Math.max(0, t)); setPlaying(false); }}>定位预览</button></div>
          </div>}
        </div>;
      })}
      {!subList.length && <div className="studio-empty">还没有文本。在上方粘贴整段文本，一键铺开时间；或用 AI 识别 / 导入字幕。</div>}
      {subList.length > 0 && !shownSubs.length && <div className="studio-empty">没有匹配「{subFilter}」的文本</div>}
      </div>
    </div>}
    {leftTab === 'style' && <div className="studio-inspector">
      <div className="tpl-view-switch style-scope-tabs">
        {[['intro','片头'],['main','片中字幕'],['outro','片尾']].map(([v, label]) =>
          <button key={v} className={styleScope === v ? 'on' : ''} onClick={() => setStyleScope(v)}>{label}</button>)}
      </div>
      {styleScope === 'main' ? <>
      <div className="style-group-title">基础样式</div>
      <div className="studio-field"><span>字体</span><select value={style.fontFamily || DEFAULT_FONT} onChange={e => patchStyle({ fontFamily: normalizeFont(e.target.value) })}>
        {(() => {
          const bundled = bundledFonts.length ? bundledFonts : ['思源黑体', '思源宋体 CN'];
          const isBundled = n => isBundledFont(n, bundled);
          const all = [...new Set([
            ...FONT_OPTIONS.map(f => f.v),
            ...(systemFonts.length ? systemFonts : []),
            ...(style.fontFamily ? [style.fontFamily] : [])
          ])];
          const groups = {
            bundled: all.filter(isBundled),
            local: all.filter(n => !isBundled(n) && fontInstalled(n, systemFonts)),
            missing: all.filter(n => !isBundled(n) && !fontInstalled(n, systemFonts))
          };
          const opt = n => <option key={n} value={n}>{fontLabel(n)}</option>;
          return <>
            {groups.bundled.length > 0 && <optgroup label="内置字体 · 随工程走（推荐）">{groups.bundled.map(opt)}</optgroup>}
            {groups.local.length > 0 && <optgroup label="本机字体 · 仅此电脑可用">{groups.local.map(opt)}</optgroup>}
            {groups.missing.length > 0 && <optgroup label="未安装 · 导出可能回退">{groups.missing.map(n => <option key={n} value={n}>{fontLabel(n)}（未安装）</option>)}</optgroup>}
          </>;
        })()}
      </select>
      {!isBundledFont(style.fontFamily, bundledFonts) && !fontInstalled(style.fontFamily, systemFonts) &&
        <div className="font-warn">⚠ 当前字体「{fontLabel(style.fontFamily)}」本机未安装，预览与导出可能回退到系统默认字体。要跨电脑一致，请改用「内置字体」组的思源字体。</div>}
      </div>
      <div className="studio-field"><span>字号 <b>{style.fontSize}</b></span><input type="range" min="24" max="120" value={style.fontSize} onChange={e => patchStyle({ fontSize: Number(e.target.value) })} /></div>
      <div className="studio-field"><span>位置</span><div className="pos-grid">
        {[['top','left'],['top','center'],['top','right'],['center','left'],['center','center'],['center','right'],['bottom','left'],['bottom','center'],['bottom','right']].map(([v,h]) => {
          const on = (style.position || 'bottom') === v && (style.alignH || 'center') === h;
          return <button key={v + h} className={on ? 'on' : ''} title={'位置：' + ({top:'上',center:'中',bottom:'下'})[v] + ' · ' + ({left:'左',center:'中',right:'右'})[h]}
            onClick={() => patchStyle({ position: v, alignH: h })}><i></i></button>;
        })}
      </div></div>
      <div className="studio-field"><span>最大行数 <b>{style.maxLines || 2}</b></span><input type="range" min="1" max="4" value={style.maxLines || 2} onChange={e => patchStyle({ maxLines: Number(e.target.value) })} /></div>
      <div className="style-group-title">视觉氛围</div>
      <div className="studio-field studio-field-tight"><span>基础模板 · {MODES.find(m => m.id === projectMode)?.name.replace('模式', '')}</span><div className="studio-preset-row">
        {allTemplates.map(tpl => <button key={tpl.id}
          className={p.templateId === tpl.id ? 'on' : ''}
          title={tpl.desc}
          onClick={() => applyTemplate(tpl)}>{tpl.name}</button>)}
      </div></div>
      <div className="studio-field"><span>类型</span><div className="studio-seg">
        <button className={style.kind === 'karaoke' ? 'on' : ''} onClick={() => patchStyle({ kind: 'karaoke' })}>卡拉 OK</button>
        <button className={style.kind === 'plain' ? 'on' : ''} onClick={() => patchStyle({ kind: 'plain' })}>静态</button>
      </div></div>
      <div className="studio-field"><span>唱前色 / 唱过色 / 描边</span><div className="studio-color-row">
        <input type="color" value={style.primary || '#ffffff'} onChange={e => patchStyle({ primary: e.target.value })} />
        <input type="color" value={style.secondary || '#35c8ff'} onChange={e => patchStyle({ secondary: e.target.value })} />
        <input type="color" value={style.outline === 'transparent' ? '#000000' : (style.outline || '#000000')} onChange={e => patchStyle({ outline: e.target.value })} />
      </div></div>
      <div className="studio-field"><span>描边宽度 <b>{style.outlineWidth}</b></span><input type="range" min="0" max="10" value={style.outlineWidth || 0} onChange={e => patchStyle({ outlineWidth: Number(e.target.value) })} /></div>
      </> : (() => {
        const which = styleScope;
        const label = which === 'intro' ? '片头' : '片尾';
        const w = cardWindow(p, which);
        const stateText = !w.card.enabled ? `${label}未启用` : !String(w.card.text || '').trim() ? `${label}未填写主文字` : `已生效 · ${tc(w.start)} → ${tc(w.end)}`;
        // 外观改动落位到画布：卡片已生效但播放头不在窗口内时自动定位，改字号/颜色立刻可见
        const patchCardStyle = (patch) => {
          patchCard(which, patch);
          const nw = cardWindow({ ...p, [which]: { ...w.card, ...patch } }, which);
          if (nw.visible && (time < nw.start || time > nw.end)) { setTime((nw.start + nw.end) / 2); setPlaying(false); }
        };
        return <>
          {renderCardTemplatePicker(which)}
          <div className="style-group-title">{label}卡片外观 · 可在当前面板微调</div>
          <div className="layout-hint">{which === 'intro'
            ? '片头出现在成片最开始，用于放歌名/演唱者等标题文字。先选模板再微调字体、字号、颜色；字体、描边可留空跟随全片样式。'
            : '片尾出现在成片结尾，用于放致谢/署名等文字。先选模板再微调字体、字号、颜色；字体、描边可留空跟随全片样式。'}</div>
          <div className={'card-status-bar' + (w.visible ? ' on' : '')}>
            <b>{stateText}</b>
            {!w.card.enabled && <button className="studio-mini" onClick={() => patchCard(which, { enabled: true })}>启用{label}</button>}
            {!String(w.card.text || '').trim() && <button className="studio-mini" onClick={() => setLeftTab(which)}>填写主文字 →</button>}
            {w.visible && <button className="studio-mini" onClick={() => { setTime((w.start + w.end) / 2); setPlaying(false); }}>定位预览</button>}
          </div>
          {!w.visible && <div className="layout-hint">未启用或未填写主文字时，下方外观改动不会显示在预览与导出中。先启用并写主文字，再调字体/字号/颜色。</div>}
          {cardStyleFields(which, patchCardStyle)}
          <button className="studio-wide" onClick={() => setLeftTab(which)}>编辑{label}文字与时间 →</button>
        </>;
      })()}
    </div>}
    {(leftTab === 'intro' || leftTab === 'outro') && (() => {
      const which = leftTab;
      const label = which === 'intro' ? '片头' : '片尾';
      const card = cardOf(p, which);
      const win = cardWindow(p, which);
      const total = cardDuration(p);
      return <div className="studio-inspector card-editor">
        <div className="style-group-title">{label} · 文字与时间</div>
        <div className="layout-hint">{label}模板可在③「样式 → {label}」直接选用，也可在右侧「属性面板 → 模板 → {label}模板」管理；外观在③「样式 → {label}」段微调。</div>
        <button className="studio-wide" onClick={() => { setStyleScope(which); setLeftTab('style'); }}>在样式中选{label}模板并编辑外观 →</button>
        <button className="studio-wide" onClick={() => { setInspector('template'); setTplView(which); }}>打开右侧{label}模板库 →</button>
        <label className="studio-check"><input type="checkbox" checked={!!card.enabled} onChange={e => patchCard(which, { enabled: e.target.checked })} /> 启用{label}</label>
        <label className="studio-field"><span>主文字（支持多行，用回车换行）</span>
          <textarea rows={2} value={card.text} placeholder={which === 'intro' ? '例如：歌名' : '例如：感谢观看'} onChange={e => patchCard(which, { text: e.target.value })} /></label>
        <label className="studio-field"><span>副标题（歌名/演唱者分层，可留空）</span>
          <textarea rows={2} value={card.subtitle || ''} placeholder="例如：演唱者 · 专辑" onChange={e => patchCard(which, { subtitle: e.target.value })} /></label>
        <div className="studio-field"><span>显示时长 {Number(card.duration).toFixed(1)} 秒</span>
          <input type="range" min="0.5" max="15" step="0.5" value={card.duration} onChange={e => patchCard(which, { duration: +e.target.value })} /></div>
        <button className="studio-wide" onClick={() => { setStyleScope(which); setLeftTab('style'); }}>编辑{label}外观 →</button>
        <div className="studio-stat"><span>时间窗口</span><b>{win.visible ? `${tc(win.start)} → ${tc(win.end)}` : '未启用'}</b></div>
        {which === 'outro' && <div className="track-hint">片尾从总时长往前推 {Number(card.duration).toFixed(1)} 秒开始；当前工程总时长 {tc(total)}。</div>}
        <button className="studio-wide" onClick={() => { setTime((win.start + win.end) / 2); setPlaying(false); }}>定位到{label}预览</button>
      </div>;
    })()}
  </div>;

  // 逐字打点：当前选中的字幕行（跟随当前轨道）
  const wordRow = (activeSubs().find(s => s.id === wordRowId))
    || (activeIdx >= 0 ? subList[activeIdx] : null)
    || subList[0] || null;
  const wordToolLabel = projectMode === 'media' ? '双语' : projectMode === 'live' ? '直播' : '逐词';
  const toolViewLabel = inspector === 'mode' ? wordToolLabel : inspector === 'tools' ? '工具箱' : inspector === 'qc' ? '质检 QC' : '';
  // 属性视图组：字幕属性 / 轨道 / 逐词 / 工具箱 / QC 都归在「属性」tab 下，与动画、特效等并列常驻
  const isPropView = ['sub', 'track', 'mode', 'tools', 'qc'].includes(inspector);
  // 属性面板选中的字幕行：优先 editId（时间轴点选），兜底当前时刻所在行
  const subRow = activeSubs().find(s => s.id === editId)
    || (activeIdx >= 0 ? subList[activeIdx] : null)
    || subList[0] || null;
  // 片头/片尾模板库视图：⑤「模板 → 片头模板 / 片尾模板」下，模板库 + 当前文字与时间
  const renderCardTplView = (which) => {
    const { label, builtins, customs, activeTpl, applyTpl, saveCurrentAsTpl } = cardTplCtx(which);
    const card = cardOf(p, which);
    const win = cardWindow(p, which);
    const total = cardDuration(p);
    return <div className="studio-inspector card-editor">
      <div className="style-group-title">{label}模板库</div>
      <CardTemplateLibrary key={which} which={which} builtins={builtins} customs={customs}
        activeId={activeTpl?.id || null} replaceText={replaceCardText} onReplaceText={setReplaceCardText}
        onApply={applyTpl} onSave={saveCurrentAsTpl} />

      <div className="style-group-title">当前{label} · 文字与时间</div>
      <label className="studio-check"><input type="checkbox" checked={!!card.enabled} onChange={e => patchCard(which, { enabled: e.target.checked })} /> 启用{label}</label>
      <label className="studio-field"><span>主文字（支持多行，用回车换行）</span>
        <textarea rows={2} value={card.text} placeholder={which === 'intro' ? '例如：歌名' : '例如：感谢观看'} onChange={e => patchCard(which, { text: e.target.value })} /></label>
      <label className="studio-field"><span>副标题（歌名/演唱者分层，可留空）</span>
        <textarea rows={2} value={card.subtitle || ''} placeholder="例如：演唱者 · 专辑" onChange={e => patchCard(which, { subtitle: e.target.value })} /></label>
      <div className="studio-field"><span>显示时长 {Number(card.duration).toFixed(1)} 秒</span>
        <input type="range" min="0.5" max="15" step="0.5" value={card.duration} onChange={e => patchCard(which, { duration: +e.target.value })} /></div>
      <button className="studio-wide" onClick={() => { setStyleScope(which); setLeftTab('style'); }}>编辑{label}外观 →</button>
      <div className="studio-stat"><span>时间窗口</span><b>{win.visible ? `${tc(win.start)} → ${tc(win.end)}` : '未启用'}</b></div>
      {which === 'outro' && <div className="track-hint">片尾从总时长往前推 {Number(card.duration).toFixed(1)} 秒开始；当前工程总时长 {tc(total)}。</div>}
      <button className="studio-wide" onClick={() => { setTime((win.start + win.end) / 2); setPlaying(false); }}>定位到{label}预览</button>
    </div>;
  };
  const right = <div className="studio-panel">
    <div className="studio-panel-head"><b>属性</b>{toolViewLabel && <span className="studio-panel-head-tag">{toolViewLabel}</span>}</div>
    <div className="studio-tabs">
      <button className={isPropView ? 'on' : ''} onClick={() => setInspector('sub')}>属性</button>
      <button className={inspector === 'anim' ? 'on' : ''} onClick={() => setInspector('anim')}>动画</button>
      <button className={inspector === 'flower' ? 'on' : ''} onClick={() => setInspector('flower')}>花字</button>
      <button className={inspector === 'fx' ? 'on' : ''} onClick={() => setInspector('fx')}>特效</button>
      <button className={inspector === 'template' ? 'on' : ''} onClick={() => setInspector('template')}>模板</button>
    </div>
    {toolViewLabel && <div className="studio-context-bar">
      <button onClick={() => setInspector('sub')}>← 属性</button>
      <b>{toolViewLabel}</b>
    </div>}
    {inspector === 'track' && <div className="studio-inspector">
      <div className="track-mgr-head">
        <button className="track-mgr-back" onClick={() => { setInspector('template'); setStyleScope('main'); setLeftTab('style'); }}>← 返回样式</button>
        <b>轨道与贴纸</b>
      </div>
      <div className="layout-hint">主字幕始终存在，无需单独列出。这里只在添加后出现副轨道：字幕轨（唱词 / 歌名条）或图片 / 视频轨（贴纸标识）。</div>
      <div className="studio-field"><span>副轨道（{(p.tracks || []).length}）</span>
        <button className="studio-wide" onClick={() => openAddTrackDialog('caption')}>＋ 新建字幕轨</button>
        <button className="studio-wide" onClick={() => openAddTrackDialog('sticker')}>＋ 添加图片 / 视频轨</button>
      </div>
      <>
        {(p.tracks || []).length === 0
          ? <div className="studio-empty track-empty">还没有副轨道。点上方「＋ 新建字幕轨」或用顶部「编辑」菜单添加。</div>
          : <div className="track-list">
          {(p.tracks || []).map((t, i) => <div key={t.id} className={'track-row-wrap' + (activeTrackId === t.id ? ' on' : '')}>
            <button className={'track-row' + (activeTrackId === t.id ? ' on' : '')} onClick={() => switchTrack(t.id)}>
              <span className="track-dot" style={{ background: (t.style && t.style.color) || TRACK_COLORS[i % TRACK_COLORS.length] }} />
              <span className="track-name">{t.name}</span>
              <span className="track-role">{TRACK_ROLES.find(r => r.id === t.role)?.name || t.role}</span>
            </button>
            <button className="track-eye" title={t.enabled === false ? '显示' : '隐藏'} onClick={() => patchTrack(t.id, { enabled: t.enabled === false })}>{t.enabled === false ? '○' : '●'}</button>
            <button className="track-del" title="删除轨道" onClick={() => removeTrack(t.id)}>×</button>
          </div>)}
        </div>}
        {(() => {
          if (activeTrackId === '__main__') return <div className="track-editor">
            <div className="layout-hint">主字幕的字号、颜色、花字、描边等统一在「样式」页设置；这里只管理副轨道。</div>
            <button className="studio-wide" onClick={() => { setStyleScope('main'); setLeftTab('style'); }}>打开主字幕样式 →</button>
          </div>;
          const t = (p.tracks || []).find(x => x.id === activeTrackId);
          if (!t) return null;
          const ts = t.style || {};
          return <div className="track-editor">
            <div className="studio-field"><span>轨道名称</span><input value={t.name} onChange={e => patchTrack(t.id, { name: e.target.value })} /></div>
            <div className="studio-field"><span>轨道角色</span>
              <select value={t.role} onChange={e => patchTrack(t.id, { role: e.target.value })}>
                {TRACK_ROLES.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </div>
            <div className="studio-field"><span>字幕来源</span>
              <select value={t.filter?.speaker ? 'spk:' + t.filter.speaker : t.filter?.all ? 'all' : 'own'}
                onChange={e => { const v = e.target.value; patchTrack(t.id, { filter: v === 'all' ? { all: true } : v.startsWith('spk:') ? { speaker: v.slice(4) } : null }); }}>
                <option value="own">仅本轨内嵌字幕</option>
                <option value="all">主轨全部字幕</option>
                <option value="spk:SPK_00">说话人 SPK_00</option>
                <option value="spk:SPK_01">说话人 SPK_01</option>
                <option value="spk:SPK_02">说话人 SPK_02</option>
              </select>
            </div>
            <div className="studio-field"><span>文字方向</span>
              <div className="studio-seg">
                <button className={ts.direction !== 'v' ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { direction: 'h' })}>横排</button>
                <button className={ts.direction === 'v' ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { direction: 'v' })}>竖排</button>
              </div>
            </div>
            <div className="studio-field"><span>变形字体</span>
              <select value={ts.warp || 'none'} onChange={e => patchTrackStyle(t.id, { warp: e.target.value })}>
                <option value="none">无</option><option value="slant">斜切</option>
                <option value="arch">拱形</option><option value="wave">波浪</option>
              </select>
            </div>
            <div className="studio-field"><span>字号</span><input type="range" min="24" max="120" value={ts.fontSize || 58} onChange={e => patchTrackStyle(t.id, { fontSize: +e.target.value })} /><b>{ts.fontSize || 58}</b></div>
            <div className="studio-field"><span>颜色</span><input type="color" value={ts.color || '#35c8ff'} onChange={e => patchTrackStyle(t.id, { color: e.target.value })} /></div>
            <div className="studio-field"><span>位置锚点 X {Math.round((ts.anchor?.[0] ?? 0.5) * 100)}%</span>
              <input type="range" min="0" max="100" value={Math.round((ts.anchor?.[0] ?? 0.5) * 100)} onChange={e => patchTrackStyle(t.id, { anchor: [+e.target.value / 100, ts.anchor?.[1] ?? 0.5] })} /></div>
            <div className="studio-field"><span>位置锚点 Y {Math.round((ts.anchor?.[1] ?? 0.5) * 100)}%</span>
              <input type="range" min="0" max="100" value={Math.round((ts.anchor?.[1] ?? 0.5) * 100)} onChange={e => patchTrackStyle(t.id, { anchor: [ts.anchor?.[0] ?? 0.5, +e.target.value / 100] })} /></div>
            <div className="studio-field"><span>飘动</span>
              <div className="studio-seg">
                <button className={!ts.motion ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { motion: null })}>关闭</button>
                <button className={ts.motion ? 'on' : ''} onClick={() => patchTrackStyle(t.id, { motion: { from: [0.5, 0.78], to: [0.5, 0.42], dur: 1.2 } })}>自下而上</button>
              </div>
            </div>
            <div className="track-hint">提示：轨道位置/方向/变形已实时反映到预览，导出与烧录用同一套参数。竖排为逐字定位，不使用逐词扫光。</div>
          </div>;
        })()}
        <div className="studio-field" style={{ marginTop: 10 }}>
          <button className={'fx-entry' + (showStickers ? ' on' : '')} onClick={() => setShowStickers(v => !v)}>
            ▣ 贴纸 / 图片标识（{(p.stickers || []).length}）<span className="fx-entry-arrow">{showStickers ? '▴' : '▾'}</span>
          </button>
        </div>
        {showStickers && <div className="sticker-editor">
          <label className="studio-wide sticker-upload">＋ 上传图片贴纸
            <input type="file" accept="image/*" hidden onChange={e => uploadSticker(e.target.files[0])} />
          </label>
          {(p.stickers || []).map((s, i) => <div key={s.id} className={'sticker-row' + (activeStickerId === s.id ? ' on' : '')}>
            <button className="sticker-sel" onClick={() => setActiveStickerId(s.id)}>
              <img src={'/api/media/download?id=' + encodeURIComponent(s.mediaId)} alt="" />
              <span>{s.name || ('贴纸 ' + (i + 1))}</span>
            </button>
            <button className="track-del" title="删除" onClick={() => removeSticker(s.id)}>×</button>
          </div>)}
          {(() => {
            const s = (p.stickers || []).find(x => x.id === activeStickerId);
            if (!s) return null;
            return <div className="track-editor">
              <div className="studio-field"><span>水平位置 X {Math.round(s.x * 100)}%</span>
                <input type="range" min="0" max="100" value={Math.round(s.x * 100)} onChange={e => patchSticker(s.id, { x: +e.target.value / 100 })} /></div>
              <div className="studio-field"><span>垂直位置 Y {Math.round(s.y * 100)}%</span>
                <input type="range" min="0" max="100" value={Math.round(s.y * 100)} onChange={e => patchSticker(s.id, { y: +e.target.value / 100 })} /></div>
              <div className="studio-field"><span>宽度 {Math.round(s.w * 100)}%</span>
                <input type="range" min="3" max="60" value={Math.round(s.w * 100)} onChange={e => patchSticker(s.id, { w: +e.target.value / 100 })} /></div>
              <div className="studio-field"><span>透明度 {Math.round(s.opacity * 100)}%</span>
                <input type="range" min="10" max="100" value={Math.round(s.opacity * 100)} onChange={e => patchSticker(s.id, { opacity: +e.target.value / 100 })} /></div>
              <div className="track-hint">贴纸位置/尺寸在导出与烧录中以画布比例定位；编辑器预览见右下角缩略示意，精确效果以 WYSIWYG 校验为准。</div>
            </div>;
          })()}
        </div>}
      </>
    </div>}
    {inspector === 'template' && <div className="studio-inspector">
      <div className="tpl-view-switch">
        <button className={tplView === 'layout' ? 'on' : ''} onClick={() => setTplView('layout')}>字幕模板</button>
        <button className={tplView === 'scene' ? 'on' : ''} onClick={() => setTplView('scene')}>场景模板</button>
        <button className={tplView === 'intro' ? 'on' : ''} onClick={() => setTplView('intro')}>片头模板</button>
        <button className={tplView === 'outro' ? 'on' : ''} onClick={() => setTplView('outro')}>片尾模板</button>
      </div>
      {tplView === 'intro' || tplView === 'outro'
        ? renderCardTplView(tplView)
        : tplView === 'scene'
          ? <SceneLibrary activeId={p.sceneTemplateId} onApply={applyScene} />
          : <LayoutLibrary activeId={style.effectTemplateId} onApply={applyLayout} onSave={saveAsTemplate} mode={projectMode} />}
    </div>}
    {inspector === 'sub' && <div className="studio-inspector sub-inspector">
      {!subRow ? <div className="studio-empty">先在时间轴点一段字幕，或在左侧选一行</div> : <>
        <div className="sub-inspector-head">
          <span className="studio-sub-no">{String(subList.findIndex(s => s.id === subRow.id) + 1).padStart(2, '0')}</span>
          <b>{subRow.text || '空字幕'}</b>
          {subRow.speaker && <span className="studio-sub-spk" style={{ background: spkColor(subRow.speaker) }}>{subRow.speaker.replace(/\D/g, '') || 'S'}</span>}
        </div>
        <div className="style-group-title">文字与时间</div>
        <label className="studio-field"><span>文字</span><textarea value={subRow.text || ''} rows={2} onChange={e => editText(subRow.id, e.target.value)} /></label>
        <div className="studio-field">
          <span>本行字号 <b>{Math.round(style.fontSize * (subRow.box?.scale || 1))}</b>
            <small>（{Math.round((subRow.box?.scale || 1) * 100)}% · 全片 {style.fontSize}）</small></span>
          <input type="range" min="0.25" max="5" step="0.05" value={subRow.box?.scale || 1}
            onChange={e => patchSubBox(subRow.id, { scale: Number(e.target.value) })} />
          <button className="studio-mini" onClick={() => patchSubBox(subRow.id, { scale: 1 })}>恢复 100%</button>
        </div>
        <div className="studio-sub-times">
          <label><span>入点</span><input type="number" step={1 / fps} min="0" value={subRow.start} onChange={e => editTime(subRow.id, 'start', e.target.value)} /></label>
          <label><span>出点</span><input type="number" step={1 / fps} min="0" value={subRow.end} onChange={e => editTime(subRow.id, 'end', e.target.value)} /></label>
        </div>
        <div className="studio-frame-row">
          <button onClick={() => nudge(subRow.id, 'start', -1)}>−1f</button><button onClick={() => nudge(subRow.id, 'start', 1)}>+1f</button>
          <span>{tc(subRow.start)} → {tc(subRow.end)} · {((subRow.end - subRow.start) * fps).toFixed(0)} 帧</span>
          <button onClick={() => nudge(subRow.id, 'end', -1)}>−1f</button><button onClick={() => nudge(subRow.id, 'end', 1)}>+1f</button>
        </div>
        <label className="studio-field"><span>ASS 特效标签</span>
          <input value={subRow.effect || ''} placeholder="如 \pos(640,120) \fad(300,300)" onChange={e => patchSubs(ss => ss.map(x => x.id === subRow.id ? { ...x, effect: e.target.value } : x))} /></label>
        <div className="style-group-title">套用的样式（全片统一）</div>
        <div className="sub-prop-grid">
          <span>字体</span><b>{fontLabel(style.fontFamily)}</b>
          <span>字号</span><b><button className="studio-link-btn" title="跳转编辑全片字号" onClick={() => { setStyleScope('main'); setLeftTab('style'); }}>{style.fontSize} →</button></b>
          <span>位置</span><b>{({ top: '上', center: '中', bottom: '下' })[style.position || 'bottom']} · {({ left: '左', center: '中', right: '右' })[style.alignH || 'center']}</b>
          <span>类型</span><b>{style.kind === 'plain' ? '静态' : '卡拉 OK'}</b>
          <span>唱前/唱后</span><b className="sub-prop-color"><i style={{ background: style.primary || '#fff' }} /><i style={{ background: style.secondary || '#35c8ff' }} /></b>
          <span>基础模板</span><b>{BUILTIN_TEMPLATES.find(t => t.id === p.templateId)?.name || '默认'}</b>
        </div>
        <button className="studio-wide" onClick={() => { setInspector('template'); setStyleScope('main'); setLeftTab('style'); }}>编辑全片样式 →</button>
      </>}
    </div>}
    {inspector === 'anim' && <div className="studio-inspector">
      <div className="layout-hint">动画模板：控制字幕入场与出场动作，点缩略图即可套用。</div>
      <FxLibrary compact mode={projectMode} onlyCats={['anim']} activeId={p.style?.effectTemplateId} onApply={applyFx} onSave={saveAsTemplate} />
    </div>}
    {inspector === 'flower' && <div className="studio-inspector">
      <div className="layout-hint">花字模板：渐变、描边、发光与特殊字体，点缩略图即可套用。</div>
      <FxLibrary compact mode={projectMode} onlyCats={['flower']} activeId={p.style?.effectTemplateId} onApply={applyFx} onSave={saveAsTemplate} />
    </div>}
    {inspector === 'fx' && <div className="studio-inspector">
      <div className="layout-hint">特效库：文本与气泡类效果，点缩略图即可套用。</div>
      <FxLibrary compact mode={projectMode} onlyCats={['text', 'bubble']} activeId={p.style?.effectTemplateId} onApply={applyFx} onSave={saveAsTemplate} />
    </div>}
    {inspector === 'mode' && <div className="studio-inspector">
      {projectMode === 'karaoke' && <>
        <div className="tool-section"><b>自动打轴</b>
          <small>粘贴歌词文本后，按「⚡ 自动打轴」用已挂载音频自动对齐出每行/每字时间。未知歌词先用「AI 语音识别」听写。</small>
          <button className="studio-wide" disabled={autoTimingBusy} onClick={autoTiming}>{autoTimingBusy ? '打轴中…' : '⚡ 自动打轴'}</button>
          {lyricMsg && <small className="lyric-paste-msg">{lyricMsg}</small>}
        </div>
        <div className="tool-section"><b>词级时间轴</b>
          <div className="studio-stat"><span>带词级时间戳的字幕行</span><b>{(p.subtitles || []).filter(s => (s.syllables || []).length > 1).length}</b></div>
          {!wordRow ? <div className="studio-empty">先在左侧「文本」里选一行，用「入 / 出」或 ±1 帧微调逐字时间</div> : <>
            <div className="wp-row-head">
              <div className="wp-row-text">{wordRow.text || '空文本'}</div>
              <small>{tc(wordRow.start)} → {tc(wordRow.end)}</small>
            </div>
            <div className="wp-actions"><button onClick={() => splitRowSyllables(wordRow.id)}>按字均分</button></div>
            <div className="wp-words">
              {(wordRow.syllables || []).map((w, i) => (
                <div key={i} className="wp-word">
                  <div className="wp-word-top">
                    <span className="wp-word-no">{i + 1}</span>
                    <input className="wp-word-text" value={w.text} onChange={e => editWordText(wordRow.id, i, e.target.value)} />
                    <button className="wp-word-del" title="删除这个字" onClick={() => removeWordAt(wordRow.id, i)}>✕</button>
                  </div>
                  <div className="wp-word-times">
                    <label><span>入</span><input type="number" step={1 / fps} value={w.start ?? 0} onChange={e => editWordTime(wordRow.id, i, 'start', e.target.value)} /></label>
                    <label><span>出</span><input type="number" step={1 / fps} value={w.end ?? 0} onChange={e => editWordTime(wordRow.id, i, 'end', e.target.value)} /></label>
                    <button title="入点 −1 帧" onClick={() => nudgeWord(wordRow.id, i, 'start', -1)}>−1f</button>
                    <button title="入点 +1 帧" onClick={() => nudgeWord(wordRow.id, i, 'start', 1)}>+1f</button>
                    <button title="出点 −1 帧" onClick={() => nudgeWord(wordRow.id, i, 'end', -1)}>−1f</button>
                    <button title="出点 +1 帧" onClick={() => nudgeWord(wordRow.id, i, 'end', 1)}>+1f</button>
                    <button className="wp-word-locate" title="定位到这个字" onClick={() => { setTime((Number(w.start) || 0) + 0.01); setPlaying(false); }}>定位</button>
                  </div>
                  <button className="wp-word-add" title="在后面插入一个字" onClick={() => addWordAt(wordRow.id, i)}>＋ 插入</button>
                </div>
              ))}
              {!(wordRow.syllables || []).length && <div className="studio-empty">这一行还没有逐字时间，点「按字均分」生成后再微调。</div>}
            </div>
          </>}
          <button className="studio-wide" onClick={() => go('/asr')}>用 AI 重新生成词级时间戳 →</button>
        </div>
        <div className="tool-section"><b>逐词扫光</b>
          <div className="studio-seg">
            <button className={style.karaokeMode !== 'sweep' ? 'on' : ''} onClick={() => patchStyle({ karaokeMode: 'sweep' })}>扫光</button>
            <button className={style.karaokeMode === 'bloom' ? 'on' : ''} onClick={() => patchStyle({ karaokeMode: 'bloom' })}>绽放</button>
          </div>
          <small>扫光：按词依次点亮。绽放：整句淡入后逐词高亮。导出 ASS 使用 {'{\\k}'} 标签逐词计时。</small>
        </div>
        <div className="tool-section"><b>变色时机</b>
          <div className="studio-field"><span>变色延迟（秒）· 整句默认</span>
            <input type="number" min="0" max="30" step="0.05" value={style.karaokeDelay ?? 0}
              onChange={e => patchStyle({ karaokeDelay: Math.max(0, Math.min(30, Number(e.target.value) || 0)) })} />
          </div>
          <div className="studio-field"><span>唱完后停留（秒）· 整句默认</span>
            <input type="number" min="0" max="10" step="0.05" value={style.karaokeHold ?? 0}
              onChange={e => patchStyle({ karaokeHold: Math.max(0, Math.min(10, Number(e.target.value) || 0)) })} />
          </div>
          <small>歌词出现后先保持白色，到「变色延迟」才开始扫色；行末扫完后再停留一段时间才消失。时间轴整句块中间的青色带分三段：左浅＝预留变色前、中青＝变色过程、右浅＝变色后停留；拖左边界改这一行的变色起点，拖右边界改这一行的停留时长。点选整句块会展开三层方便操作。</small>
        </div>
        <div className="tool-section"><b>扫光色</b>
          <div className="studio-color-row"><input type="color" value={style.secondary || '#35c8ff'} onChange={e => patchStyle({ secondary: e.target.value })} /></div>
          <small>未唱前为主色（白），唱到后平滑变为这个高亮色；填充与描边同步扫。</small>
        </div>
      </>}
      {projectMode === 'media' && <>
        <div className="tool-section"><b>双语对白</b>
          <div className="studio-stat"><span>含第二语言的行</span><b>{(p.subtitles || []).filter(s => s.text2).length}</b></div>
          <button className="studio-wide" onClick={() => go('/bilingual')}>打开双语翻译工作台 →</button>
          <small>双语导出为 SRT/VTT 双轨，或 ASS 双行样式。</small>
        </div>
        <div className="tool-section"><b>说话人区分</b>
          <div className="studio-stat"><span>已标注说话人</span><b>{(p.subtitles || []).filter(s => s.speaker).length}</b></div>
          <small>说话人由 AI 聚类生成，在左侧文本行以彩色标记显示。</small>
        </div>
        <div className="tool-section"><b>质检 QC</b>
          <button className="studio-wide" onClick={() => go('/qc')}>打开完整 QC 报告 →</button>
        </div>
      </>}
      {projectMode === 'live' && <>
        <div className="tool-section"><b>实时直播字幕</b>
          <small>直播模式使用独立的会话与 OBS 透明输出，字幕不写入当前工程。</small>
          <button className="studio-wide" onClick={() => go('/live')}>进入实时直播工作台 →</button>
        </div>
      </>}
    </div>}
    {inspector === 'tools' && <div className="studio-inspector">
      <div className="tool-section"><b>批量替换</b>
        <input value={findText} onChange={e => setFindText(e.target.value)} placeholder="查找文字" />
        <input value={replaceText} onChange={e => setReplaceText(e.target.value)} placeholder="替换为" />
        <label className="studio-check"><input type="checkbox" checked={useRegex} onChange={e => setUseRegex(e.target.checked)} /> 使用正则表达式</label>
        <button className="studio-wide" onClick={batchReplace}>替换全部字幕</button>
      </div>
      <div className="tool-section"><b>合并 / 拆分</b>
        <div className="tool-row">
          <button onClick={() => editId && mergeWithNext(editId)} disabled={!editId}>合并到下一行</button>
          <button onClick={() => editId && splitAt(editId)} disabled={!editId}>从中间拆分</button>
        </div>
        <small>先在左侧点 ✎ 选中一行</small>
      </div>
      <div className="tool-section"><b>时间校准</b>
        <div className="sync-modes">
          <button className={syncMode === 'shift' ? 'on' : ''} onClick={() => setSyncMode('shift')}>固定偏移</button>
          <button className={syncMode === 'two' ? 'on' : ''} onClick={() => { setSyncMode('two'); setSyncAnchors(a => a.length >= 2 ? a.slice(0, 2) : a); }}>两点同步</button>
          <button className={syncMode === 'multi' ? 'on' : ''} onClick={() => setSyncMode('multi')}>多点同步</button>
        </div>
        {syncMode === 'shift' ? <>
          <div className="tool-row">
            <input type="number" value={shiftFrames} onChange={e => setShiftFrames(Number(e.target.value) || 0)} placeholder="帧数" />
            <button onClick={shiftAll} disabled={!shiftFrames}>平移</button>
          </div>
          <small>整体提前/延后 {shiftFrames > 0 ? '+' : ''}{shiftFrames} 帧 = {(shiftFrames / fps).toFixed(3)} 秒，可为负数。</small>
        </> : <>
          <div className="sync-anchor-head"><span>字幕原时间</span><span></span><span>实际正确时间</span></div>
          {syncAnchors.map((a, i) => <div className="sync-anchor-row" key={i}>
            <input type="number" step="0.01" value={a.from} onChange={e => setSyncAnchors(arr => arr.map((x, j) => j === i ? { ...x, from: Number(e.target.value) } : x))} />
            <button title="把播放头时刻填到这里" onClick={() => grabAnchor(i, 'from')}>⇤</button>
            <input type="number" step="0.01" value={a.to} onChange={e => setSyncAnchors(arr => arr.map((x, j) => j === i ? { ...x, to: Number(e.target.value) } : x))} />
            <button title="把播放头时刻填到这里" onClick={() => grabAnchor(i, 'to')}>⇤</button>
            {syncMode === 'multi' && <button className="sync-anchor-del" title="删除锚点" onClick={() => removeAnchor(i)}>✕</button>}
          </div>)}
          <div className="tool-row">
            {syncMode === 'multi' && <button onClick={addAnchor}>＋ 加锚点</button>}
            <button className="primary" onClick={applyTimeSync}>应用校准</button>
          </div>
          <small>把播放头移到字幕里的某一时刻点 ⇤ 填「字幕原时间」，再移到实际该出现的时刻点 ⇤ 填「正确时间」。{syncMode === 'two' ? '两点确定一次线性缩放平移。' : '多点分段纠漂移。'}</small>
          {syncInfo && <div className="sync-info">{syncInfo}</div>}
        </>}
      </div>
      <div className="tool-section"><b>WYSIWYG 烧录校验</b>
        <label className="studio-check"><input type="checkbox" checked={wysiwygVideo} onChange={e => setWysiwygVideo(e.target.checked)} /> 叠加真实视频帧</label>
        <button className="studio-wide" onClick={() => setShowWysiwyg(true)}>查看当前帧真实烧录效果</button>
        <small>用 ffmpeg/libass 渲染当前时间点，与导出成片完全一致</small>
      </div>
    </div>}
    {inspector === 'qc' && <div className="studio-inspector">
      <div className="studio-stat"><span>字幕行数</span><b>{p.subtitles.length}</b></div>
      <div className="studio-stat"><span>总时长</span><b>{formatDur(duration)}</b></div>
      <div className="studio-stat"><span>平均每行</span><b>{p.subtitles.length ? (duration / p.subtitles.length).toFixed(2) : '—'}s</b></div>
      {qcResult && <>
        <div className="qc-summary">
          <span className="qc-badge err">错误 {qcResult.summary.errors}</span>
          <span className="qc-badge warn">警告 {qcResult.summary.warnings}</span>
          <span className="qc-badge info">提示 {qcResult.summary.infos}</span>
        </div>
        <div className="qc-issue-list">
          {qcResult.issues.length === 0 && <div className="qc-ok">✓ 未发现问题</div>}
          {qcResult.issues.map((it, i) => <div className={'qc-issue ' + it.level} key={i}>
            <div className="qc-issue-top">
              <span className="qc-issue-code">{it.code}</span>
              <span className="qc-issue-tc">{tc(it.time)}</span>
            </div>
            <div className="qc-issue-msg">{it.message}</div>
            <div className="qc-issue-acts">
              <button onClick={() => qcJump(it)}>定位</button>
              {it.lineId && ['BAD_TIME', 'OFF_FRAME', 'OVERLAP', 'TRAILING_PUNCT', 'TOO_SHORT'].includes(it.code)
                && <button onClick={() => qcFixIssue(it)}>修复</button>}
            </div>
          </div>)}
        </div>
      </>}
      <button className="studio-wide" onClick={() => go('/qc')}>打开完整 QC 报告 →</button>
    </div>}
  </div>;

  const safePct = p.settings?.safeArea || 90;
  const onDrop = (e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer?.files?.[0]; if (f) bindLocalMedia(f); };
  // 预览区滚轮等比缩放：Ctrl+滚轮 或 直接滚轮，1/4 ~ 4 倍，不动底层数据
  const onStageWheel = (e) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.1 : -0.1;
    setPreviewZoom(z => Math.max(0.25, Math.min(4, +(z + step).toFixed(2))));
  };
  // 预览区刻度尺 / 播放进度条：点击或拖动按比例定位播放头
  const rulerDrag = (e) => {
    if (e.button !== 0) return;
    const el = e.currentTarget;
    const seek = ev => {
      if (!el || !duration) return;
      const r = el.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
      setTime(frac * duration); setPlaying(false);
    };
    seek(e);
    const move = ev => seek(ev);
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  // 拖动安全区四角：等比调整安全区占比（60%~100%），实时写回工程设置
  const startSafeDrag = (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const frame = e.currentTarget.closest('.stage-frame');
    if (!frame) return;
    const move = ev => {
      const r = frame.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const dx = Math.abs(ev.clientX - cx) / (r.width / 2);
      const dy = Math.abs(ev.clientY - cy) / (r.height / 2);
      const d = Math.max(dx, dy); // 安全框边界距中心的归一化距离 = safePct/100
      const pct = Math.max(60, Math.min(100, Math.round(d * 100)));
      setProject(cur => ({ ...cur, settings: { ...(cur.settings || {}), safeArea: pct } }));
    };
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  // 预览底色（纯色幕布）：预设键或任意 #RRGGBB，写入工程设置并同步纯色背景导出
  const toggleStageFullscreen = () => {
    const el = stageCanvasRef.current;
    if (!el) return;
    if (document.fullscreenElement) { document.exitFullscreen?.(); return; }
    (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
  };
  const tickFracs = [0,.02,.04,.06,.08,.1,.12,.14,.16,.18,.2,.22,.24,.26,.28,.3,.32,.34,.36,.38,.4,.42,.44,.46,.48,.5,.52,.54,.56,.58,.6,.62,.64,.66,.68,.7,.72,.74,.76,.78,.8,.82,.84,.86,.88,.9,.92,.94,.96,.98,1];
  const center = <div className="stage">
    <input ref={stickerFileRef} type="file" accept="image/*" hidden
      onChange={e => { uploadSticker(e.target.files[0]); e.target.value = ''; }} />
    <input ref={mediaImportRef} type="file" accept="audio/*,video/*" hidden
      onChange={e => { bindLocalMedia(e.target.files[0] || null); e.target.value = ''; }} />
    <input ref={subtitleImportRef} type="file" accept=".srt,.vtt,.ass,.ssa,.lrc,.ksc,.ttml,.dfxp,.imsc,.xml,.json,.txt,.sbv,.smi,.sub,.scc,.edl,.fcpxml" hidden
      onChange={e => { importSubtitleFile(e.target.files[0] || null); e.target.value = ''; }} />
    <div ref={stageCanvasRef} className={'stage-canvas' + (dragOver ? ' dragging' : '') + (!mediaUrl ? ' empty' : '')}
      onWheel={onStageWheel}
      onDragOver={e => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={e => { if (e.currentTarget === e.target) setDragOver(false); }}
      onDrop={onDrop}>
      <div className={'stage-frame' + (fitMode === 'fill' ? ' fill' : '')} style={{ '--ar': (cv.w / cv.h).toFixed(4), '--zoom': previewZoom, backgroundColor: previewBgColor(previewBg) }}>
        {isVideo && mediaUrl && <video ref={mediaRef} src={mediaUrl} className="stage-video" playsInline
          onError={() => setMediaError('视频素材加载失败，请在左侧重新导入')} />}
        <canvas ref={canvasRef} className="stage-preview"></canvas>
        {(tool === 'text' || tool === 'select') && p && <CanvasTextLayer project={p} time={time} cv={cv}
          track={curTrack()} tool={tool} onCreateAt={createSubOnCanvas} onPatchBox={patchSubBox} onText={setSubTextOnCanvas} />}
        {mediaUrl ? <>
          {showSafe && <div className="stage-safe" style={{ inset: ((100 - safePct) / 2) + '% ' + ((100 - safePct) / 2 * cv.w / cv.h) + '%' }}
            title="安全区：拖动四角调整大小">
            <i className="lt" onMouseDown={startSafeDrag}></i><i className="rt" onMouseDown={startSafeDrag}></i>
            <i className="lb" onMouseDown={startSafeDrag}></i><i className="rb" onMouseDown={startSafeDrag}></i>
          </div>}
          <div className="stage-badge">{canvasRes(cv)} · {isVideo ? '视频' : '音频'} · {fitMode === 'fill' ? '填充' : '适合'}{previewZoom !== 1 ? ' · ' + Math.round(previewZoom * 100) + '%' : ''}</div>
        </> : <div className="stage-empty-guide">
          <div className="stage-empty-icon">▤</div>
          <div className="stage-empty-title">预览舞台</div>
          <div className="stage-empty-sub">当前工程还没有挂载媒体，选择一种方式开始</div>
          <div className="stage-empty-actions">
            <label className="stage-empty-act primary">＋ 拖入 / 选择媒体
              <input type="file" accept="audio/*,video/*" hidden onChange={e => bindLocalMedia(e.target.files[0] || null)} />
            </label>
            <button className="stage-empty-act" onClick={() => go('/projects')}>▤ 打开工程</button>
            <button className="stage-empty-act" onClick={() => go('/asr')}>◎ 开始 AI 识别</button>
          </div>
          <div className="stage-empty-tip">也可以直接把音频 / 视频文件拖到这里</div>
        </div>}
      </div>
    </div>
    {!isVideo && <audio ref={mediaRef} src={mediaUrl || undefined} preload="auto"
      onError={() => { if (mediaUrl) setMediaError('音频素材加载失败，请在左侧重新导入'); }} />}

    {/* 剪映式预览信息行 + 刻度尺 */}
    <div className="stage-viewbar">
      <div className="stage-viewinfo">
        <span className="stage-tc-now">{tc(time)}</span>
        <select className="stage-fit-sel" value={fitMode} onChange={e => setFitMode(e.target.value)} title="画面适配">
          <option value="fit">适合</option><option value="fill">填充</option>
        </select>
        <span className="stage-tc-total">{tc(duration)}</span>
      </div>
      <div className="stage-ruler" onMouseDown={rulerDrag} title="点击或拖动定位播放头">
        {tickFracs.map((f, i) => <i key={i} className={i % 10 === 0 ? 'major' : ''} style={{ left: (f * 100) + '%' }}></i>)}
        <span className="stage-ruler-head" style={{ left: (duration ? (time / duration * 100) : 0) + '%' }}></span>
      </div>
      <div className="stage-progress" onMouseDown={rulerDrag} title="点击或拖动定位播放头">
        <div className="stage-progress-fill" style={{ width: (duration ? (time / duration * 100) : 0) + '%' }}></div>
        <span className="stage-progress-thumb" style={{ left: (duration ? (time / duration * 100) : 0) + '%' }}></span>
      </div>
    </div>

    <div className="stage-transport">
      <div className="transport-bgbtns" title="预览底色：黑 / 绿幕 / 红幕，或自定义任意颜色">
        {PREVIEW_BG.map(([c, label, color]) => <button key={c}
          className={'transport-bgbtn' + (previewBg === c ? ' on' : '')}
          style={{ '--bg': color }}
          title={'预览底色：' + label + '（同时作为纯色背景 MP4 的导出底色）'}
          onClick={() => patchSettings({ previewBg: c })} />)}
        <label className={'transport-bgbtn transport-bgbtn-custom' + (isHexColor(previewBg) ? ' on' : '')}
          title={'自定义预览底色（当前 ' + previewBgName(previewBg) + '）：点击选任意颜色'}>
          <input type="color" value={previewBgColor(previewBg)} onChange={e => patchSettings({ previewBg: e.target.value })} />
        </label>
      </div>
      <div className="transport-center">
        <div className="transport-cluster">
          <button className="transport-btn" title="转到当前行入点" onClick={gotoIn}>⇤◀</button>
          <button className="transport-btn" title="快退 (←)" onClick={() => { setTime(Math.max(0, time - 1 / fps)); setPlaying(false); }}>◀◀</button>
          <button className={'transport-btn transport-play' + (playing ? ' playing' : '')}
            title={playing ? '暂停 (空格)' : '播放 (空格)'} onClick={() => setPlaying(v => !v)}>{playing ? '⏸' : '▶'}</button>
          <button className="transport-btn" title="快进 (→)" onClick={() => { setTime(Math.min(duration, time + 1 / fps)); setPlaying(false); }}>▶▶</button>
          <button className="transport-btn" title="转到当前行出点" onClick={gotoOut}>▶⇥</button>
        </div>
      </div>
      <div className="transport-right">
        <button className={'transport-btn' + (showSafe ? ' on' : '')} title={showSafe ? '隐藏安全框' : '显示安全框'} onClick={() => setShowSafe(v => !v)}>▣</button>
        <button className="transport-btn" title="全屏预览" onClick={toggleStageFullscreen}>⛶</button>
        <span className="stage-vol">
          <button className="transport-btn" title={muted ? '取消静音' : '静音'} onClick={() => setMuted(v => !v)}>{muted ? '×' : '♪'}</button>
          <input type="range" min="0" max="1" step="0.05" value={volume} onChange={e => setVolume(Number(e.target.value))} title="音量" />
        </span>
      </div>
    </div>
  </div>;

  return <StudioFrame project={p} dirty={dirty} mode={projectMode} onModeChange={switchMode}
    go={go} health={health} left={left} right={right}
    bottom={<Timeline subtitles={p.subtitles || []} time={time} duration={duration} fps={fps}
      waveform={waveform} filmstrip={filmstrip} onRegion={addSubFromRegion}
      cards={modeOf(p) === 'karaoke' ? ['intro', 'outro'].map(which => {
        const w = cardWindow(p, which);
        const total = cardDuration(p) || duration;
        const cd = Math.max(0.5, Number(w.card.duration) || 3);
        // 已启用但未填主文字时也给一个占位窗口，让「片头片尾」轨在启用瞬间即可见
        const start = w.visible ? w.start : (which === 'intro' ? 0 : Math.max(0, total - cd));
        const end = w.visible ? w.end : (which === 'intro' ? Math.min(cd, total || cd) : total);
        return { which, enabled: !!w.card.enabled, visible: w.visible, start, end, text: w.card.text };
      }) : []}
      onCardClick={(which, visible) => {
        if (visible) { const w = cardWindow(p, which); setTime((w.start + w.end) / 2); setPlaying(false); }
        else { setStyleScope(which); setLeftTab(which); }
      }}
      onCardEdit={which => { setStyleScope(which); setLeftTab(which); }}
      tracks={(p.tracks || []).map(t => ({ ...t, subs: trackSubs(p, t) }))}
      activeTrackId={activeTrackId} selectedId={editId}
      onSelectTrack={id => { switchTrack(id); }}
      onClipSelect={selectClip}
      onAddTrack={() => openAddTrackDialog()}
      onClipChange={editClipTime}
      onSylChange={editSylTrim}
      onClipCut={cutClipAt}
      onClipMove={moveClipToTrack}
      onKaraDelayChange={editKaraDelay} karaDelayDefault={style.karaokeDelay ?? 0}
      onKaraHoldChange={editKaraHold} karaHoldDefault={style.karaokeHold ?? 0}
      tool={tool} setTool={setTool} spectrum={spectrum} meter={meter}
      onSeek={t => { setTime(t); setPlaying(false); }} />}
    onSave={save} onSaveAs={saveAsCopy} onClose={closeProject} onExport={() => go('/export')}
    onEditAction={handleEditAction} onCanvasChange={patchCanvas} onRename={renameProject}
    onUndo={undo} canUndo={undoRef.current.length > 0}
    onRedo={redo} canRedo={redoRef.current.length > 0}>{center}
    {showWysiwyg && <div className="wysiwyg-modal" onClick={() => setShowWysiwyg(false)}>
      <div className="wysiwyg-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>真实烧录帧 · {tc(time)}</b><button onClick={() => setShowWysiwyg(false)}>✕</button></div>
        <img src={wysiwygUrl} alt="烧录帧" />
        <div className="wysiwyg-foot">
          <span>ffmpeg / libass 渲染 · 与导出成片一致</span>
          <button onClick={() => { setShowWysiwyg(false); setTime(Math.min(duration, time + 1 / fps)); }}>下一帧 →</button>
        </div>
      </div>
    </div>}
    {showShortcuts && <div className="wysiwyg-modal" onClick={() => setShowShortcuts(false)}>
      <div className="shortcuts-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>键盘快捷键</b><button onClick={() => setShowShortcuts(false)}>✕</button></div>
        <div className="shortcuts-grid">
          {[
            ['空格', '播放 / 暂停'],
            ['S', '播放当前句（到行尾自动停，反复听）'], ['D', '播放行尾 500ms'], ['Q / E', '播放头退 / 进 0.5 秒'],
            ['← / →', '逐帧移动'], [', / .', '退 / 进一帧'], ['Shift + ← / →', '前后 1 秒'],
            ['Home / End', '跳到开头 / 结尾'], ['↑ / ↓', '选中上一行 / 下一行'],
            ['I / O', '设当前行为入点 / 出点'], ['Delete', '删除选中字幕行'],
            ['Ctrl + X / C / V', '剪切 / 复制 / 粘贴字幕行（粘贴到播放头）'],
            ['V / H / C / T / Z', '选择 / 手型 / 剃刀 / 文字 / 缩放工具（缩放时 Alt+点击缩小）'],
            ['Ctrl + Z', '撤销'], ['Ctrl + Shift + Z', '重做'], ['Ctrl + S', '保存工程'], ['?', '打开 / 关闭快捷键面板']
          ].map(([k, v]) => <div key={k} className="shortcut-row"><kbd>{k}</kbd><span>{v}</span></div>)}
        </div>
        <div className="shortcuts-foot">配时流程：粘贴文本 → 点「⚡ 自动打轴」自动对齐出每行/每字时间 → 在「词级时间轴」用入/出数值与 ±1 帧微调精修 · 输入框聚焦时仅 Ctrl+S 生效</div>
      </div>
    </div>}
    {showCanvas && <div className="wysiwyg-modal" onClick={() => commitSettingsDrag() || setShowCanvas(false)}>
      <div className="canvas-modal-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>工程设置</b><button onClick={() => { commitSettingsDrag(); setShowCanvas(false); }}>✕</button></div>
        <div className="setting-tabs">
          <button className={settingsTab === 'canvas' ? 'on' : ''} onClick={() => setSettingsTab('canvas')}>画布</button>
          <button className={settingsTab === 'time' ? 'on' : ''} onClick={() => setSettingsTab('time')}>时间</button>
          <button className={settingsTab === 'preview' ? 'on' : ''} onClick={() => setSettingsTab('preview')}>预览</button>
        </div>
        <div className="canvas-modal-body">
          {settingsTab === 'canvas' && <>
            <div className="studio-field"><span>画布规格（预览 · 安全区 · 烧录 · 导出全链路共用）</span>
              <div className="studio-preset-row">
                {CANVAS_PRESETS.map(c => <button key={c.id}
                  className={cv.preset === c.id ? 'on' : ''}
                  onClick={() => patchCanvas({ preset: c.id, w: c.w, h: c.h, orientation: c.orientation })}>{c.name}</button>)}
              </div>
            </div>
            {cv.preset === 'custom' && <div className="studio-sub-times">
              <label><span>宽 px</span><input type="number" value={cv.w} min="320" max="7680" onChange={e => patchCanvas({ w: Number(e.target.value) || 1920 })} /></label>
              <label><span>高 px</span><input type="number" value={cv.h} min="320" max="7680" onChange={e => patchCanvas({ h: Number(e.target.value) || 1080 })} /></label>
            </div>}
            <div className="studio-field"><span>安全区 <b>{p.settings?.safeArea || 90}%</b></span>
              <input type="range" min="60" max="100" value={p.settings?.safeArea || 90}
                onChange={e => patchSettings({ safeArea: Number(e.target.value) }, { live: true })}
                onPointerUp={commitSettingsDrag} onKeyUp={commitSettingsDrag} /></div>
            <div className="canvas-modal-stats">
              <div className="studio-stat"><span>当前画布</span><b>{canvasRes(cv)}</b></div>
              <div className="studio-stat"><span>方向</span><b>{({ landscape: '横屏', portrait: '竖屏', square: '方屏', custom: '自定义' })[cv.orientation]}</b></div>
            </div>
            <small className="studio-hint">画布同步 WYSIWYG 与 MP4 导出尺寸，已烧录字幕按比例缩放；安全区决定字幕离边缘的最小留白。</small>
          </>}
          {settingsTab === 'time' && <>
            <div className="studio-field"><span>帧率（时间轴刻度 · 时间码 · 逐帧微调 · 帧码导出全链路共用）</span>
              <div className="studio-preset-row">
                {FPS_OPTIONS.map(f => <button key={f}
                  className={Math.abs(fps - f) < 0.01 ? 'on' : ''}
                  onClick={() => patchSettings({ fps: f })}>{f} fps</button>)}
              </div>
            </div>
            <div className="studio-field"><span>时间码显示格式（仅影响界面显示，不改底层秒值）</span>
              <div className="studio-preset-row">
                {TIMECODE_FORMATS.map(([v, label]) => <button key={v}
                  className={tcFormat === v ? 'on' : ''}
                  onClick={() => patchSettings({ tcFormat: v })}>{label}</button>)}
              </div>
            </div>
            <div className="canvas-modal-stats">
              <div className="studio-stat"><span>当前帧率</span><b>{fps} fps</b></div>
              <div className="studio-stat"><span>时间码示例</span><b>{tc(65.5)}</b></div>
            </div>
            <small className="studio-hint">帧率写入工程，改后时间轴吸附/逐帧、时间码换算与 SCC · EDL · MicroDVD 帧码导出一起变化（23.976 / 29.97 为丢帧标准）。时间码格式只改显示样式。</small>
          </>}
          {settingsTab === 'preview' && <>
            <div className="studio-field"><span>预览底色（同时作为纯色背景 MP4 的导出底色）</span>
              <div className="studio-preset-row">
                {PREVIEW_BG.map(([v, label, color]) => <button key={v}
                  className={previewBg === v ? 'on' : ''}
                  onClick={() => patchSettings({ previewBg: v })}>
                  <i className="bg-swatch" style={{ background: color }} />{label}</button>)}
                <label className={'bg-custom-pick' + (isHexColor(previewBg) ? ' on' : '')}>
                  <i className="bg-swatch" style={{ background: isHexColor(previewBg) ? previewBgColor(previewBg) : 'conic-gradient(#f0b429,#35d99a,#35c8ff,#ff6b9d,#f0b429)' }} />自定义
                  <input type="color" value={previewBgColor(previewBg)} onChange={e => patchSettings({ previewBg: e.target.value })} />
                </label>
              </div>
              <div className="bg-hex-row">
                <span>色值</span>
                <input className="bg-hex-input" value={bgHexDraft} maxLength={7}
                  onChange={e => { const v = e.target.value; setBgHexDraft(v); if (isHexColor(v)) patchSettings({ previewBg: v.toLowerCase() }); }}
                  onBlur={() => setBgHexDraft(previewBgColor(previewBg))} />
              </div>
            </div>
            <div className="canvas-modal-stats">
              <div className="studio-stat"><span>当前底色</span><b>{previewBgName(previewBg)}</b></div>
              <div className="studio-stat"><span>用途</span><b>预览 + 纯色导出</b></div>
            </div>
            <small className="studio-hint">预设不够用时点「自定义」挑任意颜色，或直接输入 #RRGGBB 色值；此处与预览窗下方底色调色器双向同步，纯色背景 MP4 导出取这里的颜色。</small>
          </>}
        </div>
        <div className="canvas-modal-foot"><button className="btn primary" onClick={() => { commitSettingsDrag(); setShowCanvas(false); }}>完成</button></div>
      </div>
    </div>}
    {showAddTrack && <div className="wysiwyg-modal" onClick={() => setShowAddTrack(false)}>
      <div className="track-dialog-box" onClick={e => e.stopPropagation()}>
        <div className="wysiwyg-head"><b>新增轨道</b><button onClick={() => setShowAddTrack(false)}>✕</button></div>
        <div className="track-dialog-body">
          <div className="track-dialog-types">
            <button className={newTrackRole === 'caption' ? 'on' : ''} onClick={() => setNewTrackRole('caption')}>
              <b>T 字幕轨</b><small>唱词 / 歌名条 / 对唱分轨</small>
            </button>
            <button className={newTrackRole === 'sticker' ? 'on' : ''} onClick={() => setNewTrackRole('sticker')}>
              <b>▣ 图片 / 视频轨</b><small>标识、贴纸、动态素材</small>
            </button>
          </div>
          <label className="studio-field"><span>轨道名称</span>
            <input autoFocus value={newTrackName} placeholder={newTrackRole === 'sticker' ? '图片 / 视频轨 ' + ((p.tracks || []).length + 1) : '字幕轨 ' + ((p.tracks || []).length + 1)}
              onChange={e => setNewTrackName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') confirmAddTrack(); }} />
          </label>
          <small className="studio-hint">新增轨道会显示在时间轴轨道区；点该轨道即可在右侧属性面板设置来源、样式与位置。</small>
        </div>
        <div className="track-dialog-foot">
          <button onClick={() => setShowAddTrack(false)}>取消</button>
          <button className="btn primary" onClick={confirmAddTrack}>创建轨道</button>
        </div>
      </div>
    </div>}
    {notice && <div className="wysiwyg-modal notice-modal" onClick={() => setNotice('')}>
      <div className="notice-box" onClick={e => e.stopPropagation()}>
        <div className="notice-msg">{notice}</div>
        <button className="btn primary" onClick={() => setNotice('')}>确定</button>
      </div>
    </div>}
  </StudioFrame>;
}

/* ============ 新建工程：四步向导 ============ */
function NewProject() {
  const { go, createProject } = useContext(AppCtx);
  // 从首页「模式卡」跳转时带 ?mode=media|karaoke，据此初始化向导模式
  const initialMode = parseHash().params.mode;
  const [mainMode, setMainMode] = useState(MODES.some(m => m.id === initialMode) ? initialMode : 'karaoke');
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [mediaFile, setMediaFile] = useState(null);      // 步骤1：音频/视频
  const [mediaUrl, setMediaUrl] = useState('');           // 本地预览 URL
  const [mediaId, setMediaId] = useState('');             // 后端素材 id（供烧录）
  const [lyricMode, setLyricMode] = useState('asr');      // asr | text | file
  const [lyricText, setLyricText] = useState('');
  const [lyricFile, setLyricFile] = useState(null);
  const [asrLang, setAsrLang] = useState('auto');
  const [presetId, setPresetId] = useState('karaoke-blue');
  const [fxPresetId, setFxPresetId] = useState('');   // 花字/特效模板 id；空=用基础模板
  const [canvasId, setCanvasId] = useState('landscape-1080p');
  const [subs, setSubs] = useState([]);
  const [duration, setDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const previewRef = React.useRef(null);
  const previewTime = 2; // 预览停在第 2 秒，若有字幕则取一句

  const fxPreset = fxPresetId ? FX_BY_ID[fxPresetId] : null;
  const preset = fxPreset
    ? { id: fxPreset.id, name: fxPreset.name, style: fxToStyle(fxPreset) }
    : (BUILTIN_TEMPLATES.find(t => t.id === presetId) || BUILTIN_TEMPLATES[0]);
  const canvasPreset = CANVAS_PRESETS.find(c => c.id === canvasId) || CANVAS_PRESETS[0];
  const previewProject = { style: preset.style, settings: { canvas: { ...canvasPreset } }, subtitles: subs.length ? subs : [
    { start: 0, end: 5, text: '让每一句字幕都恰到好处' }
  ] };

  useEffect(() => {
    const c = previewRef.current;
    if (c) drawSubtitleCanvas(c, previewProject, previewTime);
  }, [presetId, canvasId, subs]);

  useEffect(() => {
    const first = BUILTIN_TEMPLATES.find(t => t.mode === mainMode);
    if (first) setPresetId(first.id);
    // 切模式后：若已选花字模板不属于新模式可用分类，退回基础模板
    const allowed = fxAllowedForMode(mainMode);
    setFxPresetId(cur => (cur && !allowed.includes(FX_BY_ID[cur]?.cat)) ? '' : cur);
  }, [mainMode]);

  const SUB_FILE_RE = /\.(ass|ssa|srt|vtt|json|lrc|ksc|ttml|dfxp|imsc|xml|txt|sbv|smi|sub|scc|edl|fcpxml)$/i;
  const pickMaterial = async (f) => {
    if (!f) { setMediaFile(null); setMediaUrl(''); setLyricFile(null); setSubs([]); setDuration(0); setError(''); return; }
    if (!name) setName(f.name.replace(/\.[^.]+$/, ''));
    setError('');
    if (!SUB_FILE_RE.test(f.name)) {
      // 音视频：原媒体路径（AI 打点 + 烧录用）
      setMediaFile(f); setLyricFile(null);
      if (mediaUrl) URL.revokeObjectURL(mediaUrl);
      setMediaUrl(URL.createObjectURL(f));
      return;
    }
    // 字幕文件：即时解析，带入步骤②
    setMediaFile(null); setLyricFile(f);
    try {
      const txt = await f.text();
      let lines = [];
      const parseAny = window.ABS?.Formats?.parseAny;
      if (parseAny) lines = parseAny(f.name, txt) || [];
      if (!lines.length) lines = parseSubtitleText(txt, 0);
      setSubs(lines);
      setDuration(Math.max(0, ...lines.map(l => l.end), 0));
      setLyricMode('file');
    } catch (err) { setError('字幕文件解析失败：' + (err.message || err)); }
  };

  const probeDuration = (file) => new Promise(resolve => {
    const el = document.createElement(file.type.startsWith('video') ? 'video' : 'audio');
    el.preload = 'metadata'; el.onloadedmetadata = () => resolve(isFinite(el.duration) ? el.duration : 0);
    el.onerror = () => resolve(0); el.src = URL.createObjectURL(file);
  });

  const doASR = async () => {
    if (!mediaFile) { setError('请先在步骤①选择音频或视频'); return false; }
    setBusy(true); setError('');
    try {
      const data = await api.transcribe(mediaFile, asrLang);
      const lines = wordsToSubtitles(data.words, data.duration);
      setSubs(lines); setDuration(data.duration || 0);
      // 上传素材到后端供视频烧录（失败不阻断向导）
      try { const up = await api.uploadMedia(mediaFile); setMediaId(up.id); } catch (e) {}
      return true;
    } catch (e) { setError(e.message || String(e)); return false; }
    finally { setBusy(false); }
  };

  const doText = async () => {
    const txt = lyricFile ? await lyricFile.text() : lyricText;
    let lines = [];
    // 优先用系统统一解析器（与导出端同源）：ASS/SSA/SRT/VTT/LRC/KSC/TTML/词级JSON 都能回导，
    // 且能还原卡拉OK \k 与词级 words 的 syllables 时间戳。文件名带扩展名可精确分派，粘贴文本走内容嗅探。
    try {
      const parseAny = window.ABS?.Formats?.parseAny;
      if (parseAny) lines = parseAny(lyricFile ? lyricFile.name : 'pasted.txt', txt) || [];
    } catch (e) { /* 统一解析失败则降级到简化版 */ }
    // 兜底：纯文本按行铺开 / SRT / VTT / LRC（统一解析器的 SRT 兜底对纯文本返回空）
    if (!lines.length) lines = parseSubtitleText(txt, duration);
    if (!lines.length) { setError('没有解析出字幕，请检查内容'); return false; }
    setSubs(lines);
    if (!duration) setDuration(Math.max(...lines.map(l => l.end), 5));
    return true;
  };

  const next = async () => {
    setError('');
    if (step === 0) {
      if (mediaFile) setDuration(await probeDuration(mediaFile));
      else if (lyricFile && subs.length) setLyricMode('file'); // 字幕文件已在步骤①解析好，带入步骤②
      else setLyricMode(m => m === 'asr' ? 'text' : m);        // 无素材：手动粘贴起步，不走 ASR
      setStep(1); return;
    }
    if (step === 1) {
      const ok = lyricMode === 'asr' ? await doASR() : await doText();
      if (ok) setStep(2);
      return;
    }
    if (step === 2) { setStep(3); return; }
  };

  const finish = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      let mid = mediaId;
      if (mediaFile && !mid) { const up = await api.uploadMedia(mediaFile); mid = up.id; }
      const p = {
        version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
        name: name || '未命名工程', mode: mainMode, templateId: preset.id,
        createdAt: Date.now(), updatedAt: Date.now(), duration,
        media: mediaFile ? { name: mediaFile.name, fileName: mediaFile.name, duration, type: mediaFile.type, mediaId: mid } : {},
        settings: { fps: 30, resolution: canvasRes(canvasPreset), canvas: { ...canvasPreset }, safeArea: 90, gapHold: true, maxLines: 2 },
        style: preset.style, subtitles: subs, selectedId: null
      };
      await createProject(p);   // 等待落盘 + 跳转完成，避免竞态与吞错
    } catch (e) { setError('创建工程失败：' + (e.message || e)); setBusy(false); }
  };

  const STEPS = ['素材导入', '字幕来源', '风格样式', '开始创作'];
  return (
    <div className="page">
      <div className="page-head"><h2>新建项目</h2><p>四步完成：素材 → 字幕 → 风格 → 创作</p></div>
      <ModeTabs active={mainMode} onSelect={(m) => m.id === 'live' ? go('/live') : setMainMode(m.id)} />
      <div className="wizard-steps">
        {STEPS.map((s, i) => <div key={s} className={'wstep ' + (i === step ? 'on' : '') + (i < step ? 'done' : '')}>
          <span className="wstep-n">{i < step ? '✓' : i + 1}</span><span>{s}</span>
        </div>)}
      </div>
      <div className="panel wizard-panel">
        {step === 0 && <>
          <h3 className="wtitle">① 导入素材</h3>
          <p className="wdesc">音视频用于自动打点，字幕文件直接解析导入（系统导出的格式都能回导）。文件在本机处理，不会上传外网。</p>
          <label className="field"><span>工程名称</span><input value={name} onChange={e => setName(e.target.value)} placeholder="输入工程名称" /></label>
          <label className="field"><span>音频 / 视频 / ASS / SRT / VTT / JSON / LRC / KSC / TTML 文件</span>
            <input type="file" accept="audio/*,video/*,.ass,.ssa,.srt,.vtt,.json,.lrc,.ksc,.ttml,.dfxp,.imsc,.xml,.txt,.sbv,.smi,.sub,.scc,.edl,.fcpxml" onChange={e => pickMaterial(e.target.files[0] || null)} />
          </label>
          <div className="field"><span>画布规格（竖屏短视频 / 横屏影视 / 方屏社交）</span>
            <div className="style-grid">
              {CANVAS_PRESETS.map(c => <button type="button" key={c.id}
                className={'style-card ' + (canvasId === c.id ? 'on' : '')}
                onClick={() => setCanvasId(c.id)}>
                <b>{c.name}</b><small>{c.w}×{c.h}</small>
              </button>)}
            </div>
          </div>
          {mediaFile && <div className="alert ok">已选择媒体：{mediaFile.name}（{(mediaFile.size / 1048576).toFixed(1)} MB）</div>}
          {lyricFile && <div className="alert ok">已解析字幕：{lyricFile.name} · {subs.length} 行（完成时间 {(Math.max(0, ...subs.map(s => s.end)) || 0).toFixed(1)}s）</div>}
        </>}

        {step === 1 && <>
          <h3 className="wtitle">② 字幕来源</h3>
          <p className="wdesc">用本机 AI 从素材识别，或粘贴/导入现成字幕。</p>
          <label className="field"><span>来源方式</span>
            <select value={lyricMode} onChange={e => setLyricMode(e.target.value)}>
              <option value="asr">AI 语音识别（本机 GPU/CPU）</option>
              <option value="text">粘贴文本 / 字幕</option>
              <option value="file">导入字幕文件（ASS/SRT/VTT/LRC/KSC/TTML/词级JSON/TXT）</option>
            </select>
          </label>
          {lyricMode === 'asr' && <>
            <label className="field"><span>识别语言</span>
              <select value={asrLang} onChange={e => setAsrLang(e.target.value)}>
                <option value="auto">自动检测</option><option value="zh">中文</option>
                <option value="en">英文</option><option value="ja">日文</option><option value="ko">韩文</option>
              </select>
            </label>
            <div className="hint-block">点击"识别并继续"后，本机工作站会用 faster-whisper 生成词级时间戳并自动切句。</div>
          </>}
          {lyricMode === 'text' && <label className="field"><span>文本 / 字幕（每行一句，或粘贴 SRT / VTT / ASS / LRC / TTML 内容）</span>
            <textarea value={lyricText} onChange={e => setLyricText(e.target.value)} rows={8} placeholder={'第一行文本\n第二行文本\n\n或粘贴 SRT：\n00:00:00,000 --> 00:00:03,000\n字幕内容\n\n也支持粘贴 ASS / VTT / LRC / TTML 全文'} />
          </label>}
          {lyricMode === 'file' && <label className="field"><span>字幕文件（系统导出的格式都能回导，含 ASS 卡拉OK 与词级时间戳）</span>
            <input type="file" accept=".srt,.vtt,.ass,.ssa,.lrc,.ksc,.ttml,.dfxp,.imsc,.xml,.json,.txt,.sbv,.smi,.sub,.scc,.edl,.fcpxml" onChange={async e => {
              const f = e.target.files[0] || null;
              setLyricFile(f); setError('');
              if (!f) { setSubs([]); return; }
              try {
                const txt = await f.text();
                let lines = [];
                try { lines = await api.parseSubtitle(f.name, txt, 30); } catch (err) { /* 离线降级 */ }
                if (!lines.length) {
                  const parseAny = window.ABS?.Formats?.parseAny;
                  if (parseAny) lines = parseAny(f.name, txt) || [];
                }
                if (!lines.length) lines = parseSubtitleText(txt, duration);
                setSubs(lines);
                if (!duration) setDuration(Math.max(0, ...lines.map(l => l.end), 0));
              } catch (err) { setError('字幕文件解析失败：' + (err.message || err)); }
            }} />
            <small className="field-hint">支持 ASS / SSA / SRT / VTT / LRC / KSC / TTML / 词级 JSON / SCC / EDL / FCPXML / TXT 等；系统导出的字幕格式都能回导，卡拉OK逐字与词级时间戳完整还原。</small>
            {lyricFile && subs.length > 0 && <div className="alert ok" style={{ marginTop: 8 }}>已加载：{lyricFile.name} · {subs.length} 行</div>}
          </label>}
        </>}

        {step === 2 && <>
          <h3 className="wtitle">③ 风格样式</h3>
          <p className="wdesc">选择字幕模板或花字特效，实时预览会按你选的画布比例显示，并写入工程供编辑器与导出共用。</p>
          <div className="wiz-style-tabs">
            <button className={!fxPresetId ? 'on' : ''} onClick={() => setFxPresetId('')}>基础模板</button>
            <button className={fxPresetId ? 'on' : ''} onClick={() => {
              if (!fxPresetId) { const first = FX_TEMPLATES.find(t => t.cat === fxDefaultCat(mainMode)); setFxPresetId(first ? first.id : FX_TEMPLATES[0].id); }
            }}>✦ 花字 / 特效库</button>
          </div>
          {!fxPresetId
            ? <div className="style-grid">
                {BUILTIN_TEMPLATES.filter(t => t.mode === mainMode).map(t => <button key={t.id} className={'style-card ' + (presetId === t.id ? 'on' : '')}
                  onClick={() => setPresetId(t.id)}>
                  <b>{t.name}</b><small>{t.desc}</small>
                </button>)}
              </div>
            : <FxLibrary mode={mainMode} activeId={fxPresetId} onApply={(t) => setFxPresetId(t.id)} />}
          <div className="preview-wrap wizard-preview"><canvas ref={previewRef} className="preview" style={{ aspectRatio: canvasPreset.w / canvasPreset.h, maxHeight: 320 }}></canvas></div>
        </>}

        {step === 3 && <>
          <h3 className="wtitle">④ 开始创作</h3>
          <div className="summary">
            <div><span>工程名称</span><b>{name || '未命名工程'}</b></div>
            <div><span>素材</span><b>{mediaFile?.name || '无'}</b></div>
            <div><span>字幕行数</span><b>{subs.length} 行</b></div>
            <div><span>时长</span><b>{formatDur(duration)}</b></div>
            <div><span>模式</span><b>{MODES.find(m => m.id === mainMode)?.name.replace('模式', '')}</b></div>
            <div><span>画布</span><b>{canvasPreset.name}</b></div>
            <div><span>模板</span><b>{preset.name}</b></div>
          </div>
          <div className="hint-block">点击"创建并进入编辑器"后，工程会真实保存到本机后端工程库（不是下载到磁盘）。</div>
        </>}

        {error && <div className="alert err">{error}</div>}
        <div className="wizard-actions">
          {step > 0 && <button className="btn" onClick={() => setStep(s => s - 1)}>← 上一步</button>}
          {step < 3
            ? <button className="btn primary" onClick={next} disabled={busy}>{busy ? '识别中…' : '下一步 →'}</button>
            : <button className="btn primary" onClick={finish}>创建并进入编辑器 →</button>}
        </div>
      </div>
    </div>
  );
}

/* ============ 实时直播字幕工作台 ============ */
function LiveStudio() {
  const { go, createProject, health } = useContext(AppCtx);
  const [sessionId, setSessionId] = useState(() =>
    sessionStorage.getItem('abusub.live.session') || ('live-' + Date.now().toString(36)));
  const [token, setToken] = useState('');
  const [language, setLanguage] = useState('auto');
  const [latency, setLatency] = useState(0.8);
  const [presetId, setPresetId] = useState('live-caption');
  const [running, setRunning] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [partial, setPartial] = useState(null);
  const [subs, setSubs] = useState([]);
  const [level, setLevel] = useState(0);
  const [engine, setEngine] = useState('');
  const [device, setDevice] = useState('');
  const [liveError, setLiveError] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [liveLeftTab, setLiveLeftTab] = useState('subs');   // 直播左栏：字幕 / 会话
  const [duration, setDuration] = useState(0);
  const [liveHotwords, setLiveHotwords] = useState('');
  const [liveModel, setLiveModel] = useState('');
  const [liveModels, setLiveModels] = useState([]);
  const wsRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const sourceRef = useRef(null);
  const procRef = useRef(null);
  const canvasRef = useRef(null);
  const preset = BUILTIN_TEMPLATES.find(t => t.id === presetId) || BUILTIN_TEMPLATES.find(t => t.mode === 'live');
  const st = preset.style;

  const obsUrl = useMemoObsUrl(sessionId, st);

  useEffect(() => {
    sessionStorage.setItem('abusub.live.session', sessionId);
    let alive = true;
    api.config().then(c => { if (alive) { setToken(c.token || ''); setLiveHotwords(c.hotwords || ''); } }).catch(() => {});
    api.asrModels().then(r => { if (alive) setLiveModels((r.models || []).filter(m => m.available).map(m => m.key)); }).catch(() => {});
    api.createLiveSession({ id: sessionId, language, latency }).catch(() => {});
    api.liveSessions().then(list => { if (alive) setSessions(list); }).catch(() => {});
    return () => { alive = false; };
  }, [sessionId]);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    let reconnect = null;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(proto + '//' + location.host + '/ws/live?session=' +
        encodeURIComponent(sessionId) + '&role=host&token=' + encodeURIComponent(token));
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === 'hello') {
          setSubs(Array.isArray(m.subtitles) ? m.subtitles : []);
          setRunning(!!m.running);
        } else if (m.type === 'partial') {
          setPartial(m.text ? m : null);
        } else if (m.type === 'final') {
          setSubs(Array.isArray(m.subtitles) ? m.subtitles : []);
          setPartial(null);
        } else if (m.type === 'reset') {
          setSubs([]); setPartial(null); setDuration(0);
        } else if (m.type === 'status') {
          setRunning(!!m.running);
          setEngine(m.engine || '');
          setDevice(m.device || '');
          setLiveError(m.error || '');
          if (typeof m.duration === 'number') setDuration(m.duration);
        } else if (m.type === 'level') {
          setLevel(Number(m.rms) || 0);
        }
      };
      ws.onclose = () => {
        wsRef.current = null;
        if (alive) reconnect = setTimeout(connect, 1200);
      };
    };
    connect();
    return () => {
      alive = false;
      clearTimeout(reconnect);
      if (wsRef.current) wsRef.current.close();
    };
  }, [token, sessionId]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    let list = partial && partial.text
      ? [{ id: 'live-partial', start: 0, end: 10, text: partial.text,
           syllables: (partial.words || []).map(w => ({ text: w.text, start: w.start, end: w.end })) }]
      : subs.slice(-1);
    if (!list.length) list = [{ id: 'live-idle', start: 0, end: 10, text: '等待实时字幕…' }];
    const t = partial && partial.text ? 5 : (list.length ? (Number(list[0].start) + Number(list[0].end)) / 2 : 0);
    drawSubtitleCanvas(c, { style: st, subtitles: list }, t);
  }, [partial, subs, st]);

  useEffect(() => () => stopAudio(), []);

  const send = (obj) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  function stopAudio() {
    try { if (procRef.current) procRef.current.onaudioprocess = null; } catch (e) {}
    try { if (sourceRef.current && procRef.current) sourceRef.current.disconnect(procRef.current); } catch (e) {}
    try { if (procRef.current) procRef.current.disconnect(); } catch (e) {}
    try { if (streamRef.current) streamRef.current.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (audioCtxRef.current) audioCtxRef.current.close(); } catch (e) {}
    streamRef.current = null; audioCtxRef.current = null; sourceRef.current = null; procRef.current = null;
  }

  const start = async () => {
    setError('');
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) { setError('后端实时服务尚未连接，请稍候'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('当前浏览器不支持麦克风采集'); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
      });
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC();
      if (ac.state === 'suspended') await ac.resume();
      const source = ac.createMediaStreamSource(stream);
      const proc = ac.createScriptProcessor(2048, 1, 1);
      const ratio = ac.sampleRate / 16000;
      proc.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        const outLen = Math.max(1, Math.floor(input.length / ratio));
        const pcm = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const a = Math.floor(i * ratio), b = Math.min(input.length, Math.floor((i + 1) * ratio));
          let sum = 0;
          for (let j = a; j < b; j++) sum += input[j];
          const v = (b > a ? sum / (b - a) : 0) * 32767;
          pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v)));
        }
        const live = wsRef.current;
        if (live && live.readyState === WebSocket.OPEN) live.send(pcm.buffer);
      };
      source.connect(proc);
      proc.connect(ac.destination);
      streamRef.current = stream; audioCtxRef.current = ac; sourceRef.current = source; procRef.current = proc;
      send({ type: 'start', language, latency, style: st, hotwords: liveHotwords, model: liveModel || undefined });
      setMicOn(true);
      setRunning(true);
    } catch (e) {
      setError('麦克风启动失败：' + (e.message || String(e)));
    }
  };

  const stop = () => {
    send({ type: 'stop' });
    stopAudio();
    setMicOn(false);
    setRunning(false);
    setPartial(null);
    setLevel(0);
  };

  const reset = () => {
    send({ type: 'reset' });
    setSubs([]); setPartial(null); setDuration(0);
  };

  const applyConfig = (patch) => {
    if (patch.language) setLanguage(patch.language);
    if (patch.latency != null) setLatency(patch.latency);
    send({ type: 'config', language: patch.language || language,
           latency: patch.latency != null ? patch.latency : latency, style: st });
  };

  const copyObs = async () => {
    try {
      await navigator.clipboard.writeText(obsUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      setError('复制失败，请手动选中地址复制');
    }
  };

  const downloadSrt = () => {
    const text = subs.map((s, i) => [
      String(i + 1),
      fmt(s.start).replace('.', ',') + ' --> ' + fmt(s.end).replace('.', ','),
      String(s.text || ''), ''
    ].join('\n')).join('\n');
    if (!text) { setError('还没有可导出的字幕'); return; }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = sessionId + '.srt'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const saveProject = async () => {
    if (!subs.length) { setError('还没有字幕可保存'); return; }
    setError('');
    try {
      const p = await api.saveLiveProject({ id: sessionId, name: sessionId, style: st });
      await createProject(p);
    } catch (e) { setError('保存失败：' + (e.message || String(e))); }
  };

  const switchSession = (id) => {
    if (micOn) stop();
    setSessionId(id);
    setSubs([]); setPartial(null);
  };

  const frameProject = { name: '实时直播 · ' + sessionId, subtitles: subs,
    duration: Math.max(duration, ...subs.map(s => s.end || 0)), settings: { fps: 30, resolution: '1280x720' } };
  const left = <div className="studio-panel">
    <div className="studio-panel-head"><b>会话 / 字幕记录</b><span className={'studio-live-tag ' + (running ? 'on' : '')}>{running ? 'LIVE' : 'IDLE'}</span></div>
    <div className="studio-tabs">
      <button className={liveLeftTab === 'subs' ? 'on' : ''} onClick={() => setLiveLeftTab('subs')}>字幕</button>
      <button className={liveLeftTab === 'sessions' ? 'on' : ''} onClick={() => setLiveLeftTab('sessions')}>会话</button>
    </div>
    {liveLeftTab === 'sessions' && <div className="studio-live-sessions">
      {sessions.slice(0, 8).map(s => <button key={s.id}
        className={'studio-session ' + (s.id === sessionId ? 'on' : '')}
        onClick={() => switchSession(s.id)}><b>{s.id}</b><small>{s.subtitleCount} 行 · {formatDur(s.duration || 0)}</small></button>)}
      {!sessions.length && <div className="studio-empty">暂无历史会话</div>}
    </div>}
    {liveLeftTab === 'subs' && <div className="studio-sub-list">
      {partial && partial.text && <div className="studio-sub partial"><span className="studio-sub-no">●</span><span className="studio-sub-text">{partial.text}</span></div>}
      {subs.slice().reverse().map((s, i) => <div key={s.id} className="studio-sub">
        <span className="studio-sub-no">{String(subs.length - i).padStart(2, '0')}</span>
        <span className="studio-sub-tc">{fmt(s.start)} → {fmt(s.end)}</span>
        <span className="studio-sub-text">{s.text}</span>
      </div>)}
      {!subs.length && !partial && <div className="studio-empty">开始麦克风后，识别结果会实时出现在这里</div>}
    </div>}
  </div>;

  const center = <div className="stage">
    <div className="stage-live-bar">
      <label><span>会话</span><input value={sessionId} onChange={e => setSessionId(e.target.value)} /></label>
      <label><span>语言</span><select value={language} onChange={e => applyConfig({ language: e.target.value })}>
        <option value="auto">自动检测</option><option value="zh">中文</option><option value="en">英文</option><option value="ja">日文</option><option value="ko">韩文</option>
      </select></label>
      <label><span>延迟 {latency.toFixed(1)}s</span><input type="range" min="0.2" max="2" step="0.1" value={latency} onChange={e => applyConfig({ latency: parseFloat(e.target.value) })} /></label>
      <button className="studio-action primary" onClick={micOn ? stop : start}>{micOn ? '■ 停止' : '● 开始麦克风'}</button>
      <button className="studio-action" onClick={reset}>清空</button>
    </div>
    {error && <div className="alert err">{error}</div>}
    {liveError && <div className="alert err">识别引擎：{liveError}</div>}
    <div className="stage-canvas">
      <canvas ref={canvasRef} className="stage-preview"></canvas>
      <div className="stage-safe"><i></i><i></i><i></i><i></i></div>
      <div className="stage-badge">实时预览 · {device ? device.toUpperCase() : health?.gpu || 'CPU'}</div>
    </div>
    <div className="stage-meter"><span>输入电平</span><div className="meter-track"><i style={{ width: Math.round(level * 100) + '%' }} /></div>
      <span className="stage-tc">{running ? '● 直播中' : '○ 待机'} · {engine || 'faster-whisper'}</span></div>
  </div>;

  const right = <div className="studio-panel">
    <div className="studio-panel-head"><b>OBS 输出</b></div>
    <div className="studio-field"><span>浏览器源地址</span><div className="studio-obs-url">{obsUrl}</div></div>
    <button className="studio-wide" onClick={copyObs}>{copied ? '✓ 已复制' : '复制 OBS 地址'}</button>
    <a className="studio-wide" href={obsUrl} target="_blank" rel="noreferrer">打开透明输出</a>
    <div className="studio-field"><span>字幕风格</span><div className="studio-preset-row">
      {BUILTIN_TEMPLATES.filter(t => t.mode === 'live').map(t => <button key={t.id} className={presetId === t.id ? 'on' : ''} onClick={() => setPresetId(t.id)}>{t.name}</button>)}
    </div></div>
    <div className="studio-field"><span>识别模型</span>
      <select value={liveModel} onChange={e => { setLiveModel(e.target.value); send({ type: 'config', language, latency, style: st, model: e.target.value, hotwords: liveHotwords }); }}>
        <option value="">跟随全局设置</option>
        {liveModels.map(k => <option key={k} value={k}>{k}</option>)}
      </select>
    </div>
    <div className="studio-field"><span>热词表（提升专名识别）</span>
      <input value={liveHotwords} onChange={e => setLiveHotwords(e.target.value)}
        placeholder="空格分隔的专有名词" />
      <button className="studio-wide" onClick={() => send({ type: 'config', language, latency, style: st, hotwords: liveHotwords, model: liveModel })}>应用热词</button>
    </div>
    <div className="studio-field"><span>同时在线会话</span><b>{sessions.length} 个</b></div>
    <div className="studio-field"><span>语言</span><b>{language === 'auto' ? '自动检测' : language.toUpperCase()}</b></div>
    <div className="studio-field"><span>延迟</span><b>{latency.toFixed(1)}s</b></div>
    <div className="studio-field"><span>已识别</span><b>{formatDur(duration)}</b></div>
    <div className="studio-field"><span>字幕行</span><b>{subs.length}</b></div>
    <button className="studio-wide" onClick={downloadSrt}>⇩ 下载 SRT</button>
    <button className="studio-wide primary" onClick={saveProject}>保存为工程</button>
  </div>;

  return <StudioFrame project={frameProject} dirty={false} mode="live" go={go} health={health}
    left={left} right={right}
    bottom={<Timeline subtitles={subs} time={Math.max(0, duration - 2)} duration={Math.max(duration, 10)} live onSeek={() => {}} />}>
    {center}
  </StudioFrame>;
}

function useMemoObsUrl(sessionId, st) {
  const p = new URLSearchParams({
    session: sessionId,
    size: String(st.fontSize || 60),
    family: normalizeFont(st.fontFamily),
    weight: st.fontWeight || 'bold',
    color: st.primary || '#ffffff',
    active: st.secondary || '#35c8ff',
    outline: st.outline && st.outline !== 'transparent' ? st.outline : '#000000',
    outlineWidth: String(st.outlineWidth || 0),
    marginV: '90',
    maxLines: String(st.maxLines || 2),
    glow: st.karaokeMode === 'glow' ? '1' : '0'
  });
  return location.origin + '/live-overlay.html?' + p.toString();
}

function SimplePage({ title, children }) {
  return <div className="page"><div className="page-head"><h2>{title}</h2></div><div className="panel">{children}</div></div>;
}

// 帮助中心：站内说明，内容只写真实存在的功能，不编造
const HELP_SECTIONS = [
  { id: 'start', no: '01', title: '快速上手', desc: '从素材到成片的四步主线',
    points: [
      ['新建项目', '四步向导：导入素材 → 选择字幕来源（AI 识别 / 粘贴文本 / 导入字幕文件）→ 风格样式 → 开始创作。'],
      ['自动打轴', '在编辑器「文本」里粘贴歌词/字幕，点「⚡ 自动打轴」用已挂载音频强制对齐出每行、每字的时间。逐字时间由音频对齐生成，不需手打。'],
      ['精修与质检', '逐词编辑器微调单字时间，时间校准做整体偏移/两点/多点纠偏，快速质检边看边定位问题。'],
      ['导出', '导出中心生成烧录字幕 / 绿幕 / 透明 MOV / 纯色背景 MP4 及 SRT·ASS 等字幕文件。'],
    ]},
  { id: 'menu', no: '02', title: '菜单分工', desc: '顶栏六个菜单各管什么',
    points: [
      ['文件', '工程生命周期：新建、打开、导入、保存/另存、工程设置、导出、关闭。'],
      ['编辑', '内容改动：撤销/重做、剪切复制粘贴、字幕行增删合并拆分、查找替换、轨道结构。'],
      ['视图', '工作区呈现：恢复默认布局、全屏预览、轨道与贴纸面板。'],
      ['工具', '当前工程加工：自动打轴、时间校准、逐词编辑器、快速质检，以及独立的识别/翻译/审阅流程。'],
      ['工作区', '系统运维与输出：系统诊断、任务中心、数据备份、输出窗口。'],
      ['帮助', '排障与说明：使用帮助、键盘快捷键、关于。'],
    ]},
  { id: 'format', no: '03', title: '格式支持', desc: '导入可回读，导出可互认',
    points: [
      ['字幕导入', 'SRT / VTT / ASS / SSA / LRC / KSC / TTML / SBV / SAMI / MicroDVD / SubViewer / SCC / EDL / FCPXML / JSON / TXT 等，保留原时间码与逐字时间戳。'],
      ['字幕导出', 'ASS / SRT 等文本字幕，以及烧录 MP4、绿幕 MP4、透明 MOV、纯色背景 MP4。'],
      ['闭环', '本系统导出的字幕可由本系统原样回读（格式引擎 parse 为单一真源）。'],
    ]},
  { id: 'faq', no: '04', title: '常见问题', desc: '本地工作站的几个关键点',
    points: [
      ['草稿与正式工程', '侧栏「字幕编辑器」和「新建」先建草稿（内存 + 浏览器会话），点保存才落盘进工程库；未保存不会算正式工程。'],
      ['字体跨机一致', '改用「内置字体」组的思源字体随工程走；本机字体换电脑可能回退。未安装字体会给出提示。'],
      ['预览与导出一致', '预览、所见即所得画布与 MP4 导出共用同一份工程数据和安全区/画布规格。'],
      ['数据安全', '工程保存在本机后端；备份/恢复在导出中心，恢复前会自动再留一份前置备份。'],
    ]},
];
function HelpCenter({ go }) {
  const jump = (id) => { const el = document.getElementById('help-' + id); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  return <div className="page help-page">
    <div className="page-head"><h2>帮助中心</h2><p>AbuSubtitle 工业级字幕工作站 v2.1 · 本机 GPU 推理 · 工程保存在本机</p></div>
    <div className="help-hero panel">
      <div className="help-hero-title">把文本变成有时间的字幕，再送到画面上。</div>
      <div className="help-hero-sub">下面是从零到成片的路径与菜单说明。需要逐键对照？看键盘快捷键。</div>
      <div className="help-hero-actions">
        <button onClick={() => jump('start')}>快速上手</button>
        <button onClick={() => go('/about')}>关于本系统</button>
      </div>
    </div>
    <div className="help-quick panel">
      {HELP_SECTIONS.map(s => <button key={s.id} onClick={() => jump(s.id)}><b>{s.no}</b><span>{s.title}</span><small>{s.desc}</small></button>)}
    </div>
    {HELP_SECTIONS.map(s => <section key={s.id} id={'help-' + s.id} className="help-section panel">
      <div className="help-section-head"><span>{s.no}</span><h3>{s.title}</h3><small>{s.desc}</small></div>
      <div className="help-points">
        {s.points.map(([k, v]) => <div className="help-point" key={k}><b>{k}</b><span>{v}</span></div>)}
      </div>
    </section>)}
    <div className="help-foot panel">
      <span>还没找到答案？到「工作区 → 系统诊断」跑一次链路自检，必要时展开运行日志。</span>
      <button onClick={() => go('/editor')}>打开字幕编辑器</button>
    </div>
  </div>;
}

// 关于页：沿用帮助中心版式，承载产品简介与本机版本明细
function AboutPage({ go }) {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    Promise.all([api.health(), api.config()])
      .then(([h, c]) => setInfo({ ...h, ...c }))
      .catch(e => setInfo({ error: e.message }));
  }, []);
  const rows = [
    ['应用版本', 'AbuSubtitle 工业级字幕工作站 v2.1'],
    ['服务标识', info?.service || 'AbuSubtitleStation'],
    ['构建号', info?.build || '—'],
    ['推理模式', info?.engineMode || info?.asrMode || '—'],
    ['推理设备', info?.gpu === 'cuda' ? 'GPU (CUDA)' : (info?.gpu || '—')],
    ['引擎状态', info?.engine || '—'],
  ];
  return <div className="page help-page">
    <div className="page-head"><h2>关于 AbuSubtitle</h2><p>工业级字幕工作站 · 本机离线推理 · 工程保存在本机</p></div>
    <div className="help-hero panel">
      <div className="help-hero-title">把文本变成有时间的字幕，再送到画面上。</div>
      <div className="help-hero-sub">AbuSubtitle 工业级字幕工作站 v2.1 · React 前端 + Python 后端 + GPU 推理。工程保存在本机后端，AI 识别走本机 GPU。</div>
      <div className="help-hero-actions">
        <button onClick={() => go('/help')}>使用帮助</button>
        <button onClick={() => go('/editor')}>打开字幕编辑器</button>
      </div>
    </div>
    <section className="help-section panel">
      <div className="help-section-head"><span>01</span><h3>版本与运行环境</h3><small>当前本机实例</small></div>
      <div className="help-points">
        {rows.map(([k, v]) => <div className="help-point" key={k}><b>{k}</b><span className="about-val">{v}</span></div>)}
      </div>
    </section>
    <div className="help-foot panel">
      <span>{info?.error ? '读取版本信息失败：' + info.error : '以上信息来自本机后端实时接口。'}</span>
      <button onClick={() => go('/help')}>帮助中心</button>
    </div>
  </div>;
}

/* ============ 根组件 ============ */
function Root() {
  const [route, go] = useHashRoute();
  const [health, setHealth] = useState(null);
  const [staleBuild, setStaleBuild] = useState(false); // 服务端已更新（build 指纹变化）提示刷新
  const [collapsed, setCollapsed] = useState(false);
  const [project, setProject] = useState(null);
  const [isDraft, setIsDraft] = useState(false);   // 当前工程是否为未保存草稿（只在内存/sessionStorage，不进工程库）
  const [customTemplates, setCustomTemplates] = useState([]);
  const projectRef = useRef(null);
  projectRef.current = project;   // 始终指向最新工程，避免 saveCurrent 闭包捕获旧状态
  const draftRef = useRef(false);
  draftRef.current = isDraft;

  useEffect(() => { api.health().then(setHealth).catch(() => setHealth({ ok: false, gpu: 'unknown' })); }, []);
  // build 指纹自检：页面加载时记录服务端注入的 build，定时核对；服务重启/前端重建后提示刷新，
  // 避免 SPA 长时间不刷新仍使用旧 bundle。仅在指纹真变化时提示一次，不打扰日常使用。
  useEffect(() => {
    const meta = document.querySelector('meta[name="abs-build"]');
    const initial = meta ? meta.getAttribute('content') : null;
    if (!initial) return;
    let stopped = false;
    const check = () => {
      if (stopped) return;
      api.health().then(h => { if (h && h.build && h.build !== initial) setStaleBuild(true); }).catch(() => {});
    };
    const timer = setInterval(check, 60000);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
  // 弹窗可拖动：按住标题栏移动位置，关闭按钮不触发；偏移记在 dataset，重开弹窗自动归零
  useEffect(() => {
    const onDown = (e) => {
      const head = e.target && e.target.closest && e.target.closest('.wysiwyg-head');
      if (!head || (e.target.closest && e.target.closest('button'))) return;
      const box = head.parentElement;
      if (!box || !/(^|-)box$/.test(String(box.className || ''))) return;
      const sx = e.clientX, sy = e.clientY;
      const ox = parseFloat(box.dataset.dx || '0'), oy = parseFloat(box.dataset.dy || '0');
      head.style.cursor = 'grabbing';
      const move = (ev) => {
        const dx = ox + ev.clientX - sx, dy = oy + ev.clientY - sy;
        box.style.left = dx + 'px'; box.style.top = dy + 'px';
        box.dataset.dx = String(dx); box.dataset.dy = String(dy);
      };
      const up = () => {
        head.style.cursor = '';
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      e.preventDefault();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);
  const refreshTemplates = useCallback(() => { api.templates().then(setCustomTemplates).catch(() => {}); }, []);
  useEffect(() => { refreshTemplates(); }, [refreshTemplates]);
  const saveTemplate = useCallback(async (tpl) => { const list = await api.saveTemplate(tpl); setCustomTemplates(list); }, []);

  // 多轨默认开启：所有工程（含旧工程）统一补齐 multiTrack/tracks，并确保默认有「主字幕 + 辅字幕」两条轨
  const withMultiTrack = useCallback((proj) => ensureDefaultTracks(proj), []);
  // 离开草稿前的统一确认：任何会丢弃当前草稿的操作都先问一句
  const confirmDiscardDraft = useCallback(() => {
    if (!draftRef.current) return true;
    return window.confirm('当前是未保存草稿，继续将丢弃草稿（不会保存到工程库）。确定继续吗？');
  }, []);
  const openProject = useCallback(async (id) => {
    if (!confirmDiscardDraft()) return;
    const full = withMultiTrack(await api.getProject(id));
    setProject(full);
    setIsDraft(false);                       // 打开的是正式工程，退出草稿态
    sessionStorage.removeItem('abusub.draft');
    sessionStorage.removeItem('abusub.closed');
    sessionStorage.setItem('abusub.current', id);
  }, [withMultiTrack, confirmDiscardDraft]);
  // 显式保存：草稿此时才真正落盘、转为正式工程；正式工程正常覆盖保存
  const saveCurrent = useCallback(async () => {
    const latest = projectRef.current;
    if (!latest) return;
    await api.saveProject(latest);
    if (draftRef.current) {
      setIsDraft(false);
      sessionStorage.removeItem('abusub.draft');
    }
    sessionStorage.setItem('abusub.current', latest.id);
  }, []);
  // 丢弃当前草稿（不落盘）
  const discardDraft = useCallback(() => {
    setIsDraft(false);
    sessionStorage.removeItem('abusub.draft');
  }, []);
  // 新建草稿：只放内存 + sessionStorage，不写后端、不进工程库；显式保存后才成为正式工程
  const createDraft = useCallback(() => {
    if (!confirmDiscardDraft()) return;
    const full = withMultiTrack({
      version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
      name: '未命名工程', mode: 'karaoke', createdAt: Date.now(), updatedAt: Date.now(),
      duration: 0, media: {}, settings: {}, style: DEFAULT_STYLE, subtitles: [], selectedId: null
    });
    setProject(full);
    setIsDraft(true);
    sessionStorage.setItem('abusub.draft', JSON.stringify(full));
    sessionStorage.removeItem('abusub.closed');
    sessionStorage.removeItem('abusub.current');
    go('/editor');
  }, [go, withMultiTrack, confirmDiscardDraft]);
  const deleteProject = useCallback(async (id) => {
    await api.deleteProject(id);
    if (project && project.id === id) {
      setProject(null);
      sessionStorage.removeItem('abusub.current');
    }
  }, [project]);
  // 创建正式工程（四步向导/直播保存）：带内容，落盘即正式
  const createProject = useCallback(async (p) => {
    if (!confirmDiscardDraft()) return;
    let full = (typeof p === 'string')
      ? { version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
          name: p || '未命名工程', mode: 'karaoke', createdAt: Date.now(), updatedAt: Date.now(),
          duration: 0, media: {}, settings: {}, style: DEFAULT_STYLE, subtitles: [], selectedId: null }
      : { ...p, version: 1, id: p.id || ('prj-' + Math.random().toString(36).slice(2, 10)),
          createdAt: p.createdAt || Date.now() };
    // 数据模型规范化：mode 收敛到 karaoke/media/live；canvas 写入 settings 并同步 resolution
    const c = canvasOf(full);
    full.mode = modeOf(full);
    full.settings = { ...(full.settings || {}), canvas: c, resolution: canvasRes(c) };
    full = withMultiTrack(full);
    await api.saveProject(full); setProject(full);
    setIsDraft(false);
    sessionStorage.removeItem('abusub.draft');
    sessionStorage.removeItem('abusub.closed');
    sessionStorage.setItem('abusub.current', full.id); go('/editor');
  }, [go, withMultiTrack, confirmDiscardDraft]);

  // 直接访问 #/editor 或刷新时，先恢复未保存草稿，再退回最近工程（用户主动"关闭项目"后不自动恢复）
  useEffect(() => {
    if (project) return;
    if (sessionStorage.getItem('abusub.closed') === '1') return;
    const draftRaw = sessionStorage.getItem('abusub.draft');
    if (draftRaw) {
      try {
        const d = JSON.parse(draftRaw);
        setProject(withMultiTrack(d)); setIsDraft(true);
        return;
      } catch (e) { sessionStorage.removeItem('abusub.draft'); }
    }
    const id = sessionStorage.getItem('abusub.current');
    if (id) {
      api.getProject(id).then(p => setProject(withMultiTrack(p))).catch(() => sessionStorage.removeItem('abusub.current'));
    } else {
      api.projects().then(list => {
        if (list.length) { sessionStorage.setItem('abusub.current', list[0].id); return api.getProject(list[0].id); }
      }).then(p => { if (p) setProject(withMultiTrack(p)); }).catch(() => {});
    }
  }, [route, project, withMultiTrack]);

  // 草稿态下把每一次编辑同步进 sessionStorage，刷新不丢；正式工程不写草稿快照
  useEffect(() => {
    if (!isDraft || !project) return;
    try { sessionStorage.setItem('abusub.draft', JSON.stringify(project)); } catch (e) {}
  }, [isDraft, project]);

  // 关闭/刷新标签页时的浏览器级未保存提示（草稿只存在本标签 sessionStorage）
  useEffect(() => {
    if (!isDraft) return;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDraft]);

  const ctx = { health, collapsed, setCollapsed, project, setProject, isDraft, go, openProject, saveCurrent,
    createProject, createDraft, discardDraft, deleteProject,
    customTemplates, saveTemplate, refreshTemplates };

  let page;
  switch (route) {
    case '/new': page = <NewProject />; break;
    case '/asr': page = <ASR />; break;
    case '/editor': page = <Editor />; break;
    case '/qc': page = <QCPage />; break;
    case '/bilingual': page = <BilingualPage />; break;
    case '/review': page = <ReviewPage />; break;
    case '/projects': page = <div className="page"><div className="page-head"><h2>工程库</h2><p>工程真实保存在本机后端，可随时打开</p></div><Projects /></div>; break;
    case '/export': page = <ExportCenter />; break;
    case '/live': page = <LiveStudio />; break;
    case '/output': page = <SimplePage title="输出窗口 / OBS">独立透明输出窗口，可作为 OBS 浏览器源。地址：<code>{location.origin}/output.html</code></SimplePage>; break;
    case '/help': page = <HelpCenter go={go} />; break;
    case '/about': page = <AboutPage go={go} />; break;
    case '/AbuSubtitle':
    default: page = <Dashboard go={go} />;
  }

  const studioRoute = route === '/editor' || route === '/live';
  return <AppCtx.Provider value={ctx}>
    {staleBuild && <div className="build-stale-bar">
      服务端已更新，当前页面可能不是最新版本。
      <button onClick={() => location.reload()}>刷新页面</button>
      <button className="bsb-close" onClick={() => setStaleBuild(false)} title="忽略">×</button>
    </div>}
    {studioRoute ? page : <Shell go={go}>{page}</Shell>}
  </AppCtx.Provider>;
}

createRoot(document.getElementById('root')).render(<Root />);
