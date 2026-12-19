// ============================================================
// analysis.js — 驾驶数据分析引擎（纯函数，无 DOM 依赖，可在 Node 中测试）
//
// 输入数据格式（session）：
//   motion: [[t, ax, ay, az, rx, ry, rz], ...]
//     t: 毫秒（相对记录开始）; ax/ay/az: accelerationIncludingGravity (m/s^2)
//     rx/ry/rz: rotationRate (deg/s)，设备坐标系
//   gps: [[t, lat, lon, speed, heading, acc], ...]
//     speed: m/s（可为 null）; heading: 度（可为 null）; acc: 米
//
// 核心思路：
//   1) 重力向量定“上”方向（静止标定 + 门控 EMA 持续校正）→ 任意安装姿态可用
//   2) 水平加速度与 GPS 速度变化率的相关性定“车头”方向 → 分解纵向/横向
//   3) 陀螺仪绕竖直轴分量 = 横摆角速度，用于交叉校验与侧向符号
//   4) 20Hz 重采样 + 零相位低通 → jerk、事件、动作片段
//   5) 按累计距离分箱（10m），两次记录按距离对齐后只在共同路段上计分
// ============================================================

import { baseName } from './naming.js';

export const FS = 20;            // 分析重采样频率 Hz
export const BIN_M = 10;         // 路线对齐距离箱（米）
export const GEO_TOL_M = 45;     // 共同路段地理邻近阈值（米）：超过视为不同道路，不参与对比
export const G0 = 9.80665;

export const DIMENSIONS = [
  { key: 'comfort',     name: '舒适',     desc: 'jerk 小、过弯柔和、刹停不点头、少细碎抖动' },
  { key: 'crisp',       name: '干脆',     desc: '加减速一次到位、不反复补油补刹、出弯果断' },
  { key: 'safety',      name: '平稳安全', desc: '急加速/急刹/急弯少，速度波动小' },
  { key: 'efficiency',  name: '效率',     desc: '少无谓的加速-刹车循环，少怠速等待' },
  { key: 'consistency', name: '一致性',   desc: '整段路表现稳定，多次记录之间波动小' },
];

export const DEFAULT_WEIGHTS = { comfort: 30, crisp: 20, safety: 25, efficiency: 15, consistency: 10 };

// 事件阈值（m/s^2）
export const THRESHOLDS = { hardBrake: -3.0, hardAccel: 2.8, hardLat: 3.2, stopNod: 1.2 };

// ---------------- 基础工具 ----------------
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = a => Math.sqrt(dot(a, a));
const normalize = a => { const n = norm(a); return n > 1e-9 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 0]; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mean = arr => arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : 0;
const std = arr => { if (arr.length < 2) return 0; const m = mean(arr); return Math.sqrt(mean(arr.map(x => (x - m) ** 2))); };
const rms = arr => arr.length ? Math.sqrt(mean(arr.map(x => x * x))) : 0;
function percentile(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const i = clamp((s.length - 1) * p, 0, s.length - 1);
  const lo = Math.floor(i), hi = Math.ceil(i);
  return s[lo] + (s[hi] - s[lo]) * (i - lo);
}
// 分段线性打分：x=good→100 分，x=bad→0 分（good 可大于 bad，表示越大越好）
function scoreMap(x, good, bad) {
  if (!isFinite(x)) return 50;
  return clamp(100 * (x - bad) / (good - bad), 0, 100);
}
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371000, toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad, dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// ---------------- 重采样 ----------------
// times: 升序秒数组; vals: 每行一个数组（多通道）; 返回网格上的插值与有效掩码
// maxGap: 允许插值的最大原始间隙（IMU 用 0.6s，GPS 1Hz 用 3s）
function resample(times, rows, grid, maxGap = 0.6) {
  const nCh = rows.length ? rows[0].length : 0;
  const out = grid.map(() => new Array(nCh).fill(NaN));
  const valid = new Array(grid.length).fill(false);
  if (!times.length) return { out, valid };
  let j = 0;
  for (let i = 0; i < grid.length; i++) {
    const t = grid[i];
    while (j < times.length - 2 && times[j + 1] < t) j++;
    if (t < times[0] - 0.05 || t > times[times.length - 1] + 0.05) continue;
    const t0 = times[j], t1 = times[Math.min(j + 1, times.length - 1)];
    const gap = t1 - t0;
    if (gap > maxGap) continue; // 大间隙（后台/掉帧）不插值
    const w = gap > 1e-6 ? clamp((t - t0) / gap, 0, 1) : 0;
    const r0 = rows[j], r1 = rows[Math.min(j + 1, rows.length - 1)];
    for (let c = 0; c < nCh; c++) out[i][c] = r0[c] + (r1[c] - r0[c]) * w;
    valid[i] = true;
  }
  return { out, valid };
}

// ---------------- 滤波 ----------------
function biquadLP(fc, fs, Q = 0.7071) {
  const w0 = 2 * Math.PI * fc / fs, cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = sw / (2 * Q);
  const b0 = (1 - cw) / 2, b1 = 1 - cw, b2 = (1 - cw) / 2;
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  return { b: [b0 / a0, b1 / a0, b2 / a0], a: [1, a1 / a0, a2 / a0] };
}
function biquadFilter(x, coef) {
  const { b, a } = coef; const y = new Array(x.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const xi = isFinite(x[i]) ? x[i] : 0;
    const yi = b[0] * xi + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
    x2 = x1; x1 = xi; y2 = y1; y1 = yi; y[i] = yi;
  }
  return y;
}
// 零相位滤波（前向+后向），边缘反射填充
function filtfiltCoef(x, coef, fs, fRef) {
  const pad = Math.min(x.length, Math.ceil(fs / Math.max(fRef, 0.1)) * 2);
  if (x.length < 4) return [...x];
  const p = new Array(x.length + 2 * pad);
  for (let i = 0; i < pad; i++) {
    p[i] = x[Math.min(pad - i, x.length - 1)];
    p[pad + x.length + i] = x[Math.max(x.length - 2 - i, 0)];
  }
  for (let i = 0; i < x.length; i++) p[pad + i] = isFinite(x[i]) ? x[i] : 0;
  const f1 = biquadFilter(p, coef);
  const f2 = biquadFilter(f1.reverse(), coef).reverse();
  return f2.slice(pad, pad + x.length);
}
function filtfilt(x, fc, fs) { return filtfiltCoef(x, biquadLP(fc, fs), fs, fc); }
// RBJ 带通（峰值增益归一），用于 ISO 2631 风格频率加权
function biquadBP(f0, Q, fs) {
  const w0 = 2 * Math.PI * f0 / fs, cw = Math.cos(w0), sw = Math.sin(w0);
  const alpha = sw / (2 * Q);
  const b0 = alpha / Q, b1 = 0, b2 = -alpha / Q;
  const a0 = 1 + alpha, a1 = -2 * cw, a2 = 1 - alpha;
  return { b: [b0 / a0, b1 / a0, b2 / a0], a: [1, a1 / a0, a2 / a0] };
}
function filtfiltBP(x, f0, Q, fs) { return filtfiltCoef(x, biquadBP(f0, Q, fs), fs, f0); }
function movingAvg(x, win) {
  const y = new Array(x.length); const h = Math.floor(win / 2);
  for (let i = 0; i < x.length; i++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, i - h); j <= Math.min(x.length - 1, i + h); j++) {
      if (isFinite(x[j])) { s += x[j]; n++; }
    }
    y[i] = n ? s / n : NaN;
  }
  return y;
}
function gradient(x, fs) {
  const y = new Array(x.length).fill(NaN);
  for (let i = 1; i < x.length - 1; i++) {
    if (isFinite(x[i - 1]) && isFinite(x[i + 1])) y[i] = (x[i + 1] - x[i - 1]) * fs / 2;
  }
  if (x.length > 1) { y[0] = y[1]; y[x.length - 1] = y[x.length - 2]; }
  return y;
}

