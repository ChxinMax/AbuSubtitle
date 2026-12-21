/* ============================================================
   asr.js — 内置离线语音识别（Whisper / ONNX Runtime WASM）
   全部模型与运行时文件随程序携带，运行时不访问网络。
   ============================================================ */
(function (global) {
  'use strict';
  var ABS = global.ABS = global.ABS || {};
  var U = ABS.util;

  var MODELS = {
    base: { id: 'whisper-base', name: 'Whisper Base', size: '约 78 MB', note: '已内置 · 速度与准确率均衡' }
  };

  var state = {
    pipe: null,
    modelKey: '',
    loading: false,
    loadPromise: null,
    lastError: ''
  };

  // ES Module 运行时晚于普通脚本执行，等待 asr-runtime-ready 事件
  var runtimeReady = new Promise(function (resolve) {
    if (global.Xenova) { resolve(); return; }
    document.addEventListener('asr-runtime-ready', function () { resolve(); }, { once: true });
    document.addEventListener('DOMContentLoaded', function () { setTimeout(resolve, 400); }, { once: true });
  });

  function scriptBase() {
    var s = document.querySelector('script[src$="asr.js"]');
    if (s && s.src) return s.src.replace(/\/js\/asr\.js(?:\?.*)?$/, '/');
    return new URL('./', document.baseURI).href;
  }

  function configure() {
    if (!global.Xenova) throw new Error('推理运行时未加载：请通过「启动工作站.bat」打开程序');
    var env = global.Xenova.env;
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.useBrowserCache = false;
    var base = scriptBase();
    env.localModelPath = base + 'models/';
    if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
      env.backends.onnx.wasm.wasmPaths = base + 'vendor/';
      // 单线程模式无需 SharedArrayBuffer / COOP 头，本地启动器兼容性最好
      env.backends.onnx.wasm.numThreads = 1;
      env.backends.onnx.wasm.proxy = false;
    }
  }

  /** 检查内置模型是否已就位（不加载权重） */
  function checkModel(key) {
    key = MODELS[key] ? key : 'base';
    return fetch(scriptBase() + 'models/' + MODELS[key].id + '/config.json', { method: 'HEAD' })
      .then(function (r) { return r.ok; })
      .catch(function () { return false; });
  }

  /**
   * 探测模型权重能否被当前服务完整提供。
   * 预览面板的静态服务对 ONNX 大文件会返回 404，导致识别永远卡在加载阶段。
   * 用 Range 请求只取 1 字节，拿到响应头后立即中断，不下载整文件。
   */
  function probeWeights(key) {
    key = MODELS[key] ? key : 'base';
    var url = scriptBase() + 'models/' + MODELS[key].id + '/onnx/encoder_model_quantized.onnx';
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    return fetch(url, { headers: { Range: 'bytes=0-0' }, signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        var ok = r.ok || r.status === 206;
        if (ctl) { try { ctl.abort(); } catch (e) { } }
        return ok;
      })
      .catch(function () { return false; });
  }

  function load(modelKey, onProgress) {
    modelKey = MODELS[modelKey] ? modelKey : 'base';
    if (state.pipe && state.modelKey === modelKey) return Promise.resolve(state.pipe);
    if (state.loadPromise) return state.loadPromise;
    state.loading = true; state.lastError = '';
    state.loadPromise = runtimeReady.then(function () {
      if (!global.Xenova) throw new Error('推理运行时未加载：请通过「启动工作站.bat」打开程序');
      configure();
      return doLoad(modelKey, onProgress);
    }).then(function (pipe) {
      state.pipe = pipe; state.modelKey = modelKey; state.loading = false; state.loadPromise = null;
      return pipe;
    }).catch(function (err) {
      state.loading = false; state.loadPromise = null;
      state.lastError = err && err.message ? err.message : String(err);
      throw new Error('模型载入失败：' + state.lastError + '。请确认通过「启动工作站.bat」运行，且 models 目录完整。');
    });
    return state.loadPromise;
  }

  function doLoad(modelKey, onProgress) {
    return global.Xenova.pipeline(
      'automatic-speech-recognition',
      MODELS[modelKey].id,
      {
        quantized: true,
        progress_callback: function (p) {
          if (!onProgress) return;
          var pct = typeof p.progress === 'number' ? p.progress : 0;
          if (p.status === 'progress' && p.total) pct = Math.round(p.loaded / p.total * 100);
          onProgress(p.status === 'done' ? 100 : pct, p.file || p.status || '载入模型');
        }
      }
    );
  }

  /** 将浏览器解码后的 AudioBuffer 转为 16kHz 单声道 Float32Array */
  function resample(audioBuffer, targetRate) {
    targetRate = targetRate || 16000;
    var ch = audioBuffer.numberOfChannels || 1;
    var srcRate = audioBuffer.sampleRate;
    var srcLen = audioBuffer.length;
    var ratio = srcRate / targetRate;
    var outLen = Math.max(1, Math.floor(srcLen / ratio));
    var out = new Float32Array(outLen);
    var channels = [];
    for (var c = 0; c < ch; c++) channels.push(audioBuffer.getChannelData(c));
    for (var i = 0; i < outLen; i++) {
      var pos = i * ratio, i0 = Math.floor(pos), frac = pos - i0, sum = 0;
      for (var k = 0; k < ch; k++) {
        var d = channels[k];
        var a = d[i0] || 0, b = d[Math.min(i0 + 1, srcLen - 1)] || 0;
        sum += a + (b - a) * frac;
      }
      out[i] = sum / ch;
    }
    return out;
  }

  function decodeFile(file, onProgress) {
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return Promise.reject(new Error('当前浏览器不支持音频解码，请使用 Chrome / Edge'));
    var ctx = new AC();
    return file.arrayBuffer()
      .then(function (buf) {
        if (onProgress) onProgress(15, '解码音频');
        return ctx.decodeAudioData(buf);
      })
      .then(function (audio) {
        if (onProgress) onProgress(25, '重采样至 16 kHz');
        var data = resample(audio, 16000);
        var dur = data.length / 16000;
        ctx.close();
        if (dur < 0.3) throw new Error('音频过短（不足 0.3 秒）');
        if (onProgress) onProgress(30, '音频就绪 · ' + dur.toFixed(1) + ' 秒');
        return { data: data, duration: dur };
      })
      .catch(function (err) {
        try { ctx.close(); } catch (e) { }
        if (err && /decodeAudioData|EncodingError/.test(String(err))) {
          throw new Error('无法解码此媒体。MP3 / WAV / M4A / MP4(WebM) 可识别；MKV / FLAC 请先转为 MP3');
        }
        throw err;
      });
  }

  /** 词级时间戳 → 字幕行（按停顿与长度切句）
   *  Whisper 在长音频/尾部静音上会产生乱序、越界、重复幻觉词，
   *  若直接按返回顺序切句，字幕时间会倒退或落在音频之外，
   *  导致画布在多数时间点匹配不到字幕（看起来"没有字幕"）。
   *  这里先做确定性清洗：排序 → 丢弃无效→ 合并重叠幻觉 → 再切句。
   */
  function chunksToSubtitles(chunks, audioDuration) {
    var limit = U.num(audioDuration, 0);
    var words = (chunks || []).map(function (c) {
      var t = c.timestamp || [];
      return {
        text: String(c.text || '').replace(/\s+/g, ' ').trim(),
        start: U.num(t[0], -1),
        end: U.num(t[1], U.num(t[0], -1))
      };
    });
    // 1) 只保留有文本、有有效起始时间戳的词；越界词裁剪到音频时长内
    words = words.filter(function (w) {
      if (!w.text || w.start < 0 || !(w.end > w.start)) return false;
      if (limit > 0 && w.start >= limit - 0.01) return false; // 音频之外的幻觉
      if (limit > 0 && w.end > limit) w.end = limit;
      return true;
    });
    if (!words.length) return [];
    // 2) 按时间排序（模型可能返回乱序的 chunk）
    words.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    // 3) 合并时间高度重叠且文本相同的重复词（"What What What" 幻觉）
    var cleaned = [];
    words.forEach(function (w) {
      var prev = cleaned[cleaned.length - 1];
      if (prev && w.start < prev.end - 0.02 &&
          (w.text === prev.text || prev.text.indexOf(w.text) >= 0 || w.text.indexOf(prev.text) >= 0)) {
        prev.end = Math.max(prev.end, w.end);
        return;
      }
      cleaned.push(w);
    });
    words = cleaned;
    if (!words.length) return [];

    var lines = [], cur = [], chars = 0;
    var maxLineSec = 7; // 单行最长秒数，固定规则，不依赖音频总长
    function flush() {
      if (!cur.length) return;
      var st = cur[0].start, en = cur[cur.length - 1].end;
      if (!(en > st)) en = st + Math.max(0.4, cur.length * 0.22);
      var line = ABS.newSubtitle(st, en, cur.map(function (w) { return w.text; }).join(''));
      line.syllables = cur.map(function (w) {
        return { text: w.text, start: w.start, end: Math.max(w.end, w.start + 0.06) };
      });
      lines.push(line); cur = []; chars = 0;
    }
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      var gap = i ? w.start - words[i - 1].end : 0;
      var n = Array.from(w.text).length;
      var tooLong = cur.length && (w.end - cur[0].start > maxLineSec || chars + n > 22);
      if (tooLong || gap > 0.75) flush();
      cur.push(w); chars += n;
      if (/[。！？!?；;]$/.test(w.text) || gap > 0.45) flush();
    }
    flush();
    // 4) 最终按 start 排序兜底，行与行之间不重叠
    lines.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    for (var j = 1; j < lines.length; j++) {
      if (lines[j].start < lines[j - 1].end) lines[j].start = lines[j - 1].end;
      if (lines[j].end < lines[j].start) lines[j].end = lines[j].start + 0.4;
    }
    return lines;
  }

  /* ---------- 后台 Worker：模型加载与推理全部离开主线程 ----------
     长音频 Whisper 推理在主线程同步执行会被浏览器判定「页面无响应」。
     用 module worker 承载 transformers 运行时，主线程只收发消息。 */
  var worker = null;
  var workerSupported = (typeof Worker !== 'undefined' && typeof Blob !== 'undefined');

  function workerUrl() {
    return scriptBase() + 'js/asr.worker.js';
  }
  function ensureWorker() {
    if (!worker) {
      worker = new Worker(workerUrl(), { type: 'module' });
    }
    return worker;
  }
  function workerTranscribe(audio, opts, onProgress) {
    return new Promise(function (resolve, reject) {
      var w;
      try { w = ensureWorker(); }
      catch (e) { reject(new Error('无法启动识别后台线程：' + (e && e.message ? e.message : e))); return; }
      var requestId = 'asr-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      var done = false;
      function cleanup() {
        if (done) return;
        done = true;
        w.removeEventListener('message', onMsg);
        w.removeEventListener('error', onErr);
      }
      function onMsg(ev) {
        var d = ev.data || {};
        if (d.requestId && d.requestId !== requestId) return;
        if (d.type === 'progress') {
          onProgress(d.pct, d.label);
        } else if (d.type === 'chunk') {
          if (opts.onChunk) { try { opts.onChunk(d.chunk); } catch (e) { } }
        } else if (d.type === 'result') {
          cleanup();
          resolve(d.output);
        } else if (d.type === 'error') {
          cleanup();
          reject(new Error(d.error || '识别后台线程出错'));
        }
      }
      function onErr(ev) {
        cleanup();
        reject(new Error('识别后台线程错误：' + (ev && ev.message ? ev.message : '未知')));
      }
      w.addEventListener('message', onMsg);
      w.addEventListener('error', onErr);
      // 音频数据转移所有权给 worker，避免大数组拷贝
      w.postMessage({
        type: 'transcribe',
        model: opts.model || 'base',
        language: opts.language || '',
        audio: audio.data,
        requestId: requestId
      }, [audio.data.buffer]);
    });
  }

  /**
   * 主识别入口
   * @param {File} file 音频或视频文件
   * @param {Object} opts { model:'base', language:'chinese'|'', onProgress, onChunk }
   */
  function transcribe(file, opts) {
    opts = opts || {};
    var modelKey = opts.model || 'base';
    var progress = opts.onProgress || function () { };

    return decodeFile(file, function (pct, label) { progress(Math.min(30, pct), label); })
      .then(function (audio) {
        progress(35, '正在本地识别 · 首次运行需要一点时间');
        if (!workerSupported) {
          // file:// 等禁用 module worker 的环境：回退到主线程内推理
          return load(modelKey, function (pct, label) { progress(5 + Math.round(pct * 0.25), label); })
            .then(function (pipe) {
              var kwargs = {
                chunk_length_s: 30, stride_length_s: 5, return_timestamps: 'word',
                force_full_sequences: false,
                chunk_callback: function (chunk) { if (opts.onChunk) opts.onChunk(chunk); }
              };
              if (opts.language) kwargs.language = opts.language;
              kwargs.task = 'transcribe';
              return pipe(audio.data, kwargs).then(function (out) { return { output: out, audio: audio }; });
            });
        }
        return workerTranscribe(audio, opts, function (pct, label) {
          progress(35 + Math.round((U.num(pct) || 0) * 0.54), label);
        }).then(function (out) { return { output: out, audio: audio }; });
      })
      .then(function (res) {
        progress(92, '整理词级时间轴');
        var out = Array.isArray(res.output) ? res.output[0] : res.output;
        var subs = chunksToSubtitles(out && out.chunks, res.audio.duration);
        return {
          text: (out && out.text) || '',
          chunks: (out && out.chunks) || [],
          subtitles: subs,
          language: opts.language || 'auto',
          model: MODELS[modelKey].name,
          duration: res.audio.duration
        };
      })
      .then(function (result) { progress(100, '识别完成'); return result; })
      .catch(function (err) {
        state.lastError = err && err.message ? err.message : String(err);
        throw err;
      });
  }

  ABS.ASR = {
    MODELS: MODELS,
    load: load,
    checkModel: checkModel,
    probeWeights: probeWeights,
    decodeFile: decodeFile,
    chunksToSubtitles: chunksToSubtitles,
    transcribe: transcribe,
    isLoaded: function () { return !!state.pipe; },
    currentModel: function () { return state.modelKey; },
    lastError: function () { return state.lastError; },
    ready: function () { return !!global.Xenova; }
  };
})(window);
