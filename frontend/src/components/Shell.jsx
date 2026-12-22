// frontend/src/components/Shell.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useContext } from 'react';
import { APP_TITLE, NAV, MODES } from '../constants.js';
import { AppCtx } from '../app-context.js';

export function Shell({ go, children }) {
  const { health, collapsed, setCollapsed, createDraft } = useContext(AppCtx);
  const route = (location.hash || '#/AbuSubtitle').replace(/^#/, '');
  const active = '/' + (route.split('/').filter(Boolean)[0] || 'AbuSubtitle');
  // 「字幕编辑器」是工具入口：点它新建干净的空白工程，而不是恢复最近工程。
  // 继续上次编辑请走「工程库」或首页「最近工程」。
  // blank 新建空白工程；其余导航直达独立页面。
  const activateNav = (it) => {
    if (it.blank) { createDraft(); return; }
    go(it.path);
  };
  return (
    <div className={'app ' + (collapsed ? 'collapsed' : '')}>
      <aside className="rail">
        <div className="brand" onClick={() => go('/AbuSubtitle')} title="返回工作台首页">
          <span className="logo">A</span>
          {!collapsed && <span className="brand-txt">AbuSubtitle<small>{APP_TITLE}</small></span>}
        </div>
        <button className="fold" onClick={() => setCollapsed(c => !c)} title="折叠/展开导航">{collapsed ? '»' : '«'}</button>
        <nav>
          {NAV.map(g => (
            <div className="nav-group" key={g.group}>
              {!collapsed && <div className="nav-title">{g.group}</div>}
              {g.items.map((it, idx) => (
                <button key={it.path || it.label} className={'nav-item tone-' + (it.tone || 'amber') + (active && active === it.path ? ' on' : '')}
                  onClick={() => activateNav(it)} title={it.blank ? '新建空白工程并打开编辑器' : it.label}>
                  <span className="nav-ico">{it.icon}</span>
                  {!collapsed && <span className="nav-label">{it.label}</span>}
                  {!collapsed && it.tag && <span className="nav-tag">{it.tag}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="rail-foot">
          <span className={'dot ' + (health?.gpu === 'cuda' ? 'green' : '')}></span>
          {!collapsed && <span>{health ? (health.gpu === 'cuda' ? 'GPU 加速就绪' : 'CPU 模式') : '连接中…'}</span>}
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}

/* ============ 三种主模式 ============ */

export function ModeTabs({ active = 'karaoke', onSelect }) {
  return (
    <div className="mode-tabs">
      {MODES.map(m => (
        <button key={m.id} className={'mode-tab ' + (active === m.id ? 'on' : '')}
          onClick={() => onSelect && onSelect(m)}>
          <span className="mode-ico">{m.icon}</span>
          <span className="mode-copy"><b>{m.name}</b><small>{m.desc}</small></span>
        </button>
      ))}
    </div>
  );
}

/* ============ 桌面工作站外壳 ============ */
// 面板布局尺寸 clamp：非法值回退默认，合法值限制在范围内
