# -*- coding: utf-8 -*-
import os
import re
import json
import time
import uuid
import base64
import hashlib
import threading
import io
import wave
import struct
import socket


LIVE_DIR = TMP_DIR = APP_TOKEN = None
get_engine = project_path = None
_FALLBACK_LOCK = threading.RLock()
# 从 server.py 注入的引擎上下文 getter（拆出模块后不得直接引用 server 全局）
get_engine_state = lambda: {"status": "idle", "detail": ""}
get_engine_obj = lambda: None
get_model_lock = lambda: _FALLBACK_LOCK
get_post_rules = lambda: []
snapshot_version_fn = lambda pid, p: None


def configure(live_dir, tmp_dir, get_engine_fn, project_path_fn, app_token,
              engine_state_fn=None, engine_obj_fn=None, model_lock_fn=None,
              post_rules_fn=None, snapshot_version_fn_arg=None):
    global LIVE_DIR, TMP_DIR, get_engine, project_path, APP_TOKEN
    global get_engine_state, get_engine_obj, get_model_lock, get_post_rules, snapshot_version_fn
    LIVE_DIR = live_dir
    TMP_DIR = tmp_dir
    get_engine = get_engine_fn
    project_path = project_path_fn
    APP_TOKEN = app_token
    if engine_state_fn: get_engine_state = engine_state_fn
    if engine_obj_fn: get_engine_obj = engine_obj_fn
    if model_lock_fn: get_model_lock = model_lock_fn
    if post_rules_fn: get_post_rules = post_rules_fn
    if snapshot_version_fn_arg: snapshot_version_fn = snapshot_version_fn_arg

# ---------- 实时直播字幕：双协议（HTTP API + WebSocket）----------
# 浏览器/麦克风用 WebSocket 推 16kHz PCM16，服务端用同一个 faster-whisper 模型做
# 滚动窗口识别，partial/final 字幕实时广播给 OBS 透明浏览器源。
WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
CJK_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
SENT_END_RE = re.compile(r"[。！？!?；;…]+$")


def _safe_live_id(sid):
    s = re.sub(r"[^A-Za-z0-9_-]", "", str(sid or ""))[:80]
    return s or None