// ---------------- 姿态/方向在线标定器 ----------------
// 离线分析与实时记录共用。任意安装姿态：
//   u = 竖直向上单位向量（设备系）；f = 车头向前单位向量（设备系，水平面内）
export class Aligner {
  constructor() {
    this.u = null; this.u0 = null; this.g = G0;
    this.staticBuf = []; this.staticTime = 0; this.calibrated = false;
    this.S = [0, 0, 0]; this.W = 0; this.nF = 0;      // 前向轴加权累加
    this.hCov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; this.hN = 0; // PCA 备用
    this.f = null; this.conf = 0;
    this.mountChanges = 0; this._mountAngle = 0; this._mountT = 0;
    this.elapsed = 0;
  }
  get forwardReady() { return this.f !== null && this.conf > 0.35 && this.nF >= 30; }
  // a: 含重力加速度(设备系), rot: 角速度(rad/s, 设备系), speed: m/s, dvdt: m/s^2, dt: s
  push(a, rot, speed, dvdt, dt) {
    this.elapsed += dt;
    const an = norm(a);
    // 静止标定：累计 1 秒低速样本
    if (!this.calibrated) {
      if (speed < 0.6) {
        this.staticBuf.push(a); this.staticTime += dt;
        if (this.staticTime >= 1.0) {
          const m = [0, 1, 2].map(c => mean(this.staticBuf.map(r => r[c])));
          this.g = clamp(norm(m), 8.5, 11.5);
          this.u = normalize(m); this.u0 = [...this.u]; this.calibrated = true;
        }
      }
      if (!this.calibrated && this.elapsed > 8 && an > 5) {
        // 没有静止窗口：用当前均值兜底（精度略差，质量标记会体现）
        this.u = normalize(a); this.u0 = [...this.u]; this.g = clamp(an, 8.5, 11.5);
        this.calibrated = true; this.noStatic = true;
      }
      if (!this.calibrated) return null;
    }
    // 门控重力 EMA：只在接近匀速直线时更新，避免加速/转弯把“上”方向带偏
    const yawNow = Math.abs(dot(rot, this.u));
    if (Math.abs(an - this.g) < 0.9 && Math.abs(dvdt) < 0.5 && yawNow < 0.06) {
      const beta = clamp(dt / 3.0, 0, 0.2);
      const target = normalize(a);
      this.u = normalize([this.u[0] + beta * (target[0] - this.u[0]),
                          this.u[1] + beta * (target[1] - this.u[1]),
                          this.u[2] + beta * (target[2] - this.u[2])]);
    }
    // 安装移位检测：与初始“上”方向夹角持续 >20°
    const ang = Math.acos(clamp(dot(this.u, this.u0), -1, 1));
    if (ang > 0.35) {
      this._mountT += dt;
      if (this._mountT > 2.0) {
        this.mountChanges++; this.u0 = [...this.u];
        this.S = [0, 0, 0]; this.W = 0; this.nF = 0; this.f = null; this.conf = 0;
        this._mountT = 0;
      }
    } else this._mountT = 0;

    const aMot = [a[0] - this.g * this.u[0], a[1] - this.g * this.u[1], a[2] - this.g * this.u[2]];
    const vert = dot(aMot, this.u);
    const h = sub(aMot, [vert * this.u[0], vert * this.u[1], vert * this.u[2]]);
    const yaw = dot(rot, this.u);

    // 前向轴：Σ h·dvdt（加速与刹车都指向 +f）
    if (speed > 3 && Math.abs(dvdt) > 0.55 && isFinite(dvdt)) {
      const w = Math.abs(dvdt);
      this.S[0] += h[0] * dvdt; this.S[1] += h[1] * dvdt; this.S[2] += h[2] * dvdt;
      this.W += norm(h) * w; this.nF++;
      if (this.W > 1e-6) {
        this.f = normalize(this.S);
        this.conf = clamp(norm(this.S) / this.W, 0, 1);
      }
    }
    // PCA 备用统计（水平加速度主轴）
    if (speed > 2) {
      for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) this.hCov[r][c] += h[r] * h[c];
      this.hN++;
    }
    if ((!this.f || this.conf < 0.3) && this.hN > 100) {
      const fPCA = this._principalAxis();
      if (fPCA) {
        const sgn = dot(fPCA, this.S) >= 0 ? 1 : -1;
        this.f = [sgn * fPCA[0], sgn * fPCA[1], sgn * fPCA[2]];
        this.conf = Math.max(this.conf, 0.25);
      }
    }
    if (!this.f) return { u: this.u, h, vert, yaw, aLon: NaN, aLat: NaN, ready: false };
    const left = cross(this.u, this.f);
    return { u: this.u, h, vert, yaw, aLon: dot(h, this.f), aLat: dot(h, left), ready: this.forwardReady };
  }
  _principalAxis() {
    // 幂迭代求 3x3 对称矩阵主特征向量
    let v = [1, 0.3, 0.1];
    const M = this.hCov;
    for (let it = 0; it < 30; it++) {
      const w = [dot(M[0], v), dot(M[1], v), dot(M[2], v)];
      const n = norm(w); if (n < 1e-9) return null;
      v = [w[0] / n, w[1] / n, w[2] / n];
    }
    // 投影到水平面
    const d = dot(v, this.u);
    return normalize(sub(v, [d * this.u[0], d * this.u[1], d * this.u[2]]));
  }
}

