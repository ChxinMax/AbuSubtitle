/* ============================================================
 * 排版模板库（系统资产，与工程分离）
 * 一个排版模板 = 一套「成品版式」：垂直位置 + 水平对齐 + 字号 +
 * 行距 + 显示行数 + 花字视觉配方 + 双语标记。
 * 它与「样式」的区别：样式是单个属性调节，排版模板是一键套用的整段字幕版式。
 *
 * 套用时写入工程 style：position / align / fontSize / lineGap / maxLines /
 * gapHold / fx / kind。前端预览与后端 build_ass 都读同一份 style，WYSIWYG 一致。
 *
 * 字段：
 *   position : 'bottom' | 'center' | 'top'   垂直区域（对应 ASS \an 2/5/8）
 *   alignH   : 'center' | 'left' | 'right'   水平对齐
 *   fontSize : 1080 短边基准字号
 *   lineGap  : 行距系数（字号倍数）
 *   maxLines : 同时显示行数
 *   dual     : 双语模板（缩略图画出主副两行）
 *   fx       : 花字配方（与 fx-presets 共用同一结构）
 * ============================================================ */

export const LAYOUT_CATEGORIES = [
  { id: 'all', name: '全部' },
  { id: 'karaoke', name: '歌词' },
  { id: 'cinema', name: '影视' },
  { id: 'live', name: '直播' },
  { id: 'title', name: '标题' },
  { id: 'bilingual', name: '双语' },
];

const W = '#ffffff';
const K = '#000000';

// lmk：快捷构造排版模板
function lmk(id, cat, name, opts = {}) {
  return {
    id, cat, name,
    vip: !!opts.vip,
    desc: opts.desc || name,
    sample: opts.sample || ['的字幕排版效果', '第二行字幕示例'],
    position: opts.position || 'bottom',
    alignH: opts.alignH || 'center',
    fontSize: opts.fontSize || 60,
    lineGap: opts.lineGap || 1.4,
    maxLines: opts.maxLines || 2,
    gapHold: opts.gapHold !== false,
    dual: !!opts.dual,
    fx: {
      fill: opts.fill || W,
      strokes: opts.s || [{ c: K, w: 5 }],
      glow: opts.g || null,
      shadow: opts.sh || null,
      box: opts.b || null,
      anim: opts.a || { type: 'none', dur: 400 },
      bold: opts.bold !== false,
      italic: !!opts.italic,
      karaoke: !!opts.karaoke,
      secondary: opts.secondary || '#35c8ff',
      fontFamily: opts.fontFamily || null,
    },
  };
}

