// 后端 API 封装：所有工程/识别都走真后端，不再用 localStorage
const BASE = '';

// 本机令牌：写接口由后端校验 X-ABS-Token；首次写操作前自动从 /api/config 拉取并缓存。
let authToken = '';
let tokenPromise = null;
export function initAuth() {
  if (!tokenPromise) {
    tokenPromise = req('/api/config').then(r => {
      authToken = String(r && r.token || '');
      return authToken;
    }).catch(() => '');
  }
  return tokenPromise;
}
function withAuth(opts = {}) {
  return authToken ? { ...opts, headers: { 'X-ABS-Token': authToken, ...(opts.headers || {}) } } : opts;
}
async function req(path, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && !authToken) await initAuth();
  const res = await fetch(BASE + path, withAuth(opts));
  if (!res.ok) {
    let msg = 'HTTP ' + res.status;
    try { const j = await res.json(); msg = j.error || msg; } catch (e) {}
    throw new Error(msg);
  }
  return res.json();
}

export const api = {
  health: () => req('/api/health'),
  config: () => req('/api/config'),
  fonts: () => req('/api/fonts').then(r => r.fonts || []),
  fontsFull: () => req('/api/fonts').then(r => ({ fonts: r.fonts || [], bundled: r.bundled || [], aliases: r.aliases || null, labels: r.labels || null })),
  logs: (lines = 300) => req('/api/logs?lines=' + Number(lines)).then(r => ({ file: r.file || '', lines: r.lines || [] })),
  diagnostics: () => req('/api/diagnostics'),
  overview: () => req('/api/overview'),
  formats: () => req('/api/formats').then(r => r.formats || []),
  // 识别模型管理 / 热词 / 后处理纠错
  asrModels: () => req('/api/asr/models').then(r => ({ models: r.models || [], state: r.state || {} })),
  setModel: (model) => req('/api/asr/model', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model })
  }),
  setHotwords: (hotwords) => req('/api/asr/hotwords', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hotwords })
  }),
  setPostRules: (rules) => req('/api/asr/postrules', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules })
  }),
  previewFrameUrl: (projectId, t, video) => '/api/preview/frame?id=' + encodeURIComponent(projectId)
    + '&t=' + Number(t || 0).toFixed(3) + (video ? '&video=1' : ''),
  projects: () => req('/api/projects').then(r => r.projects || []),
  templates: () => req('/api/templates').then(r => r.templates || []),
  saveTemplate: (tpl) => req('/api/templates', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ template: tpl })
  }).then(r => r.templates || []),
  deleteTemplate: (id) => req('/api/templates/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id })
  }).then(r => r.templates || []),
  getProject: (id) => req('/api/project?id=' + encodeURIComponent(id)).then(r => r.project),
  saveProject: (p) => req('/api/project', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p)
  }),
  deleteProject: (id) => req('/api/project?id=' + encodeURIComponent(id), { method: 'DELETE' }),

  // 素材上传（自动分片：>4MB 走分片接口，支持断点续传）/ 视频渲染
  uploadMedia: async (file, onProgress) => {
    const CHUNK = 4 * 1024 * 1024;
    if (file.size <= CHUNK) {
      const r = await req('/api/media/upload', {
        method: 'POST', headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'X-Media-Name': encodeURIComponent(file.name || 'media.bin')
        }, body: file
      });
      if (onProgress) onProgress(1);
      return r;
    }
    const uid = 'u' + Math.random().toString(36).slice(2, 14);
    const count = Math.ceil(file.size / CHUNK);
    for (let i = 0; i < count; i++) {
      const blob = file.slice(i * CHUNK, Math.min(file.size, (i + 1) * CHUNK));
      await req('/api/media/upload/chunk', {
        method: 'POST', headers: {
          'Content-Type': 'application/octet-stream',
          'X-Upload-Id': uid, 'X-Chunk-Index': String(i)
        }, body: blob
      });
      if (onProgress) onProgress((i + 1) / count);
    }
    return req('/api/media/upload/merge', {
      method: 'POST', headers: {
        'X-Upload-Id': uid, 'X-Media-Name': encodeURIComponent(file.name || 'media.bin'),
        'X-Chunk-Count': String(count)
      }
    });
  },
  waveform: (mediaId) => req('/api/media/waveform?id=' + encodeURIComponent(mediaId)),
  // 视频导出统一走异步任务：后端立即返回 taskId，前端轮询进度，避免长渲染阻塞 HTTP 连接
  exportVideo: (projectId, mode, bg) => req('/api/export/video/async', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId, mode, bg })
  }).then(r => r.taskId),
  taskStatus: (id) => req('/api/task/status?id=' + encodeURIComponent(id)).then(r => r.task),
  taskList: () => req('/api/task/list').then(r => r.tasks || []),
  taskRetry: (id) => req('/api/task/retry', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id })
  }).then(r => r.taskId),
  taskCancel: (id) => req('/api/task/cancel', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id })
  }),
  taskDelete: (id) => req('/api/task/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id })
  }),
  taskClear: (scope = 'finished') => req('/api/task/clear', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope })
  }),

  // 后端字幕格式 / QC 引擎（主工作站单一真源）
  exportSubtitle: (project, format) => req('/api/export/subtitle', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, format })
  }),
  // 后端单一真源解析：字幕文件 -> 统一行结构（自产格式全部可回读）
  parseSubtitle: (filename, text, fps) => req('/api/format/parse', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename, text, fps: fps || 30 })
  }).then(r => r.rows || []),
  qcCheck: (project, rules) => req('/api/qc/check', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project, rules: rules || null })
  }).then(r => ({ result: r.result, report: r.report || '' })),

  // 数据备份与恢复
  backups: () => req('/api/backup/list').then(r => r.backups || []),
  createBackup: (scope = 'projects') => req('/api/backup/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scope })
  }),
  restoreBackup: (file) => req('/api/backup/restore', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ file, confirm: true })
  }),
  backupUrl: (file) => '/api/backup/download?file=' + encodeURIComponent(file),

  // 存储管理：查看各数据目录占用；清理 tmp 中间文件（成片需显式逐个确认，见下）
  storageStats: () => req('/api/storage/stats').then(r => r.dirs),
  cleanupTmp: (maxAgeDays) => req('/api/storage/cleanup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope: 'tmp', maxAgeDays: maxAgeDays ?? 7 })
  }),

  // 机翻（可配置后端翻译接口，未配置时返回明确错误）
  translate: (texts, target) => req('/api/translate', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts, target })
  }),

  // 批量导出（打包所有字幕格式）
  batchExport: (projectId) => req('/api/export/batch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectId })
  }),

  // 实时直播字幕会话
  liveSessions: () => req('/api/live/sessions').then(r => r.sessions || []),
  liveSession: (id) => req('/api/live/session?id=' + encodeURIComponent(id)).then(r => r.session),
  createLiveSession: (body) => req('/api/live/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {})
  }).then(r => r.session),
  saveLiveProject: (body) => req('/api/live/save', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }).then(r => r.project),

  // GPU 识别：直接把音频文件 POST 给后端
  transcribe: async (file, language, onProgress, diarize = true, model = null, hotwords = null) => {
    if (onProgress) onProgress(10, '正在上传音频到工作站…');
    const headers = { 'Content-Type': file.type || 'audio/wav' };
    if (language && language !== 'auto') headers['X-ASR-Language'] = language;
    headers['X-ASR-Diarize'] = diarize ? '1' : '0';
    if (model) headers['X-ASR-Model'] = model;
    if (hotwords) headers['X-ASR-Hotwords'] = encodeURIComponent(hotwords);
    const res = await fetch(BASE + '/api/asr/transcribe', withAuth({ method: 'POST', headers, body: file }));
    if (!res.ok) {
      let msg = '识别失败 HTTP ' + res.status;
      try { const j = await res.json(); msg = j.error || msg; } catch (e) {}
      throw new Error(msg);
    }
    if (onProgress) onProgress(70, '工作站正在整理词级时间轴…');
    const data = await res.json();
    if (onProgress) onProgress(100, '识别完成');
    return data;
  },

  // 自动打轴：歌词文本行 + 已挂载音频 -> 对齐出每行/每字时间轴
  alignLyrics: async (projectId, lines, language, model, onProgress) => {
    if (onProgress) onProgress(10, '正在提交歌词与音频…');
    const res = await fetch(BASE + '/api/asr/align', withAuth({
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, lines, language: language || 'auto', model: model || null })
    }));
    if (!res.ok) {
      let msg = '自动打轴失败 HTTP ' + res.status;
      try { const j = await res.json(); msg = j.error || msg; } catch (e) {}
      throw new Error(msg);
    }
    if (onProgress) onProgress(80, '正在对齐词级时间轴…');
    const data = await res.json();
    if (onProgress) onProgress(100, '自动打轴完成');
    return data;
  }
};

