// SMPTE 时间码纯函数（与 backend/qc_engine.py 单一语义对拍，含 29.97/59.94 丢帧）
const FPS_TABLE = {
  '23.976': { real: 24000 / 1001, nominal: 24, drop: false },
  '24': { real: 24, nominal: 24, drop: false },
  '25': { real: 25, nominal: 25, drop: false },
  '29.97': { real: 30000 / 1001, nominal: 30, drop: true },
  '30': { real: 30, nominal: 30, drop: false },
  '50': { real: 50, nominal: 50, drop: false },
  '59.94': { real: 60000 / 1001, nominal: 60, drop: true },
  '60': { real: 60, nominal: 60, drop: false },
};

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

// Python round() 采用四舍六入五取偶，与 Math.round 在 .5 边界不同；此处对齐后端语义
function pyRound(x) {
  const f = Math.floor(x);
  if (x - f === 0.5) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}

export function fpsInfo(fps) {
  const key = String(fps);
  if (FPS_TABLE[key]) return { ...FPS_TABLE[key] };
  const n = num(fps, 30);
  let best = FPS_TABLE['30'];
  let diff = Infinity;
  for (const info of Object.values(FPS_TABLE)) {
    const d = Math.abs(info.real - n);
    if (d < diff) { best = info; diff = d; }
  }
  return { ...best };
}

export function secToTC(sec, fps = 30) {
  const info = fpsInfo(fps);
  const s = Math.max(0, num(sec));
  const nominal = info.nominal;
  let df = pyRound(s * info.real);
  if (info.drop) {
    const dropFrames = pyRound(nominal * 0.066666);
    const framesPerMin = pyRound(nominal * 60) - dropFrames;
    const framesPer10Min = framesPerMin * 10 + dropFrames;
    const d = Math.floor(df / framesPer10Min);
    const m = df % framesPer10Min;
    df += dropFrames * 9 * d;
    if (m >= dropFrames) df += dropFrames * Math.floor(m / framesPerMin);
  }
  const ff = df % nominal;
  const totalSec = Math.floor(df / nominal);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const hh = Math.floor(totalSec / 3600);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function tcToSec(tc, fps = 30) {
  const info = fpsInfo(fps);
  const m = String(tc || '').match(/(\d{1,3}):(\d{1,2}):(\d{1,2})[:;](\d{1,2})/);
  if (!m) return NaN;
  const hh = +m[1], mm = +m[2], ss = +m[3], ff = +m[4];
  const nominal = info.nominal;
  let df = ((hh * 60 + mm) * 60 + ss) * nominal + ff;
  if (info.drop) {
    const dropFrames = pyRound(nominal * 0.066666);
    const totalMin = 60 * hh + mm;
    df -= dropFrames * (totalMin - Math.floor(totalMin / 10));
  }
  return df / info.real;
}

export function secToFrame(sec, fps = 30) {
  return pyRound(num(sec) * fpsInfo(fps).real);
}

export function frameToSec(frame, fps = 30) {
  return num(frame) / fpsInfo(fps).real;
}

export function snapToFrame(sec, fps = 30) {
  return frameToSec(secToFrame(sec, fps), fps);
}
