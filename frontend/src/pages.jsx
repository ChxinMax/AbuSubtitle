import React, { useState, useEffect, useCallback, useContext } from 'react';
import { api } from './api.js';
import { AppCtx } from './app-context.js';
import { fmt, isPunched } from './helpers.js';

/* ============ 质检 QC（后端引擎单一真源 + window.ABS 离线降级）============ */
export function QCPage() {
  const { project, go } = useContext(AppCtx);
  const [result, setResult] = useState(null);
  const [report, setReport] = useState('');
  const [rules, setRules] = useState(null);
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState('');
  const [err, setErr] = useState('');
  const p = project;

  const tc = (sec) => {
    const QC = window.ABS?.QC;
    if (QC?.secToTC) return QC.secToTC(sec, p?.settings?.fps || 30);
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60, 0].map(n => String(n).padStart(2, '0')).join(':');
  };

  const run = async () => {
    if (!p) return;
    setBusy(true); setErr('');
    try {
      const r = await api.qcCheck(p, rules);
      setResult(r.result); setReport(r.report); setEngine('后端引擎');
    } catch (e) {
      const QC = window.ABS && window.ABS.QC;
      if (!QC) { setErr('QC 引擎不可用：' + e.message); setBusy(false); return; }
      const r = QC.check(p, rules || undefined);
      setResult(r); setReport(QC.reportText(r, p)); setEngine('离线降级');
    } finally { setBusy(false); }
  };
  const downloadReport = () => {
    if (!p || !report) return;
    const blob = new Blob([report], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = (p.name || 'subtitle') + '-QC报告.txt'; a.click();
    URL.revokeObjectURL(url);
  };
  const jumpTo = (issue) => {
    if (!issue.lineId) return;
    sessionStorage.setItem('abusub.jump', String(issue.time));
    sessionStorage.setItem('abusub.jumpId', issue.lineId);
    go('/editor');
  };
  if (!p) return <div className="page wide-page"><div className="page-head"><h2>质检 QC</h2></div>
    <div className="empty">还没有打开工程。先 <button className="btn mini" onClick={() => go('/projects')}>打开工程库</button>。</div></div>;

  const fps = p.settings?.fps || 30;
  const info = result?.summary || {};
  return (
    <div className="page wide-page">
      <div className="page-head row">
        <div><h2>质检 QC</h2><p>{p.name} · SMPTE 帧级时间码 · {info.dropFrame ? '丢帧' : '非丢帧'} {info.fps || fps} fps{engine ? ' · ' + engine : ''}</p></div>
        <div className="head-actions"><button className="btn primary" onClick={run} disabled={busy}>{busy ? '检查中…' : '✓ 运行检查'}</button></div>
      </div>
      <div className="panel">
        <p className="wdesc">按行业标准检查阅读速度（CPM/WPM）、单行字数、最短/最长时长、重叠、帧对齐、安全区与断句。规则由后端统一执行，离线降级时才使用旧引擎。</p>
        {err && <div className="alert err">{err}</div>}
        {!result && <div className="hint-block">点击「运行检查」生成报告。</div>}
        {result && <>
          <div className="qc-summary">
            <span className={'qc-badge ' + (info.errors ? 'err' : info.warnings ? 'warn' : 'ok')}>
              {result.ok ? '通过' : (info.errors ? '有错误' : '有警告')}
            </span>
            <span>{info.lines} 行 · 错误 {info.errors} · 警告 {info.warnings} · 提示 {info.infos}</span>
            <span>时长 {info.durationTC}</span>
          </div>
          {result.issues.length === 0
            ? <div className="alert ok">未发现问题，质量检查通过。</div>
            : <div className="qc-list">
                {result.issues.map((x, i) => (
                  <div key={i} className={'qc-row ' + x.level} onClick={() => jumpTo(x)}>
                    <span className="qc-tc">{x.timecode || tc(x.time)}</span>
                    <span className={'qc-level ' + x.level}>{x.level === 'error' ? '错误' : x.level === 'warn' ? '警告' : '提示'}</span>
                    <span className="qc-msg">{x.message}</span>
                    {x.lineId && <span className="qc-jump">定位 →</span>}
                  </div>
                ))}
              </div>}
          <div style={{ marginTop: 14 }}><button className="btn mini" onClick={downloadReport}>⇩ 下载 QC 报告</button></div>
        </>}
      </div>
    </div>
  );
}

