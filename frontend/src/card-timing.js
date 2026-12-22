// 片头/片尾卡片：前后端共用的时间语义（与 backend/server.py 的 card_window 对拍锁定）。
// 规则：
//   - 片头窗口 [0, duration)；片尾窗口 [total-duration, total)
//   - duration 单位为秒；total 为工程总时长（未配置时用字幕结束时间）
//   - fade 为淡入淡出秒数，两端各占 fade，窗口长度需 > 2*fade 才生效
//   - enabled=false 或文字为空时不渲染

export const DEFAULT_INTRO = Object.freeze({
  enabled: false, text: '', duration: 3, fontSize: 64,
  color: '#ffffff', position: 'center', fade: 0.5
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