export const LAYOUT_PRESETS = [
  /* ---------- 歌词 ---------- */
  lmk('ly-bottom', 'karaoke', '底部歌词', { karaoke: true, position: 'bottom', fontSize: 64, s: [{ c: '#001f3f', w: 5 }], secondary: '#35c8ff', desc: '逐词扫光 · 底部标准' }),
  lmk('ly-center', 'karaoke', '居中歌词', { karaoke: true, position: 'center', alignH: 'center', fontSize: 68, s: [{ c: '#2a0033', w: 5 }], secondary: '#ff5ec8', g: { c: '#ff5ec8', blur: 10 }, desc: '居中大字 · 舞台感' }),
  lmk('ly-gold', 'karaoke', '鎏金歌词', { karaoke: true, position: 'bottom', fontSize: 66, fill: { grad: ['#fff3c4', '#e8a33d'] }, s: [{ c: '#3a2400', w: 5 }], secondary: '#fff', desc: '金色渐变 · MV' }),
  lmk('ly-duo', 'karaoke', '双行对唱', { karaoke: true, position: 'bottom', fontSize: 58, maxLines: 2, lineGap: 1.5, s: [{ c: '#001f3f', w: 5 }], secondary: '#7dffb0', sample: ['男声：第一句歌词', '女声：第二句歌词'], desc: '双行交替 · 对唱' }),

  /* ---------- 影视 ---------- */
  lmk('cn-bottom', 'cinema', '电影对白', { position: 'bottom', fontSize: 52, fill: '#f5f5f5', s: [{ c: '#0a0a0a', w: 6 }], sh: { c: '#000', x: 2, y: 3, blur: 4 }, desc: '厚重黑边 · 影院标准' }),
  lmk('cn-top', 'cinema', '顶部字幕', { position: 'top', fontSize: 48, fill: '#f5f5f5', s: [{ c: '#0a0a0a', w: 5 }], desc: '顶部安全区 · 不遮主体' }),
  lmk('cn-lower', 'cinema', '下三分之一', { position: 'bottom', fontSize: 46, fill: '#fff', s: [{ c: '#000', w: 4 }], b: { bg: 'rgba(0,0,0,0.55)', border: null, bw: 0, radius: 8, pad: [18, 30] }, desc: '人物介绍 · 访谈条' }),
  lmk('cn-minimal', 'cinema', '极简留白', { position: 'bottom', fontSize: 46, fill: W, s: [{ c: '#000', w: 3 }], bold: false, desc: '干净细体 · 文艺片' }),

  /* ---------- 直播 ---------- */
  lmk('lv-bottom', 'live', '直播高对比', { position: 'bottom', fontSize: 60, fill: '#fff27a', s: [{ c: '#000', w: 8 }], g: { c: '#ffb800', blur: 8 }, desc: '亮黄重边 · OBS 清晰' }),
  lmk('lv-top', 'live', '直播顶部条', { position: 'top', fontSize: 54, fill: '#fff', s: [{ c: '#0b2a4a', w: 6 }], b: { bg: 'rgba(6,40,70,0.82)', border: null, bw: 0, radius: 8, pad: [18, 30] }, desc: '顶部蓝底 · 弹幕区留白' }),
  lmk('lv-game', 'live', '电竞荧光', { position: 'bottom', fontSize: 62, fill: '#eaffea', s: [{ c: '#0a2a10', w: 6 }], b: { bg: 'rgba(0,40,10,0.8)', border: '#5cff9d', bw: 3, radius: 10, pad: [22, 34] }, g: { c: '#5cff9d', blur: 12 }, desc: '荧光绿 · 游戏直播' }),

  /* ---------- 标题 ---------- */
  lmk('tt-center', 'title', '居中大标题', { position: 'center', fontSize: 84, fill: { grad: ['#ffffff', '#a8e6ff', '#ffffff'] }, s: [{ c: '#062a4a', w: 7 }], g: { c: '#7df9ff', blur: 18 }, a: { type: 'pop', dur: 480 }, sample: ['精彩标题'], desc: '居中弹出 · 片头' }),
  lmk('tt-variety', 'title', '综艺花字', { position: 'center', fontSize: 76, fill: '#fff27a', s: [{ c: '#1a0033', w: 10 }, { c: '#ff2fd0', w: 5 }], g: { c: '#ffd23f', blur: 12 }, sh: { c: '#000', x: 6, y: 8, blur: 4 }, a: { type: 'pop', dur: 400 }, vip: true, sample: ['综艺大字幕'], desc: '综艺爆款 · 精选' }),
  lmk('tt-festival', 'title', '节日庆典', { position: 'center', fontSize: 72, fill: { grad: ['#fff8d0', '#ffc93d', '#ff7a18'] }, s: [{ c: '#3a1a00', w: 7 }, { c: '#fff3c4', w: 2 }], g: { c: '#ffb800', blur: 18 }, sh: { c: '#000', x: 4, y: 6, blur: 6 }, vip: true, sample: ['欢庆时刻'], desc: '金禧盛典 · 精选' }),

  /* ---------- 双语 ---------- */
  lmk('bi-main', 'bilingual', '双语主副', { position: 'bottom', fontSize: 56, dual: true, fill: '#f7f2e7', s: [{ c: '#2a2018', w: 5 }], sh: { c: '#000', x: 2, y: 3, blur: 4 }, sample: ['原文主字幕', 'English subtitle line'], desc: '原文+译文 · 双行' }),
  lmk('bi-cinema', 'bilingual', '影视双语', { position: 'bottom', fontSize: 50, dual: true, fill: '#ffffff', s: [{ c: '#000', w: 5 }], b: { bg: 'rgba(0,0,0,0.5)', border: null, bw: 0, radius: 8, pad: [18, 30] }, sample: ['原文对白', 'Translated dialogue'], desc: '黑底双语 · 影视' }),
  lmk('bi-neon', 'bilingual', '霓虹双语', { position: 'center', fontSize: 54, dual: true, fill: '#7dfff0', s: [{ c: '#12002a', w: 5 }], g: { c: '#ff5ec8', blur: 14 }, secondary: '#ff5ec8', sample: ['主字幕', 'Subtitle text'], vip: true, desc: '霓虹双行 · 精选' }),
];

export const LAYOUT_BY_ID = Object.fromEntries(LAYOUT_PRESETS.map(t => [t.id, t]));

// 把排版模板转换成工程 style 覆盖（写回 style，前端预览与后端 ASS 共用）
export function layoutToStyle(tpl) {
  return {
    position: tpl.position,
    alignH: tpl.alignH,
    fontSize: tpl.fontSize,
    lineGap: tpl.lineGap,
    maxLines: tpl.maxLines,
    gapHold: tpl.gapHold,
    kind: tpl.fx.karaoke ? 'karaoke' : 'plain',
    fx: { ...tpl.fx },
    primary: typeof tpl.fx.fill === 'string' ? tpl.fx.fill : (tpl.fx.fill?.grad?.[0] || '#ffffff'),
    secondary: tpl.fx.secondary || '#35c8ff',
    outline: (tpl.fx.strokes && tpl.fx.strokes[0] && tpl.fx.strokes[0].c) || '#000000',
    outlineWidth: (tpl.fx.strokes && tpl.fx.strokes[0] && tpl.fx.strokes[0].w) || 4,
    fontWeight: tpl.fx.bold === false ? 'normal' : 'bold',
    fontFamily: tpl.fx.fontFamily || 'sans-serif',
    effectTemplateId: tpl.id,
  };
}