/* ============ 双语 / 翻译工作流 ============ */
export function BilingualPage() {
  const { project, go, setProject } = useContext(AppCtx);
  const [rows, setRows] = useState([]);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const p = project;

  useEffect(() => {
    if (p) setRows((p.subtitles || []).map(s => ({ id: s.id, src: s.text || '', dst: s.text2 || '' })));
  }, [p && p.id]);

  if (!p) return <div className="page wide-page"><div className="page-head"><h2>双语翻译</h2></div>
    <div className="empty">还没有打开工程。先 <button className="btn mini" onClick={() => go('/projects')}>打开工程库</button>。</div></div>;

  const setDst = (id, v) => setRows(rs => rs.map(r => r.id === id ? { ...r, dst: v } : r));

  // 粘贴批量译文：按行与字幕行一一对应；空行用 "—" 占位
  const pasteBatch = async () => {
    const text = window.prompt('粘贴译文（每行对应一句字幕，用 — 表示留空）：');
    if (text == null) return;
    const lines = text.replace(/\r/g, '').split('\n');
    setRows(rs => rs.map((r, i) => ({ ...r, dst: lines[i] != null && lines[i].trim() !== '—' ? lines[i].trim() : r.dst })));
    setMsg('已导入 ' + Math.min(lines.length, rows.length) + ' 行译文，记得点保存。');
  };

  // 机翻：调用可配置后端接口（未配置时给出明确提示）
  const autoTranslate = async () => {
    const target = window.prompt('目标语言（如 en / zh-CN / ja）：', 'en');
    if (!target) return;
    setBusy(true); setMsg('');
    try {
      const r = await api.translate(rows.map(x => x.src), target);
      setRows(rs => rs.map((x, i) => ({ ...x, dst: r.translations[i] || x.dst })));
      setMsg('机翻完成，记得点保存。');
    } catch (e) { setMsg('机翻不可用：' + e.message + '（可在服务端配置翻译接口，或手动填写译文）'); }
    finally { setBusy(false); }
  };

  const save = async () => {
    const subs = (p.subtitles || []).map(s => {
      const row = rows.find(r => r.id === s.id);
      return row ? { ...s, text2: row.dst } : s;
    });
    const updated = { ...p, subtitles: subs, bilingual: true };
    setMsg('保存中…');
    try { await api.saveProject(updated); setProject(updated); setMsg('译文已保存到工程'); }
    catch (e) { setMsg('保存失败：' + e.message); }
  };

  return (
    <div className="page wide-page">
      <div className="page-head row">
        <div><h2>双语翻译</h2><p>为每行字幕填写译文，可导出双语 SRT / ASS / VTT</p></div>
        <div className="head-actions">
          <button className="btn" onClick={pasteBatch}>批量粘贴</button>
          <button className="btn" onClick={autoTranslate} disabled={busy}>{busy ? '翻译中…' : '机翻（需配置）'}</button>
          <button className="btn primary" onClick={save}>保存译文</button>
        </div>
      </div>
      <div className="panel">
        <p className="wdesc">左列为原文（识别/导入生成），右列为译文。译文会写入工程，随工程保存与导出。</p>
        {msg && <div className="alert ok">{msg}</div>}
        <div className="bilingual-grid">
          <div className="bi-head">原文</div><div className="bi-head">译文</div>
          {rows.map(r => (
            <React.Fragment key={r.id}>
              <div className="bi-src">{r.src}</div>
              <input className="bi-dst" value={r.dst} onChange={e => setDst(r.id, e.target.value)} placeholder="输入译文…" />
            </React.Fragment>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ============ 审阅协作（筛选 / 批量 / 批注线程 / 报告）============ */
export function ReviewPage() {
  const { project, go, setProject } = useContext(AppCtx);
  const [subs, setSubs] = useState([]);
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [reviewer, setReviewer] = useState(() => localStorage.getItem('abusub.reviewer') || '审阅者');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const p = project;

  useEffect(() => {
    if (!p) return;
    setSubs((p.subtitles || []).map(s => ({
      ...s,
      comments: (s.comments || []).map(c => ({ ...c, resolved: !!c.resolved, replies: c.replies || [] })),
      review: s.review || { status: 'pending' }
    })));
    if (p.review?.reviewer) setReviewer(p.review.reviewer);
  }, [p && p.id]);

  if (!p) return <div className="page wide-page"><div className="page-head"><h2>审阅批注</h2></div>
    <div className="empty">还没有打开工程。先 <button className="btn mini" onClick={() => go('/projects')}>打开工程库</button>。</div></div>;

  const updateSub = (id, fn) => setSubs(ss => ss.map(s => s.id === id ? fn(s) : s));
  const setStatus = (id, status) => updateSub(id, s => ({
    ...s, review: { ...(s.review || {}), status, by: reviewer, at: Date.now() }
  }));
  const addComment = (id) => {
    const text = window.prompt('输入批注：');
    if (!text) return;
    updateSub(id, s => ({ ...s, comments: [...(s.comments || []), {
      author: reviewer, text, at: Date.now(), resolved: false, replies: []
    }] }));
  };
  const replyComment = (id, j) => {
    const text = window.prompt('回复这条批注：');
    if (!text) return;
    updateSub(id, s => ({ ...s, comments: s.comments.map((c, i) => i === j
      ? { ...c, replies: [...(c.replies || []), { author: reviewer, text, at: Date.now() }] } : c) }));
  };
  const toggleResolve = (id, j) => updateSub(id, s => ({ ...s, comments: s.comments.map((c, i) =>
    i === j ? { ...c, resolved: !c.resolved } : c) }));
  const batch = (status) => {
    if (!visible.length) return;
    if (!window.confirm('将当前列表中的 ' + visible.length + ' 行标记为「' + (status === 'approved' ? '通过' : '退回') + '」？')) return;
    const ids = new Set(visible.map(s => s.id));
    setSubs(ss => ss.map(s => ids.has(s.id)
      ? { ...s, review: { ...(s.review || {}), status, by: reviewer, at: Date.now() } } : s));
  };

  const counts = {
    approved: subs.filter(s => s.review.status === 'approved').length,
    rejected: subs.filter(s => s.review.status === 'rejected').length,
    pending: subs.filter(s => s.review.status === 'pending').length
  };
  const progress = subs.length ? Math.round(counts.approved / subs.length * 100) : 0;
  const visible = subs.filter(s => (filter === 'all' || s.review.status === filter)
    && (!q || String(s.text || '').includes(q) || String(s.text2 || '').includes(q)));
  const unresolved = subs.reduce((n, s) => n + (s.comments || []).filter(c => !c.resolved).length, 0);

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      localStorage.setItem('abusub.reviewer', reviewer);
      const next = {
        ...p, subtitles: subs,
        review: { ...(p.review || {}), reviewer, round: (p.review?.round || 0) + 1, updatedAt: Date.now() }
      };
      await api.saveProject(next);
      setProject(next);
      setMsg('审阅状态已保存（第 ' + next.review.round + ' 轮）');
    } catch (e) { setMsg('保存失败：' + e.message); }
    finally { setBusy(false); }
  };
  const reportText = () => {
    const lines = [
      '字幕审阅报告', '工程：' + (p.name || '未命名'), '审阅人：' + reviewer,
      '第 ' + (p.review?.round || 1) + ' 轮 · 通过 ' + counts.approved + ' / 待审 ' + counts.pending
        + ' / 退回 ' + counts.rejected + ' · 未解决批注 ' + unresolved,
      '----------------------------------------'
    ];
    subs.forEach((s, i) => {
      lines.push((i + 1) + '. [' + (s.review.status === 'approved' ? '通过' : s.review.status === 'rejected' ? '退回' : '待审') + '] '
        + fmt(s.start) + ' → ' + fmt(s.end) + '  ' + (s.text || ''));
      (s.comments || []).forEach(c => {
        lines.push('   · ' + (c.author || '审阅者') + '：' + c.text + (c.resolved ? '（已解决）' : ''));
        (c.replies || []).forEach(r => lines.push('     ↳ ' + (r.author || '审阅者') + '：' + r.text));
      });
    });
    return lines.join('\n');
  };
  const downloadReport = () => {
    const blob = new Blob([reportText()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = (p.name || 'subtitle') + '-审阅报告.txt'; a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page wide-page">
      <div className="page-head row">
        <div><h2>审阅批注</h2><p>通过 {counts.approved} / 待审 {counts.pending} / 退回 {counts.rejected} · 未解决批注 {unresolved}</p></div>
        <div className="head-actions">
          <button className="btn" onClick={downloadReport}>⇩ 审阅报告</button>
          <button className="btn primary" onClick={save} disabled={busy}>{busy ? '保存中…' : '保存审阅'}</button>
        </div>
      </div>
      <div className="panel">
        {msg && <div className="alert ok">{msg}</div>}
        <div className="review-progress"><i style={{ width: progress + '%' }} /><span>{progress}% 已通过</span></div>
        <div className="review-toolbar">
          <label>审阅人 <input className="mini-input" value={reviewer} onChange={e => setReviewer(e.target.value)} /></label>
          <label>筛选 <select value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">全部 {subs.length}</option>
            <option value="pending">待审 {counts.pending}</option>
            <option value="approved">通过 {counts.approved}</option>
            <option value="rejected">退回 {counts.rejected}</option>
          </select></label>
          <label>搜索 <input className="mini-input" value={q} onChange={e => setQ(e.target.value)} placeholder="文本 / 译文" /></label>
          <button className="btn mini" onClick={() => batch('approved')}>批量通过</button>
          <button className="btn mini" onClick={() => batch('rejected')}>批量退回</button>
        </div>
        <div className="review-list">
          {visible.map((s, i) => (
            <div key={s.id} className="review-row">
              <div className="review-main">
                <span className="sub-time">{fmt(s.start)} → {fmt(s.end)}</span>
                <span className="sub-text">{s.text}</span>
                <span className={'review-status ' + s.review.status}>
                  {s.review.status === 'approved' ? '通过' : s.review.status === 'rejected' ? '退回' : '待审'}
                </span>
                {s.review?.by && <span className="review-by">{s.review.by}</span>}
              </div>
              <div className="review-tools">
                <button className="btn mini" onClick={() => setStatus(s.id, 'approved')}>✓ 通过</button>
                <button className="btn mini" onClick={() => setStatus(s.id, 'rejected')}>✗ 退回</button>
                <button className="btn mini" onClick={() => addComment(s.id)}>＋ 批注</button>
              </div>
              {!!(s.comments || []).length && <div className="review-comments">
                {s.comments.map((c, j) => <div key={j} className={'review-comment' + (c.resolved ? ' resolved' : '')}>
                  <div className="review-comment-head"><b>{c.author || '审阅者'}</b>：{c.text}
                    <span className="review-comment-actions">
                      <button onClick={() => replyComment(s.id, j)}>回复</button>
                      <button onClick={() => toggleResolve(s.id, j)}>{c.resolved ? '重开' : '解决'}</button>
                    </span>
                  </div>
                  {(c.replies || []).map((r, k) => <div key={k} className="review-reply">↳ <b>{r.author || '审阅者'}</b>：{r.text}</div>)}
                </div>)}
              </div>}
            </div>
          ))}
          {!visible.length && <div className="hint-block">当前筛选条件下没有字幕行。</div>}
        </div>
      </div>
    </div>
  );
}

/* ============ 导出中心（复用原版 ABS.Formats.exporters + ffmpeg 视频渲染）============ */
export function ExportCenter() {
  const { project, saveCurrent } = useContext(AppCtx);
  const [fmt, setFmt] = useState('ass');
  const [videoBusy, setVideoBusy] = useState('');
  const [videoProgress, setVideoProgress] = useState(null); // 异步渲染进度 {pct,label}
  const [videoResult, setVideoResult] = useState(null);
  const [videoError, setVideoError] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchResult, setBatchResult] = useState(null);
  const [exportNote, setExportNote] = useState('');
  const solidBgColors = { black: '#000000', green: '#00b40a', red: '#d32f2f' };
  const [solidBg, setSolidBg] = useState(() => (project?.settings?.previewBg || 'black'));
  useEffect(() => { if (project?.settings?.previewBg) setSolidBg(project.settings.previewBg); }, [project?.id]);
  const [backendFormats, setBackendFormats] = useState([]);
  const [exportEngine, setExportEngine] = useState('后端引擎');
  useEffect(() => {
    api.formats().then(list => { if (list?.length) { setBackendFormats(list); setExportEngine('后端引擎'); } })
      .catch(() => setExportEngine('离线降级'));
  }, []);
  const p = project;
  const legacyExporters = (window.ABS && window.ABS.Formats && window.ABS.Formats.exporters) || {};
  const exporters = backendFormats.length
    ? Object.fromEntries(backendFormats.map(f => [f.key, { name: f.name, ext: f.ext, mime: f.mime }]))
    : legacyExporters;

  const renderVideo = async (mode, bg) => {
    if (!p) { setVideoError('请先打开一个工程'); return; }
    setVideoBusy(mode); setVideoError(''); setVideoResult(null); setVideoProgress({ pct: 0, label: '正在提交渲染任务…' });
    try {
      await saveCurrent(); // 确保工程最新状态已落盘（含预览底色）
      const taskId = await api.exportVideo(p.id, mode, bg);
      // 轮询异步任务；后端渲染在独立线程，不阻塞 HTTP 连接，长片也不会超时
      const deadline = Date.now() + 15 * 60 * 1000; // 最多等 15 分钟
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 800));
        const t = await api.taskStatus(taskId);
        if (t?.status === 'done') { setVideoResult(t.result); setVideoProgress(null); return; }
        if (t?.status === 'error' || t?.status === 'interrupted') {
          throw new Error(t.error || '渲染失败');
        }
        setVideoProgress({ pct: t?.progress || 0, label: t?.label || '渲染中…' });
      }
      throw new Error('渲染等待超时（超过 15 分钟），请查看后台任务列表');
    } catch (e) { setVideoError(e.message || String(e)); }
    finally { setVideoBusy(''); setVideoProgress(null); }
  };

  const download = async () => {
    if (!p) { alert('请先打开一个工程'); return; }
    const ex = exporters[fmt];
    if (!ex) { alert('导出引擎未就绪'); return; }
    if (fmt.startsWith('bilingual') && !(p.subtitles || []).some(s => s.text2)) {
      alert('当前工程还没有译文。请先在「双语翻译」页填写译文。'); return;
    }
    await saveCurrent();
    let text, mime = ex.mime, downloadName = (p.name || 'subtitle') + '.' + ex.ext, note = '';
    try {
      const r = await api.exportSubtitle(p, fmt);
      text = r.text; mime = r.mime; downloadName = r.downloadName || downloadName;
      note = r.skipped > 0 ? `已跳过 ${r.skipped} 行未打点文本（时间为空），工程文件里仍保留。` : '';
      setExportEngine('后端引擎');
    } catch (e) {
      // 仅当后端不可用时降级到旧引擎；OBS/离线层继续保留 window.ABS
      const all = p.subtitles || [];
      const punched = all.filter(isPunched);
      const exportProject = fmt === 'project' ? p : { ...p, subtitles: punched };
      const legacy = legacyExporters[fmt];
      if (!legacy) { alert('导出失败：' + e.message); return; }
      text = legacy.run(exportProject);
      note = fmt === 'project' ? '' : (all.length - punched.length > 0
        ? `已跳过 ${all.length - punched.length} 行未打点文本（时间为空），工程文件里仍保留。` : '');
      setExportEngine('离线降级');
    }
    setExportNote(note);
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = downloadName;
    a.click(); URL.revokeObjectURL(url);
  };

  const batchExport = async () => {
    if (!p) { setVideoError('请先打开一个工程'); return; }
    setBatchBusy(true); setVideoError(''); setBatchResult(null);
    try {
      await saveCurrent();
      const r = await api.batchExport(p.id);
      setBatchResult(r);
    } catch (e) { setVideoError(e.message || String(e)); }
    finally { setBatchBusy(false); }
  };

  return (
    <div className="page wide-page">
      <div className="page-head"><h2>导出中心</h2><p>{p ? '当前工程：' + p.name : '请先打开一个工程'} · 字幕格式由后端引擎统一渲染 · {exportEngine}</p></div>
      <div className="panel">
        <label className="field"><span>导出格式</span>
          <select value={fmt} onChange={e => setFmt(e.target.value)}>
            {Object.keys(exporters).map(k => <option key={k} value={k}>{exporters[k].name}（.{exporters[k].ext}）</option>)}
          </select>
        </label>
        {!p && <div className="alert err">还没有打开工程。请先从工程库打开或新建一个工程。</div>}
        <button className="btn primary" onClick={download} disabled={!p}>⇩ 导出 {exporters[fmt]?.name || ''}</button>
        {exportNote && <div className="font-warn" style={{ marginTop: 8 }}>⚠ {exportNote}</div>}
        <div className="hint-block">字幕格式：SRT / WebVTT / 词级 VTT / ASS 卡拉OK / LRC / 逐词 LRC / KSC / TTML / EBU-TT-D / SCC / EDL / FCP XML / 双语 SRT·VTT·ASS / 词级 JSON / H5 播放器 / 工程文件。双语格式需先在「双语翻译」页填写译文。H5 是自包含单文件，双击即可离线播放。</div>
      </div>

      <div className="sec-title" style={{ marginTop: 26 }}>批量打包 <span className="count">一键全格式</span></div>
      <div className="panel">
        <p className="wdesc">把所有字幕格式（SRT / 双语 SRT / 词级 JSON / ASS / LRC / 工程文件）一次性打包成 ZIP 下载。</p>
        <button className="btn" onClick={batchExport} disabled={!p || batchBusy}>{batchBusy ? '打包中…' : '⇩ 批量导出全部格式（ZIP）'}</button>
        {batchResult && <div className="alert ok" style={{ marginTop: 12 }}>
          打包完成：<a href={batchResult.url} download style={{ color: 'var(--accent)' }}>{batchResult.name}</a>
          （{(batchResult.size / 1048576).toFixed(2)} MB）<div style={{ marginTop: 10 }}>
            <a href={batchResult.url} download className="btn mini">⇩ 下载 ZIP</a></div>
          {batchResult.fontWarning && <div className="font-warn">⚠ {batchResult.fontWarning}</div>}
        </div>}
      </div>

      <div className="sec-title" style={{ marginTop: 26 }}>视频成片 <span className="count">ffmpeg</span></div>
      <div className="export-grid">
        <div className="export-card">
          <h3>烧录 MP4</h3>
          <p>把字幕压进画面，生成可直接发布的成片。工程含视频素材时烧录到原视频，无素材则生成黑底字幕片。</p>
          <button className="btn primary" disabled={!p || !!videoBusy} onClick={() => renderVideo('burn')}>
            {videoBusy === 'burn' ? '渲染中…' : '▶ 烧录 MP4'}
          </button>
        </div>
        <div className="export-card">
          <h3>纯色背景 MP4 <span className="count">按预览底色</span></h3>
          <p>用你在预览里设定的底色生成纯色背景字幕片，保留正常走字与描边，并带上原声。底色可选黑 / 绿 / 红；要真正无抠像叠加请用下面的透明 MOV。底色：</p>
          <div className="solid-bg-pick" style={{ display: 'flex', gap: 8, margin: '10px 0' }}>
            {['black', 'green', 'red'].map(c => <button key={c}
              className={'transport-bgbtn' + (solidBg === c ? ' on' : '')}
              style={{ '--bg': solidBgColors[c], width: 26, height: 26 }}
              title={({ black: '黑色', green: '绿色', red: '红色' }[c])}
              onClick={() => setSolidBg(c)} />)}
          </div>
          <button className="btn primary" disabled={!p || !!videoBusy} onClick={() => renderVideo('solid', solidBg)}>
            {videoBusy === 'solid' ? '渲染中…' : '▶ 生成纯色背景 MP4'}
          </button>
        </div>
      </div>
      <div className="sec-title" style={{ marginTop: 26 }}>透明字幕层 <span className="count">真 alpha · 无需抠像</span></div>
      <div className="hint-block">真透明背景，保留卡拉OK走字与描边，直接叠加到任意画面，不用绿幕也不用色度键。MP4 不支持透明通道，所以透明成片用 MOV（ProRes 4444）封装，Premiere / 达芬奇 / Final Cut / 剪映专业版都能直接叠加。透明层不带原声（叠加时声音用底片，避免重复）。</div>
      <div className="export-grid">
        <div className="export-card">
          <h3>透明 MOV · ProRes 4444</h3>
          <p>真 alpha 透明底 + 保留走字的字幕，直接叠加到任意画面。后期最通用，文件较大。</p>
          <button className="btn" disabled={!p || !!videoBusy} onClick={() => renderVideo('transparent_mov')}>
            {videoBusy === 'transparent_mov' ? '渲染中…' : '▶ 生成透明 MOV'}
          </button>
        </div>
      </div>
      {videoProgress && <div className="alert info" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1 }}>
          <div style={{ marginBottom: 6 }}>{videoProgress.label} · {videoProgress.pct}%</div>
          <div style={{ height: 6, background: 'var(--border)', borderRadius: 3, overflow: 'hidden' }}>
            <div style={{ height: '100%', width: videoProgress.pct + '%', background: 'var(--accent)', transition: 'width .3s' }} />
          </div>
        </div>
      </div>}
      {videoError && <div className="alert err">{videoError}</div>}
      {videoResult && <div className="alert ok">
        渲染完成：<a href={videoResult.url} download={videoResult.downloadName || videoResult.name} style={{ color: 'var(--accent)' }}>{videoResult.downloadName || videoResult.name}</a>
        （{(videoResult.size / 1048576).toFixed(1)} MB）<div style={{ marginTop: 10 }}>
          <a href={videoResult.url} download={videoResult.downloadName || videoResult.name} className="btn mini">⇩ 下载文件</a>
        </div>
        {videoResult.fontWarning && <div className="font-warn">⚠ {videoResult.fontWarning}</div>}
      </div>}
    </div>
  );
}