// ---------------- 预处理：原始 session → 等间隔信号序列 ----------------
export function preprocess(session) {
  const motion = session.motion || [], gps = session.gps || [];
  if (motion.length < 50 || gps.length < 5) {
    return { error: '数据量不足（运动样本或 GPS 点过少）' };
  }
  const mT = motion.map(r => r[0] / 1000);
  const mRows = motion.map(r => [r[1], r[2], r[3], (r[4] || 0) * Math.PI / 180, (r[5] || 0) * Math.PI / 180, (r[6] || 0) * Math.PI / 180]);
  const gT = gps.map(r => r[0] / 1000);
  const tEnd = Math.max(mT[mT.length - 1], gT[gT.length - 1]);
  const n = Math.floor(tEnd * FS) + 1;
  const grid = Array.from({ length: n }, (_, i) => i / FS);

  const { out: mGrid, valid: mValid } = resample(mT, mRows, grid);

  // GPS 速度来源：优先 speed 字段，缺失时用位置差分
  const speedRaw = gps.map(r => (typeof r[3] === 'number' && isFinite(r[3]) && r[3] >= 0) ? r[3] : NaN);
  const haveSpeed = speedRaw.filter(isFinite).length / gps.length > 0.6;
  const posSpeed = gps.map((r, i) => {
    if (i === 0) return 0;
    const dt = gT[i] - gT[i - 1];
    if (dt <= 0.05) return NaN;
    const d = haversine(gps[i - 1][1], gps[i - 1][2], r[1], r[2]);
    const v = d / dt;
    return (v < 60 && (r[5] == null || r[5] < 60)) ? v : NaN;
  });
  const speedSrc = haveSpeed ? speedRaw.map((v, i) => isFinite(v) ? v : (isFinite(posSpeed[i]) ? posSpeed[i] : NaN)) : posSpeed;
  // 位置累计距离（对齐用）
  const cumDist = [0];
  for (let i = 1; i < gps.length; i++) {
    const dt = gT[i] - gT[i - 1];
    let d = haversine(gps[i - 1][1], gps[i - 1][2], gps[i][1], gps[i][2]);
    const vImp = dt > 0.05 ? d / dt : 999;
    if (vImp > 60 || (gps[i][5] != null && gps[i][5] > 80)) d = 0; // 剔除跳点
    cumDist.push(cumDist[i - 1] + d);
  }
  const { out: gGrid } = resample(gT, gps.map((r, i) => [
    isFinite(speedSrc[i]) ? speedSrc[i] : 0, cumDist[i], r[5] == null ? 30 : r[5], r[1], r[2],
  ]), grid, 3.0);
  const speed = movingAvg(gGrid.map(r => r[0]), FS * 1.5);       // ~1.5s 平滑
  let dist = gGrid.map(r => r[1]);
  for (let i = 1; i < n; i++) if (!(dist[i] >= dist[i - 1])) dist[i] = dist[i - 1]; // 单调化
  const gpsAcc = gGrid.map(r => r[2]);
  const dvdt = movingAvg(gradient(speed, FS), FS * 0.8).map(v => isFinite(v) ? clamp(v, -6, 6) : 0);

  // 姿态与方向
  const aligner = new Aligner();
  const aLon = new Array(n).fill(NaN), aLat = new Array(n).fill(NaN),
        aVert = new Array(n).fill(NaN), yaw = new Array(n).fill(NaN),
        hRaw = new Array(n).fill(null), upArr = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (!mValid[i]) continue;
    const r = mGrid[i];
    const res = aligner.push([r[0], r[1], r[2]], [r[3], r[4], r[5]], speed[i] || 0, dvdt[i], 1 / FS);
    if (!res) continue;
    aLon[i] = res.aLon; aLat[i] = res.aLat; aVert[i] = res.vert; yaw[i] = res.yaw;
    hRaw[i] = res.h; upArr[i] = res.u;
  }
  // 侧向符号：aLat 应与 v·yaw 正相关（左转两者同正）
  let sxy = 0, sxx = 0, syy = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    if (isFinite(aLat[i]) && isFinite(yaw[i]) && speed[i] > 3) {
      const x = aLat[i], y = speed[i] * yaw[i];
      sxy += x * y; sxx += x * x; syy += y * y; cnt++;
    }
  }
  const latSign = (cnt > 40 && sxx > 1e-6 && syy > 1e-6 && sxy / Math.sqrt(sxx * syy) < -0.2) ? -1 : 1;
  for (let i = 0; i < n; i++) {
    if (isFinite(aLat[i])) aLat[i] *= latSign;
    if (isFinite(yaw[i])) yaw[i] *= latSign;
  }

  // 低通 + jerk + 振动残差
  const fillNaN = arr => { const f = arr.filter(isFinite); const m = f.length ? mean(f) : 0; return arr.map(v => isFinite(v) ? v : m); };
  // 因果平滑（不前瞻）：专用于刹停点头测量，避免零相位滤波把“松刹车”阶跃向前涂抹
  const aLonCausal = movingAvg(aLon, 3);
  const aLonS = filtfilt(fillNaN(aLon), 2.5, FS);
  const aLatS = filtfilt(fillNaN(aLat), 2.5, FS);
  const jerkLon = movingAvg(gradient(aLonS, FS), 5);
  const jerkLat = movingAvg(gradient(aLatS, FS), 5);
  const vib = new Array(n).fill(NaN);
  if (hRaw.some(Boolean)) {
    const hCols = [0, 1, 2].map(c => filtfilt(hRaw.map(h => h ? h[c] : 0), 3, FS));
    for (let i = 0; i < n; i++) {
      if (!hRaw[i]) continue;
      const r = [0, 1, 2].map(c => hRaw[i][c] - hCols[c][i]);
      vib[i] = norm(r);
    }
  }

  // 停车区间（速度 < 0.6 m/s 持续 ≥ 2s）；用轻度平滑避免点头窗口被重平滑拖偏
  const speedStop = movingAvg(speed, FS * 0.5);
  const stops = [];
  let s0 = -1;
  for (let i = 0; i < n; i++) {
    const stopped = isFinite(speedStop[i]) && speedStop[i] < 0.6;
    if (stopped && s0 < 0) s0 = i;
    if ((!stopped || i === n - 1) && s0 >= 0) {
      const s1 = stopped ? i : i - 1;
      if ((s1 - s0) / FS >= 2) stops.push({ i0: s0, i1: s1, t0: s0 / FS, t1: s1 / FS, dist: dist[s0] });
      s0 = -1;
    }
  }
  const inStop = new Array(n).fill(false);
  for (const st of stops) for (let i = st.i0; i <= st.i1; i++) inStop[i] = true;

  const valid = mValid.map((v, i) => v && isFinite(aLon[i]));
  const quality = {
    duration: tEnd,
    distance: dist[n - 1] || 0,
    gpsAccMedian: percentile(gpsAcc.filter(isFinite), 0.5),
    gapRatio: 1 - mValid.filter(Boolean).length / n,
    forwardConf: aligner.conf,
    forwardSamples: aligner.nF,
    mountChanges: aligner.mountChanges,
    noStatic: !!aligner.noStatic,
    stops: stops.length,
    latSign,
  };
  quality.confidence =
    (quality.gapRatio > 0.25 || quality.forwardConf < 0.3 || quality.duration < 60 || quality.distance < 300) ? 'low' :
    (quality.gapRatio > 0.1 || quality.forwardConf < 0.55 || quality.mountChanges > 0 || quality.gpsAccMedian > 25) ? 'medium' : 'high';

  const series = { fs: FS, n, t: grid, speed, speedStop, dist, gpsAcc, lat: gGrid.map(r => r[3]), lon: gGrid.map(r => r[4]), aLon: aLonS, aLonCausal, aLat: aLatS, aVert, yaw, jerkLon, jerkLat, vib, valid, inStop, stops, quality, f: aligner.f, u: aligner.u0 };
  series.bins = buildBins(series);
  return { series };
}

