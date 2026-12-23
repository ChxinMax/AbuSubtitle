// frontend/src/constants.js · AbuSubtitle 工业级字幕工作站 V1.0
import { DEFAULT_FONT } from './font-utils.js';

export const APP_BRAND = 'AbuSubtitle';
export const APP_NAME = '工业级字幕工作站';
export const APP_VERSION = 'V1.0';
export const APP_TITLE = APP_NAME + ' ' + APP_VERSION;
export const APP_FULL = APP_BRAND + ' ' + APP_TITLE;
// GitHub 仓库地址：与后端 APP_GITHUB_URL（环境变量 ABSUB_GITHUB_URL）同源，
// 仓库建好后改这一处即可；运行时以后端 /api/config 下发值为准。
export const APP_GITHUB_URL = 'https://github.com/ChxinMax/AbuSubtitle';

export const NAV = [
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
    { path: '/diagnostics', icon: '◈', label: '系统诊断', tone: 'cyan' },
    { icon: '⛃', label: '数据备份', tone: 'violet', path: '/backup' },
    { icon: '≡', label: '任务中心', tone: 'green',  path: '/tasks' },
  ]},
  { group: '支持', items: [
    { path: '/help',  icon: '?',  label: '帮助',             tone: 'amber' },
    { path: '/about', icon: 'ⓘ', label: '关于 AbuSubtitle', tone: 'amber' },
  ]},
];


export const DEFAULT_STYLE = {
  // 具体字体名，不用 CSS 通用族名——保证浏览器预览与 ASS Fontname/烧录 libass 用同一个字体
  kind: 'karaoke', fontSize: 60, fontFamily: DEFAULT_FONT, fontWeight: 'bold',
  primary: '#ffffff', secondary: '#35c8ff', outline: '#000000', outlineWidth: 3,
  maxLines: 2, gapHold: true, karaokeMode: 'sweep',
  karaokeDelay: 0, karaokeHold: 0
};

// 字体下拉：value 同时用于 CSS font-family（预览）与 ASS Fontname（导出/烧录），保证两边一致
// 只列 Windows 常见中文字体；跨平台的苹方/思源若本机已装会出现在 systemFonts 枚举里，不在此硬编码。
export const FONT_OPTIONS = [
  { v: 'sans-serif', label: '系统默认' },
  { v: 'Microsoft YaHei', label: '微软雅黑' },
  { v: 'SimHei', label: '黑体' },
  { v: 'SimSun', label: '宋体' },
  { v: 'KaiTi', label: '楷体' },
  { v: 'FangSong', label: '仿宋' },
  { v: 'DengXian', label: '等线' },
];

// 画布规格：横屏 / 竖屏 / 方屏 / 自定义。写入 settings.canvas，全链路（预览·安全区·WYSIWYG·导出）共用
export const CANVAS_PRESETS = [
  { id: 'landscape-1080p', name: '横屏 1920×1080', w: 1920, h: 1080, orientation: 'landscape' },
  { id: 'portrait-1080p', name: '竖屏 1080×1920', w: 1080, h: 1920, orientation: 'portrait' },
  { id: 'square-1080', name: '方屏 1080×1080', w: 1080, h: 1080, orientation: 'square' },
  { id: 'custom', name: '自定义', w: 1280, h: 720, orientation: 'custom' },
];
export const DEFAULT_CANVAS = { preset: 'landscape-1080p', w: 1920, h: 1080, orientation: 'landscape' };

// 工程级帧率：时间轴刻度 / 时间码 SMPTE / 逐帧微调 / SCC·EDL·MicroDVD 帧码导出全链路共用（后端从 settings.fps 读）
export const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 60];
// 时间码显示格式：smpte=HH:MM:SS:FF（帧级），seconds=MM:SS.cc（厘秒）
export const TIMECODE_FORMATS = [['smpte', 'SMPTE 帧码 (HH:MM:SS:FF)'], ['seconds', '秒 · 厘秒 (MM:SS.cc)']];
// 预览底色：预设键 black/green/red 或任意 #RRGGBB 自定义色，同时作为纯色背景 MP4 的导出底色
export const PREVIEW_BG = [['black', '黑色', '#000000'], ['green', '绿幕', '#00b40a'], ['red', '红幕', '#d32f2f']];
export const isHexColor = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
export const previewBgColor = (v) => (PREVIEW_BG.find(([k]) => k === v)?.[2]) || (isHexColor(v) ? String(v).toLowerCase() : '#000000');
export const previewBgName = (v) => (PREVIEW_BG.find(([k]) => k === v)?.[1]) || (isHexColor(v) ? String(v).toUpperCase() : '黑色');

// 老工程兼容：从 settings 还原 canvas（新版读 settings.canvas，旧版读 resolution 字符串）
export function canvasOf(project) {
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
export function canvasRes(c) { return c.w + 'x' + c.h; }
// 工程模式归一化：老工程 mode 里可能是 presetId（cinema/gold/...），统一收敛到 karaoke/media/live
export function modeOf(project) {
  const m = project && project.mode;
  if (m === 'media' || m === 'live' || m === 'karaoke') return m;
  return 'karaoke';
}

// 系统样式模板库：按模式分组，与工程分离；项目存 templateId + style 覆盖值
export const BUILTIN_TEMPLATES = [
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

export const MODES = [
  { id: 'karaoke', name: '卡拉 OK 模式', desc: '逐词扫光 · 歌词级时间轴', icon: '♫', path: '/new' },
  { id: 'media', name: '媒体制作模式', desc: '影视字幕 · 双语 · QC · 成片', icon: '▤', path: '/new' },
  { id: 'live', name: '实时直播模式', desc: '麦克风流式识别 · OBS 透明输出', icon: '●', path: '/live' },
];


export const clampLayout = (v, min, max, fallback) => Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : fallback;
// 默认布局基准：三栏 + 底部时间轴的黄金比例（编辑区/预览区均衡，属性区略窄，时间轴留足高度）
// 数值取自 1680px 宽窗口的实测渲染尺寸（左 613 / 右 410 / 底 292，中间预览自适应≈613）
export const DEFAULT_LAYOUT = { leftW: 613, rightW: 410, bottomH: 292 };