/* ============ 任务中心（独立页面：导出队列 · 可重试 / 取消）============ */
export function TaskCenterPage() {
  const [tasks, setTasks] = useState([]);
  const [busy, setBusy] = useState(false);
  const [errId, setErrId] = useState(null);
  const loadTasks = useCallback(() => {
    api.taskList().then(setTasks).catch(() => setTasks([]));
  }, []);
  useEffect(() => { loadTasks(); }, [loadTasks]);
  const taskAction = async (fn, id, failMsg) => {
    setBusy(true);
    try { await fn(id); if (errId === id) setErrId(null); loadTasks(); }
    catch (e) { alert(failMsg + '：' + (e.message || e)); }
    finally { setBusy(false); }
  };
  const clearTasks = async (scope, label) => {
    if (!window.confirm(label + '？仅清理任务记录，已导出的成片文件不会删除，运行中的任务不受影响。')) return;
    setBusy(true);
    try {
      const r = await api.taskClear(scope);
      setErrId(null);
      loadTasks();
      alert('已清理 ' + (r.deleted ?? 0) + ' 条任务记录' + (r.skipped ? '，保留 ' + r.skipped + ' 条活跃任务' : ''));
    } catch (e) { alert('清理失败：' + (e.message || e)); }
    finally { setBusy(false); }
  };
  const statusName = {
    pending: '等待中', queued: '排队中', running: '运行中',
    done: '已完成', error: '失败', interrupted: '已中断', cancelled: '已取消',
  };
  const isTerminal = (s) => ['done', 'error', 'interrupted', 'cancelled'].includes(s);
  const failed = tasks.filter(t => ['error', 'interrupted', 'cancelled'].includes(t.status)).length;
  const when = (ms) => ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '—';
  return (
    <div className="page wide-page">
      <div className="page-head row">
        <div><h2>任务中心</h2><p>导出队列 · 共 {tasks.length} 条任务{failed ? ' · ' + failed + ' 条失败/中断' : ''} · 可重试 / 取消 / 删除</p></div>
        <div className="head-actions">
          <button className="btn" onClick={loadTasks}>刷新任务列表</button>
          <button className="btn" disabled={busy || !failed}
            onClick={() => clearTasks('failed', '清理所有失败 / 中断 / 已取消的任务记录')}>清理失败任务{failed ? '（' + failed + '）' : ''}</button>
          <button className="btn" disabled={busy || !tasks.length}
            onClick={() => clearTasks('finished', '清空全部已结束的任务记录')}>清空历史</button>
        </div>
      </div>
      <div className="panel">
        {tasks.length ? <div className="task-table">
          <div className="task-thead"><span>任务 ID</span><span>任务说明</span><span>进度</span><span>状态</span><span>创建时间</span><span>操作</span></div>
          {tasks.map(t => <div key={t.id} className="task-row">
            <span className="task-id">{t.id}</span>
            <span className="task-label">
              {t.label || t.kind || '任务'}
              {t.error && <button className={'task-err-toggle' + (errId === t.id ? ' on' : '')}
                onClick={() => setErrId(errId === t.id ? null : t.id)}>
                {errId === t.id ? '▾ 收起失败原因' : '▸ 查看失败原因'}
              </button>}
              {t.error && errId === t.id && <small className="task-err">{t.error}</small>}
            </span>
            <span className="task-progress">{Math.round(Number(t.progress) || 0)}%</span>
            <span className={'task-status ' + t.status}>{statusName[t.status] || t.status}</span>
            <span className="task-time">{when(t.createdAt)}</span>
            <span className="task-acts">
              {['error', 'interrupted', 'cancelled'].includes(t.status) && <button className="btn mini" disabled={busy}
                onClick={() => taskAction(api.taskRetry, t.id, '重试失败')}>重试</button>}
              {['queued', 'pending'].includes(t.status) && <button className="btn mini" disabled={busy}
                onClick={() => taskAction(api.taskCancel, t.id, '取消失败')}>取消</button>}
              {isTerminal(t.status) && <button className="btn mini ghost" disabled={busy}
                onClick={() => taskAction(api.taskDelete, t.id, '删除失败')}>删除</button>}
            </span>
          </div>)}
        </div> : <div className="hint-block">暂无渲染任务。视频成片提交后会出现在这里。</div>}
      </div>
    </div>
  );
}

