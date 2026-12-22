// frontend/src/components/LiveStudio.jsx · AbuSubtitle 工业级字幕工作站 V1.0
import React, { useState, useEffect, useRef, useContext } from 'react';
import { BUILTIN_TEMPLATES } from '../constants.js';
import { drawSubtitleCanvas } from '../canvas-engine.js';
import { api } from '../api.js';
import { AppCtx } from '../app-context.js';
import { fmt, formatDur } from '../helpers.js';
import { normalizeFont } from '../font-utils.js';
import { StudioFrame } from './StudioFrame.jsx';
import { Timeline } from './Timeline.jsx';

export function LiveStudio() {
  const { go, createProject, health } = useContext(AppCtx);
  const [sessionId, setSessionId] = useState(() =>
    sessionStorage.getItem('abusub.live.session') || ('live-' + Date.now().toString(36)));
  const [token, setToken] = useState('');
  const [language, setLanguage] = useState('auto');
  const [latency, setLatency] = useState(0.8);
  const [presetId, setPresetId] = useState('live-caption');
  const [running, setRunning] = useState(false);
  const [micOn, setMicOn] = useState(false);
  const [partial, setPartial] = useState(null);
  const [subs, setSubs] = useState([]);
  const [level, setLevel] = useState(0);
  const [engine, setEngine] = useState('');
  const [device, setDevice] = useState('');
  const [liveError, setLiveError] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [liveLeftTab, setLiveLeftTab] = useState('subs');   // 直播左栏：字幕 / 会话
  const [duration, setDuration] = useState(0);
  const [liveHotwords, setLiveHotwords] = useState('');
  const [liveModel, setLiveModel] = useState('');
  const [liveModels, setLiveModels] = useState([]);
  const wsRef = useRef(null);
  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const sourceRef = useRef(null);
  const procRef = useRef(null);
  const canvasRef = useRef(null);
  const preset = BUILTIN_TEMPLATES.find(t => t.id === presetId) || BUILTIN_TEMPLATES.find(t => t.mode === 'live');
  const st = preset.style;

  const obsUrl = useMemoObsUrl(sessionId, st);

  useEffect(() => {
    sessionStorage.setItem('abusub.live.session', sessionId);
    let alive = true;
    api.config().then(c => { if (alive) { setToken(c.token || ''); setLiveHotwords(c.hotwords || ''); } }).catch(() => {});
    api.asrModels().then(r => { if (alive) setLiveModels((r.models || []).filter(m => m.available).map(m => m.key)); }).catch(() => {});
    api.createLiveSession({ id: sessionId, language, latency }).catch(() => {});
    api.liveSessions().then(list => { if (alive) setSessions(list); }).catch(() => {});
    return () => { alive = false; };
  }, [sessionId]);

  useEffect(() => {
    if (!token) return;
    let alive = true;
    let reconnect = null;
    const connect = () => {
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(proto + '//' + location.host + '/ws/live?session=' +
        encodeURIComponent(sessionId) + '&role=host&token=' + encodeURIComponent(token));
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.type === 'hello') {
          setSubs(Array.isArray(m.subtitles) ? m.subtitles : []);
          setRunning(!!m.running);
        } else if (m.type === 'partial') {
          setPartial(m.text ? m : null);
        } else if (m.type === 'final') {
          setSubs(Array.isArray(m.subtitles) ? m.subtitles : []);
          setPartial(null);
        } else if (m.type === 'reset') {
          setSubs([]); setPartial(null); setDuration(0);
        } else if (m.type === 'status') {
          setRunning(!!m.running);
          setEngine(m.engine || '');
          setDevice(m.device || '');
          setLiveError(m.error || '');
          if (typeof m.duration === 'number') setDuration(m.duration);
        } else if (m.type === 'level') {
          setLevel(Number(m.rms) || 0);
        }
      };
      ws.onclose = () => {
        wsRef.current = null;
        if (alive) reconnect = setTimeout(connect, 1200);
      };
    };
    connect();
    return () => {
      alive = false;
      clearTimeout(reconnect);
      if (wsRef.current) wsRef.current.close();
    };
  }, [token, sessionId]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    let list = partial && partial.text
      ? [{ id: 'live-partial', start: 0, end: 10, text: partial.text,
           syllables: (partial.words || []).map(w => ({ text: w.text, start: w.start, end: w.end })) }]
      : subs.slice(-1);
    if (!list.length) list = [{ id: 'live-idle', start: 0, end: 10, text: '等待实时字幕…' }];
    const t = partial && partial.text ? 5 : (list.length ? (Number(list[0].start) + Number(list[0].end)) / 2 : 0);
    drawSubtitleCanvas(c, { style: st, subtitles: list }, t);
  }, [partial, subs, st]);

  useEffect(() => () => stopAudio(), []);

  const send = (obj) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  function stopAudio() {
    try { if (procRef.current) procRef.current.onaudioprocess = null; } catch (e) {}
    try { if (sourceRef.current && procRef.current) sourceRef.current.disconnect(procRef.current); } catch (e) {}
    try { if (procRef.current) procRef.current.disconnect(); } catch (e) {}
    try { if (streamRef.current) streamRef.current.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (audioCtxRef.current) audioCtxRef.current.close(); } catch (e) {}
    streamRef.current = null; audioCtxRef.current = null; sourceRef.current = null; procRef.current = null;
  }

  const start = async () => {
    setError('');
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) { setError('后端实时服务尚未连接，请稍候'); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setError('当前浏览器不支持麦克风采集'); return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }
      });
      const AC = window.AudioContext || window.webkitAudioContext;
      const ac = new AC();
      if (ac.state === 'suspended') await ac.resume();
      const source = ac.createMediaStreamSource(stream);
      const proc = ac.createScriptProcessor(2048, 1, 1);
      const ratio = ac.sampleRate / 16000;
      proc.onaudioprocess = (e) => {
        const input = e.inputBuffer.getChannelData(0);
        const outLen = Math.max(1, Math.floor(input.length / ratio));
        const pcm = new Int16Array(outLen);
        for (let i = 0; i < outLen; i++) {
          const a = Math.floor(i * ratio), b = Math.min(input.length, Math.floor((i + 1) * ratio));
          let sum = 0;
          for (let j = a; j < b; j++) sum += input[j];
          const v = (b > a ? sum / (b - a) : 0) * 32767;
          pcm[i] = Math.max(-32768, Math.min(32767, Math.round(v)));
        }
        const live = wsRef.current;
        if (live && live.readyState === WebSocket.OPEN) live.send(pcm.buffer);
      };
      source.connect(proc);
      proc.connect(ac.destination);
      streamRef.current = stream; audioCtxRef.current = ac; sourceRef.current = source; procRef.current = proc;
      send({ type: 'start', language, latency, style: st, hotwords: liveHotwords, model: liveModel || undefined });
      setMicOn(true);
      setRunning(true);
    } catch (e) {
      setError('麦克风启动失败：' + (e.message || String(e)));
    }
  };

  const stop = () => {
    send({ type: 'stop' });
    stopAudio();
    setMicOn(false);
    setRunning(false);
    setPartial(null);
    setLevel(0);
  };

  const reset = () => {
    send({ type: 'reset' });
    setSubs([]); setPartial(null); setDuration(0);
  };

  const applyConfig = (patch) => {
    if (patch.language) setLanguage(patch.language);
    if (patch.latency != null) setLatency(patch.latency);
    send({ type: 'config', language: patch.language || language,
           latency: patch.latency != null ? patch.latency : latency, style: st });
  };

  const copyObs = async () => {
    try {
      await navigator.clipboard.writeText(obsUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch (e) {
      setError('复制失败，请手动选中地址复制');
    }
  };

  const downloadSrt = () => {
    const text = subs.map((s, i) => [
      String(i + 1),
      fmt(s.start).replace('.', ',') + ' --> ' + fmt(s.end).replace('.', ','),
      String(s.text || ''), ''
    ].join('\n')).join('\n');
    if (!text) { setError('还没有可导出的字幕'); return; }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = sessionId + '.srt'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const saveProject = async () => {
    if (!subs.length) { setError('还没有字幕可保存'); return; }
    setError('');
    try {
      const p = await api.saveLiveProject({ id: sessionId, name: sessionId, style: st });
      await createProject(p);
    } catch (e) { setError('保存失败：' + (e.message || String(e))); }
  };

  const switchSession = (id) => {
    if (micOn) stop();
    setSessionId(id);
    setSubs([]); setPartial(null);
  };

  const frameProject = { name: '实时直播 · ' + sessionId, subtitles: subs,
    duration: Math.max(duration, ...subs.map(s => s.end || 0)), settings: { fps: 30, resolution: '1280x720' } };
  const left = <div className="studio-panel">
    <div className="studio-panel-head"><b>会话 / 字幕记录</b><span className={'studio-live-tag ' + (running ? 'on' : '')}>{running ? 'LIVE' : 'IDLE'}</span></div>
    <div className="studio-tabs">
      <button className={liveLeftTab === 'subs' ? 'on' : ''} onClick={() => setLiveLeftTab('subs')}>字幕</button>
      <button className={liveLeftTab === 'sessions' ? 'on' : ''} onClick={() => setLiveLeftTab('sessions')}>会话</button>
    </div>
    {liveLeftTab === 'sessions' && <div className="studio-live-sessions">
      {sessions.slice(0, 8).map(s => <button key={s.id}
        className={'studio-session ' + (s.id === sessionId ? 'on' : '')}
        onClick={() => switchSession(s.id)}><b>{s.id}</b><small>{s.subtitleCount} 行 · {formatDur(s.duration || 0)}</small></button>)}
      {!sessions.length && <div className="studio-empty">暂无历史会话</div>}
    </div>}
    {liveLeftTab === 'subs' && <div className="studio-sub-list">
      {partial && partial.text && <div className="studio-sub partial"><span className="studio-sub-no">●</span><span className="studio-sub-text">{partial.text}</span></div>}
      {subs.slice().reverse().map((s, i) => <div key={s.id} className="studio-sub">
        <span className="studio-sub-no">{String(subs.length - i).padStart(2, '0')}</span>
        <span className="studio-sub-tc">{fmt(s.start)} → {fmt(s.end)}</span>
        <span className="studio-sub-text">{s.text}</span>
      </div>)}
      {!subs.length && !partial && <div className="studio-empty">开始麦克风后，识别结果会实时出现在这里</div>}
    </div>}
  </div>;

  const center = <div className="stage">
    <div className="stage-live-bar">
      <label><span>会话</span><input value={sessionId} onChange={e => setSessionId(e.target.value)} /></label>
      <label><span>语言</span><select value={language} onChange={e => applyConfig({ language: e.target.value })}>
        <option value="auto">自动检测</option><option value="zh">中文</option><option value="en">英文</option><option value="ja">日文</option><option value="ko">韩文</option>
      </select></label>
      <label><span>延迟 {latency.toFixed(1)}s</span><input type="range" min="0.2" max="2" step="0.1" value={latency} onChange={e => applyConfig({ latency: parseFloat(e.target.value) })} /></label>
      <button className="studio-action primary" onClick={micOn ? stop : start}>{micOn ? '■ 停止' : '● 开始麦克风'}</button>
      <button className="studio-action" onClick={reset}>清空</button>
    </div>
    {error && <div className="alert err">{error}</div>}
    {liveError && <div className="alert err">识别引擎：{liveError}</div>}
    <div className="stage-canvas">
      <canvas ref={canvasRef} className="stage-preview"></canvas>
      <div className="stage-safe"><i></i><i></i><i></i><i></i></div>
      <div className="stage-badge">实时预览 · {device ? device.toUpperCase() : health?.gpu || 'CPU'}</div>
    </div>
    <div className="stage-meter"><span>输入电平</span><div className="meter-track"><i style={{ width: Math.round(level * 100) + '%' }} /></div>
      <span className="stage-tc">{running ? '● 直播中' : '○ 待机'} · {engine || 'faster-whisper'}</span></div>
  </div>;

  const right = <div className="studio-panel">
    <div className="studio-panel-head"><b>OBS 输出</b></div>
    <div className="studio-field"><span>浏览器源地址</span><div className="studio-obs-url">{obsUrl}</div></div>
    <button className="studio-wide" onClick={copyObs}>{copied ? '✓ 已复制' : '复制 OBS 地址'}</button>
    <a className="studio-wide" href={obsUrl} target="_blank" rel="noreferrer">打开透明输出</a>
    <div className="studio-field"><span>字幕风格</span><div className="studio-preset-row">
      {BUILTIN_TEMPLATES.filter(t => t.mode === 'live').map(t => <button key={t.id} className={presetId === t.id ? 'on' : ''} onClick={() => setPresetId(t.id)}>{t.name}</button>)}
    </div></div>
    <div className="studio-field"><span>识别模型</span>
      <select value={liveModel} onChange={e => { setLiveModel(e.target.value); send({ type: 'config', language, latency, style: st, model: e.target.value, hotwords: liveHotwords }); }}>
        <option value="">跟随全局设置</option>
        {liveModels.map(k => <option key={k} value={k}>{k}</option>)}
      </select>
    </div>
    <div className="studio-field"><span>热词表（提升专名识别）</span>
      <input value={liveHotwords} onChange={e => setLiveHotwords(e.target.value)}
        placeholder="空格分隔的专有名词" />
      <button className="studio-wide" onClick={() => send({ type: 'config', language, latency, style: st, hotwords: liveHotwords, model: liveModel })}>应用热词</button>
    </div>
    <div className="studio-field"><span>同时在线会话</span><b>{sessions.length} 个</b></div>
    <div className="studio-field"><span>语言</span><b>{language === 'auto' ? '自动检测' : language.toUpperCase()}</b></div>
    <div className="studio-field"><span>延迟</span><b>{latency.toFixed(1)}s</b></div>
    <div className="studio-field"><span>已识别</span><b>{formatDur(duration)}</b></div>
    <div className="studio-field"><span>字幕行</span><b>{subs.length}</b></div>
    <button className="studio-wide" onClick={downloadSrt}>⇩ 下载 SRT</button>
    <button className="studio-wide primary" onClick={saveProject}>保存为工程</button>
  </div>;

  return <StudioFrame project={frameProject} dirty={false} mode="live" go={go} health={health}
    left={left} right={right}
    bottom={<Timeline subtitles={subs} time={Math.max(0, duration - 2)} duration={Math.max(duration, 10)} live onSeek={() => {}} />}>
    {center}
  </StudioFrame>;
}

export function useMemoObsUrl(sessionId, st) {
  const p = new URLSearchParams({
    session: sessionId,
    size: String(st.fontSize || 60),
    family: normalizeFont(st.fontFamily),
    weight: st.fontWeight || 'bold',
    color: st.primary || '#ffffff',
    active: st.secondary || '#35c8ff',
    outline: st.outline && st.outline !== 'transparent' ? st.outline : '#000000',
    outlineWidth: String(st.outlineWidth || 0),
    marginV: '90',
    maxLines: String(st.maxLines || 2),
    glow: st.karaokeMode === 'glow' ? '1' : '0'
  });
  return location.origin + '/live-overlay.html?' + p.toString();
}