// ---------------- 距离分箱 ----------------
function buildBins(series) {
  const { n, dist, speed, jerkLon, jerkLat, aLat, valid, inStop, lat, lon } = series;
  const bins = new Map();
  for (let i = 0; i < n; i++) {
    if (!valid[i]) continue;
    const b = Math.floor(dist[i] / BIN_M);
    let o = bins.get(b);
    if (!o) { o = { b, n: 0, movN: 0, stopN: 0, jerk2: 0, latPeak: 0, hard: 0, speedSum: 0, speed2: 0, latSum: 0, lonSum: 0 }; bins.set(b, o); }
    o.n++;
    const moving = !inStop[i] && speed[i] > 1.5;
    if (inStop[i]) o.stopN++;
    if (moving) {
      o.movN++;
      const j2 = (isFinite(jerkLon[i]) ? jerkLon[i] ** 2 : 0) + (isFinite(jerkLat[i]) ? jerkLat[i] ** 2 : 0);
      o.jerk2 += j2;
      o.latPeak = Math.max(o.latPeak, Math.abs(aLat[i] || 0));
      if (series.aLon[i] < THRESHOLDS.hardBrake || series.aLon[i] > THRESHOLDS.hardAccel || Math.abs(aLat[i]) > THRESHOLDS.hardLat) o.hard++;
      o.speedSum += speed[i]; o.speed2 += speed[i] ** 2;
      if (isFinite(lat[i]) && isFinite(lon[i])) { o.latSum += lat[i]; o.lonSum += lon[i]; }
    }
  }
  for (const o of bins.values()) {
    o.jerkRMS = o.movN ? Math.sqrt(o.jerk2 / o.movN) : 0;
    o.meanSpeed = o.movN ? o.speedSum / o.movN : 0;
    o.movCov = o.n ? o.movN / o.n : 0;
    o.meanLat = o.movN ? o.latSum / o.movN : NaN;
    o.meanLon = o.movN ? o.lonSum / o.movN : NaN;
    o.cost = o.jerkRMS + 0.7 * o.latPeak + 2.0 * o.hard; // 越小越好
  }
  return bins;
}

// ---------------- 动作片段（干脆度核心） ----------------
function findEpisodes(series, mask) {
  const { aLon, speed, n, inStop } = series;
  const eps = [];
  let cur = null;
  const thr = 0.5, minDur = 0.7, mergeGap = 1.2;
  for (let i = 0; i < n; i++) {
    const ok = mask[i] && !inStop[i] && speed[i] > 1.5 && isFinite(aLon[i]);
    const sgn = ok ? (aLon[i] > thr ? 1 : aLon[i] < -thr ? -1 : 0) : 0;
    if (sgn !== 0) {
      if (cur && cur.sgn === sgn && (i - cur.i1) / FS <= mergeGap) { cur.i1 = i; }
      else {
        if (cur && (cur.i1 - cur.i0) / FS >= minDur) eps.push(cur);
        cur = { sgn, i0: i, i1: i };
      }
    } else if (cur && (i - cur.i1) / FS > mergeGap) {
      if ((cur.i1 - cur.i0) / FS >= minDur) eps.push(cur);
      cur = null;
    }
  }
  if (cur && (cur.i1 - cur.i0) / FS >= minDur) eps.push(cur);
  // 片段特征
  for (const e of eps) {
    const seg = [];
    for (let i = e.i0; i <= e.i1; i++) seg.push(aLon[i]);
    e.dur = (e.i1 - e.i0) / FS;
    e.mean = mean(seg);
    e.peak = e.sgn > 0 ? Math.max(...seg) : Math.min(...seg);
    e.v0 = speed[e.i0]; e.v1 = speed[e.i1];
    e.dv = e.v1 - e.v0;
    // “重新施加”计数：油门抬起后再补油 / 刹车松开后再点刹。
    // 第一次施加不算，只算反复次数 → 干净的一次性动作得 0。
    const reapply = (activeThr, idleThr, sgn) => {
      let state = 'idle', re = 0, first = true;
      for (let i = e.i0; i <= e.i1; i++) {
        const v = sgn * aLon[i];
        if (v > activeThr) { if (state === 'idle') { if (!first) re++; first = false; state = 'active'; } }
        else if (v < idleThr) state = 'idle';
      }
      return re;
    };
    e.flips = e.sgn > 0 ? reapply(0.6, 0.15, 1) : 0;
    e.reBrakes = e.sgn < 0 ? reapply(0.8, 0.3, -1) : 0;
    e.subPeaks = e.reBrakes;
    e.t0 = e.i0 / FS; e.t1 = e.i1 / FS;
    e.d0 = series.dist[e.i0]; e.d1 = series.dist[e.i1];
  }
  return eps;
}

