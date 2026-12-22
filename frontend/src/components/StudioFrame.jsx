// frontend/src/components/StudioFrame.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useRef } from 'react';
import { APP_BRAND, APP_VERSION, CANVAS_PRESETS, canvasOf, canvasRes, MODES, clampLayout, DEFAULT_LAYOUT } from '../constants.js';

export function StudioFrame({ project, dirty, mode, onModeChange, go, health, left, right, bottom, children, onSave, onSaveAs, onClose, onExport, onEditAction = null, onCanvasChange = null, onRename = null, onUndo = null, canUndo = false, onRedo = null, canRedo = false }) {
  const p = project;
  // ===== 可拖拽面板布局：左栏宽 / 右栏宽 / 底部时间轴高（持久化到 localStorage） =====
  const [layout, setLayout] = useState(() => {
    try {
      const s = JSON.parse(localStorage.getItem('abusub.layout.v1') || '{}');
      return {
        leftW: clampLayout(s.leftW, 140, 620, DEFAULT_LAYOUT.leftW),
        rightW: clampLayout(s.rightW, 120, 560, DEFAULT_LAYOUT.rightW),
        bottomH: clampLayout(s.bottomH, 110, 460, DEFAULT_LAYOUT.bottomH),
      };
    } catch { return { ...DEFAULT_LAYOUT }; }
  });
  const startResize = (dir, e) => {
    e.preventDefault();
    const sx = e.clientX, sy = e.clientY;
    const base = { ...layout };
    const onMove = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      const next = { ...base };
      if (dir === 'left') next.leftW = clampLayout(base.leftW + dx, 140, Math.min(620, window.innerWidth - base.rightW - 120));
      if (dir === 'right') next.rightW = clampLayout(base.rightW - dx, 120, Math.min(560, window.innerWidth - base.leftW - 260));
      if (dir === 'bottom') next.bottomH = clampLayout(base.bottomH - dy, 110, Math.min(460, window.innerHeight - 200));
      setLayout(next);
    };
    const cls = dir === 'bottom' ? 'abusub-resizing-h' : 'abusub-resizing-v';
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.classList.remove(cls);
      setLayout(cur => { try { localStorage.setItem('abusub.layout.v1', JSON.stringify(cur)); } catch {} return cur; });
    };
    document.body.classList.add(cls);
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  };
  // 时间轴右侧竖条：拖动直接伸缩时间轴高度（与顶部 splitter 共用同一套逻辑）
  const resizeBottomRef = useRef(null);
  resizeBottomRef.current = (e) => startResize('bottom', e);
  useEffect(() => {
    const onResize = (e) => { if (resizeBottomRef.current) resizeBottomRef.current(e.detail); };
    window.addEventListener('abusub-resize-bottom', onResize);
    return () => window.removeEventListener('abusub-resize-bottom', onResize);
  }, []);
  const layoutStyle = {
    '--left-w': layout.leftW + 'px',
    '--right-w': layout.rightW + 'px',
    '--bottom-h': layout.bottomH + 'px',
  };
  const [modeMenu, setModeMenu] = useState(false);
  const [canvasMenu, setCanvasMenu] = useState(false);   // 顶栏画布规格下拉
  const [renaming, setRenaming] = useState(false);       // studio-meta 行：工程名重命名
  const [nameDraft, setNameDraft] = useState('');
  const beginRename = () => { if (!onRename) return; setNameDraft(p?.name || '未命名工程'); setRenaming(true); };
  const commitRename = async () => {
    setRenaming(false);
    const name = nameDraft.trim();
    if (!name || name === p?.name) return;
    if (onRename) await onRename(name);
  };
  const [openMenu, setOpenMenu] = useState(null);   // 当前展开的顶级菜单 label
  const menuRef = useRef(null);
  const modeRef = useRef(null);   // 模式切换下拉容器（独立于菜单 nav，需一起判定"点击内部"）
  const canvasRef = useRef(null); // 画布规格下拉容器
  // 点击菜单/模式/画布下拉外部才关闭；点下拉内部不关，避免 mousedown 卸载 DOM 导致 click 落空
  useEffect(() => {
    const onDoc = (e) => {
      const inMenu = menuRef.current && menuRef.current.contains(e.target);
      const inMode = modeRef.current && modeRef.current.contains(e.target);
      const inCanvas = canvasRef.current && canvasRef.current.contains(e.target);
      if (!inMenu && !inMode && !inCanvas) { setOpenMenu(null); setModeMenu(false); setCanvasMenu(false); }
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);
  // 菜单项：[label, action, opts]；action '-' 为分隔线，其余走 runAction
  const runAction = (action, opts = {}) => {
    setOpenMenu(null);
    switch (action) {
      case 'save': if (onSave) onSave(); break;
      case 'saveas': if (onSaveAs) onSaveAs(); break;
      case 'undo': if (onUndo) onUndo(); break;
      case 'redo': if (onRedo) onRedo(); break;
      case 'close': if (onClose) onClose(); break;
      case 'resetLayout': {
        // 恢复到工程默认布局（与首次打开的黄金比例一致），并同步持久化
        const d = { ...DEFAULT_LAYOUT };
        setLayout(d);
        try { localStorage.setItem('abusub.layout.v1', JSON.stringify(d)); } catch {}
        break;
      }
      default:
        // 编辑器注入的自定义动作（轨道/贴纸等），返回 true 表示已处理
        if (onEditAction && onEditAction(action)) break;
        // 工具栏类动作只在编辑器内生效，非编辑器页面点选时不要误跳路由
        if (action && action.startsWith('act:')) break;
        if (action) go(action); // 路由路径
    }
  };
  const renderMenuItems = (items) => items.map((it, i) => {
    if (it[0] === '-') return <div className="studio-menu-sep" key={'sep' + i}></div>;
    const [label, action, opts] = it;
    return <button key={label + i} disabled={!!(opts && opts.disabled)}
      onClick={() => runAction(action, opts)}>{label}</button>;
  });
  // 模式切换：主编辑器传了 onModeChange 就原地切工程；直播/空编辑器等无回调页面按模式跳对应入口
  const changeMode = (m) => {
    if (onModeChange) { onModeChange(m); return; }
    if (m === 'live') { go('/live'); return; }
    go('/new?mode=' + m);
  };
  // 菜单按行业惯例分组：文件=工程生命周期；编辑=内容改动；视图=工作区呈现；
  // 工具=作用于当前工程的加工；工作区=跨页面的场景/运维入口；帮助=排障与说明。
  // 每个入口只出现一次，避免"字幕识别"在文件和识别里各挂一份这类重复。
  const menus = [
    { label: '文件', items: [
      ['新建项目', '/new'],
      ['打开工程库', '/projects'],
      '-',
      ...(onEditAction ? [
        ['导入音频 / 视频…', 'act:importMedia'],
        ['导入字幕文件…', 'act:importSubtitle'],
        '-',
      ] : []),
      ...(onSave ? [['保存', 'save'], ['另存为（副本）', 'saveas']] : []),
      '-',
      ...(onEditAction ? [['项目设置', 'act:openCanvas']] : []),
      '-',
      ['导出中心', '/export'],
      '-',
      ...(onClose ? [['关闭项目', 'close']] : []),
      ['返回首页', '/AbuSubtitle'],
    ] },
    { label: '编辑', items: [
      ...(onUndo ? [
        ['↶ 撤销 (Ctrl+Z)', 'undo', { disabled: !canUndo }],
        ['↷ 重做 (Ctrl+Shift+Z)', 'redo', { disabled: !canRedo }],
      ] : []),
      ...(onEditAction ? [
        '-',
        // 剪贴板：Premiere 编辑菜单核心三件套
        ['剪切 (Ctrl+X)', 'act:cut'],
        ['复制 (Ctrl+C)', 'act:copy'],
        ['粘贴到播放头 (Ctrl+V)', 'act:paste'],
        '-',
        // 字幕行编辑
        ['＋ 新增字幕行', 'act:addSub'],
        ['删除选中行 (Delete)', 'act:delSub'],
        ['合并到下一行', 'act:mergeNext'],
        ['从中间拆分', 'act:splitAt'],
        '-',
        ['查找 / 批量替换…', 'act:findReplace'],
      ] : []),
      ...(onUndo && onEditAction ? ['-'] : []),
      ...(onEditAction ? [
        // 轨道结构：真正改变工程结构的动作留在这里；面板/模板入口归到「视图」与属性面板
        ['＋ 新建字幕轨', 'act:addCaptionTrack'],
        ['＋ 添加图片 / 视频轨', 'act:addImageTrack'],
      ] : []),
      ...(onEditAction || onUndo ? [] : [['在编辑器中打开', '/editor']]),
    ] },
    { label: '视图', items: [
      ['恢复默认布局', 'resetLayout'],
      ...(onEditAction ? [
        '-',
        ['全屏预览', 'act:fullscreen'],
        ['轨道与贴纸面板', 'act:openTrackMgr'],
      ] : []),
    ] },
    { label: '工具', items: [
      // 编辑器内即时加工，按「打轴 → 校准 → 逐词 → 质检」的加工流水线顺序
      ...(onEditAction ? [
        ['⚡ 自动打轴', 'act:autoTiming'],
        ['时间校准（偏移 / 两点 / 多点）', 'act:timeCalib'],
        ['逐词编辑器', 'act:inspectorWord'],
        ['快速质检', 'act:inspectorQc'],
        '-',
      ] : []),
      // 独立流程页面
      ['字幕识别', '/asr'],
      ['质检 QC', '/qc'],
      ['双语翻译', '/bilingual'],
      ['审阅批注', '/review'],
    ] },
    { label: '工作区', items: [
      // 系统运维组：自检 → 队列 → 数据，与左侧导航「系统运维」组对齐
      ['系统诊断', '/diagnostics'],
      ['任务中心', '/tasks'],
      ['数据备份', '/backup'],
      '-',
      // 输出场景：工作流终点，收尾
      ['输出窗口', '/output'],
    ] },
    { label: '帮助', items: [
      ['使用帮助', '/help'],
      ...(onEditAction ? [['键盘快捷键', 'act:shortcuts']] : []),
      '-',
      ['关于 AbuSubtitle', '/about'],
    ] },
  ];
  return (
    <>
    <div className="studio" style={layoutStyle}>
      <header className="studio-top">
        <div className="studio-brand" onClick={() => go('/AbuSubtitle')} title="返回首页">
          <span className="studio-logo">A</span>
          <span className="studio-brand-name">{APP_BRAND}<em>{APP_VERSION}</em></span>
        </div>
        <div className="studio-mode-badge-wrap" ref={modeRef}>
          <button className="studio-mode-badge" title="当前项目模式 · 点击切换" onClick={() => setModeMenu(v => !v)}>
            <span className="studio-mode-dot"></span>{MODES.find(m => m.id === mode)?.name.replace('模式', '') || '卡拉 OK'}<span className="studio-mode-caret">▾</span>
          </button>
          {modeMenu && <div className="studio-mode-menu">
            <div className="studio-mode-menu-title">切换项目模式</div>
            {MODES.map(m => <button key={m.id} className={mode === m.id ? 'on' : ''}
              onClick={() => { setModeMenu(false); changeMode(m.id); }}>
              <span className="studio-mode-ico">{m.icon}</span>
              <span><b>{m.name}</b><small>{m.desc}</small></span>
              {mode === m.id && <span className="studio-mode-check">✓</span>}
            </button>)}
          </div>}
        </div>
        <nav className="studio-menu" ref={menuRef}>
          {menus.map(m => <div className={'studio-menu-item' + (openMenu === m.label ? ' open' : '')} key={m.label}>
            <button onClick={() => { setModeMenu(false); setOpenMenu(v => v === m.label ? null : m.label); }}>{m.label}</button>
            <div className="studio-menu-pop">
              {renderMenuItems(m.items)}
            </div>
          </div>)}
        </nav>
        <div className="studio-top-right">
          {onCanvasChange && <div className="studio-canvas-wrap" ref={canvasRef}>
            <button className="studio-canvas-btn" title="切换画布规格（预览·安全区·导出全链路共用）"
              onClick={() => { setModeMenu(false); setOpenMenu(null); setCanvasMenu(v => !v); }}>
              <span className="studio-canvas-ico">▣</span>{p ? canvasRes(canvasOf(p)).replace('x', '×') : '1920×1080'}<span className="studio-mode-caret">▾</span>
            </button>
            {canvasMenu && <div className="studio-canvas-menu">
              <div className="studio-mode-menu-title">画布规格 · 全链路共用</div>
              {CANVAS_PRESETS.map(c => {
                const cur = canvasOf(p || {});
                const on = cur.w === c.w && cur.h === c.h;
                return <button key={c.id} className={on ? 'on' : ''}
                  onClick={() => { setCanvasMenu(false); onCanvasChange({ preset: c.id, w: c.w, h: c.h, orientation: c.orientation }); }}>
                  <span className="studio-canvas-ico">{c.orientation === 'portrait' ? '▯' : c.orientation === 'square' ? '□' : '▭'}</span>
                  <b>{c.name}</b>
                  {on && <span className="studio-mode-check">✓</span>}
                </button>;
              })}
            </div>}
          </div>}
          <span className={'studio-status ' + (health?.gpu === 'cuda' ? 'ok' : '')}
            title={health?.gpuDetail ? '推理设备：' + health.gpuDetail + '\n引擎：' + (health?.engine || 'idle') : '本地推理引擎状态'}>
            <i className="studio-status-dot"></i>{health?.gpu === 'cuda' ? 'GPU 加速' : 'CPU 模式'} · {health?.engine || '待命'}
          </span>
          {onSave && <button className="studio-action" onClick={onSave}>保存{dirty ? ' •' : ''}</button>}
          {onExport && <button className="studio-action primary" onClick={onExport}>导出</button>}
        </div>
      </header>
      <div className="studio-main">
        <div className="studio-work">
          <div className="studio-meta">
            {renaming
              ? <input className="proj-rename-input" autoFocus value={nameDraft}
                  onChange={e => setNameDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={e => { if (e.key === 'Enter') commitRename(); if (e.key === 'Escape') setRenaming(false); }} />
              : <span className={'proj-rename' + (onRename ? '' : ' readonly')} title={onRename ? '点击重命名工程' : ''} onClick={beginRename}>
                  项目名称：{p?.name || '未命名工程'}{onRename && <span className="proj-rename-pen">✎</span>}{dirty && <i className="studio-dirty" title="有未保存修改">●</i>}
                </span>}
          </div>
          <div className="studio-body">
            <aside className="studio-left">{left}</aside>
            <div className="studio-splitter studio-splitter-v" title="拖动调整左侧面板宽度" onMouseDown={e => startResize('left', e)}><i></i></div>
            <main className="studio-center">{children}</main>
          </div>
        </div>
        <div className="studio-splitter studio-splitter-v studio-splitter-right" title="拖动调整属性面板宽度" onMouseDown={e => startResize('right', e)}><i></i></div>
        <aside className="studio-right">{right}</aside>
      </div>
      <div className="studio-splitter studio-splitter-h" title="拖动调整时间轴高度" onMouseDown={e => startResize('bottom', e)}><i></i></div>
      <footer className="studio-bottom">{bottom}</footer>
    </div>
    </>
  );
}

// 逐字时间小块：把行的 syllables 按各自 start/end 归一化到整句块宽度内铺开。
// 每个字块右边缘是一条可拖分界线：拖它改左边字的时长，后面各字按原比例分摊剩余时长，整句首尾不动。