// 解析常见字幕文本（SRT / VTT / LRC / 纯文本）-> 统一字幕行，供"字幕来源"步骤使用
export function parseSubtitleText(text, totalDuration) {
  const src = String(text || '').replace(/\r/g, '').trim();
  if (!src) return [];
  const parseClock = (s) => {
    const m = String(s).replace(',', '.').match(/(\d+):(\d{1,2}):(\d{1,2})\.?(\d{0,3})/);
    if (m) return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + (parseFloat('0.' + (m[4] || 0)) || 0);
    const m2 = String(s).match(/(\d+):(\d{1,2})\.?(\d{0,3})/);
    if (m2) return (+m2[1]) * 60 + (+m2[2]) + (parseFloat('0.' + (m2[3] || 0)) || 0);
    return NaN;
  };
  const mk = (start, end, txt) => ({
    id: 'sub-' + Math.random().toString(36).slice(2, 9),
    start: +start.toFixed(3), end: +end.toFixed(3), text: txt.trim(),
    speaker: '', syllables: [{ text: txt.trim(), start, end }]
  });
  // SRT / VTT：时间行 + 文本块
  const clockRe = /(\d{1,2}:\d{1,2}:\d{1,2}[,.]\d{1,3}|\d{1,2}:\d{1,2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{1,2}:\d{1,2}[,.]\d{1,3}|\d{1,2}:\d{1,2}[,.]\d{1,3})/;
  if (clockRe.test(src)) {
    const out = [];
    const blocks = src.split(/\n{2,}/);
    blocks.forEach(b => {
      const lines = b.split('\n').filter(l => l.trim());
      const ti = lines.findIndex(l => clockRe.test(l));
      if (ti < 0) return;
      const m = lines[ti].match(clockRe);
      const st = parseClock(m[1]), en = parseClock(m[2]);
      const txt = lines.slice(ti + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (isFinite(st) && isFinite(en) && en > st && txt) out.push(mk(st, en, txt));
    });
    if (out.length) return out.sort((a, b) => a.start - b.start);
  }
  // LRC：[mm:ss.xx]文本
  const lrcRe = /\[(\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?)\]/g;
  if (lrcRe.test(src)) {
    const rows = [];
    src.split('\n').forEach(line => {
      const tags = []; let m; lrcRe.lastIndex = 0;
      while ((m = lrcRe.exec(line))) tags.push(parseClock(m[1]));
      const txt = line.replace(lrcRe, '').replace(/\[[^\]]*\]/g, '').trim();
      tags.forEach(t => { if (isFinite(t) && txt) rows.push({ t, txt }); });
    });
    rows.sort((a, b) => a.t - b.t);
    const out = rows.map((r, i) => mk(r.t, rows[i + 1] ? rows[i + 1].t : (r.t + 3), r.txt));
    if (out.length) return out;
  }
  // 纯文本：每行一句，按平均时长铺开
  const lines = src.split('\n').map(l => l.trim()).filter(Boolean);
  const total = Number(totalDuration) > 0 ? Number(totalDuration) : lines.length * 3;
  const per = total / lines.length;
  return lines.map((l, i) => mk(i * per, Math.min(total, (i + 1) * per), l));
}

// 词级结果 -> 统一字幕行（复用之前验证过的清洗逻辑：排序/越界裁剪/去重）
export function wordsToSubtitles(words, duration) {
  const num = (v, d = 0) => { const n = parseFloat(v); return isFinite(n) ? n : d; };
  const limit = num(duration, 0);
  let ws = (words || []).map(w => ({
    text: String(w.text || '').replace(/\s+/g, ' ').trim(),
    start: num(w.start, -1), end: num(w.end, num(w.start, -1))
  }));
  ws = ws.filter(w => w.text && w.start >= 0 && w.end > w.start);
  if (limit > 0) {
    ws = ws.filter(w => w.start < limit - 0.01);
    ws.forEach(w => { if (w.end > limit) w.end = limit; });
  }
  ws.sort((a, b) => a.start - b.start || a.end - b.end);
  // 合并重叠重复词（幻觉）
  const clean = [];
  ws.forEach(w => {
    const p = clean[clean.length - 1];
    if (p && w.start < p.end - 0.02 && (w.text === p.text || p.text.includes(w.text) || w.text.includes(p.text))) {
      p.end = Math.max(p.end, w.end); return;
    }
    clean.push(w);
  });
  // 切句
  const lines = []; let cur = [], chars = 0;
  const flush = () => {
    if (!cur.length) return;
    let st = cur[0].start, en = cur[cur.length - 1].end;
    if (!(en > st)) en = st + Math.max(0.4, cur.length * 0.22);
    const id = 'sub-' + Math.random().toString(36).slice(2, 9);
    // 说话人多数投票：取该句中占比最高的 speaker 标签（来自后端声纹聚类）
    const spkCount = {};
    cur.forEach(w => { const s = w.speaker || ''; if (s) spkCount[s] = (spkCount[s] || 0) + 1; });
    const speaker = Object.keys(spkCount).sort((a, b) => spkCount[b] - spkCount[a])[0] || '';
    lines.push({
      id, start: st, end: en,
      text: cur.map(w => w.text).join(cur.some(w => /[\u4e00-\u9fff]/.test(w.text)) ? '' : ' '),
      speaker,
      syllables: cur.map(w => ({ text: w.text, start: w.start, end: Math.max(w.end, w.start + 0.06), speaker: w.speaker || '' }))
    });
    cur = []; chars = 0;
  };
  for (let i = 0; i < clean.length; i++) {
    const w = clean[i];
    const gap = i ? w.start - clean[i - 1].end : 0;
    const n = Array.from(w.text).length;
    const tooLong = cur.length && (w.end - cur[0].start > 7 || chars + n > 22);
    if (tooLong || gap > 0.75) flush();
    cur.push(w); chars += n;
    if (/[。！？!?；;]$/.test(w.text) || gap > 0.45) flush();
  }
  flush();
  return lines;
}