// ---------------- 指标与评分 ----------------
function computeMetrics(series, mask, weights = DEFAULT_WEIGHTS) {
  const { n, speed, speedStop, dist, aLon, aLonCausal, aLat, aVert, jerkLon, jerkLat, vib, valid, inStop, stops, fs } = series;
  const mov = [], idxMov = [];
  for (let i = 0; i < n; i++) {
    if (mask[i] && valid[i] && !inStop[i] && speed[i] > 1.5) { mov.push(i); idxMov.push(i); }
  }
  // 里程只统计掩码覆盖的路段（对比模式下即共同路段），保证“每公里”费率公平
  let maskedDist = 0;
  for (let i = 1; i < n; i++) if (mask[i] && mask[i - 1]) maskedDist += Math.max(0, dist[i] - dist[i - 1]);
  const km = Math.max(maskedDist / 1000, 0.05);
  const movTime = mov.length / fs;
  const pick = (arr, idx) => idx.map(i => arr[i]).filter(isFinite);

  // ---- 舒适 ----
  const jLonArr = pick(jerkLon, idxMov), jLatArr = pick(jerkLat, idxMov);
  const jLonRMS = rms(jLonArr), jLatRMS = rms(jLatArr);
  // P90 捕捉“阵发性”不适：全程 RMS 会稀释短促的顿挫/点刹，乘客恰恰对这些最敏感
  const jLonP90 = percentile(jLonArr.map(Math.abs), 0.90);
  const jLatP90 = percentile(jLatArr.map(Math.abs), 0.90);
  const latAbs = pick(aLat, idxMov).map(Math.abs);
  const latP95 = percentile(latAbs, 0.95), latMax = percentile(latAbs, 0.995);
  const vibRMS = rms(pick(vib, idxMov));
  // 刹停点头：停稳前“最后一段明显制动”的减速度。好司机临近停稳已松刹车（末段减速度小），
  // 差司机重刹到停稳瞬间才松（末段减速度大）→ 车头回弹点头。锚定制动信号本身，避开速度平滑滞后。
  const nodAt = st => {
    let k = st.i0;
    while (k > 0 && !(aLonCausal[k] < -0.8)) k--;
    if (k <= 0 || st.i0 - k > fs * 3) return null; // 3s 内无制动 → 非刹车停车（如怠速）
    const pre = [];
    for (let i = Math.max(0, k - 4); i <= k; i++) {
      if (valid[i] && isFinite(aLonCausal[i])) pre.push(Math.abs(Math.min(0, aLonCausal[i])));
    }
    return pre.length >= 2 ? mean(pre) : null;
  };
  const nods = [];
  for (const st of stops) {
    if (!mask[st.i0]) continue;
    const v = nodAt(st);
    if (v != null) nods.push(v);
  }
  const stopNod = nods.length ? mean(nods) : 0;
  // ---- ISO 2631 风格频率加权舒适 + 晕车剂量 + 参考指标 ----
  // Wk 近似（竖直，人对 ~4–8Hz 最敏感）；Wf 近似（水平 0.1–0.5Hz 致晕车）；冲击用 VDV（四次方）
  const vertFilled = (aVert || []).map(v => isFinite(v) ? v : 0);
  const wk = filtfiltBP(vertFilled, 5, 0.8, fs);
  const wkMov = pick(wk, idxMov);
  const wkRMS = rms(wkMov);
  const wkPeak = wkMov.length ? Math.max(...wkMov.map(Math.abs)) : 0;
  const crest = wkRMS > 1e-6 ? wkPeak / wkRMS : 0;
  const vdv = wkMov.length ? Math.pow(mean(wkMov.map(v => v ** 4)) * Math.max(movTime, 0.1), 0.25) : 0;
  const msLon = filtfiltBP(aLon.map(v => isFinite(v) ? v : 0), 0.3, 0.7, fs);
  const msLat = filtfiltBP(aLat.map(v => isFinite(v) ? v : 0), 0.3, 0.7, fs);
  const msDose = Math.sqrt(rms(pick(msLon, idxMov)) ** 2 + rms(pick(msLat, idxMov)) ** 2);
  // TU Delft 参考指标：平均绝对加速度 / 平均绝对加加速度
  const macc = mean(pick(aLon, idxMov).map(Math.abs));
  const mjerk = mean(pick(jerkLon, idxMov).map(Math.abs));
  // 激进状态时间占比（|纵向|>0.3g 或 |横向|>0.35g）——比单纯计数更能反映持续风格
  let aggrN = 0; for (const i of idxMov) if (Math.abs(aLon[i]) > 2.94 || Math.abs(aLat[i]) > 3.43) aggrN++;
  const aggressiveTimeFrac = idxMov.length ? aggrN / idxMov.length : 0;

  const comfortSub = {
    jerkLon: 0.5 * scoreMap(jLonRMS, 0.35, 2.0) + 0.5 * scoreMap(jLonP90, 1.0, 4.5),
    jerkLat: 0.5 * scoreMap(jLatRMS, 0.30, 1.6) + 0.5 * scoreMap(jLatP90, 0.8, 3.0),
    latP95: scoreMap(latP95, 1.2, 3.2),
    stopNod: scoreMap(stopNod, 0.3, 1.6),
    vibration: scoreMap(vibRMS, 0.15, 0.8),
    iso: 0.5 * scoreMap(wkRMS, 0.1, 0.8) + 0.3 * scoreMap(msDose, 0.15, 1.2) + 0.2 * scoreMap(vdv, 0.3, 2.5),
  };
  const comfortBase = 0.30 * comfortSub.jerkLon + 0.20 * comfortSub.jerkLat + 0.20 * comfortSub.latP95 + 0.25 * comfortSub.stopNod + 0.05 * comfortSub.vibration;
  const comfort = 0.75 * comfortBase + 0.25 * comfortSub.iso;

  // ---- 干脆 ----
  const eps = findEpisodes(series, mask);
  const accEps = eps.filter(e => e.sgn > 0), brkEps = eps.filter(e => e.sgn < 0);
  // 油门反复率：全局统计“松油后再补油”次数（跨片段），捕捉犹豫式细碎给油。
  // 第一次给油不算；跨停车重置。干净驾驶≈加速段数，犹豫驾驶远高于此。
  let busy = 0, tState = 'idle', tFirst = true, prevI = -1e9;
  for (const i of idxMov) {
    if (i - prevI > fs) { tState = 'idle'; tFirst = true; }
    prevI = i;
    if (aLon[i] > 0.5) { if (tState === 'idle') { if (!tFirst) busy++; tFirst = false; tState = 'active'; } }
    else if (aLon[i] < 0.1) tState = 'idle';
  }
  const busyPerKm = busy / km;
  const pumpRatio = brkEps.length ? brkEps.filter(e => (e.reBrakes || 0) >= 1).length / brkEps.length : 0;
  const bigAcc = accEps.filter(e => e.dv > 2);
  const accelSustain = bigAcc.length ? mean(bigAcc.map(e => e.mean)) : 0.8;
  // 犹豫：3s 内油门↔刹车交替、中间没停车、非入弯操作，且是“温和”的反复（猛冲猛刹属激进，不算犹豫）
  let hesitations = 0;
  for (let i = 1; i < eps.length; i++) {
    const a = eps[i - 1], b = eps[i];
    if (a.sgn !== b.sgn && (b.i0 - a.i1) / fs < 3) {
      const gentle = Math.abs(a.peak) < 1.8 && Math.abs(b.peak) < 1.8;
      if (!gentle) continue;
      let blocked = false, maxLat = 0;
      for (let j = a.i1; j <= b.i0; j++) {
        if (inStop[j]) { blocked = true; break; }
        maxLat = Math.max(maxLat, Math.abs(aLat[j] || 0));
      }
      if (!blocked && maxLat < 1.0) hesitations++;
    }
  }
  const hesPerKm = hesitations / km;
  // 出弯给油延迟：|aLat|>1.2 的弯道结束后，多久出现 >0.5 的加速
  const exitLats = [];
  let inCurve = false, curveEnd = -1;
  for (const i of idxMov) {
    if (Math.abs(aLat[i]) > 1.2) { inCurve = true; curveEnd = -1; }
    else if (inCurve && curveEnd < 0) curveEnd = i;
    else if (inCurve && curveEnd >= 0 && aLon[i] > 0.5) {
      exitLats.push((i - curveEnd) / fs); inCurve = false; curveEnd = -1;
    } else if (inCurve && curveEnd >= 0 && (i - curveEnd) / fs > 6) {
      exitLats.push(6); inCurve = false; curveEnd = -1;
    }
  }
  const exitLatency = exitLats.length ? percentile(exitLats, 0.5) : 1.5;
  const accelSustainScore = accelSustain >= 1.5 ? scoreMap(accelSustain, 1.5, 3.2) * 0.3 + 70 : scoreMap(accelSustain, 1.3, 0.45);
  const crispSub = {
    busy: scoreMap(busyPerKm, 2, 12),
    pump: scoreMap(pumpRatio, 0, 0.6),
    sustain: clamp(accelSustainScore, 0, 100),
    hesitation: scoreMap(hesPerKm, 0.5, 6),
    cornerExit: scoreMap(exitLatency, 1.0, 4.5),
  };
  const crisp = 0.25 * crispSub.busy + 0.20 * crispSub.pump + 0.25 * crispSub.sustain + 0.20 * crispSub.hesitation + 0.10 * crispSub.cornerExit;

  // ---- 平稳安全 ----
  const events = [];
  let ev = null;
  for (const i of idxMov) {
    let type = null, val = 0;
    if (aLon[i] < THRESHOLDS.hardBrake) { type = '急刹'; val = aLon[i]; }
    else if (aLon[i] > THRESHOLDS.hardAccel) { type = '急加速'; val = aLon[i]; }
    else if (Math.abs(aLat[i]) > THRESHOLDS.hardLat) { type = '急转弯'; val = aLat[i]; }
    if (type) {
      if (ev && ev.type === type && i - ev.i1 <= fs * 0.5) { ev.i1 = i; if (Math.abs(val) > Math.abs(ev.peak)) ev.peak = val; }
      else { if (ev) events.push(ev); ev = { type, i0: i, i1: i, peak: val }; }
    } else if (ev && i - ev.i1 > fs * 0.5) { events.push(ev); ev = null; }
  }
  if (ev) events.push(ev);
  for (const e of events) {
    e.t = e.i0 / fs; e.dist = dist[e.i0]; e.speed = speed[e.i0] * 3.6;
    e.severity = Math.abs(e.peak) / (e.type === '急刹' ? 3 : e.type === '急加速' ? 2.8 : 3.2);
  }
  for (const st of stops) {
    const v = nodAt(st);
    if (v != null && v > THRESHOLDS.stopNod) {
      events.push({ type: '刹停点头', t: st.t0, dist: st.dist, peak: -v, speed: 0, severity: v / 1.6, i0: st.i0, i1: st.i0 });
    }
  }
  events.sort((a, b) => a.t - b.t);
  const hardPerKm = events.filter(e => e.type !== '刹停点头').length / km;
  // 速度波动：100m 大箱内速度标准差 / 均值
  const superBins = new Map();
  for (const i of idxMov) {
    const sb = Math.floor(dist[i] / 100);
    if (!superBins.has(sb)) superBins.set(sb, []);
    superBins.get(sb).push(speed[i]);
  }
  const cvs = [...superBins.values()].filter(a => a.length > 10).map(a => std(a) / Math.max(mean(a), 1));
  const speedCV = cvs.length ? mean(cvs) : 0.1;
  const safetySub = {
    hardEvents: scoreMap(hardPerKm, 0, 5),
    latMax: scoreMap(latMax, 2.5, 4.5),
    speedSteady: scoreMap(speedCV, 0.08, 0.30),
    aggressiveTime: scoreMap(aggressiveTimeFrac, 0, 0.15),
  };
  const safety = 0.45 * safetySub.hardEvents + 0.20 * safetySub.latMax + 0.15 * safetySub.speedSteady + 0.20 * safetySub.aggressiveTime;

  // ---- 效率 ----
  // 无谓加减速：刹车前 30s 内有加速片段；完全停稳的刹车（红绿灯）除非紧跟加速（<8s）否则不算
  let wasted = 0, cycles = 0;
  for (const b of brkEps) {
    const prevAcc = [...accEps].reverse().find(a => a.i1 < b.i0 && (b.i0 - a.i1) / fs < 30);
    if (!prevAcc || b.v0 <= b.v1) continue;
    const gapS = (b.i0 - prevAcc.i1) / fs;
    if (b.v1 < 1 && gapS > 8) continue;
    wasted += 0.5 * (b.v0 ** 2 - b.v1 ** 2);
    cycles++;
  }
  const wastedPerKm = wasted / km, cyclesPerKm = cycles / km;
  const stopTime = stops.filter(st => mask[st.i0] || mask[st.i1]).reduce((s, st) => s + (st.t1 - st.t0), 0);
  const idleRatio = clamp(stopTime / Math.max(series.quality.duration, 1), 0, 1);
  const effSub = {
    wasted: scoreMap(wastedPerKm, 30, 400),
    cycles: scoreMap(cyclesPerKm, 1, 8),
    idle: scoreMap(idleRatio, 0.05, 0.45),
  };
  const efficiency = 0.45 * effSub.wasted + 0.30 * effSub.cycles + 0.25 * effSub.idle;

  // ---- 一致性（单程内：每公里舒适+干脆综合分的变异系数） ----
  const chunks = new Map();
  for (const i of idxMov) {
    const c = Math.floor(dist[i] / 1000);
    if (!chunks.has(c)) chunks.set(c, []);
    chunks.get(c).push(i);
  }
  const chunkScores = [];
  for (const idx of chunks.values()) {
    if (idx.length < fs * 15) continue;
    const j = rms(pick(jerkLon, idx)) + rms(pick(jerkLat, idx));
    const lp = percentile(pick(aLat, idx).map(Math.abs), 0.95);
    chunkScores.push(0.6 * (scoreMap(j, 0.6, 3.2)) + 0.4 * scoreMap(lp, 1.2, 3.2));
  }
  const withinCV = chunkScores.length >= 2 ? std(chunkScores) / Math.max(mean(chunkScores), 1) : 0.15;
  const consistencyWithin = scoreMap(withinCV, 0.05, 0.40);

  const scores = { comfort, crisp, safety, efficiency, consistency: consistencyWithin };
  const w = normalizeWeights(weights);
  const overall = DIMENSIONS.reduce((s, d) => s + scores[d.key] * w[d.key], 0);

  return {
    scores, overall,
    subscores: { comfort: comfortSub, crisp: crispSub, safety: safetySub, efficiency: effSub },
    metrics: {
      km, movTime, jLonRMS, jLatRMS, jLonP90, jLatP90, latP95, latMax, vibRMS, stopNod,
      wkRMS, vdv, crest, msDose, macc, mjerk, aggressiveTimeFrac,
      busyPerKm, pumpRatio, accelSustain, hesPerKm, exitLatency,
      hardPerKm, speedCV, wastedPerKm, cyclesPerKm, idleRatio,
      meanSpeed: mov.length ? mean(pick(speed, idxMov)) * 3.6 : 0,
      episodes: eps.length, accEps: accEps.length, brkEps: brkEps.length,
      withinCV, chunkCount: chunkScores.length,
    },
    events, episodes: eps, stops,
  };
}

