// gen.mjs — 仿真数据生成（供测试与调试共用）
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

function routePlan(style) {
  const latTarget = style === 'jerky' ? 3.3 : style === 'hesitant' ? 1.2 : 1.6;
  const cv = R => Math.min(15, Math.sqrt(latTarget * R));
  return [
    { type: 'stop', dur: 2.5 },
    { type: 'accel', toV: 13.9 },
    { type: 'cruise', dist: 280 },
    { type: 'curve', R: 80, dir: +1, arc: 150, v: cv(80) },
    { type: 'cruise', dist: 280 },
    { type: 'curve', R: 60, dir: -1, arc: 120, v: cv(60) },
    { type: 'cruise', dist: 180 },
    { type: 'brake', toV: 0, pump: style === 'hesitant' },
    { type: 'stop', dur: 8 },
    { type: 'accel', toV: 16.7, delay: style === 'hesitant' ? 2.5 : 0.3 },
    { type: 'cruise', dist: 380 },
    { type: 'curve', R: 100, dir: +1, arc: 180, v: cv(100) },
    { type: 'cruise', dist: 260 },
    { type: 'brake', toV: 8.3, pump: style === 'hesitant' },
    { type: 'cruise', dist: 150 },
    { type: 'accel', toV: 13.9 },
    { type: 'cruise', dist: 300 },
    { type: 'brake', toV: 0, pump: false },
    { type: 'stop', dur: 3 },
  ];
}

export function drive(style) {
  const dt = 0.01;
  const P = {
    smooth:   { acc: 1.35, brk: 1.8, ramp: 0.8, release: true,  exitDelay: 0.2 },
    jerky:    { acc: 2.9,  brk: 3.9, ramp: 0.05, release: false, exitDelay: 0.2 },
    hesitant: { acc: 0.62, brk: 1.25, ramp: 0.5, release: true,  exitDelay: 2.5 },
  }[style];
  const plan = routePlan(style);
  const out = { t: [], v: [], aLon: [], aLat: [], yaw: [], heading: [], s: [] };
  let t = 0, v = 0, s = 0, heading = 0;
  const push = (a, al, yw) => {
    out.t.push(t); out.v.push(v); out.aLon.push(a); out.aLat.push(al); out.yaw.push(yw);
    out.heading.push(heading); out.s.push(s);
    t += dt; s += v * dt; heading += yw * dt;
  };
  const smoothstep = x => x * x * (3 - 2 * x);
  for (const ph of plan) {
    if (ph.type === 'stop') {
      const n = Math.round(ph.dur / dt);
      for (let i = 0; i < n; i++) push(0, 0, 0);
    } else if (ph.type === 'cruise') {
      const sStart = s;
      while (s - sStart < ph.dist) {
        let a = gauss(0.03);
        if (style === 'hesitant' && rnd() < 0.0008) {
          for (let i = 0; i < 90; i++) { v = Math.max(2, v - 1.1 * dt); push(-1.1, 0, 0); }
          for (let i = 0; i < 140; i++) { v += 0.6 * dt; push(0.6, 0, 0); }
        }
        if (style === 'jerky' && rnd() < 0.0012) {
          for (let i = 0; i < 150; i++) { v += 1.6 * dt; push(1.6, 0, 0); }
          for (let i = 0; i < 150; i++) { v = Math.max(5, v - 2.2 * dt); push(-2.2, 0, 0); }
        }
        push(a, 0, 0);
      }
    } else if (ph.type === 'accel') {
      if (ph.delay) { const n = Math.round(ph.delay / dt); for (let i = 0; i < n; i++) push(0, 0, 0); }
      const v0 = v, dv = ph.toV - v0;
      let phase = 0;
      const rampT = P.ramp, holdEst = Math.max(0.2, dv / P.acc - rampT);
      let te = 0;
      while (v < ph.toV - 0.02) {
        let a;
        if (style === 'hesitant') {
          a = P.acc * (1 + 1.0 * Math.sin(2 * Math.PI * 0.3 * te)); // 低频小幅油门波动（真实犹豫）
        } else if (phase === 0) {
          a = P.acc * smoothstep(Math.min(1, te / rampT));
          if (te >= rampT) { phase = 1; te = 0; }
        } else if (phase === 1) {
          a = P.acc;
          if (te >= holdEst || ph.toV - v < P.acc * rampT) { phase = 2; te = 0; }
        } else {
          a = P.acc * (1 - smoothstep(Math.min(1, te / rampT)));
        }
        a = Math.max(a, -0.4);
        v = Math.min(ph.toV, v + a * dt);
        push(a, 0, 0);
        te += dt;
        if (style !== 'hesitant' && phase === 2 && te >= rampT) { v = ph.toV; break; }
        if (te > (style === 'hesitant' ? dv / P.acc * 3 + 6 : 40)) break;
      }
      v = ph.toV;
    } else if (ph.type === 'brake') {
      const v0 = v, dv = v0 - ph.toV;
      const pumps = ph.pump ? 2 : 1;
      for (let p = 0; p < pumps; p++) {
        const vTarget = p === pumps - 1 ? ph.toV : v0 - dv * (p + 1) / pumps + (pumps > 1 ? 1.2 : 0);
        const segDv = v - vTarget;
        let te = 0;
        const rampT = P.ramp;
        const releaseDv = P.release ? Math.min(1.6, segDv * 0.4) : 0;
        while (v > vTarget + 0.02) {
          let mag;
          const remain = v - vTarget;
          if (P.release && remain < releaseDv) mag = P.brk * (remain / releaseDv);
          else if (te < rampT) mag = P.brk * smoothstep(te / rampT);
          else mag = P.brk;
          if (style === 'hesitant') mag *= (1 + 0.3 * Math.sin(2 * Math.PI * 0.5 * te));
          v = Math.max(vTarget, v - mag * dt);
          push(-mag, 0, 0);
          te += dt;
          if (te > 120) break;
        }
        v = vTarget;
        if (p < pumps - 1) { const n = Math.round(0.6 / dt); for (let i = 0; i < n; i++) push(0, 0, 0); }
      }
      v = ph.toV;
    } else if (ph.type === 'curve') {
      while (v > ph.v + 0.05) {
        const remain = v - ph.v;
        const mag = P.release && remain < 1.5 ? P.brk * remain / 1.5 : P.brk * 0.8;
        v -= mag * dt; push(-mag, 0, 0);
      }
      v = ph.v;
      const yw = ph.dir * v / ph.R;
      const n = Math.round(ph.arc / v / dt);
      for (let i = 0; i < n; i++) {
        const al = ph.dir * v * v / ph.R + gauss(0.05);
        push(gauss(0.04), al, yw);
      }
      const nd = Math.round(P.exitDelay / dt);
      for (let i = 0; i < nd; i++) push(0, 0, 0);
      while (v < 13.9) {
        let a = P.acc;
        if (style === 'hesitant') a = P.acc * (1 + 0.8 * Math.sin(2 * Math.PI * 0.5 * v));
        v = Math.min(13.9, v + Math.max(a, -0.3) * dt);
        push(Math.max(a, -0.3), 0, 0);
      }
    }
  }
  return out;
}

