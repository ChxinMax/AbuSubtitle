/**
 * 卡拉OK时间语义 —— 预览与导出的单一真源
 *
 * 历史背景：预览(Canvas)与导出(ASS)各自实现了一遍 delay/hold/逐字映射，
 * 两处常量不同（前端用 1/30、后端用 0.001），导致「空格丢失/描边0回退/
 * 字体不显示/变色糊字」等一致性 bug 反复出现。本模块把这套纯时间语义
 * 收敛为唯一实现，预览直接引用；后端 server.py 实现同一规范，由
 * tests/parity 对拍测试锁定两边逐字段一致。
 *
 * 约定：所有时间单位为秒。禁止在本文件引入渲染相关逻辑（颜色/描边/字体），
 * 那属于渲染层，不是时间语义。
 */

/** 钳制延时：不早于 start，不晚到把 span 压成 0（保留 1ms 最小变色窗口）。 */
export function clampDelay(rawDelay, span) {
  const spanMs = Math.max(0, Number(span) || 0);
  const raw = Number(rawDelay);
  const v = Number.isFinite(raw) ? raw : 0;
  return Math.max(0, Math.min(Math.max(0, spanMs - 0.001), v));
}

/** 钳制停留：不允许负值。 */
export function clampHold(rawHold) {
  const raw = Number(rawHold);
  return Math.max(0, Number.isFinite(raw) ? raw : 0);
}

/**
 * 计算一行字幕的卡拉OK时间语义（预览与导出共用）。
 * @param {object} s 字幕行 {start,end,karaDelay?,karaHold?}
 * @param {object} style 轨道/全局 style {karaokeDelay?,karaokeHold?}
 * @param {number} fps 帧率，仅用于未打点行的 1 帧回退，默认 30
 * @returns {{start:number,end:number,span:number,delay:number,hold:number,
 *            sweepStart:number,visibleEnd:number,kfScale:number}}
 */
export function karaTiming(s, style, fps = 30) {
  const start = Number(s?.start) || 0;
  const rawEnd = Number(s?.end);
  const minLen = 1 / fps;
  const end = Number.isFinite(rawEnd) && rawEnd > start ? rawEnd : start + minLen;
  const span = end - start;

  const rawDelay = Number(s?.karaDelay ?? style?.karaokeDelay ?? 0);
  const delay = clampDelay(rawDelay, span);
  const rawHold = Number(s?.karaHold ?? style?.karaokeHold ?? 0);
  const hold = clampHold(rawHold);

  return {
    start, end, span, delay, hold,
    sweepStart: start + delay,
    visibleEnd: end + hold,
    // 逐字时长压缩系数：把整句逐字时间压进 [sweepStart, end] 窗口。
    // 钳制下限 0.001 与后端 server.py 的 kara_timing() 严格对齐（对拍锁定）。
    kfScale: span > 0 ? Math.max(0.001, (span - delay) / span) : 1.0,
  };
}

/**
 * 把逐字时间从原句 [start,end] 压缩映射到变色窗口 [sweepStart,end]。
 * 纯函数，不依赖 canvas。返回带 start/end 的新数组，保留原始字段。
 */
export function remapSyllablesForDelay(syllables, kt) {
  const arr = (syllables || []).filter(
    (w) => w && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end))
  );
  if (!arr.length || kt.delay <= 0) return arr;
  const ratio = kt.kfScale;
  return arr.map((w) => ({
    ...w,
    start: +(kt.sweepStart + (Number(w.start) - kt.start) * ratio).toFixed(4),
    end: +(kt.sweepStart + (Number(w.end) - kt.start) * ratio).toFixed(4),
  }));
}