export function normalizeWeights(weights) {
  const w = { ...DEFAULT_WEIGHTS, ...(weights || {}) };
  const sum = DIMENSIONS.reduce((s, d) => s + Math.max(0, w[d.key] || 0), 0) || 1;
  const out = {};
  for (const d of DIMENSIONS) out[d.key] = Math.max(0, w[d.key] || 0) / sum;
  return out;
}

// ---------------- 单条记录完整分析 ----------------
export function analyzeSession(session, weights) {
  const pre = preprocess(session);
  if (pre.error) return { error: pre.error };
  const { series } = pre;
  const mask = series.valid.map(() => true);
  const result = computeMetrics(series, mask, weights);
  return { series, result, quality: series.quality };
}

// ---------------- 可执行改进建议（对标 Volvo Safety Coach / Nexar） ----------------
export function generateSuggestions(result) {
  const m = result.metrics, s = result.scores;
  const out = [];
  const add = (dim, priority, tip) => out.push({ dim, priority, tip });
  if (m.stopNod > 1.0) add('舒适', m.stopNod, '刹停点头偏多：临近停稳前 1–2 秒渐进松刹车，让减速度平滑归零，乘客不「点头」。');
  if (m.jLonP90 > 3.0 || m.jLonRMS > 1.2) add('舒适', Math.max(m.jLonP90 / 3, m.jLonRMS), '纵向顿挫明显：油门/刹车过渡更线性，避免猛踩猛松。');
  if (m.msDose > 0.6) add('舒适', m.msDose, '低频晃动偏多（易致晕车）：减少频繁补油与忽快忽慢，尽量保持匀速。');
  if (m.latP95 > 2.5) add('舒适', m.latP95 / 2, '过弯横向加速度偏大：入弯前提前减速，弯中少急打方向。');
  if (m.busyPerKm > 5) add('干脆', m.busyPerKm / 5, '油门反复偏多：一次给油到位，避免频繁松油再补。');
  if (m.pumpRatio > 0.3) add('干脆', m.pumpRatio * 3, '点刹偏多：预判路况，用一次连续制动代替反复点刹。');
  if (m.hesPerKm > 2) add('干脆', m.hesPerKm / 2, '油门↔刹车交替频繁：提前预判，减少无谓的加油-刹车切换。');
  if (m.exitLatency > 3) add('干脆', m.exitLatency / 3, '出弯给油偏慢：出弯后果断提速，减少拖沓。');
  if (m.hardPerKm > 2) add('平稳安全', m.hardPerKm / 2, '急刹/急加速/急弯偏多：拉大跟车距离、提前预判路况。');
  if (m.aggressiveTimeFrac > 0.05) add('平稳安全', m.aggressiveTimeFrac * 20, '激进驾驶时间占比偏高：更多时间保持平稳车速。');
  if (m.wastedPerKm > 150 || m.cyclesPerKm > 3) add('效率', Math.max(m.wastedPerKm / 150, m.cyclesPerKm / 3), '无谓加减速偏多：预判红灯与车流，减少「冲了又刹」。');
  if (s.consistency < 60) add('一致性', (60 - s.consistency) / 30, '表现波动较大：保持稳定的驾驶节奏，避免忽好忽坏。');
  out.sort((a, b) => b.priority - a.priority);
  if (!out.length) out.push({ dim: '综合', priority: 0, tip: '整体平稳果断，继续保持！👍' });
  return out.slice(0, 5);
}

