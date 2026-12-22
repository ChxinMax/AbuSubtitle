// 片头/片尾卡片：前后端共用的时间语义（与 backend/server.py 的 card_window 对拍锁定）。
// 规则：
//   - 片头窗口 [0, duration)；片尾窗口 [total-duration, total)
//   - duration 单位为秒；total 为工程总时长（未配置时用字幕结束时间）
//   - fade 为淡入淡出秒数，两端各占 fade，窗口长度需 > 2*fade 才生效
//   - enabled=false 或文字为空时不渲染
//
// 字段（缺省值即旧工程行为，向后兼容）：
//   text            主文字，多行用 \n
//   subtitle        副标题（歌名/演唱者分层），可空
//   subFontSize     副标题字号
//   subColor        副标题颜色
//   fontFamily      卡片字体，空=继承全片 style.fontFamily
//   bold / italic   字形
//   letterSpacing   字间距（px，按 1080p 基准）
//   position        垂直位置 top/center/bottom
//   alignH          水平对齐 left/center/right
//   outlineWidth/outlineColor/shadow  独立描边阴影，null=继承全片
//   anim            入场动画 fade/zoom/slide/none
//   bgColor/bgOpacity 背景遮罩，bgColor 空=无遮罩；bgOpacity 0~1

export const DEFAULT_INTRO = Object.freeze({
  enabled: false, text: '', duration: 3, fontSize: 64,
  color: '#ffffff', position: 'center', fade: 0.5,
  subtitle: '', subFontSize: 34, subColor: '#d8dee9',
  fontFamily: '', bold: true, italic: false, letterSpacing: 0,
  alignH: 'center', outlineWidth: null, outlineColor: null, shadow: 0,
  anim: 'fade', bgColor: '', bgOpacity: 0.55,
});
export const DEFAULT_OUTRO = Object.freeze({ ...DEFAULT_INTRO });

export function cardOf(project, which) {
  const base = which === 'intro' ? DEFAULT_INTRO : DEFAULT_OUTRO;
  const raw = project && (which === 'intro' ? project.intro : project.outro);
  return { ...base, ...(raw || {}) };
}

export function cardDuration(project) {
  if (!project) return 0;
  if (project.duration && Number(project.duration) > 0) return Number(project.duration);
  const subs = project.subtitles || [];
  let end = 0;
  for (const s of subs) { const e = Number(s && s.end); if (isFinite(e) && e > end) end = e; }
  return end;
}

// 返回 { start, end, visible } —— visible=false 表示该卡片当前不应渲染
export function cardWindow(project, which) {
  const card = cardOf(project, which);
  const total = cardDuration(project);
  const dur = Math.max(0.1, Number(card.duration) || 0.1);
  const start = which === 'intro' ? 0 : Math.max(0, total - dur);
  const end = which === 'intro' ? Math.min(dur, total || dur) : total;
  const text = String(card.text || '').trim();
  const visible = !!card.enabled && !!text && end > start;
  return { card, start, end, visible };
}

// 给定时刻该卡片是否处于窗口内（用于画布预览逐帧绘制）
export function cardVisibleAt(project, which, time) {
  const w = cardWindow(project, which);
  if (!w.visible) return null;
  const t = Number(time) || 0;
  if (t < w.start || t > w.end) return null;
  return w;
}

// 卡片图片字段（与后端 _sticker_inputs / _sticker_filter 对拍）：
//   image       内置装饰图或用户上传图的 mediaId，空=纯文字模板
//   imageX/Y    图片中心相对画布比例（0~1），默认 0.5/0.5
//   imageW/H    图片宽/高相对画布比例，默认 1/1（铺满画布）
//   imageOpacity 图片透明度 0~1
const FULL_IMAGE = { imageX: 0.5, imageY: 0.5, imageW: 1, imageH: 1, imageOpacity: 0.9 };

