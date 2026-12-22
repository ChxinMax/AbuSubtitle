// frontend/src/components/CanvasTextLayer.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useRef } from 'react';
import { parseAssEffect } from '../canvas-engine.js';
import { isPunched } from '../helpers.js';
import { trackStyle, trackSubs } from '../track-model.js';

export function CanvasTextLayer({ project, time, cv, track, tool, onCreateAt, onPatchBox, onText }) {
  const frameRef = React.useRef(null);
  const dragRef = React.useRef(null);             // 拖动实时状态（ref 避免闭包读旧值）
  const [drag, setDrag] = React.useState(null);   // 仅用于渲染 dragging 高亮
  const [editing, setEditing] = React.useState(null); // {id,val}
  const st = trackStyle(project, track);
  const W = cv.w, H = cv.h, S = Math.min(W, H) / 1080;
  const list = (track ? trackSubs(project, track) : (project.subtitles || []))
    .filter(s => isPunched(s) && time >= s.start - 0.001 && time <= s.end + 0.001)
    .slice(0, Math.max(1, st.maxLines || 2));
  const measureCtx = React.useMemo(() => { try { return document.createElement('canvas').getContext('2d'); } catch (e) { return null; } }, []);
  const rectOf = (s) => {
    const ass = parseAssEffect(s.effect, time, s, Math.max(0.1, s.end - s.start));
    const baseFs = ass.fontSize || st.fontSize || 60;
    let fs = baseFs * S, cx, cy;
    if (s.box && typeof s.box === 'object') {
      cx = (s.box.x ?? 0.5) * W; cy = (s.box.y ?? 0.5) * H; fs *= (s.box.scale || 1);
    } else {
      const ah = st.alignH || 'center';
      cx = ah === 'left' ? W * 0.16 : ah === 'right' ? W * 0.84 : W / 2;
      const pos = st.position || 'bottom';
      cy = pos === 'top' ? 90 * S : pos === 'center' ? H / 2 : H - 130 * S;
      if (st.anchor && Array.isArray(st.anchor)) { cx = st.anchor[0] * W; cy = st.anchor[1] * H; }
      if (ass.pos) { cx = ass.pos[0] * W / 1280; cy = ass.pos[1] * H / 720; }
    }
    const text = s.text || '';
    let tw = Array.from(text).length * fs;
    if (measureCtx) { measureCtx.font = (st.fontWeight || 'bold') + ' ' + fs + 'px ' + (st.fontFamily || 'sans-serif'); tw = measureCtx.measureText(text).width || tw; }
    const bx = s.box && typeof s.box === 'object' ? (s.box.scale || 1) : 1;
    return { cx, cy, w: Math.max(24 * bx, tw + 18 * S * bx), h: fs * 1.35, fs };
  };
  const beginDrag = (e, s, mode) => {
    e.stopPropagation(); e.preventDefault();
    if (mode === 'move') setEditing(null);
    const r = rectOf(s);
    const orig = s.box && typeof s.box === 'object' ? { x: s.box.x ?? 0.5, y: s.box.y ?? 0.5, scale: s.box.scale || 1 }
      : { x: r.cx / W, y: r.cy / H, scale: 1 };
    const fr0 = frameRef.current.getBoundingClientRect();
    const dragState = { id: s.id, mode, sx: e.clientX, sy: e.clientY, orig,
      cx: fr0.left + r.cx / W * fr0.width, cy: fr0.top + r.cy / H * fr0.height }; // 中心点屏幕坐标
    dragRef.current = dragState;
    setDrag(dragState);
    const move = (ev) => {
      const d = dragRef.current; if (!d) return;
      const fr = frameRef.current ? frameRef.current.getBoundingClientRect() : fr0;
      if (d.mode === 'move') {
        const nx = d.orig.x + (ev.clientX - d.sx) / Math.max(1, fr.width);
        const ny = d.orig.y + (ev.clientY - d.sy) / Math.max(1, fr.height);
        onPatchBox(d.id, { x: +Math.max(0, Math.min(1, nx)).toFixed(4), y: +Math.max(0, Math.min(1, ny)).toFixed(4) });
      } else {
        // 沿角点径向投影计算倍率：向外拖放大、向内拖缩小，拖过中心也不会反向放大
        const vx = d.sx - d.cx, vy = d.sy - d.cy;
        const r0 = Math.hypot(vx, vy);
        const ux = vx / Math.max(1, r0), uy = vy / Math.max(1, r0);
        const delta = (ev.clientX - d.sx) * ux + (ev.clientY - d.sy) * uy;
        const sc = Math.max(0.25, Math.min(5, d.orig.scale * ((r0 + delta) / Math.max(20, r0))));
        onPatchBox(d.id, { scale: +sc.toFixed(3) });
      }
    };
    const up = () => { dragRef.current = null; setDrag(null); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
  };
  const onFrameDown = (e) => {
    if (e.button !== 0) return;
    const fr = frameRef.current.getBoundingClientRect();
    const nx = (e.clientX - fr.left) / Math.max(1, fr.width);
    const ny = (e.clientY - fr.top) / Math.max(1, fr.height);
    if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return;
    setEditing(null);
    // 文字工具在空白处单击新增；选择工具只取消编辑，不误增字幕行
    if (tool !== 'text') return;
    const id = onCreateAt(+nx.toFixed(4), +ny.toFixed(4));
    // 创建会触发 project 更新与重渲染，延迟一帧再进入编辑态，避免被 null 覆盖
    if (id) setTimeout(() => setEditing({ id, val: '' }), 0);
  };
  const commitEdit = () => {
    if (editing) { onText(editing.id, editing.val); setEditing(null); }
  };
  return <div className="canvas-text-layer" ref={frameRef} onMouseDown={onFrameDown}>
    <div className="canvas-layer-tip">{tool === 'text'
      ? '文字工具：空白单击新增 · 双击改文字 · 拖框移动 · 拖角点缩放文字'
      : '选择工具：拖动字幕移动/缩放 · 双击改文字 · 按 T 在空白处新增'}</div>
    {list.map(s => {
      const r = rectOf(s);
      const sc = s.box && typeof s.box === 'object' ? (s.box.scale || 1) : 1;
      const isEditing = editing && editing.id === s.id;
      return <div key={s.id}
        className={'canvas-sub-box' + (isEditing ? ' editing' : '') + (drag && drag.id === s.id ? ' dragging' : '')}
        style={{ left: ((r.cx - r.w / 2) / W * 100) + '%', top: ((r.cy - r.h / 2) / H * 100) + '%',
          width: (r.w / W * 100) + '%', height: (r.h / H * 100) + '%' }}
        onMouseDown={e => beginDrag(e, s, 'move')}
        onDoubleClick={e => { e.stopPropagation(); setEditing({ id: s.id, val: s.text || '' }); }}>
        <span className="canvas-sub-size" style={{ fontSize: Math.max(11, Math.min(44, 12 * sc)) + 'px' }}>
          字号 {Math.round(r.fs)} · {sc.toFixed(2)}×
        </span>
        {isEditing
          ? <input className="canvas-sub-input" autoFocus value={editing.val}
              onMouseDown={e => e.stopPropagation()}
              onChange={e => setEditing({ ...editing, val: e.target.value })}
              onBlur={commitEdit}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commitEdit(); } if (e.key === 'Escape') setEditing(null); }} />
          : (!s.text && <span className="canvas-sub-text" style={{ fontSize: Math.max(12, Math.min(48, 12 * sc)) + 'px' }}>双击输入文字</span>)}
        {['lt', 't', 'rt', 'l', 'r', 'lb', 'b', 'rb'].map(k =>
          <span key={k} className={'canvas-handle ' + k} onMouseDown={e => beginDrag(e, s, 'scale')}></span>)}
      </div>;
    })}
  </div>;
}


/* ============ 花字/特效模板库 ============ */
