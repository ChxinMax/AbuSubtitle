/* ============================================================
 * 多轨字幕数据模型 + 场景模板库（A/B 档核心）
 *
 * 设计原则（零回归）：
 *  - 主轨 = project.subtitles（权威数据）。QC / 双语 / 审阅 / 识别 / 时间轴
 *    全部继续读写它，一行不改。
 *  - 额外轨 = project.tracks[]（覆盖层）：对唱分轨、歌名条、贴纸标识。
 *  - 渲染层统一走 allRenderTracks(project)：主轨 + 所有 enabled 额外轨。
 *  - project.multiTrack=false（默认）时，只渲染主轨 —— 与旧版行为完全一致。
 *
 * 轨道结构：
 * {
 *   id, name, role, enabled,
 *   filter : {speaker:'SPK_00'} | {all:true} | null  —— 从主轨字幕筛选
 *   subs   : [{start,end,text,effect,syllables}]      —— 轨内嵌字幕（歌名条等）
 *   style  : 覆盖全局 style 的部分字段（见下）
 * }
 *
 * 轨道级 style 覆盖字段（相对 project.style）：
 *   position : bottom|center|top      垂直区域
 *   alignH   : left|center|right      水平对齐
 *   fontSize : number                 字号（1080 短边基准）
 *   direction: 'h'|'v'                横排 / 竖排
 *   anchor   : [x,y]                  归一化锚点 0..1（覆盖 position/alignH）
 *   motion   : {from:[x,y],to:[x,y],dur}  飘动轨迹
 *   warp     : 'none'|'slant'|'arch'|'wave'  变形字体（近似）
 *   dx,dy    : number                 相对锚点微调（画布像素）
 *   fx       : 花字配方（与 fx-presets 共用）
 *   color    : 该轨主色（覆盖 fx.fill / primary）
 * ============================================================ */

export const TRACK_ROLES = [
  { id: 'vocal', name: '唱词' },
  { id: 'title', name: '歌名/标题' },
  { id: 'caption', name: '口播' },
  { id: 'sticker', name: '贴纸/标识' },
];

export const TRACK_COLORS = ['#35c8ff', '#ff6b9d', '#7ed957', '#ffb84d', '#b388ff', '#ff7b6b'];

let _seq = 0;
export function newTrackId() {
  return 'trk-' + Date.now().toString(36) + '-' + (_seq++).toString(36);
}

// 创建一条空轨道
export function makeTrack(opts = {}) {
  return {
    id: opts.id || newTrackId(),
    name: opts.name || '新轨道',
    role: opts.role || 'vocal',
    enabled: opts.enabled !== false,
    filter: opts.filter || null,
    subs: opts.subs || [],
    style: opts.style || {},
  };
}

// 默认辅字幕轨 id（固定，避免重复补齐）
export const AUX_TRACK_ID = 'trk-aux';

// 默认辅字幕轨：主字幕之外再开一条空字幕轨。识别文本仍写主轨，用户可把某行拖到这里。
export function makeAuxTrack() {
  return makeTrack({ id: AUX_TRACK_ID, name: '辅字幕', role: 'caption', enabled: true, filter: null, subs: [], style: {} });
}

// 规范化工程：确保多轨开启且至少有一条辅字幕轨（旧工程/识别工程通用）
export function ensureDefaultTracks(project) {
  if (!project) return project;
  const tracks = (project.tracks || []).slice();
  const hasAux = tracks.some(t => t && t.id === AUX_TRACK_ID);
  if (!hasAux) tracks.push(makeAuxTrack());
  return { ...project, multiTrack: true, tracks };
}

// 合并全局 style 与轨道覆盖，得到该轨最终渲染样式
export function trackStyle(project, track) {
  const base = (project && project.style) || {};
  if (!track || !track.style) return base;
  return { ...base, ...track.style };
}

function matchFilter(s, filter) {
  if (!filter) return false;
  if (filter.all) return true;
  if (filter.speaker) return (s.speaker || '') === filter.speaker;
  if (filter.role) return (s.role || '') === filter.role;
  return false;
}

// 取某轨要渲染的字幕：内嵌 subs + 从主轨按 filter 筛出的字幕
export function trackSubs(project, track) {
  if (!track) return [];
  const own = (track.subs || []).map(s => ({ ...s, _trackId: track.id }));
  if (!track.filter) return own;
  const fromMain = (project.subtitles || []).filter(s => matchFilter(s, track.filter))
    .map(s => ({ ...s, _trackId: track.id }));
  return own.concat(fromMain).sort((a, b) => (a.start || 0) - (b.start || 0));
}