/* ============ 数据备份与恢复（独立页面：工业级可恢复性）============ */
export function BackupPage() {
  const [backups, setBackups] = useState([]);
  const [scope, setScope] = useState('projects');
  const [busy, setBusy] = useState(false);
  const loadBackups = useCallback(() => {
    api.backups().then(setBackups).catch(() => setBackups([]));
  }, []);
  useEffect(() => { loadBackups(); }, [loadBackups]);
  return (
    <div className="page wide-page">
      <div className="page-head row">
        <div><h2>数据备份与恢复</h2><p>工业级可恢复性 · 交稿前创建一份工程备份</p></div>
        <div className="head-actions">
          <label className="backup-scope">备份范围 <select value={scope} onChange={e => setScope(e.target.value)}>
            <option value="projects">工程 / 版本 / 模板 / 直播 / 任务</option>
            <option value="full">全量（含素材与成片）</option>
          </select></label>
          <button className="btn primary" disabled={busy} onClick={async () => {
            setBusy(true);
            try { await api.createBackup(scope); loadBackups(); }
            catch (e) { alert('备份失败：' + (e.message || e)); }
            finally { setBusy(false); }
          }}>{busy ? '备份中…' : '创建备份'}</button>
        </div>
      </div>
      <div className="panel">
        {backups.length ? <div className="backup-list">
          {backups.map(b => <div key={b.file} className="backup-row">
            <span>{b.file}</span><span>{(b.size / 1048576).toFixed(1)} MB</span>
            <a href={api.backupUrl(b.file)} download>下载</a>
            <button className="btn mini" onClick={async () => {
              if (!window.confirm('从「' + b.file + '」恢复？会覆盖同名文件，系统会自动先备份当前数据。')) return;
              try { const r = await api.restoreBackup(b.file); alert('已恢复 ' + r.restored + ' 个文件'); loadBackups(); }
              catch (e) { alert('恢复失败：' + (e.message || e)); }
            }}>恢复</button>
          </div>)}
        </div> : <div className="hint-block">还没有备份。建议交稿前创建一份工程备份。</div>}
        <div className="hint-block" style={{ marginTop: 10 }}>
          恢复采用「合并覆盖」：备份里没有的文件不会被删除；恢复前会自动留一份工程数据前置备份，避免误操作。
        </div>
      </div>
    </div>
  );
}