// 片头 / 片尾模板库：各 5 套（3 套纯文字 + 2 套文字+图片），共 10 套。
// card 只放外观与时长，不含主/副文字；文字由 sampleText/sampleSubtitle 提供，
// 套用模板默认不覆盖用户已填文字，避免一键冲掉标题。
export const CARD_CATEGORIES = [
  { id: 'all', name: '全部' },
  { id: 'text', name: '纯文字' },
  { id: 'image', name: '文字 + 图片' },
];

export const CARD_TEMPLATES = [
  // ===== 片头 5 套 =====
  {
    id: 'intro-classic', which: 'intro', cat: 'text', name: '经典居中', desc: '白字粗描边 · 通用片头',
    sampleText: '小手牵大手', sampleSubtitle: '',
    card: { ...DEFAULT_INTRO, enabled: true, duration: 3, fontSize: 76, color: '#ffffff',
      position: 'center', alignH: 'center', outlineWidth: 4, outlineColor: '#000000', shadow: 2,
      anim: 'fade', fade: 0.5, bgColor: '' },
  },
  {
    id: 'intro-cinema', which: 'intro', cat: 'text', name: '影院字卡', desc: '金色主标题 · 副标题分层 · 暗场遮罩',
    sampleText: '小手牵大手', sampleSubtitle: '演唱者 · 专辑名',
    card: { ...DEFAULT_INTRO, enabled: true, duration: 3.5, fontSize: 84, subFontSize: 34,
      color: '#f0b429', subColor: '#d8dee9', letterSpacing: 5, position: 'center', alignH: 'center',
      outlineWidth: 3, outlineColor: '#000000', shadow: 6, anim: 'fade', fade: 0.8,
      bgColor: '#000000', bgOpacity: 0.45 },
  },
  {
    id: 'intro-neon', which: 'intro', cat: 'text', name: '霓虹律动', desc: '青蓝大字 · 缩放入场 · 深蓝遮罩',
    sampleText: '小手牵大手', sampleSubtitle: 'LIVE · 2026',
    card: { ...DEFAULT_INTRO, enabled: true, duration: 3, fontSize: 92, color: '#35c8ff',
      subColor: '#b6e8ff', letterSpacing: 3, position: 'center', alignH: 'center',
      outlineWidth: 2, outlineColor: '#081c2e', shadow: 10, anim: 'zoom', fade: 0.6,
      bgColor: '#061426', bgOpacity: 0.55 },
  },
  {
    id: 'intro-glow', which: 'intro', cat: 'image', name: '暖金光晕', desc: '柔光背景图 + 居中白字 · 淡入淡出',
    sampleText: '小手牵大手', sampleSubtitle: '演唱者 · 专辑名',
    card: { ...DEFAULT_INTRO, enabled: true, duration: 3.5, fontSize: 80, color: '#ffffff',
      subColor: '#ffe6b8', letterSpacing: 4, position: 'center', alignH: 'center',
      outlineWidth: 3, outlineColor: '#3a2600', shadow: 6, anim: 'fade', fade: 0.7,
      bgColor: '', image: '__art_glow.png', ...FULL_IMAGE },
  },
  {
    id: 'intro-frame', which: 'intro', cat: 'image', name: '胶片相框', desc: '琥珀边框图 + 上滑标题 · 仪式感',
    sampleText: '小手牵大手', sampleSubtitle: '作词 / 作曲 / 演唱',
    card: { ...DEFAULT_INTRO, enabled: true, duration: 4, fontSize: 72, color: '#ffffff',
      subColor: '#e6c98a', letterSpacing: 3, position: 'center', alignH: 'center',
      outlineWidth: 2, outlineColor: '#000000', shadow: 4, anim: 'slide', fade: 0.7,
      bgColor: '#000000', bgOpacity: 0.25, image: '__art_frame.png', ...FULL_IMAGE },
  },

  // ===== 片尾 5 套 =====
  {
    id: 'outro-thanks', which: 'outro', cat: 'text', name: '简约致谢', desc: '白色居中 · 淡入淡出',
    sampleText: '感谢观看', sampleSubtitle: '',
    card: { ...DEFAULT_OUTRO, enabled: true, duration: 3, fontSize: 76, color: '#ffffff',
      position: 'center', alignH: 'center', outlineWidth: 4, outlineColor: '#000000', shadow: 2,
      anim: 'fade', fade: 0.5, bgColor: '' },
  },
  {
    id: 'outro-credit', which: 'outro', cat: 'text', name: '演职员表', desc: '上部落款 · 副标题分层 · 暗场遮罩',
    sampleText: '制作人员', sampleSubtitle: '作词 · 作曲 · 后期 / AbuSubtitle',
    card: { ...DEFAULT_OUTRO, enabled: true, duration: 4, fontSize: 64, subFontSize: 30,
      color: '#f0b429', subColor: '#d8dee9', letterSpacing: 4, position: 'top', alignH: 'center',
      outlineWidth: 2, outlineColor: '#000000', shadow: 4, anim: 'fade', fade: 0.7,
      bgColor: '#000000', bgOpacity: 0.5 },
  },
  {
    id: 'outro-minimal', which: 'outro', cat: 'text', name: '极简落款', desc: '底部小字 · 细描边 · 无动画',
    sampleText: 'THE END', sampleSubtitle: '',
    card: { ...DEFAULT_OUTRO, enabled: true, duration: 2.5, fontSize: 46, color: '#e6edf3',
      position: 'bottom', alignH: 'center', letterSpacing: 6, outlineWidth: 1, outlineColor: '#000000',
      shadow: 0, anim: 'none', fade: 0.2, bgColor: '' },
  },
  {
    id: 'outro-bokeh', which: 'outro', cat: 'image', name: '星光致谢', desc: '散景光斑点缀 + 柔和白字',
    sampleText: '感谢观看', sampleSubtitle: '下次再见',
    card: { ...DEFAULT_OUTRO, enabled: true, duration: 3.5, fontSize: 78, color: '#ffffff',
      subColor: '#b6e8ff', letterSpacing: 4, position: 'center', alignH: 'center',
      outlineWidth: 3, outlineColor: '#071426', shadow: 8, anim: 'fade', fade: 0.8,
      bgColor: '', image: '__art_bokeh.png', ...FULL_IMAGE },
  },
  {
    id: 'outro-frame', which: 'outro', cat: 'image', name: '相框落款', desc: '琥珀边框图 + 缩放致谢',
    sampleText: '感谢观看', sampleSubtitle: '下次再见',
    card: { ...DEFAULT_OUTRO, enabled: true, duration: 3.5, fontSize: 72, color: '#ffffff',
      subColor: '#e6c98a', letterSpacing: 3, position: 'center', alignH: 'center',
      outlineWidth: 2, outlineColor: '#000000', shadow: 4, anim: 'zoom', fade: 0.6,
      bgColor: '#000000', bgOpacity: 0.25, image: '__art_frame.png', ...FULL_IMAGE },
  },
];

export const CARD_TEMPLATES_BY_WHICH = {
  intro: CARD_TEMPLATES.filter(t => t.which === 'intro'),
  outro: CARD_TEMPLATES.filter(t => t.which === 'outro'),
};

// 套用模板：返回新工程对象；默认保留已填主/副文字，空文字或 replaceText=true 时填入示例文字
export function applyCardTemplate(project, which, tpl, replaceText = false) {
  if (!project || !tpl) return project;
  const cur = cardOf(project, which);
  const next = { ...cur, ...tpl.card, enabled: true };
  if (replaceText || !String(cur.text || '').trim()) {
    next.text = tpl.sampleText || '';
    next.subtitle = tpl.sampleSubtitle || '';
  } else {
    next.text = cur.text;
    next.subtitle = cur.subtitle;
  }
  return { ...project, [which]: next };
}
