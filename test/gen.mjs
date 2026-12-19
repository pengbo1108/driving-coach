// gen.mjs — 仿真数据生成（固定地理路径 + 各司机独立速度曲线，真实代表“同路线”）
const G = 9.80665;
const rad = d => d * Math.PI / 180;
function rotZ(a) { const c = Math.cos(a), s = Math.sin(a); return [[c, -s, 0], [s, c, 0], [0, 0, 1]]; }
function rotX(a) { const c = Math.cos(a), s = Math.sin(a); return [[1, 0, 0], [0, c, -s], [0, s, c]]; }
function rotY(a) { const c = Math.cos(a), s = Math.sin(a); return [[c, 0, s], [0, 1, 0], [-s, 0, c]]; }
function matMul(A, B) {
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i][j] += A[i][k] * B[k][j];
  return C;
}
export function matVec(M, v) { return [0, 1, 2].map(i => M[i][0] * v[0] + M[i][1] * v[1] + M[i][2] * v[2]); }
export const M1 = matMul(matMul(rotZ(rad(70)), rotX(rad(35))), rotY(rad(-15)));
export const M2 = matMul(matMul(rotZ(rad(-120)), rotX(rad(80))), rotY(rad(25)));

let seed = 42;
export function resetSeed(s = 42) { seed = s; }
function rnd() { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }
function gauss(sd = 1) { return (rnd() + rnd() + rnd() + rnd() - 2) * 1.732 * sd; }

// ---------- 固定地理路径（所有司机共用同一条路） ----------
const GEO = [
  { len: 300, curv: 0 },
  { len: 150, curv: 1 / 80 },    // 左弯 R80
  { len: 300, curv: 0 },
  { len: 120, curv: -1 / 60 },   // 右弯 R60
  { len: 250, curv: 0 },         // 含红绿灯
  { len: 400, curv: 0 },
  { len: 180, curv: 1 / 100 },   // 左弯 R100
  { len: 300, curv: 0 },
  { len: 200, curv: 0 },         // 慢速区
  { len: 350, curv: 0 },
];
const D_LIGHT = 1050, D_SLOW0 = 2000, D_SLOW1 = 2200;
const DS = 0.5;

function buildPath() {
  const S = [], H = [], C = [], X = [], Y = [];
  let s = 0, h = 0, x = 0, y = 0;
  for (const seg of GEO) {
    const n = Math.round(seg.len / DS);
    for (let i = 0; i < n; i++) {
      S.push(s); H.push(h); C.push(seg.curv); X.push(x); Y.push(y);
      h += seg.curv * DS; x += Math.cos(h) * DS; y += Math.sin(h) * DS; s += DS;
    }
  }
  S.push(s); H.push(h); C.push(0); X.push(x); Y.push(y);
  return { S, H, C, X, Y, total: s };
}
const PATH = buildPath();
function interp(arr, s) {
  const f = s / DS, i = Math.floor(f);
  if (i >= arr.length - 1) return arr[arr.length - 1];
  if (i < 0) return arr[0];
  return arr[i] + (arr[i + 1] - arr[i]) * (f - i);
}