// ---------------- 双记录对比（地理最近邻，聚焦共同路段） ----------------
export function compareSessions(sessionA, sessionB, weights, allSessions) {
  const pa = preprocess(sessionA), pb = preprocess(sessionB);
  if (pa.error) return { error: '记录 A：' + pa.error };
  if (pb.error) return { error: '记录 B：' + pb.error };
  const A = pa.series, B = pb.series;

  // 地理最近邻匹配：按真实位置把靠近的路段配成“共同路段”，抗里程漂移/不同起点，聚焦一致路线
  const aBins = [...A.bins.values()].filter(o => o.movN >= 3 && isFinite(o.meanLat));
  const bBins = [...B.bins.values()].filter(o => o.movN >= 3 && isFinite(o.meanLat));
  const pairs = [];
  for (const oa of aBins) for (const ob of bBins) {
    const d = haversine(oa.meanLat, oa.meanLon, ob.meanLat, ob.meanLon);
    if (d <= GEO_TOL_M) pairs.push({ oa, ob, d });
  }
  pairs.sort((x, y) => x.d - y.d);
  const usedA = new Set(), usedB = new Set(), matched = [];
  for (const p of pairs) {
    if (usedA.has(p.oa.b) || usedB.has(p.ob.b)) continue;
    usedA.add(p.oa.b); usedB.add(p.ob.b);
    const rel = p.oa.cost - p.ob.cost;
    const tie = Math.abs(rel) < 0.15 * Math.max(p.oa.cost, p.ob.cost, 0.3);
    matched.push({ b: p.oa.b, bA: p.oa.b, bB: p.ob.b, dist: p.oa.b * BIN_M, costA: p.oa.cost, costB: p.ob.cost, winner: tie ? 0 : (rel < 0 ? 'A' : 'B'), speedA: p.oa.meanSpeed, speedB: p.ob.meanSpeed, geoDist: p.d });
  }
  matched.sort((x, y) => x.b - y.b);
  const off = matched.length ? Math.round(percentile(matched.map(m => m.bB - m.bA), 0.5)) : 0;
  const stopBins = [...A.bins.values()].filter(o => o.stopN > 0).length + [...B.bins.values()].filter(o => o.stopN > 0).length;
  const matchedSetA = new Set(matched.map(m => m.bA));
  const matchedSetB = new Set(matched.map(m => m.bB));
  const maskA = A.dist.map((d, i) => A.valid[i] && matchedSetA.has(Math.floor(d / BIN_M)));
  const maskB = B.dist.map((d, i) => B.valid[i] && matchedSetB.has(Math.floor(d / BIN_M)));
  const resA = computeMetrics(A, maskA, weights);
  const resB = computeMetrics(B, maskB, weights);

  // 跨记录一致性：同司机同路线（基础名）的其他记录
  function crossRun(session, selfRes) {
    if (!allSessions || !allSessions.length) return null;
    const keyOf = s => `${baseName(s.driverBase || s.driver)}||${baseName(s.routeBase || s.route)}`;
    const key = keyOf(session);
    const others = allSessions.filter(s => s.id !== session.id && keyOf(s) === key);
    if (!others.length) return null;
    const overalls = [selfRes.overall];
    for (const o of others.slice(0, 6)) {
      const r = analyzeSession(o, weights);
      if (!r.error) overalls.push(r.result.overall);
    }
    if (overalls.length < 2) return null;
    const sd = std(overalls);
    return { runs: overalls.length, sd, score: scoreMap(sd, 3, 20) };
  }
  const crossA = crossRun(sessionA, resA), crossB = crossRun(sessionB, resB);
  if (crossA) resA.scores.consistency = 0.5 * resA.scores.consistency + 0.5 * crossA.score;
  if (crossB) resB.scores.consistency = 0.5 * resB.scores.consistency + 0.5 * crossB.score;
  const w = normalizeWeights(weights);
  resA.overall = DIMENSIONS.reduce((s, d) => s + resA.scores[d.key] * w[d.key], 0);
  resB.overall = DIMENSIONS.reduce((s, d) => s + resB.scores[d.key] * w[d.key], 0);

  const overlapPct = Math.max(aBins.length, bBins.length) ? 100 * matched.length / Math.max(aBins.length, bBins.length) : 0;
  const winsA = matched.filter(m => m.winner === 'A').length;
  const winsB = matched.filter(m => m.winner === 'B').length;

  const fairness = {
    offsetM: off * BIN_M,
    overlapPct,
    matchedKm: matched.length * BIN_M / 1000,
    stopBins,
    durationA: A.quality.duration, durationB: B.quality.duration,
    distanceA: A.quality.distance, distanceB: B.quality.distance,
    confidenceA: A.quality.confidence, confidenceB: B.quality.confidence,
    qualityA: A.quality, qualityB: B.quality,
    crossA, crossB,
    singleRun: !crossA && !crossB,
  };
  let confidence = 'high';
  if (overlapPct < 50 || fairness.confidenceA === 'low' || fairness.confidenceB === 'low') confidence = 'low';
  else if (overlapPct < 75 || fairness.confidenceA === 'medium' || fairness.confidenceB === 'medium' || fairness.singleRun) confidence = 'medium';
  fairness.confidence = confidence;

  return {
    A: { session: { id: sessionA.id, driver: sessionA.driver, route: sessionA.route, driverBase: sessionA.driverBase || sessionA.driver, routeBase: sessionA.routeBase || sessionA.route, startedAt: sessionA.startedAt }, result: resA, quality: A.quality, series: A },
    B: { session: { id: sessionB.id, driver: sessionB.driver, route: sessionB.route, driverBase: sessionB.driverBase || sessionB.driver, routeBase: sessionB.routeBase || sessionB.route, startedAt: sessionB.startedAt }, result: resB, quality: B.quality, series: B },
    matched, off, winsA, winsB, fairness,
  };
}

// ---------------- Z 轴颠簸度（纯函数，实时与离线共用） ----------------
// 竖直方向运动加速度去掉慢变基线后的高频残差 RMS，量化路面颠簸/抖动。
export class BumpMeter {
  constructor(fs = 50, windowSec = 1.0, tau = 0.5) {
    this.max = Math.max(4, Math.round(fs * windowSec));
    this.tau = tau; this.slow = 0; this.init = false; this.buf = []; this.value = 0;
  }
  push(vert, dt) {
    if (!isFinite(vert)) return this.value;
    if (!this.init) { this.slow = vert; this.init = true; }
    const beta = Math.min(1, dt / this.tau);
    this.slow += beta * (vert - this.slow);
    const res = vert - this.slow;
    this.buf.push(res);
    if (this.buf.length > this.max) this.buf.shift();
    let s = 0; for (const x of this.buf) s += x * x;
    this.value = Math.sqrt(s / this.buf.length);
    return this.value;
  }
  reset() { this.slow = 0; this.init = false; this.buf = []; this.value = 0; }
}

// 供测试与调试：导出内部工具
export const _internal = { scoreMap, filtfilt, resample, haversine, Aligner, percentile, mean, std, rms };
