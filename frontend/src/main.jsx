// frontend/src/main.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { api, initAuth } from './api.js';
import { useHashRoute } from './router.js';
import { DEFAULT_STYLE, canvasOf, canvasRes, modeOf } from './constants.js';
import { ensureDefaultTracks } from './track-model.js';
import { AppCtx } from './app-context.js';
import { QCPage, BilingualPage, ReviewPage, ExportCenter, TaskCenterPage, BackupPage, DiagnosticsPage } from './pages.jsx';
import { Shell } from './components/Shell.jsx';
import { Dashboard, Projects } from './components/Dashboard.jsx';
import { ASR } from './components/ASR.jsx';
import { Editor } from './components/Editor.jsx';
import { NewProject } from './components/NewProject.jsx';
import { LiveStudio } from './components/LiveStudio.jsx';
import { SimplePage, HelpCenter, AboutPage } from './components/Help.jsx';
import { createRoot } from 'react-dom/client';
import './style.css';

// 应用根组件：全局上下文、路由分派与构建指纹自检。
export function Root() {
  const [route, go] = useHashRoute();
  const [health, setHealth] = useState(null);
  const [staleBuild, setStaleBuild] = useState(false); // 服务端已更新（build 指纹变化）提示刷新
  const [collapsed, setCollapsed] = useState(false);
  const [project, setProject] = useState(null);
  const [isDraft, setIsDraft] = useState(false);   // 当前工程是否为未保存草稿（只在内存/sessionStorage，不进工程库）
  const [customTemplates, setCustomTemplates] = useState([]);
  const projectRef = useRef(null);
  projectRef.current = project;   // 始终指向最新工程，避免 saveCurrent 闭包捕获旧状态
  const draftRef = useRef(false);
  draftRef.current = isDraft;

  useEffect(() => {
    initAuth();
    api.health().then(setHealth).catch(() => setHealth({ ok: false, gpu: 'unknown' }));
  }, []);
  // build 指纹自检：页面加载时记录服务端注入的 build，定时核对；服务重启/前端重建后提示刷新，
  // 避免 SPA 长时间不刷新仍使用旧 bundle。仅在指纹真变化时提示一次，不打扰日常使用。
  useEffect(() => {
    const meta = document.querySelector('meta[name="abs-build"]');
    const initial = meta ? meta.getAttribute('content') : null;
    if (!initial) return;
    let stopped = false;
    const check = () => {
      if (stopped) return;
      api.health().then(h => { if (h && h.build && h.build !== initial) setStaleBuild(true); }).catch(() => {});
    };
    const timer = setInterval(check, 60000);
    return () => { stopped = true; clearInterval(timer); };
  }, []);
  // 弹窗可拖动：按住标题栏移动位置，关闭按钮不触发；偏移记在 dataset，重开弹窗自动归零
  useEffect(() => {
    const onDown = (e) => {
      const head = e.target && e.target.closest && e.target.closest('.wysiwyg-head');
      if (!head || (e.target.closest && e.target.closest('button'))) return;
      const box = head.parentElement;
      if (!box || !/(^|-)box$/.test(String(box.className || ''))) return;
      const sx = e.clientX, sy = e.clientY;
      const ox = parseFloat(box.dataset.dx || '0'), oy = parseFloat(box.dataset.dy || '0');
      head.style.cursor = 'grabbing';
      const move = (ev) => {
        const dx = ox + ev.clientX - sx, dy = oy + ev.clientY - sy;
        box.style.left = dx + 'px'; box.style.top = dy + 'px';
        box.dataset.dx = String(dx); box.dataset.dy = String(dy);
      };
      const up = () => {
        head.style.cursor = '';
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
      e.preventDefault();
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);
  const refreshTemplates = useCallback(() => { api.templates().then(setCustomTemplates).catch(() => {}); }, []);
  useEffect(() => { refreshTemplates(); }, [refreshTemplates]);
  const saveTemplate = useCallback(async (tpl) => { const list = await api.saveTemplate(tpl); setCustomTemplates(list); }, []);

  // 多轨默认开启：所有工程（含旧工程）统一补齐 multiTrack/tracks，并确保默认有「主字幕 + 辅字幕」两条轨
  const withMultiTrack = useCallback((proj) => ensureDefaultTracks(proj), []);
  // 离开草稿前的统一确认：任何会丢弃当前草稿的操作都先问一句
  const confirmDiscardDraft = useCallback(() => {
    if (!draftRef.current) return true;
    return window.confirm('当前是未保存草稿，继续将丢弃草稿（不会保存到工程库）。确定继续吗？');
  }, []);
  const openProject = useCallback(async (id) => {
    if (!confirmDiscardDraft()) return;
    const full = withMultiTrack(await api.getProject(id));
    setProject(full);
    setIsDraft(false);                       // 打开的是正式工程，退出草稿态
    sessionStorage.removeItem('abusub.draft');
    sessionStorage.removeItem('abusub.closed');
    sessionStorage.setItem('abusub.current', id);
  }, [withMultiTrack, confirmDiscardDraft]);
  // 显式保存：草稿此时才真正落盘、转为正式工程；正式工程正常覆盖保存
  const saveCurrent = useCallback(async () => {
    const latest = projectRef.current;
    if (!latest) return;
    await api.saveProject(latest);
    if (draftRef.current) {
      setIsDraft(false);
      sessionStorage.removeItem('abusub.draft');
    }
    sessionStorage.setItem('abusub.current', latest.id);
  }, []);
  // 丢弃当前草稿（不落盘）
  const discardDraft = useCallback(() => {
    setIsDraft(false);
    sessionStorage.removeItem('abusub.draft');
  }, []);
  // 新建草稿：只放内存 + sessionStorage，不写后端、不进工程库；显式保存后才成为正式工程
  const createDraft = useCallback(() => {
    if (!confirmDiscardDraft()) return;
    const full = withMultiTrack({
      version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
      name: '未命名工程', mode: 'karaoke', createdAt: Date.now(), updatedAt: Date.now(),
      duration: 0, media: {}, settings: {}, style: DEFAULT_STYLE, subtitles: [], selectedId: null
    });
    setProject(full);
    setIsDraft(true);
    sessionStorage.setItem('abusub.draft', JSON.stringify(full));
    sessionStorage.removeItem('abusub.closed');
    sessionStorage.removeItem('abusub.current');
    go('/editor');
  }, [go, withMultiTrack, confirmDiscardDraft]);
  const deleteProject = useCallback(async (id) => {
    await api.deleteProject(id);
    if (project && project.id === id) {
      setProject(null);
      sessionStorage.removeItem('abusub.current');
    }
  }, [project]);
  // 创建正式工程（四步向导/直播保存）：带内容，落盘即正式
  const createProject = useCallback(async (p) => {
    if (!confirmDiscardDraft()) return;
    let full = (typeof p === 'string')
      ? { version: 1, id: 'prj-' + Math.random().toString(36).slice(2, 10),
          name: p || '未命名工程', mode: 'karaoke', createdAt: Date.now(), updatedAt: Date.now(),
          duration: 0, media: {}, settings: {}, style: DEFAULT_STYLE, subtitles: [], selectedId: null }
      : { ...p, version: 1, id: p.id || ('prj-' + Math.random().toString(36).slice(2, 10)),
          createdAt: p.createdAt || Date.now() };
    // 数据模型规范化：mode 收敛到 karaoke/media/live；canvas 写入 settings 并同步 resolution
    const c = canvasOf(full);
    full.mode = modeOf(full);
    full.settings = { ...(full.settings || {}), canvas: c, resolution: canvasRes(c) };
    full = withMultiTrack(full);
    await api.saveProject(full); setProject(full);
    setIsDraft(false);
    sessionStorage.removeItem('abusub.draft');
    sessionStorage.removeItem('abusub.closed');
    sessionStorage.setItem('abusub.current', full.id); go('/editor');
  }, [go, withMultiTrack, confirmDiscardDraft]);

  // 直接访问 #/editor 或刷新时，先恢复未保存草稿，再退回最近工程（用户主动"关闭项目"后不自动恢复）
  useEffect(() => {
    if (project) return;
    if (sessionStorage.getItem('abusub.closed') === '1') return;
    const draftRaw = sessionStorage.getItem('abusub.draft');
    if (draftRaw) {
      try {
        const d = JSON.parse(draftRaw);
        setProject(withMultiTrack(d)); setIsDraft(true);
        return;
      } catch (e) { sessionStorage.removeItem('abusub.draft'); }
    }
    const id = sessionStorage.getItem('abusub.current');
    if (id) {
      api.getProject(id).then(p => setProject(withMultiTrack(p))).catch(() => sessionStorage.removeItem('abusub.current'));
    } else {
      api.projects().then(list => {
        if (list.length) { sessionStorage.setItem('abusub.current', list[0].id); return api.getProject(list[0].id); }
      }).then(p => { if (p) setProject(withMultiTrack(p)); }).catch(() => {});
    }
  }, [route, project, withMultiTrack]);

  // 草稿态下把每一次编辑同步进 sessionStorage，刷新不丢；正式工程不写草稿快照
  useEffect(() => {
    if (!isDraft || !project) return;
    try { sessionStorage.setItem('abusub.draft', JSON.stringify(project)); } catch (e) {}
  }, [isDraft, project]);

  // 关闭/刷新标签页时的浏览器级未保存提示（草稿只存在本标签 sessionStorage）
  useEffect(() => {
    if (!isDraft) return;
    const onBeforeUnload = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDraft]);

  const ctx = { health, collapsed, setCollapsed, project, setProject, isDraft, go, openProject, saveCurrent,
    createProject, createDraft, discardDraft, deleteProject,
    customTemplates, saveTemplate, refreshTemplates };

  let page;
  switch (route) {
    case '/new': page = <NewProject />; break;
    case '/asr': page = <ASR />; break;
    case '/editor': page = <Editor />; break;
    case '/qc': page = <QCPage />; break;
    case '/bilingual': page = <BilingualPage />; break;
    case '/review': page = <ReviewPage />; break;
    case '/projects': page = <div className="page"><div className="page-head"><h2>工程库</h2><p>工程真实保存在本机后端，可随时打开</p></div><Projects /></div>; break;
    case '/export': page = <ExportCenter />; break;
    case '/tasks': page = <TaskCenterPage />; break;
    case '/backup': page = <BackupPage />; break;
    case '/diagnostics': page = <DiagnosticsPage />; break;
    case '/live': page = <LiveStudio />; break;
    case '/output': page = <SimplePage title="输出窗口 / OBS">独立透明输出窗口，可作为 OBS 浏览器源。地址：<code>{location.origin}/output.html</code></SimplePage>; break;
    case '/help': page = <HelpCenter go={go} />; break;
    case '/about': page = <AboutPage go={go} />; break;
    case '/AbuSubtitle':
    default: page = <Dashboard go={go} />;
  }

  const studioRoute = route === '/editor' || route === '/live';
  return <AppCtx.Provider value={ctx}>
    {staleBuild && <div className="build-stale-bar">
      服务端已更新，当前页面可能不是最新版本。
      <button onClick={() => location.reload()}>刷新页面</button>
      <button className="bsb-close" onClick={() => setStaleBuild(false)} title="忽略">×</button>
    </div>}
    {studioRoute ? page : <Shell go={go}>{page}</Shell>}
  </AppCtx.Provider>;
}

createRoot(document.getElementById('root')).render(<Root />);