// 渲染层统一入口：主轨 + 所有启用的额外轨。
// 多轨未开启或无轨道时返回主轨单轨，行为与旧版一致。
export function allRenderTracks(project) {
  if (!project) return [];
  const main = {
    id: '__main__',
    name: '主字幕',
    role: 'caption',
    style: {},
    _main: true,
  };
  const extras = project.multiTrack
    ? (project.tracks || []).filter(t => t && t.enabled !== false)
    : [];
  return [main, ...extras];
}

// 该轨字幕是否由主轨筛选而来（这类字幕主轨渲染时要跳过，避免重复）
function isProjectionTrack(track) {
  return !!(track && track.filter && !track.subs?.length);
}

// 主轨渲染时要排除的字幕（已被投影到纯筛选轨的）
export function mainTrackExclusions(project) {
  const set = new Set();
  if (!project || !project.multiTrack) return set;
  for (const tr of (project.tracks || [])) {
    if (!tr || tr.enabled === false || !isProjectionTrack(tr)) continue;
    (project.subtitles || []).forEach((s, i) => {
      if (matchFilter(s, tr.filter)) set.add(i);
    });
  }
  return set;
}

/* ============================================================
 * 场景模板：一键生成一套轨道结构
 * 每个模板 = 若干轨道定义（role/name/filter/style/内嵌 subs 生成器）
 * ============================================================ */

const C = {
  blue: '#35c8ff', pink: '#ff6b9d', gold: '#ffd23f', white: '#ffffff',
  green: '#7ed957', cyan: '#5ff2e0',
};

function karaokeFx(color, secondary) {
  return {
    fill: color, strokes: [{ c: '#00131f', w: 5 }], glow: null, shadow: null,
    box: null, anim: { type: 'fade', dur: 300 }, bold: true,
    karaoke: true, secondary: secondary || color,
  };
}

function titleFx(color, bg) {
  return {
    fill: color, strokes: [{ c: '#1a1200', w: 4 }], glow: { c: color, blur: 8 },
    shadow: null, box: bg ? { bg, border: color, bw: 2, radius: 12, pad: [20, 34] } : null,
    anim: { type: 'pop', dur: 450 }, bold: true, karaoke: false,
  };
}

export const SCENE_CATEGORIES = [
  { id: 'all', name: '全部' },
  { id: 'duo', name: '对唱' },
  { id: 'gala', name: '晚会' },
  { id: 'karaoke', name: '歌词' },
  { id: 'grid', name: '位置' },
];

