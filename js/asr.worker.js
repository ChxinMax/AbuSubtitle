/* ============================================================
   asr.worker.js — 离线语音识别后台线程
   把 Whisper 模型加载与推理从主线程移出，避免长音频推理期间
   浏览器主线程被占用而弹出「页面无响应」对话框。
   通过 postMessage 与主线程 asr.js 通信，对外 API 不变。
   ============================================================ */
import * as Xenova from '../vendor/transformers.min.js';

var pipe = null;
var loadedId = '';
var MODEL_IDS = { base: 'whisper-base' };

function reply(msg, transfer) {
  try { self.postMessage(msg, transfer || []); }
  catch (e) { reply({ type: 'error', error: '消息传递失败：' + (e && e.message ? e.message : e) }); }
}
function fail(msg) { reply({ type: 'error', error: msg }); }
/* 只保留可结构化克隆的纯数据，剔除 chunk 里可能存在的 Tensor/函数等 */
function plainChunk(c) {
  if (!c || typeof c !== 'object') return null;
  var out = {};
  if (typeof c.text === 'string') out.text = c.text;
  if (Array.isArray(c.timestamp)) out.timestamp = c.timestamp.slice();
  if (Array.isArray(c.chunks)) out.chunks = c.chunks.map(plainChunk).filter(Boolean);
  // 无文本也无嵌套的回调壳对象（transformers chunk_callback 的中间态）直接丢弃
  if (!('text' in out) && !(out.chunks && out.chunks.length)) return null;
  return out;
}
function plainOutput(out) {
  var o = Array.isArray(out) ? out[0] : out;
  if (!o || typeof o !== 'object') return { text: '', chunks: [] };
  var r = { text: typeof o.text === 'string' ? o.text : '' };
  r.chunks = Array.isArray(o.chunks) ? o.chunks.map(plainChunk).filter(Boolean) : [];
  return r;
}

function configure() {
  var env = Xenova.env;
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.localModelPath = self.location.origin + '/models/';
  if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
    env.backends.onnx.wasm.wasmPaths = self.location.origin + '/vendor/';
    // Worker 内无 document，proxy 自动为 false；单线程无需 SharedArrayBuffer / COOP 头
    env.backends.onnx.wasm.numThreads = 1;
    env.backends.onnx.wasm.proxy = false;
  }
}

async function ensurePipe(model) {
  var id = MODEL_IDS[model] || MODEL_IDS.base;
  if (pipe && loadedId === id) return pipe;
  configure();
  pipe = await Xenova.pipeline('automatic-speech-recognition', id, {
    quantized: true,
    progress_callback: function (p) {
      var pct = typeof p.progress === 'number' ? p.progress : 0;
      if (p.status === 'progress' && p.total) pct = Math.round(p.loaded / p.total * 100);
      var label = (typeof p.file === 'string' ? p.file : null) || (typeof p.status === 'string' ? p.status : null) || '载入模型';
      reply({ type: 'progress', pct: pct, label: label });
    }
  });
  loadedId = id;
  return pipe;
}

self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d.type === 'load') {
    ensurePipe(d.model).then(function () {
      reply({ type: 'loaded', model: loadedId });
    }).catch(function (err) {
      fail(err && err.message ? err.message : String(err));
    });
    return;
  }
  if (d.type === 'transcribe') {
    (async function () {
      var p = await ensurePipe(d.model);
      var kwargs = {
        chunk_length_s: 30,
        stride_length_s: 5,
        return_timestamps: 'word',
        force_full_sequences: false,
        chunk_callback: function (chunk) {
          var pc = plainChunk(chunk);
          if (pc) reply({ type: 'chunk', chunk: pc });
        }
      };
      if (d.language) kwargs.language = d.language;
      kwargs.task = 'transcribe';
      var out = await p(d.audio, kwargs);
      reply({ type: 'result', output: plainOutput(out), requestId: d.requestId });
    })().catch(function (err) {
      fail(err && err.message ? err.message : String(err));
    });
    return;
  }
  if (d.type === 'ping') { reply({ type: 'pong' }); }
});