export function toSession(traj, M, driver, route, startedAt) {
  const motion = [], gps = [];
  const baseLat = 31.2304, baseLon = 121.4737;
  let x = 0, y = 0;
  const dt = 0.01;
  let nextGps = 0;
  for (let i = 0; i < traj.t.length; i++) {
    const t = traj.t[i];
    x += traj.v[i] * Math.cos(traj.heading[i]) * dt;
    y += traj.v[i] * Math.sin(traj.heading[i]) * dt;
    if (i % 2 === 0) {
      const vib = 0.12 * Math.sin(2 * Math.PI * 13 * t);
      const world = [traj.aLon[i] + gauss(0.03), traj.aLat[i] + gauss(0.03), G + vib + gauss(0.02)];
      const a = matVec(M, world);
      const wWorld = [gauss(0.004), gauss(0.004), traj.yaw[i]];
      const w = matVec(M, wWorld).map(v => v * 180 / Math.PI);
      motion.push([Math.round(t * 1000), +a[0].toFixed(3), +a[1].toFixed(3), +a[2].toFixed(3), +w[0].toFixed(3), +w[1].toFixed(3), +w[2].toFixed(3)]);
    }
    if (t >= nextGps) {
      nextGps += 1;
      const lat = baseLat + y / 111320 + gauss(2) / 111320;
      const lon = baseLon + x / (111320 * Math.cos(rad(baseLat))) + gauss(2) / 95000;
      gps.push([Math.round(t * 1000), +lat.toFixed(7), +lon.toFixed(7), +Math.max(0, traj.v[i] + gauss(0.15)).toFixed(2), +((traj.heading[i] * 180 / Math.PI + 360) % 360).toFixed(1), +(5 + rnd() * 6).toFixed(1)]);
    }
  }
  return { id: `${driver}-${route}-${startedAt}`, driver, route, note: '仿真', startedAt, endedAt: startedAt + traj.t[traj.t.length - 1] * 1000, motion, gps };
}
