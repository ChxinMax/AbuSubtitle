/* ============================================================
 * 字体规范化：保证 预览(CSS) / 导出(ASS Fontname) / 烧录(libass) 用同一个字体名。
 *
 * 背景：
 * - ASS 的 Style 行是逗号分隔，字体名里若带逗号（如 CSS fallback 串
 *   "SimSun, serif"）会把列打乱，libass 解析失败。
 * - ASS/libass 不认 CSS 通用族名（sans-serif/serif/monospace），
 *   直接写进 Fontname 会静默回退到默认字体，与浏览器预览不一致。
 *
 * 本文件与后端 server.py 的 normalize_font / _FONT_GENERIC_MAP 语义保持一致。
 * ============================================================ */

// CSS 通用族名 -> 具体字体名（Windows 平台，与本系统 GDI 字体枚举一致）
export const FONT_GENERIC_MAP = {
  'sans-serif': 'Microsoft YaHei',
  'serif': 'SimSun',
  'monospace': 'Consolas',
  'system-ui': 'Microsoft YaHei',
  'cursive': 'KaiTi',
  'fantasy': 'SimHei',
};

// 默认字体：具体字体名，不用 CSS 通用族名，保证三端一致
export const DEFAULT_FONT = 'Microsoft YaHei';

// ---------------------------------------------------------------------------
// 字体映射的单一真源在后端 server.py（/api/fonts 下发 aliases + labels）。
// 下面两份是「接口尚未加载时」的兜底默认值，必须与后端一致，由 tests/parity 对拍锁定。
// 启动时调用 configureFontMappings() 用后端数据覆盖，之后以后端为准。
// ---------------------------------------------------------------------------
let bundledAliases = {
  '志莽行书': 'Zhi Mang Xing',
  '霞鹜文楷': 'LXGW WenKai TC',
  '霞鹜文楷 tc': 'LXGW WenKai TC',
  '未来荧黑': 'Glow Sans SC',
  '未来荧黑 glow sans sc': 'Glow Sans SC',
  '得意黑': 'Smiley Sans',
  '得意黑 smiley sans': 'Smiley Sans',
};
let bundledLabels = {
  'Zhi Mang Xing': '志莽行书 · 内置',
  'LXGW WenKai TC': '霞鹜文楷 · 内置',
  'Glow Sans SC': '未来荧黑 · 内置',
  'Smiley Sans': '得意黑 · 内置',
};

/** 用后端 /api/fonts 下发的映射覆盖兜底值（单一真源）。 */
export function configureFontMappings({ aliases, labels } = {}) {
  if (aliases && typeof aliases === 'object') bundledAliases = aliases;
  if (labels && typeof labels === 'object') bundledLabels = labels;
}

/** 返回当前兜底映射（对拍测试用；调用 configureFontMappings 后为后端真源值）。 */
export function getFontMappings() {
  return { aliases: { ...bundledAliases }, labels: { ...bundledLabels } };
}

/**
 * 把任意字体值规范化成单个字体名。
 * - 复合 CSS 字体串（"SimSun, serif"）取第一段
 * - CSS 通用族名映射成具体字体名
 * - 中文别名映射成内置字库真实族名
 * - 去引号、去首尾空白
 */