/* ============ 系统诊断（独立页面：链路自检 · 运行日志按需展开）============ */
const DIAG_STORAGE_LABELS = {
  exports: '导出成片', tmp: '临时文件', media: '上传素材',
  projects: '工程', versions: '版本快照', live: '直播数据',
};

export function DiagnosticsPage() {
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [logText, setLogText] = useState('');
  const [logFile, setLogFile] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    setErr('');
    try { setInfo(await api.diagnostics()); }
    catch (e) { setErr(e.message || String(e)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { load(); }, [load]);
  const toggleLog = () => {
    const next = !logOpen;
    setLogOpen(next);
    if (next && !logText) {
      setLogLoading(true);
      api.logs(300).then(r => { setLogText(r.lines.join('')); setLogFile(r.file); })
        .catch(e => setLogText('读取日志失败：' + e.message))
        .finally(() => setLogLoading(false));
    }
  };
  const checks = info?.checks || {};
  const checkList = [
    ['ffmpeg', 'ffmpeg 渲染', checks.ffmpeg],
    ['frontend', '前端产物', checks.frontend],
    ['models', '识别模型', checks.models],
    ['fonts', '内置字体', checks.fonts],
  ];
  const passed = checkList.filter(([, , ok]) => ok).length;
  const gb = (b) => b == null ? '—' : (b / 1073741824).toFixed(1) + ' GB';
  const mb = (b) => b == null ? '—' : (b / 1048576).toFixed(1) + ' MB';
  const rows = (arr) => <div className="diag-rows">{arr.map(([k, v, cls]) =>
    <div className="diag-row" key={k}><span>{k}</span><b className={cls || ''}>{v}</b></div>)}</div>;
  return (
    <div className="page wide-page diagnostics-page">
      <div className="page-head row">
        <div><h2>系统诊断</h2><p>链路自检 · {info ? (passed + '/' + checkList.length + ' 项通过 · ' + (info.ok ? '就绪' : '异常')) : '正在检测…'}</p></div>
        <div className="head-actions"><button className="btn primary" disabled={busy} onClick={load}>{busy ? '自检中…' : '重新自检'}</button></div>
      </div>
      {err && <div className="alert err">读取诊断失败：{err}</div>}
      {info ? <>
        <div className="sec-title">关键链路 <span className="count">决定识别与导出是否可用</span></div>
        <div className="diag-checks">
          {checkList.map(([k, label, ok]) => <div key={k} className={'diag-check ' + (ok ? 'ok' : 'bad')}>
            <span className="diag-check-mark">{ok ? '✓' : '!'}</span>
            <div><b>{label}</b><small>{ok ? '就绪' : '未就绪'}</small></div>
          </div>)}
        </div>
        <div className="hint-block" style={{ marginTop: 10 }}>
          {passed === checkList.length
            ? '关键链路自检通过。若导出异常，可在页面底部展开运行日志排查。'
            : '存在未就绪项，请按检查卡片提示检查 ffmpeg、模型、字体或重建前端产物。'}
          {' '}迁移到新磁盘/新电脑时，整目录拷贝即可带走工程、模型与内置字体；ffmpeg 若来自系统安装，需在新机安装或把 ffmpeg.exe 放进项目 bin/ 目录。
        </div>
        <div className="sec-title" style={{ marginTop: 24 }}>运行环境 <span className="count">服务 / 引擎 / 版本</span></div>
        <div className="panel diag-grid">
          {rows([
            ['总体状态', info.ok ? '就绪' : '异常', info.ok ? 'ok-text' : 'err-text'],
            ['服务', info.service || '—'],
            ['构建号', info.build || '—'],
            ['Python', info.python || '—'],
            ['平台', info.platform || '—'],
            ['GPU / 加速', info.gpuDetail || info.gpu || 'cpu'],
            ['推理引擎', info.engine || '—'],
            ['Schema', 'v' + (info.schemaVersion || 1)],
          ])}
          {rows([
            ['项目目录', info.projectRoot || '—'],
            ['运行环境', info.runtimeSource || '—'],
            ['ffmpeg', info.ffmpegReady ? '可用' : '未找到', info.ffmpegReady ? 'ok-text' : 'err-text'],
            ['ffmpeg 来源', info.ffmpegSource || '—'],
            ['ffmpeg 路径', info.ffmpeg || '—'],
            ['字幕格式 / QC', (info.engines?.subtitleFormats || 0) + ' 种 · ' + (info.engines?.qc || '—')],
            ['内置字体', (info.bundledFonts || 0) + ' 个文件'],
            ['当前模型', info.activeModel || '—'],
            ['可用模型', (info.models || []).map(m => m.label || m.key).join(' / ') || '—'],
            ['磁盘可用', info.disk?.free != null ? gb(info.disk.free) + ' / 已用 ' + (info.disk.usedPercent ?? '—') + '%' : '—'],
          ])}
        </div>
        <div className="sec-title" style={{ marginTop: 24 }}>任务队列 <span className="count">导出与渲染</span></div>
        <div className="panel diag-queue">
          {[['总任务', info.tasks?.total], ['排队中', info.tasks?.queued], ['运行中', info.tasks?.running],
            ['已完成', info.tasks?.done], ['失败', info.tasks?.error], ['已中断', info.tasks?.interrupted]]
            .map(([k, v]) => <div className="diag-queue-cell" key={k}><span>{k}</span><b>{v ?? 0}</b></div>)}
        </div>
        <div className="sec-title" style={{ marginTop: 24 }}>存储空间 <span className="count">本地数据占用 · 临时文件清理</span></div>
        <div className="panel">
          <div className="storage-grid">
            {Object.entries(info.storage || {}).map(([k, v]) =>
              <div className="storage-cell" key={k}>
                <span className="storage-label">{DIAG_STORAGE_LABELS[k] || k}</span>
                <span className="storage-val">{mb(v.bytes)}</span>
                <span className="storage-files">{v.files} 个文件</span>
              </div>)}
          </div>
          <div className="hint-block" style={{ marginTop: 12 }}>
            导出成片是交稿成果，系统不会自动删除；临时文件（超过 7 天）在每次启动时自动清理。
            如需释放空间，可手动清理临时文件；成片请确认无需保留后自行删除本地文件。
          </div>
          <div style={{ marginTop: 12 }}>
            <button className="btn mini" disabled={cleanupBusy} onClick={async () => {
              setCleanupBusy(true);
              try { await api.cleanupTmp(7); await load(); }
              catch (e) { alert('清理失败：' + (e.message || e)); }
              finally { setCleanupBusy(false); }
            }}>{cleanupBusy ? '清理中…' : '清理 7 天前的临时文件'}</button>
          </div>
        </div>
        <div className="sec-title" style={{ marginTop: 24 }}>运行日志 <span className="count">按需读取 · 排障用</span></div>
        <div className="panel">
          <button className="btn mini" onClick={toggleLog}>{logOpen ? '▾ 收起运行日志' : '▸ 展开运行日志（最近 300 行）'}</button>
          {logOpen && <div className="help-log-wrap" style={{ marginTop: 10 }}>
            <div className="help-log-path">{logFile || '后端日志文件'}</div>
            <pre className="help-log">{logLoading ? '正在读取日志…' : (logText || '暂无日志内容')}</pre>
          </div>}
        </div>
      </> : !err && <div className="panel hint-block">正在运行系统自检…</div>}
    </div>
  );
}
