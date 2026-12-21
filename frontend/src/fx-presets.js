/* ============================================================
 * 花字 / 特效模板库（系统资产，与工程分离）
 * 每个模板 = 一套特效配方 fx，前端缩略图与后端 ASS 导出共用。
 * cat: text 文本 | anim 动画 | bubble 气泡 | flower 花字
 * tag: 热门/营销/口播/综艺/可爱/手书/网感/节日/影视/简约/歌词
 * ============================================================ */

export const FX_CATEGORIES = [
  { id: 'text', name: '文本' },
  { id: 'anim', name: '动画' },
  { id: 'bubble', name: '气泡' },
  { id: 'flower', name: '花字' },
];

export const FX_TAGS = ['热门', '营销', '口播', '综艺', '可爱', '手书', '网感', '节日', '影视', '简约', '歌词'];

const W = '#ffffff';
const K = '#000000';

// mk：快捷构造，默认值减少重复；s=描边数组，g=发光，sh=投影，b=气泡，a=动画
function mk(id, cat, tag, name, opts = {}) {
  return {
    id, cat, tag, name,
    vip: !!opts.vip,
    desc: opts.desc || name,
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

export const FX_TEMPLATES = [
  /* ---------- 文本 ---------- */
  mk('t-classic', 'text', '热门', '经典白字', { fill: W, s: [{ c: K, w: 5 }], desc: '白字黑边 · 通用' }),
  mk('t-movie', 'text', '影视', '电影对白', { fill: '#f5f5f5', s: [{ c: '#0a0a0a', w: 6 }], sh: { c: '#000', x: 2, y: 3, blur: 4 }, desc: '厚重黑边 · 影院' }),
  mk('t-minimal', 'text', '简约', '极简细体', { fill: W, s: [], bold: false, desc: '无描边 · 干净' }),
  mk('t-gold', 'text', '节日', '鎏金', { fill: { grad: ['#fff3c4', '#e8a33d', '#fff3c4'] }, s: [{ c: '#4a2f00', w: 5 }], desc: '金色渐变 · 典雅' }),
  mk('t-silver', 'text', '影视', '银霜', { fill: { grad: ['#ffffff', '#b9c6d4', '#ffffff'] }, s: [{ c: '#18222e', w: 5 }], desc: '金属银渐变' }),
  mk('t-news', 'text', '口播', '新闻播报', { fill: '#fff', s: [{ c: '#0b2a4a', w: 5 }], desc: '深蓝描边 · 稳重' }),
  mk('t-lemon', 'text', '可爱', '柠檬黄', { fill: '#fff27a', s: [{ c: '#5a4a00', w: 5 }], desc: '明黄 · 活泼' }),
  mk('t-mint', 'text', '简约', '薄荷绿', { fill: '#bffbe4', s: [{ c: '#0b4a38', w: 4 }], desc: '清新薄荷' }),
  mk('t-sakura', 'text', '可爱', '樱花粉', { fill: '#ffe3f1', s: [{ c: '#7a1f4a', w: 5 }], desc: '柔和粉 · 少女' }),
  mk('t-serif', 'text', '手书', '宋体雅黑', { fill: '#f7f2e7', s: [{ c: '#2a2018', w: 4 }], fontFamily: 'SimSun', bold: false, desc: '宋体衬线 · 文艺' }),
  mk('t-outline', 'text', '网感', '空心描边', { fill: 'rgba(0,0,0,0)', s: [{ c: '#fff', w: 4 }, { c: '#000', w: 6 }], desc: '镂空心字' }),
  mk('t-vip1', 'text', '热门', '流光溢彩', { vip: true, fill: { grad: ['#ffd76a', '#ff6ad5', '#6ae8ff'] }, s: [{ c: '#2a0033', w: 5 }], g: { c: '#ff6ad5', blur: 14 }, desc: '多彩流光 · 精选' }),

  /* ---------- 动画 ---------- */
  mk('a-pop', 'anim', '热门', '弹入', { fill: W, s: [{ c: K, w: 5 }], a: { type: 'pop', dur: 420 }, desc: '缩放弹出' }),
  mk('a-fade', 'anim', '简约', '淡入', { fill: W, s: [{ c: K, w: 4 }], a: { type: 'fade', dur: 500 }, desc: '平滑淡入' }),
  mk('a-slide', 'anim', '热门', '上滑', { fill: W, s: [{ c: K, w: 5 }], a: { type: 'slideUp', dur: 450 }, desc: '底部上滑' }),
  mk('a-bounce', 'anim', '可爱', 'Q弹', { fill: '#ffe27a', s: [{ c: '#5a3b00', w: 5 }], a: { type: 'bounce', dur: 520 }, desc: '弹性跳入' }),
  mk('a-zoom', 'anim', '营销', '拉近', { fill: W, s: [{ c: K, w: 6 }], a: { type: 'zoom', dur: 480 }, desc: '由远及近' }),
  mk('a-spin', 'anim', '网感', '旋转入场', { fill: { grad: ['#7df9ff', '#3a86ff'] }, s: [{ c: '#001f3f', w: 5 }], a: { type: 'spin', dur: 520 }, desc: '旋转缩放' }),
  mk('a-type', 'anim', '口播', '打字机', { fill: '#7dffb0', s: [{ c: '#063a1c', w: 4 }], a: { type: 'typewriter', dur: 700 }, fontFamily: 'Consolas', desc: '逐字显现' }),
  mk('a-blink', 'anim', '节日', '闪烁', { fill: { grad: ['#fff27a', '#ff8a3d'] }, s: [{ c: '#4a1f00', w: 5 }], a: { type: 'blink', dur: 600 }, desc: '呼吸闪烁' }),
  mk('a-vip2', 'anim', '热门', '星光迸发', { vip: true, fill: W, s: [{ c: '#3a1a00', w: 5 }], g: { c: '#ffd23f', blur: 20 }, a: { type: 'pop', dur: 460 }, desc: '金光弹出 · 精选' }),
  mk('a-vip3', 'anim', '综艺', '霓虹闪现', { vip: true, fill: W, s: [{ c: '#2a0033', w: 4 }], g: { c: '#ff2fd0', blur: 18 }, a: { type: 'zoom', dur: 420 }, desc: '霓虹闪现 · 精选' }),

  /* ---------- 气泡 ---------- */
  mk('b-dark', 'bubble', '热门', '经典黑底', { fill: W, s: [], b: { bg: 'rgba(0,0,0,0.62)', border: null, bw: 0, radius: 16, pad: [22, 34] }, desc: '半透明黑底' }),
  mk('b-gold', 'bubble', '节日', '金框黑底', { fill: '#ffe9a8', s: [], b: { bg: 'rgba(0,0,0,0.72)', border: '#e8b53d', bw: 3, radius: 14, pad: [22, 34] }, desc: '金色描边气泡' }),
  mk('b-pink', 'bubble', '可爱', '粉白气泡', { fill: '#7a1f4a', s: [], b: { bg: 'rgba(255,236,246,0.94)', border: '#ff8ac2', bw: 3, radius: 20, pad: [22, 36] }, desc: '粉色对话框' }),
  mk('b-blue', 'bubble', '口播', '科技蓝框', { fill: '#eafaff', s: [], b: { bg: 'rgba(6,40,70,0.82)', border: '#35c8ff', bw: 3, radius: 10, pad: [22, 34] }, g: { c: '#35c8ff', blur: 10 }, desc: '蓝色科技框' }),
  mk('b-green', 'bubble', '游戏', '荧光绿框', { fill: '#eaffea', s: [], b: { bg: 'rgba(0,40,10,0.8)', border: '#5cff9d', bw: 3, radius: 10, pad: [22, 34] }, g: { c: '#5cff9d', blur: 12 }, desc: '荧光绿 · 游戏' }),
  mk('b-white', 'bubble', '简约', '白底黑字', { fill: '#1a1a1a', s: [], b: { bg: 'rgba(255,255,255,0.95)', border: null, bw: 0, radius: 12, pad: [20, 32] }, desc: '白底 · 清爽' }),
  mk('b-red', 'bubble', '营销', '促销红框', { fill: '#fff4d6', s: [], b: { bg: 'rgba(160,12,20,0.9)', border: '#ffd23f', bw: 3, radius: 14, pad: [22, 36] }, desc: '红金促销' }),
  mk('b-outline', 'bubble', '网感', '空心线框', { fill: W, s: [{ c: K, w: 3 }], b: { bg: 'rgba(0,0,0,0)', border: '#fff', bw: 2, radius: 8, pad: [22, 34] }, desc: '透明线框' }),
  mk('b-vip4', 'bubble', '热门', '磨砂玻璃', { vip: true, fill: W, s: [], b: { bg: 'rgba(255,255,255,0.16)', border: 'rgba(255,255,255,0.5)', bw: 2, radius: 18, pad: [24, 38] }, g: { c: '#7df9ff', blur: 8 }, desc: '毛玻璃质感 · 精选' }),
  mk('b-vip5', 'bubble', '综艺', '综艺弹幕', { vip: true, fill: '#fff27a', s: [{ c: '#7a3d00', w: 4 }], b: { bg: 'rgba(20,0,40,0.78)', border: '#ff5ec8', bw: 3, radius: 22, pad: [24, 40] }, a: { type: 'pop', dur: 400 }, desc: '综艺弹幕 · 精选' }),

  /* ---------- 花字 ---------- */
  mk('f-sweep', 'flower', '热门', '歌词扫光', { fill: W, s: [{ c: '#001f3f', w: 5 }], karaoke: true, secondary: '#35c8ff', desc: '蓝白逐词扫光' }),
  mk('f-gold', 'flower', '歌词', '鎏金歌词', { fill: { grad: ['#fff3c4', '#e8a33d'] }, s: [{ c: '#3a2400', w: 5 }], karaoke: true, secondary: '#fff', desc: '金字扫光' }),
  mk('f-pink', 'flower', '可爱', '粉萌花字', { fill: '#fff', s: [{ c: '#8a1f5a', w: 5 }, { c: '#ff9ecb', w: 2 }], g: { c: '#ff5ec8', blur: 12 }, karaoke: true, secondary: '#ffe27a', desc: '粉红双层描边' }),
  mk('f-neon', 'flower', '网感', '霓虹舞台', { fill: '#7dfff0', s: [{ c: '#12002a', w: 5 }], g: { c: '#ff5ec8', blur: 16 }, karaoke: true, secondary: '#ff5ec8', desc: '青粉霓虹' }),
  mk('f-fire', 'flower', '热门', '烈焰', { fill: { grad: ['#fff2a8', '#ff7a18', '#e01f1f'] }, s: [{ c: '#3a0a00', w: 6 }], g: { c: '#ff6a00', blur: 18 }, sh: { c: '#000', x: 3, y: 4, blur: 6 }, desc: '火焰渐变' }),
  mk('f-ice', 'flower', '影视', '冰晶', { fill: { grad: ['#ffffff', '#a8e6ff', '#4aa8ff'] }, s: [{ c: '#062a4a', w: 5 }], g: { c: '#7df9ff', blur: 14 }, desc: '冰蓝渐变' }),
  mk('f-candy', 'flower', '可爱', '彩虹糖', { fill: { grad: ['#ff9ecb', '#ffe27a', '#9effc4'] }, s: [{ c: '#5a1f4a', w: 5 }], g: { c: '#ffb3e6', blur: 10 }, karaoke: true, secondary: '#fff', desc: '糖果渐变' }),
  mk('f-3d', 'flower', '营销', '立体投影', { fill: '#ffe27a', s: [{ c: '#5a3b00', w: 5 }], sh: { c: '#000', x: 8, y: 8, blur: 2 }, desc: '厚投影立体感' }),
  mk('f-stroke2', 'flower', '综艺', '双色描边', { fill: W, s: [{ c: '#0a0a0a', w: 8 }, { c: '#ff2f6d', w: 4 }], desc: '黑底红环' }),
  mk('f-shadowglow', 'flower', '网感', '柔光投影', { fill: W, s: [{ c: '#2a1a4a', w: 4 }], g: { c: '#8a5cff', blur: 16 }, sh: { c: '#000', x: 4, y: 6, blur: 8 }, desc: '紫光+投影' }),
  mk('f-mint', 'flower', '简约', '清新绿', { fill: '#eafff4', s: [{ c: '#0b4a38', w: 4 }], g: { c: '#5cffc4', blur: 10 }, karaoke: true, secondary: '#ffd23f', desc: '清新薄荷' }),
  mk('f-sunset', 'flower', '节日', '落日橙', { fill: { grad: ['#fff3a8', '#ff8a3d', '#ff3d81'] }, s: [{ c: '#3a0a1f', w: 5 }], g: { c: '#ff5e3a', blur: 14 }, desc: '落日三色' }),
  mk('f-vip6', 'flower', '热门', '钻石闪耀', { vip: true, fill: { grad: ['#ffffff', '#a8e6ff', '#ffffff'] }, s: [{ c: '#062a4a', w: 5 }], g: { c: '#7df9ff', blur: 22 }, sh: { c: '#004a7a', x: 3, y: 4, blur: 6 }, karaoke: true, secondary: '#ff5ec8', desc: '钻石高光 · 精选' }),
  mk('f-vip7', 'flower', '综艺', '综艺大字', { vip: true, fill: '#fff27a', s: [{ c: '#1a0033', w: 10 }, { c: '#ff2fd0', w: 5 }], g: { c: '#ffd23f', blur: 12 }, sh: { c: '#000', x: 6, y: 8, blur: 4 }, a: { type: 'pop', dur: 400 }, desc: '综艺爆款 · 精选' }),
  mk('f-vip8', 'flower', '歌词', '星辰大海', { vip: true, fill: { grad: ['#eaf6ff', '#7db8ff', '#c38aff'] }, s: [{ c: '#0a1240', w: 5 }], g: { c: '#6a8cff', blur: 20 }, karaoke: true, secondary: '#ffffff', desc: '星空渐变 · 精选' }),
  mk('f-vip9', 'flower', '营销', '黄金庆典', { vip: true, fill: { grad: ['#fff8d0', '#ffc93d', '#ff7a18'] }, s: [{ c: '#3a1a00', w: 7 }, { c: '#fff3c4', w: 2 }], g: { c: '#ffb800', blur: 18 }, sh: { c: '#000', x: 4, y: 6, blur: 6 }, desc: '金色庆典 · 精选' }),
];

export const FX_BY_ID = Object.fromEntries(FX_TEMPLATES.map(t => [t.id, t]));

// 模式 → 花字库可用分类白名单（越靠前越优先，也是该模式进入花字库时的默认分类）
// karaoke：花字 / 扫光为主 + 动感动画；media：平铺文本 + 气泡对白；live：高对比纯文本
export const FX_MODE_CATS = {
  karaoke: ['flower', 'anim'],
  media: ['text', 'bubble'],
  live: ['text'],
};
export function fxCatsForMode(mode) {
  const ids = FX_MODE_CATS[mode] || FX_CATEGORIES.map(c => c.id);
  return FX_CATEGORIES.filter(c => ids.includes(c.id));
}
export function fxDefaultCat(mode) {
  const ids = FX_MODE_CATS[mode] || FX_CATEGORIES.map(c => c.id);
  return ids[0] || 'text';
}
export function fxAllowedForMode(mode) {
  return FX_MODE_CATS[mode] || FX_CATEGORIES.map(c => c.id);
}

// 把一个模板的 fx 转成工程 style（写回工程，兼容旧结构）
export function fxToStyle(tpl) {
  const fx = tpl.fx || {};
  const fill = typeof fx.fill === 'string' ? fx.fill : (fx.fill && fx.fill.grad ? fx.fill.grad[0] : '#ffffff');
  return {
    kind: fx.karaoke ? 'karaoke' : 'plain',
    primary: fill,
    secondary: fx.secondary || '#35c8ff',
    outline: (fx.strokes && fx.strokes[0] && fx.strokes[0].c) || '#000000',
    outlineWidth: (fx.strokes && fx.strokes[0] && fx.strokes[0].w) || 4,
    fontSize: 60,
    fontWeight: fx.bold === false ? 'normal' : 'bold',
    fontFamily: fx.fontFamily || 'Microsoft YaHei',
    fx: { ...fx },
    effectTemplateId: tpl.id,
  };
}
