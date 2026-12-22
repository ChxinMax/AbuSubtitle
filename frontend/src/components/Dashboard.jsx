// frontend/src/components/Dashboard.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useContext } from 'react';
import { APP_VERSION, APP_FULL } from '../constants.js';
import { api } from '../api.js';
import { AppCtx } from '../app-context.js';
import { formatDur } from '../helpers.js';
import { ModeTabs } from './Shell.jsx';

export function Dashboard({ go }) {
  const { health } = useContext(AppCtx);
  const [overview, setOverview] = useState(null);
  useEffect(() => { api.overview().then(setOverview).catch(() => {}); }, []);
  const checks = overview?.checks || {};
  const gpuOk = (overview?.gpu || health?.gpu) === 'cuda';
  const hasChecks = Object.keys(checks).length > 0;
  const allChecksOk = hasChecks && ['ffmpeg', 'frontend', 'models', 'fonts'].every(k => checks[k]);

  return (
    <div className="page dash">
      {/* 顶部：品牌 + 实时状态条 */}
      <div className="hero dash-hero">
        <div className="hero-badge">ABUSUBTITLE STATION · 工业级 {APP_VERSION}</div>
        <h1>工业级字幕<span>工作站</span></h1>
        <p>逐字时间轴 · 本机离线推理 · 编辑与成片像素级一致 — 为交付而生的工业级字幕工作站</p>
        <div className="hero-actions">
          <button className="btn primary lg" onClick={() => go('/new')}>＋ 新建项目</button>
          <button className="btn lg" onClick={() => go('/asr')}>◎ AI 语音识别</button>
          <button className="btn ghost lg" onClick={() => go('/projects')}>打开工程库</button>
        </div>
        <div className="dash-statusbar">
          <span className={'status-chip ' + (gpuOk ? 'ok' : 'warn')}>
            <i className="chip-dot" />{gpuOk ? 'GPU 加速就绪' : 'CPU 模式'}
          </span>
          <span className={'status-chip ' + (!hasChecks ? '' : allChecksOk ? 'ok' : 'warn')}>
            <i className={'chip-dot' + (!hasChecks ? ' muted' : '')} />
            {!hasChecks ? '系统自检中…' : allChecksOk ? '系统自检通过' : '部分自检未通过'}
          </span>
          <span className="status-chip"><i className="chip-dot muted" />后端服务已连接</span>
        </div>
      </div>

      {/* 工作场景：三种模式是进来第一个要做的决策，属于场景入口而非能力罗列 */}
      <section className="dash-section">
        <div className="sec-title">工作场景 <span className="count">选一种开始</span></div>
        <ModeTabs active="" onSelect={(m) => go(m.id === 'live' ? '/live' : '/new?mode=' + m.id)} />
      </section>

      <Projects limit={8} />
      <div className="dash-foot">
        <span>{APP_FULL} · 本机离线推理</span>
        <button onClick={() => go('/about')}>关于 AbuSubtitle</button>
      </div>
    </div>
  );
}

/* ============ 工程库 ============ */
// limit：首页只展示前 N 个工程，其余到工程库查看/打开；工程库页不传 limit，展示全部
export function Projects({ limit }) {
  const { go, openProject, deleteProject } = useContext(AppCtx);
  const [list, setList] = useState([]);
  const [confirmId, setConfirmId] = useState(null);
  useEffect(() => { api.projects().then(setList).catch(() => {}); }, []);
  const doDelete = async (id) => {
    try { await deleteProject(id); setConfirmId(null); setList(await api.projects()); }
    catch (e) { setConfirmId(null); alert('删除失败：' + e.message); }
  };
  const shown = limit ? list.slice(0, limit) : list;
  return (
    <section className="recent">
      <div className="sec-title">最近工程 <span className="count">{list.length}</span></div>
      {list.length === 0 ? (
        <div className="empty">还没有工程。点「新建项目」或「字幕识别」开始 — 工程会真正保存到本机后端。</div>
      ) : (
        <>
          <div className="proj-list">
            {shown.map(p => (
              <div className="proj-card" key={p.id}>
                <button className="proj-open" onClick={() => openProject(p.id).then(() => go('/editor'))}>
                  <span className="proj-ico">▤</span>
                  <span className="proj-info"><b>{p.name}</b><small>{p.subtitleCount} 行字幕 · {formatDur(p.duration)}</small></span>
                  <span className="proj-arrow">→</span>
                </button>
                {confirmId === p.id
                  ? <span className="proj-del-confirm"><button onClick={() => doDelete(p.id)}>确认删除</button><button onClick={() => setConfirmId(null)}>取消</button></span>
                  : <button className="proj-del" title="删除此工程" onClick={() => setConfirmId(p.id)}>✕</button>}
              </div>
            ))}
          </div>
          {limit && (
            <div className="proj-more">
              <button onClick={() => go('/projects')}>更多 <span>›</span></button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* ============ AI 识别 ============ */