export const SCENE_TEMPLATES = [
  /* ---------- 对唱 ---------- */
  {
    id: 'sc-duo-lr', cat: 'duo', vip: true, name: '对唱 · 左右分色',
    desc: '男声蓝居左 / 女声粉居右，按说话人自动分轨',
    tracks: [
      { name: '男声', role: 'vocal', filter: { speaker: 'SPK_00' }, style: { position: 'bottom', alignH: 'left', fontSize: 60, color: C.blue, fx: karaokeFx(C.blue) } },
      { name: '女声', role: 'vocal', filter: { speaker: 'SPK_01' }, style: { position: 'bottom', alignH: 'right', fontSize: 60, color: C.pink, fx: karaokeFx(C.pink) } },
    ],
  },
  {
    id: 'sc-duo-stack', cat: 'duo', vip: true, name: '对唱 · 上下双行',
    desc: '男声上 / 女声下，双行对唱经典版式',
    tracks: [
      { name: '男声', role: 'vocal', filter: { speaker: 'SPK_00' }, style: { position: 'center', alignH: 'center', fontSize: 58, anchor: [0.5, 0.44], color: C.blue, fx: karaokeFx(C.blue) } },
      { name: '女声', role: 'vocal', filter: { speaker: 'SPK_01' }, style: { position: 'center', alignH: 'center', fontSize: 58, anchor: [0.5, 0.58], color: C.pink, fx: karaokeFx(C.pink) } },
    ],
  },
  /* ---------- 晚会 ---------- */
  {
    id: 'sc-gala-full', cat: 'gala', vip: true, name: '晚会 · 歌名+歌词+口播',
    desc: '顶部歌名条 / 中部歌词 / 底部主持，三层叠加',
    tracks: [
      { name: '歌名条', role: 'title', subs: [{ start: 0, end: 6, text: '歌名 · 演唱者' }], style: { position: 'top', alignH: 'center', fontSize: 52, color: C.gold, fx: titleFx(C.gold, 'rgba(20,10,0,0.55)') } },
      { name: '歌词', role: 'vocal', filter: { all: true }, style: { position: 'center', alignH: 'center', fontSize: 66, color: C.white, fx: karaokeFx(C.white, C.cyan) } },
      { name: '主持口播', role: 'caption', style: { position: 'bottom', alignH: 'center', fontSize: 46, color: C.white, fx: { ...karaokeFx(C.white), karaoke: false } } },
    ],
  },
  {
    id: 'sc-gala-title', cat: 'gala', name: '晚会 · 歌名条',
    desc: '顶部金色歌名条，带描边与气泡底',
    tracks: [
      { name: '歌名条', role: 'title', subs: [{ start: 0, end: 6, text: '歌名 · 演唱者' }], style: { position: 'top', alignH: 'center', fontSize: 54, color: C.gold, fx: titleFx(C.gold, 'rgba(20,10,0,0.6)') } },
    ],
  },
  /* ---------- 歌词 ---------- */
  {
    id: 'sc-ly-vertical', cat: 'karaoke', vip: true, name: '歌词 · 竖排',
    desc: '右侧竖排歌词，从右向左，适合古风/MV',
    tracks: [
      { name: '竖排歌词', role: 'vocal', filter: { all: true }, style: { direction: 'v', position: 'center', alignH: 'right', fontSize: 58, color: C.white, fx: karaokeFx(C.white, C.gold) } },
    ],
  },
  {
    id: 'sc-ly-float', cat: 'karaoke', vip: true, name: '歌词 · 飘动',
    desc: '歌词自下而上飘动淡入，适合片头/氛围',
    tracks: [
      { name: '飘动歌词', role: 'vocal', filter: { all: true }, style: { motion: { from: [0.5, 0.78], to: [0.5, 0.42], dur: 1.2 }, fontSize: 60, color: C.cyan, fx: { ...karaokeFx(C.cyan), anim: { type: 'fade', dur: 500 } } } },
    ],
  },
  /* ---------- 位置 ---------- */
  {
    id: 'sc-grid-four', cat: 'grid', name: '位置 · 四角标注',
    desc: '四个角落各一条轨道，适合多信息同屏',
    tracks: [
      { name: '左上角', role: 'caption', style: { anchor: [0.14, 0.12], alignH: 'left', fontSize: 40, color: C.green, fx: titleFx(C.green) } },
      { name: '右上角', role: 'caption', style: { anchor: [0.86, 0.12], alignH: 'right', fontSize: 40, color: C.gold, fx: titleFx(C.gold) } },
      { name: '左下角', role: 'caption', style: { anchor: [0.14, 0.88], alignH: 'left', fontSize: 40, color: C.blue, fx: titleFx(C.blue) } },
      { name: '右下角', role: 'caption', style: { anchor: [0.86, 0.88], alignH: 'right', fontSize: 40, color: C.pink, fx: titleFx(C.pink) } },
    ],
  },
];

export const SCENE_BY_ID = Object.fromEntries(SCENE_TEMPLATES.map(t => [t.id, t]));

// 应用场景模板：替换 tracks[]、开启 multiTrack；歌名条等内嵌 subs 按工程时长补全
export function applySceneTemplate(project, tplId) {
  const tpl = SCENE_BY_ID[tplId];
  if (!tpl) return project;
  const first = (project.subtitles || [])[0];
  const baseT = first ? Math.max(0, (first.start || 0) - 0.5) : 0;
  const tracks = tpl.tracks.map(def => makeTrack({
    name: def.name,
    role: def.role,
    filter: def.filter || null,
    subs: (def.subs || []).map(s => ({ ...s, start: baseT, end: baseT + (s.end || 6) })),
    style: { ...(def.style || {}) },
  }));
  return {
    ...project,
    multiTrack: true,
    tracks,
    sceneTemplateId: tplId,
  };
}

// 关闭多轨（回到单轨），保留 tracks 数据以便下次开启
export function disableMultiTrack(project) {
  return { ...project, multiTrack: false };
}
