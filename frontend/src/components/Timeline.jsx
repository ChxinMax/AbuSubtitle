// frontend/src/components/Timeline.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useRef } from 'react';
import { isPunched, fmt } from '../helpers.js';
import { Editor } from './Editor.jsx';

export function SylStrip({ s, onSylDown, onGapDown, dragK, dragGap }) {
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
export function KaraBand({ s, delay, hold, onDelayDown, onHoldDown, dragEdge }) {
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
export function TlIcon({ kind }) {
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

export function Timeline({ subtitles = [], time = 0, duration = 0, onSeek, fps = 30, live = false, waveform = null, onRegion = null, filmstrip = [], onAddTrack = null, tracks = [], activeTrackId = '__main__', selectedId = null, onSelectTrack = null, onClipSelect = null, onClipChange = null, onSylChange = null, onClipCut = null, onClipMove = null, onKaraDelayChange = null, karaDelayDefault = 0, onKaraHoldChange = null, karaHoldDefault = 0, tool = 'select', setTool = null, spectrum = null, meter = 0, seekDisabled = false, cards = [], onCardClick = null, onCardEdit = null }) {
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
