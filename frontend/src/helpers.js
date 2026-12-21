// 跨页面共享的纯函数：时间显示与打点状态判定。
// 抽出来供 pages.jsx 与 Editor 共用，避免把大组件文件互相 import。

export function isPunched(s) {
  return !!(s && s.start != null && s.end != null
    && isFinite(Number(s.start)) && isFinite(Number(s.end))
    && Number(s.end) > Number(s.start));
}

export function fmt(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const m = Math.floor(s / 60), ss = Math.floor(s % 60), cs = Math.floor((s % 1) * 100);
  return String(m).padStart(2, '0') + ':' + String(ss).padStart(2, '0') + '.' + String(cs).padStart(2, '0');
}

export function formatDur(sec) {
  const s = Math.max(0, Number(sec) || 0);
  return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
}