def _pcm_to_wav(pcm, rate=16000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


def _join_words(words):
    vals = [str(w.get("text") or "").strip() for w in (words or [])]
    vals = [v for v in vals if v]
    if not vals:
        return ""
    sep = "" if any(CJK_RE.search(v) for v in vals) else " "
    return sep.join(vals)


def _srt_time(t):
    t = max(0.0, float(t or 0))
    ms = int(round((t % 1) * 1000))
    s = int(t)
    if ms >= 1000:
        ms -= 1000
        s += 1
    return "%02d:%02d:%02d,%03d" % (s // 3600, (s % 3600) // 60, s % 60, ms)


def srt_from_subtitles(subs):
    out = []
    for i, s in enumerate(subs or []):
        out += [str(i + 1), _srt_time(s.get("start")) + " --> " + _srt_time(s.get("end")),
                str(s.get("text") or ""), ""]
    return "\n".join(out)


class WSConn:
    """最小 RFC6455 实现：服务端无需额外依赖，和 HTTP 共用 18764 端口。"""

    def __init__(self, handler, session_id, role):
        self.handler = handler
        self.session_id = session_id
        self.role = role
        self.lock = threading.Lock()
        self.closed = False

    def _send_frame(self, opcode, payload):
        if self.closed:
            return
        n = len(payload)
        head = bytearray([0x80 | opcode])
        # 服务端发给客户端的帧必须不掩码；0x80 是客户端->服务端才置位的 MASK 位
        if n < 126:
            head.append(n)
        elif n < 65536:
            head.append(126)
            head += struct.pack(">H", n)
        else:
            head.append(127)
            head += struct.pack(">Q", n)
        try:
            with self.lock:
                self.handler.wfile.write(bytes(head) + payload)
                self.handler.wfile.flush()
        except Exception:
            self.closed = True

    def send_json(self, obj):
        try:
            data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        except Exception:
            return
        self._send_frame(1, data)

    def send_pong(self, payload=b""):
        self._send_frame(10, payload)

    def close(self):
        if self.closed:
            return
        self._send_frame(8, b"")
        self.closed = True


def _ws_recv_exact(sock, n):
    out = bytearray()
    while len(out) < n:
        chunk = sock.recv(n - len(out))
        if not chunk:
            raise EOFError("websocket closed")
        out += chunk
    return bytes(out)


def _ws_recv_frame(sock):
    b1, b2 = _ws_recv_exact(sock, 2)
    fin = bool(b1 & 0x80)
    opcode = b1 & 0x0F
    masked = bool(b2 & 0x80)
    n = b2 & 0x7F
    if n == 126:
        n = struct.unpack(">H", _ws_recv_exact(sock, 2))[0]
    elif n == 127:
        n = struct.unpack(">Q", _ws_recv_exact(sock, 8))[0]
    if n > 64 * 1024 * 1024:
        raise ValueError("websocket frame too large")
    mask = _ws_recv_exact(sock, 4) if masked else b""
    payload = _ws_recv_exact(sock, n) if n else b""
    if masked:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return fin, opcode, payload


class LiveSession:
    RATE = 16000
    WINDOW_SEC = 6.0
    KEEP_SEC = 30.0
    LOOP_SEC = 0.65

    def __init__(self, sid, language="auto", latency=0.8, style=None):
        self.id = sid
        self.language = language
        self.latency = max(0.2, min(3.0, float(latency or 0.8)))
        self.style = style or {}
        self.clients = set()
        self.clients_lock = threading.Lock()
        self.lock = threading.RLock()
        self.audio = bytearray()
        self.total_samples = 0
        self.running = False
        self.worker = None
        self.stop_event = threading.Event()
        self.pending = []
        self.future = []
        self.subtitles = []
        self.partial = ""
        self.last_final_end = 0.0
        self.seen = {}
        self.hotwords = ""
        self.model_key = ""
        self.error = ""
        self.created_at = int(time.time() * 1000)
        self.updated_at = self.created_at
        self.seq = 0

    # ---------- 客户端 ----------
    def add_client(self, conn):
        with self.clients_lock:
            self.clients.add(conn)

    def remove_client(self, conn):
        with self.clients_lock:
            self.clients.discard(conn)

    def broadcast(self, obj):
        obj = dict(obj)
        obj.setdefault("session", self.id)
        obj.setdefault("at", int(time.time() * 1000))
        with self.clients_lock:
            dead = [c for c in list(self.clients) if c.closed]
            for c in dead:
                self.clients.discard(c)
            targets = list(self.clients)
        for c in targets:
            c.send_json(obj)

    def status(self, **extra):
        msg = {"type": "status", "running": self.running, "language": self.language,
               "latency": self.latency, "engine": get_engine_state()["status"],
               "device": (get_engine_obj() or {}).get("device", ""), "error": self.error,
               "count": len(self.subtitles)}
        msg.update(extra)
        self.broadcast(msg)

    # ---------- 生命周期 ----------
    def start(self, language=None, latency=None, style=None, hotwords=None, model=None):
        with self.lock:
            if language:
                self.language = language
            if latency is not None:
                self.latency = max(0.2, min(3.0, float(latency)))
            if style:
                self.style = dict(style)
            if hotwords is not None:
                self.hotwords = str(hotwords)[:400]
            if model:
                self.model_key = model
            self.error = ""
            self.running = True
            self.stop_event.clear()
            if self.worker is None or not self.worker.is_alive():
                self.worker = threading.Thread(target=self._loop, name="live-%s" % self.id, daemon=True)
                self.worker.start()
        self.status()

    def stop(self):
        with self.lock:
            self.running = False
            self.stop_event.set()
            self._flush_locked(force=True)
            self.partial = ""
        self.broadcast({"type": "partial", "text": "", "words": [], "start": 0, "end": 0})
        self.status()
        self.persist()

    def reset(self):
        with self.lock:
            self.audio = bytearray()
            self.total_samples = 0
            self.pending = []
            self.future = []
            self.subtitles = []
            self.partial = ""
            self.last_final_end = 0.0
            self.seen = {}
            self.error = ""
        self.broadcast({"type": "reset"})
        self.broadcast({"type": "partial", "text": "", "words": [], "start": 0, "end": 0})
        self.persist()

    # ---------- 音频 ----------
    def push_pcm(self, pcm):
        if not pcm:
            return
        rms = 0.0
        if len(pcm) >= 2:
            try:
                vals = struct.unpack("<%dh" % (len(pcm) // 2), pcm[:len(pcm) // 2 * 2])
                if vals:
                    rms = (sum(v * v for v in vals) / len(vals)) ** 0.5 / 32768.0
            except Exception:
                pass
        with self.lock:
            self.audio += pcm
            self.total_samples += len(pcm) // 2
            max_samples = int(self.KEEP_SEC * self.RATE)
            if len(self.audio) > max_samples * 2:
                del self.audio[:len(self.audio) - max_samples * 2]
            self.updated_at = int(time.time() * 1000)
        self.broadcast({"type": "level", "rms": round(min(1.0, rms * 4), 3)})

    # ---------- 识别循环 ----------
    def _loop(self):
        last_run = 0.0
        temp_path = os.path.join(TMP_DIR, "live_%s.wav" % self.id)
        while not self.stop_event.wait(0.2):
            if not self.running:
                continue
            now_mono = time.monotonic()
            if now_mono - last_run < self.LOOP_SEC:
                continue
            last_run = now_mono
            with self.lock:
                need = int(1.2 * self.RATE)
                if len(self.audio) < need * 2:
                    continue
                win_n = min(int(self.WINDOW_SEC * self.RATE), len(self.audio) // 2)
                pcm = bytes(self.audio[-win_n * 2:])
                window_start = (self.total_samples - win_n) / float(self.RATE)
                language = self.language
                hotwords = self.hotwords
                model_key = self.model_key
            try:
                eng = get_engine(model_key or None)
                if eng is None:
                    raise RuntimeError(get_engine_state()["detail"] or "识别引擎不可用")
                rel_words = self._transcribe(temp_path, pcm, eng, language, hotwords)
            except Exception as e:
                msg = str(e)[:240]
                with self.lock:
                    changed = msg != self.error
                    self.error = msg
                if changed:
                    self.status(error=msg)
                time.sleep(0.5)
                continue

            now_sec = self.total_samples / float(self.RATE)
            with self.lock:
                self.error = ""
                for w in rel_words:
                    s = window_start + float(w["start"])
                    e = window_start + float(w["end"])
                    text = str(w.get("text") or "").strip()
                    if not text or e <= self.last_final_end + 0.02:
                        continue
                    key = (round(s / 0.35), text)
                    if key in self.seen:
                        continue
                    self.seen[key] = s
                    item = {"text": text, "start": round(s, 3), "end": round(e, 3)}
                    if e <= now_sec - self.latency:
                        self.pending.append(item)
                        self.last_final_end = max(self.last_final_end, e)
                    else:
                        self.future.append(item)
                self.future = [w for w in self.future if w["start"] > now_sec - 8]
                if len(self.seen) > 600:
                    cut = now_sec - 60
                    self.seen = {k: v for k, v in self.seen.items() if v > cut}
                flushed = self._flush_locked()
                partial_words = self.pending + self.future
                text = _join_words(partial_words)
                if text != self.partial or flushed:
                    self.partial = text
                    self.broadcast({"type": "partial", "text": text,
                                    "words": partial_words,
                                    "start": partial_words[0]["start"] if partial_words else 0,
                                    "end": partial_words[-1]["end"] if partial_words else 0})
                self.updated_at = int(time.time() * 1000)

    def _transcribe(self, path, pcm, eng, language, hotwords=None):
        with open(path, "wb") as f:
            f.write(_pcm_to_wav(pcm))
        try:
            kwargs = dict(language=(None if language in ("", "auto") else language),
                          beam_size=1, word_timestamps=True, vad_filter=True,
                          condition_on_previous_text=False)
            hp = hotwords or self.hotwords
            if hp:
                kwargs["initial_prompt"] = str(hp)[:400]
            with get_model_lock():
                segments, _info = eng["model"].transcribe(path, **kwargs)
                words = []
                for seg in segments:
                    got = []
                    for w in (seg.words or []):
                        if w.word and w.start is not None:
                            got.append({"text": w.word, "start": float(w.start),
                                        "end": float(w.end or w.start)})
                    if not got and seg.text:
                        got = [{"text": seg.text, "start": float(seg.start or 0),
                                "end": float(seg.end or (seg.start or 0) + 0.5)}]
                    words += got
                return words
        finally:
            try:
                os.remove(path)
            except Exception:
                pass

    def _flush_locked(self, force=False):
        if not self.pending:
            return False
        first, last = self.pending[0], self.pending[-1]
        text = _join_words(self.pending)
        # 后处理纠错：应用用户规则（与文件识别共用 _post_rules）
        for a, b in get_post_rules():
            if a and a in text:
                text = text.replace(a, b)
        gaps = [max(0.0, self.pending[i]["start"] - self.pending[i - 1]["end"])
                for i in range(1, len(self.pending))]
        max_gap = max(gaps) if gaps else 0
        duration = last["end"] - first["start"]
        chars = sum(len(w["text"]) for w in self.pending)
        should = (force or max_gap > 0.55 or duration > 6.5 or chars > 24
                  or SENT_END_RE.search(text))
        if not should:
            return False
        self.seq += 1
        sub = {"id": "live-%s-%03d" % (self.id, self.seq),
               "start": round(first["start"], 3), "end": round(last["end"], 3),
               "text": text, "speaker": "",
               "syllables": [{"text": w["text"], "start": w["start"], "end": w["end"]}
                             for w in self.pending]}
        self.subtitles.append(sub)
        self.pending = []
        self.updated_at = int(time.time() * 1000)
        self.broadcast({"type": "final", "subtitle": sub, "seq": self.seq,
                        "subtitles": self.subtitles})
        return True

    # ---------- 持久化 ----------
    def persist(self):
        p = os.path.join(LIVE_DIR, _safe_live_id(self.id) + ".json")
        data = {"id": self.id, "name": self.id, "language": self.language,
                "latency": self.latency, "style": self.style,
                "createdAt": self.created_at, "updatedAt": self.updated_at,
                "duration": round(self.total_samples / float(self.RATE), 3),
                "subtitleCount": len(self.subtitles), "subtitles": self.subtitles}
        tmp = p + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        os.replace(tmp, p)

    def snapshot(self, with_subs=False):
        d = {"id": self.id, "running": self.running, "language": self.language,
             "latency": self.latency, "createdAt": self.created_at,
             "updatedAt": self.updated_at, "subtitleCount": len(self.subtitles),
             "duration": round(self.total_samples / float(self.RATE), 3),
             "error": self.error, "clients": len(self.clients),
             "partial": self.partial}
        if with_subs:
            d["subtitles"] = self.subtitles
            d["srt"] = srt_from_subtitles(self.subtitles)
        return d


_live_sessions = {}
_live_sessions_lock = threading.RLock()


def get_live_session(sid, create=True):
    sid = _safe_live_id(sid)
    if not sid:
        return None
    with _live_sessions_lock:
        s = _live_sessions.get(sid)
        if s is None and create:
            s = LiveSession(sid)
            _live_sessions[sid] = s
        return s


def list_live_sessions():
    out = []
    with _live_sessions_lock:
        for s in _live_sessions.values():
            out.append(s.snapshot())
    for fn in os.listdir(LIVE_DIR):
        if not fn.endswith(".json"):
            continue
        sid = fn[:-5]
        with _live_sessions_lock:
            if sid in _live_sessions:
                continue
        try:
            with open(os.path.join(LIVE_DIR, fn), "r", encoding="utf-8") as f:
                d = json.load(f)
            out.append({"id": sid, "running": False, "language": d.get("language", ""),
                        "latency": d.get("latency", 0.8), "createdAt": d.get("createdAt", 0),
                        "updatedAt": d.get("updatedAt", 0),
                        "subtitleCount": d.get("subtitleCount", 0),
                        "duration": d.get("duration", 0), "error": "", "clients": 0,
                        "partial": ""})
        except Exception:
            continue
    out.sort(key=lambda x: x.get("updatedAt", 0), reverse=True)
    return out[:50]


def live_session_data(sid):
    s = get_live_session(sid, create=False)
    if s:
        return s.snapshot(with_subs=True)
    p = os.path.join(LIVE_DIR, (_safe_live_id(sid) or "") + ".json")
    if not os.path.isfile(p):
        return None
    try:
        with open(p, "r", encoding="utf-8") as f:
            d = json.load(f)
        d["running"] = False
        d["partial"] = ""
        d["srt"] = srt_from_subtitles(d.get("subtitles") or [])
        return d
    except Exception:
        return None


def save_live_project(sid, name=None, style=None):
    data = live_session_data(sid)
    if not data:
        return None
    pid = "prj-" + uuid.uuid4().hex[:10]
    st = dict(DEFAULT_LIVE_STYLE)
    st.update(style or {})
    p = {"version": 1, "id": pid, "name": name or data.get("id") or "直播字幕",
         "mode": "live", "createdAt": data.get("createdAt") or int(time.time() * 1000),
         "updatedAt": int(time.time() * 1000), "duration": data.get("duration", 0),
         "media": {}, "settings": {"fps": 30, "resolution": "1920x1080",
                                   "canvas": {"preset": "landscape-1080p", "w": 1920, "h": 1080, "orientation": "landscape"},
                                   "safeArea": 90, "gapHold": True, "maxLines": 2},
         "style": st, "subtitles": data.get("subtitles") or [], "selectedId": None}
    pp = project_path(pid)
    tmp = pp + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(p, f, ensure_ascii=False, indent=2)
    os.replace(tmp, pp)
    try:
        snapshot_version_fn(pid, p)
    except Exception:
        pass
    return p


DEFAULT_LIVE_STYLE = {"kind": "karaoke", "fontSize": 60, "fontFamily": "sans-serif",
                      "fontWeight": "bold", "primary": "#ffffff", "secondary": "#35c8ff",
                      "outline": "#000000", "outlineWidth": 3, "maxLines": 2,
                      "gapHold": True, "karaokeMode": "sweep"}


def handle_ws(handler, qs):
    """WebSocket 升级：host 推 PCM16，viewer 收 partial/final 字幕。"""
    token = qs.get("token", [""])[0]
    if token != APP_TOKEN:
        handler._err(403, "bad token")
        return
    key = handler.headers.get("Sec-WebSocket-Key", "")
    if not key or (handler.headers.get("Sec-WebSocket-Version") or "") != "13":
        handler._err(400, "bad websocket handshake")
        return
    accept = base64.b64encode(hashlib.sha1((key + WS_GUID).encode("utf-8")).digest()).decode("ascii")
    sid = _safe_live_id(qs.get("session", [""])[0]) or ("live-" + uuid.uuid4().hex[:10])
    role = qs.get("role", ["viewer"])[0]
    if role not in ("host", "viewer"):
        role = "viewer"
    handler.send_response(101)
    handler.send_header("Upgrade", "websocket")
    handler.send_header("Connection", "Upgrade")
    handler.send_header("Sec-WebSocket-Accept", accept)
    handler.end_headers()
    try:
        handler.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    except Exception:
        pass
    handler.connection.settimeout(None)

    sess = get_live_session(sid, create=True)
    conn = WSConn(handler, sid, role)
    sess.add_client(conn)
    conn.send_json({"type": "hello", "session": sid, "role": role,
                    "running": sess.running, "subtitles": sess.subtitles[-30:]})
    sess.status()

    def handle_message(opcode, data):
        if opcode == 2:  # binary PCM
            if role == "host":
                sess.push_pcm(bytes(data))
            return
        if opcode != 1:
            return
        try:
            msg = json.loads(data.decode("utf-8"))
        except Exception:
            return
        typ = msg.get("type")
        if role == "host" and typ == "start":
            sess.start(msg.get("language") or "auto", msg.get("latency"),
                       msg.get("style") or None, msg.get("hotwords"),
                       msg.get("model"))
        elif role == "host" and typ == "stop":
            sess.stop()
        elif role == "host" and typ == "reset":
            sess.reset()
        elif role == "host" and typ == "config":
            with sess.lock:
                if msg.get("language"):
                    sess.language = msg["language"]
                if msg.get("latency") is not None:
                    sess.latency = max(0.2, min(3.0, float(msg["latency"])))
                if msg.get("style"):
                    sess.style = dict(msg["style"])
                if msg.get("hotwords") is not None:
                    sess.hotwords = str(msg["hotwords"])[:400]
                if msg.get("model"):
                    sess.model_key = str(msg["model"])
            sess.status()

    frag_op, frag = None, bytearray()
    try:
        while True:
            fin, opcode, payload = _ws_recv_frame(handler.connection)
            if opcode == 8:  # close
                break
            if opcode == 9:  # ping
                conn.send_pong(payload)
                continue
            if opcode == 10:
                continue
            if opcode in (1, 2):
                if fin:
                    handle_message(opcode, payload)
                else:
                    frag_op, frag = opcode, bytearray(payload)
            elif opcode == 0 and frag_op is not None:
                frag += payload
                if fin:
                    handle_message(frag_op, bytes(frag))
                    frag_op, frag = None, bytearray()
    except (EOFError, ConnectionResetError, OSError, ValueError):
        pass
    finally:
        sess.remove_client(conn)
        if role == "host" and sess.running:
            sess.stop()
        handler.close_connection = True