export function normalizeFont(value, fallback = DEFAULT_FONT) {
  if (!value) return fallback;
  const first = String(value).split(',')[0].trim().replace(/^["']|["']$/g, '').trim();
  if (!first) return fallback;
  const key = first.toLowerCase();
  if (bundledAliases[key]) return bundledAliases[key];
  return FONT_GENERIC_MAP[key] || first;
}

// 字体中文友好名（用于下拉显示，value 仍是真实字体名）
export const FONT_LABELS = {
  'Microsoft YaHei': '微软雅黑',
  'SimHei': '黑体',
  'SimSun': '宋体',
  'KaiTi': '楷体',
  'FangSong': '仿宋',
  'DengXian': '等线',
  'Consolas': '等宽 · Consolas',
  'Arial': 'Arial',
  'Calibri': 'Calibri',
  'Times New Roman': 'Times New Roman',
};

/** 字体的显示名：中文友好名优先，内置字体用后端下发的标签，未收录的原样显示。 */
export function fontLabel(value) {
  if (!value || value === 'sans-serif') return '系统默认';
  const norm = normalizeFont(value);
  return FONT_LABELS[norm] || bundledLabels[norm] || FONT_LABELS[value] || bundledLabels[value] || value;
}

// 中英文字体名别名：中文 Windows 枚举出中文族名，工程/ASS 常用英文名，指向同一字体。
// 用于判断"是否已安装"，避免把微软雅黑误报成未安装。与后端 _FONT_ALIASES 保持一致。
const FONT_ALIASES = {
  'microsoft yahei': ['microsoft yahei', '微软雅黑'],
  'simhei': ['simhei', '黑体'],
  'simsun': ['simsun', '宋体', '新宋体'],
  'kaiti': ['kaiti', '楷体', '楷体_gb2312'],
  'fangsong': ['fangsong', '仿宋', '仿宋_gb2312'],
  'dengxian': ['dengxian', '等线'],
  'consolas': ['consolas'],
  'arial': ['arial'],
  // 内置字体不在此列：它们走 isBundledFont 判断，不需要系统安装检测。
};

/** 判断字体是否属于内置字体库（随软件分发，换电脑不丢）。 */
export function isBundledFont(value, bundledFonts) {
  if (!value || !bundledFonts || !bundledFonts.length) return false;
  const norm = normalizeFont(value).toLowerCase();
  return bundledFonts.some(f => f.toLowerCase() === norm);
}

/** 判断字体是否已安装（systemFonts 为后端枚举的族名数组），含中英文别名。 */
export function fontInstalled(value, systemFonts) {
  if (!value || value === 'sans-serif') return true;
  if (!systemFonts || !systemFonts.length) return true; // 枚举失败时不误报
  const norm = normalizeFont(value).toLowerCase();
  const aliases = FONT_ALIASES[norm] || [norm];
  const installed = systemFonts.map(f => f.toLowerCase());
  return aliases.some(a => installed.includes(a));
}

// ---------------- 内置字体浏览器加载 ----------------
// 内置字体文件在 backend/assets/fonts/，浏览器 canvas 只认系统已注册字体，
// 不认识项目里的文件。通过 @font-face 从后端 /api/fonts/file 加载，让预览
// 的 ctx.font 能匹配到内置字体，与导出（libass + fontsdir）保持一致。
// 值是文件名字符串或 [{file, weight}] 数组。未来荧黑需注册真实 Bold 字重，
// 否则浏览器合成粗体与 libass 选真实 Bold.otf 的导出效果不一致。
const BUNDLED_FACE_FILES = {
  '思源黑体': 'SourceHanSansSC-Regular.otf',
  'Source Han Sans SC': 'SourceHanSansSC-Regular.otf',
  '思源宋体 CN': 'SourceHanSerifCN-Regular.otf',
  'Source Han Serif CN': 'SourceHanSerifCN-Regular.otf',
  'Zhi Mang Xing': 'ZhiMangXing-Regular.ttf',
  'LXGW WenKai TC': 'LXGWWenKai-TC-Regular.ttf',
  'Glow Sans SC': [
    { file: 'GlowSansSC-Normal-Regular.otf', weight: 400 },
    { file: 'GlowSansSC-Normal-Bold.otf', weight: 700 },
  ],
  'Smiley Sans': 'SmileySans-Oblique.ttf',
};

let bundledFontsPromise = null;

/**
 * 注册并加载全部内置字体到浏览器，返回 Promise（全部就绪后 resolve）。
 * 幂等：多次调用返回同一个 Promise。font-family 用真实族名，与 ASS Fontname 一致。
 */
export function loadBundledFonts() {
  if (bundledFontsPromise) return bundledFontsPromise;
  if (typeof document === 'undefined' || !document.fonts) return Promise.resolve();

  const faces = [];
  for (const [family, entry] of Object.entries(BUNDLED_FACE_FILES)) {
    // 兼容两种写法：字符串=单字重；数组=[{file,weight}] 多字重
    const variants = typeof entry === 'string'
      ? [{ file: entry, weight: 400 }]
      : entry;
    for (const v of variants) {
      const url = '/api/fonts/file?name=' + encodeURIComponent(v.file);
      const style = document.createElement('style');
      // 不写 format()：OTF(CFF) 与 TTF 混用，让浏览器按文件头自动识别
      const weightCss = v.weight === 400 ? '' : 'font-weight:' + v.weight + ';';
      style.textContent = '@font-face{font-family:"' + family + '";src:url("' + url + '");' + weightCss + 'font-display:swap;}';
      document.head.appendChild(style);
      const weightPrefix = v.weight === 400 ? '' : v.weight + ' ';
      faces.push(document.fonts.load(weightPrefix + '16px "' + family + '"', '测试字体').catch(() => {}));
    }
  }
  bundledFontsPromise = Promise.all(faces).then(() => true).catch(() => false);
  return bundledFontsPromise;
}