// ---------- 按时间仿真各司机速度（几何路径固定） ----------
export function drive(style) {
  const P = {
    smooth:   { cruise: 13.9, acc: 1.35, brk: 1.8, latTarget: 1.6, release: true },
    jerky:    { cruise: 15.0, acc: 2.9,  brk: 3.9, latTarget: 3.3, release: false },
    hesitant: { cruise: 12.0, acc: 0.62, brk: 1.25, latTarget: 1.2, release: true },
  }[style];
  const dt = 0.02;
  const out = { t: [], v: [], aLon: [], aLat: [], yaw: [], heading: [], s: [], x: [], y: [] };
  let s = 0, v = 0, t = 0, lightStopped = false, lightDwell = 0;
  // 起步前静止 2.5s（标定窗口）
  for (let i = 0; i < 125; i++) { out.t.push(t); out.v.push(0); out.aLon.push(0); out.aLat.push(0); out.yaw.push(0); out.heading.push(0); out.s.push(0); out.x.push(0); out.y.push(0); t += dt; }

  while (s < PATH.total - 1 && t < 700) {
    const curv = interp(PATH.C, s);
    let vt = P.cruise;
    if (style === 'jerky' && !curv && s < D_LIGHT - 80 && !(s >= D_SLOW0 && s <= D_SLOW1)) {
      vt = P.cruise + 3 * Math.sign(Math.sin(2 * Math.PI * 0.1 * t)); // 激进者巡航忽快忽慢（方波，形成无谓加减速）
    }
    if (curv) vt = Math.min(vt, Math.sqrt(P.latTarget / Math.abs(curv)));
    if (s >= D_SLOW0 && s <= D_SLOW1) vt = Math.min(vt, 8.3);
    if (!lightStopped || lightDwell > 0) { // 停稳倒计时结束后解除红灯约束，否则车会卡在红灯处
      const dL = D_LIGHT - s;
      if (dL > 0 && dL < 80) vt = Math.min(vt, Math.sqrt(2 * P.brk * Math.max(0, dL - 1)));
      if (dL <= 1 && dL > -4) vt = 0;
    }
    if (!lightStopped && s >= D_LIGHT - 1 && v < 0.3) { lightStopped = true; lightDwell = 8; }

    let a;
    if (lightDwell > 0) { v = 0; a = 0; lightDwell -= dt; }
    else if (v < vt - 0.05) {
      a = P.acc;
      if (style === 'hesitant') a = P.acc * (1 + 1.0 * Math.sin(2 * Math.PI * 0.3 * t)); // 油门波动
      a = Math.max(a, -0.4);
      v = Math.min(vt, v + a * dt);
    } else if (v > vt + 0.05) {
      let mag = P.brk;
      if (P.release && vt < 0.1 && v < 1.6) mag = P.brk * v / 1.6; // 临近停稳松刹车
      if (style === 'hesitant') mag *= (1 + 0.3 * Math.sin(2 * Math.PI * 0.5 * t)); // 点刹
      a = -mag;
      v = Math.max(vt, v - mag * dt);
    } else { a = gauss(0.03); v = vt; }

    const heading = interp(PATH.H, s);
    const aLat = v * v * curv + gauss(0.04), yaw = v * curv;
    out.t.push(t); out.v.push(v); out.aLon.push(a); out.aLat.push(aLat); out.yaw.push(yaw);
    out.heading.push(heading); out.s.push(s); out.x.push(interp(PATH.X, s)); out.y.push(interp(PATH.Y, s));
    s += v * dt; t += dt;
  }
  // 终点静止 3s
  for (let i = 0; i < 150; i++) { const li = out.t.length - 1; out.t.push(t); out.v.push(0); out.aLon.push(0); out.aLat.push(0); out.yaw.push(0); out.heading.push(out.heading[li]); out.s.push(out.s[li]); out.x.push(out.x[li]); out.y.push(out.y[li]); t += dt; }
  return out;
}

// ---------- 世界系轨迹 → 设备系传感器 + GPS ----------
export function toSession(traj, M, driver, route, startedAt) {
  const motion = [], gps = [];
  const baseLat = 31.2304, baseLon = 121.4737;
  let nextGps = 0;
  for (let i = 0; i < traj.t.length; i++) {
    const t = traj.t[i];
    if (i % 2 === 0) { // 50Hz IMU
      const vib = 0.12 * Math.sin(2 * Math.PI * 13 * t);
      const world = [traj.aLon[i] + gauss(0.03), traj.aLat[i] + gauss(0.03), G + vib + gauss(0.02)];
      const a = matVec(M, world);
      const wWorld = [gauss(0.004), gauss(0.004), traj.yaw[i]];
      const w = matVec(M, wWorld).map(v => v * 180 / Math.PI);
      motion.push([Math.round(t * 1000), +a[0].toFixed(3), +a[1].toFixed(3), +a[2].toFixed(3), +w[0].toFixed(3), +w[1].toFixed(3), +w[2].toFixed(3)]);
    }
    if (t >= nextGps) { // 1Hz GPS（用固定路径的真实位置）
      nextGps += 1;
      const lat = baseLat + traj.y[i] / 111320 + gauss(0.5) / 111320;
      const lon = baseLon + traj.x[i] / (111320 * Math.cos(rad(baseLat))) + gauss(0.5) / 95000;
      gps.push([Math.round(t * 1000), +lat.toFixed(7), +lon.toFixed(7), +Math.max(0, traj.v[i] + gauss(0.15)).toFixed(2), +((traj.heading[i] * 180 / Math.PI + 360) % 360).toFixed(1), +(5 + rnd() * 6).toFixed(1)]);
    }
  }
  return { id: `${driver}-${route}-${startedAt}`, driver, route, note: '仿真', startedAt, endedAt: startedAt + traj.t[traj.t.length - 1] * 1000, motion, gps };
}
