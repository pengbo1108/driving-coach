// charts.js — 纯 Canvas 图表（雷达图 / 分段热力条 / 速度-距离曲线 / G值球 / 轨迹地图），无外部依赖
import { BIN_M } from './analysis.js';
const COLORS = { A: '#4fc3f7', B: '#ffb74d', tie: '#37474f', grid: '#263238', text: '#b0bec5', accent: '#80cbc4' };

function setup(canvas, cssW, cssH) {
  const dpr = window.devicePixelRatio || 1;
  canvas.width = cssW * dpr; canvas.height = cssH * dpr;
  canvas.style.width = cssW + 'px'; canvas.style.height = cssH + 'px';
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  return { ctx, w: cssW, h: cssH };
}

export function drawRadar(canvas, labels, series) {
  const cssW = canvas.clientWidth || 320, cssH = Math.min(cssW, 360);
  const { ctx, w, h } = setup(canvas, cssW, cssH);
  const cx = w / 2, cy = h / 2 + 6, R = Math.min(w, h) / 2 - 46;
  const n = labels.length;
  const ang = i => -Math.PI / 2 + i * 2 * Math.PI / n;
  // 网格
  ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1;
  for (let ring = 1; ring <= 4; ring++) {
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const r = R * ring / 4, a = ang(i % n);
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  for (let i = 0; i < n; i++) {
    const a = ang(i);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + R * Math.cos(a), cy + R * Math.sin(a)); ctx.stroke();
  }
  // 标签
  ctx.fillStyle = COLORS.text; ctx.font = '12px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (let i = 0; i < n; i++) {
    const a = ang(i), lr = R + 24;
    ctx.fillText(labels[i], cx + lr * Math.cos(a), cy + lr * Math.sin(a));
  }
  // 数据
  for (const s of series) {
    ctx.beginPath();
    for (let i = 0; i <= n; i++) {
      const v = Math.max(0, Math.min(100, s.values[i % n])) / 100;
      const a = ang(i % n), r = R * v;
      const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = s.color + '33'; ctx.fill();
    ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.stroke();
  }
}

export function drawLegend(container, series) {
  container.innerHTML = '';
  for (const s of series) {
    const el = document.createElement('span');
    el.className = 'legend-item';
    el.innerHTML = `<i style="background:${s.color}"></i>${s.name}`;
    container.appendChild(el);
  }
}

// 分段热力条：每个 10m 箱按 A/B 谁更平顺着色
export function drawHeatmap(canvas, matched) {
  const cssW = canvas.clientWidth || 320, cssH = 54;
  const { ctx, w, h } = setup(canvas, cssW, cssH);
  if (!matched.length) { ctx.fillStyle = COLORS.text; ctx.font = '12px sans-serif'; ctx.fillText('无共同路段', 8, 24); return; }
  const stripY = 8, stripH = 22;
  const minB = matched[0].b, maxB = matched[matched.length - 1].b;
  const span = Math.max(1, maxB - minB + 1);
  const bw = w / span;
  const byB = new Map(matched.map(m => [m.b, m]));
  for (let b = minB; b <= maxB; b++) {
    const m = byB.get(b);
    const x = (b - minB) * bw;
    ctx.fillStyle = !m ? '#1c262b' : m.winner === 'A' ? COLORS.A : m.winner === 'B' ? COLORS.B : COLORS.tie;
    ctx.fillRect(x, stripY, Math.ceil(bw) + 0.5, stripH);
  }
  ctx.fillStyle = COLORS.text; ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'left'; ctx.fillText('0 m', 2, stripY + stripH + 16);
  ctx.textAlign = 'right'; ctx.fillText(`${((maxB + 1) * 10 / 1000).toFixed(2)} km`, w - 2, stripY + stripH + 16);
  ctx.textAlign = 'center'; ctx.fillText('沿路线距离 →', w / 2, stripY + stripH + 16);
}

// 速度-距离曲线（两条记录按距离对齐）
export function drawSpeedProfile(canvas, seriesA, seriesB, off) {
  const cssW = canvas.clientWidth || 320, cssH = 180;
  const { ctx, w, h } = setup(canvas, cssW, cssH);
  const padL = 34, padR = 8, padT = 10, padB = 24;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  // 以 A 的距离为横轴，B 平移 off
  const maxDist = Math.max(seriesA.dist[seriesA.n - 1] || 0, (seriesB.dist[seriesB.n - 1] || 0) + off * 10);
  const maxSpeed = Math.max(20, ...seriesA.speed.filter(isFinite), ...seriesB.speed.filter(isFinite)) * 3.6 * 1.1;
  const X = d => padL + (d / maxDist) * plotW;
  const Y = v => padT + plotH - (v / maxSpeed) * plotH;
  // 轴
  ctx.strokeStyle = COLORS.grid; ctx.lineWidth = 1; ctx.fillStyle = COLORS.text; ctx.font = '10px sans-serif';
  for (let g = 0; g <= 4; g++) {
    const v = maxSpeed * g / 4, y = Y(v);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(Math.round(v), padL - 4, y + 3);
  }
  ctx.textAlign = 'center';
  ctx.fillText('km/h', padL - 18, padT - 2);
  ctx.fillText(`距离 ${(maxDist / 1000).toFixed(1)}km`, w / 2, h - 6);
  const plot = (series, shift, color) => {
    ctx.beginPath(); let started = false;
    for (let i = 0; i < series.n; i += 2) {
      if (!isFinite(series.speed[i]) || !series.valid[i]) { started = false; continue; }
      const d = series.dist[i] + shift;
      if (d < 0 || d > maxDist) continue;
      const x = X(d), y = Y(series.speed[i] * 3.6);
      started ? ctx.lineTo(x, y) : (ctx.moveTo(x, y), started = true);
    }
    ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke();
  };
  plot(seriesA, 0, COLORS.A);
  plot(seriesB, off * 10, COLORS.B);
}

// 赛车 G 值球（摩擦圆）：点随纵向/横向加速度移动，带轨迹尾迹与 G 值环
export function drawGBall(canvas, { lon = 0, lat = 0, trail = [], maxG = 1.2 }) {
  const cw = canvas.clientWidth || 240;
  const size = Math.max(180, Math.min(cw, 240));
  const { ctx, w, h } = setup(canvas, size, size);
  const cx = w / 2, cy = h / 2, R = size / 2 - 40;   // 留 40px 边距给轴标签，避免与点/读数重叠
  const g = 9.80665, scale = R / (maxG * g);
  const X = aLat => cx + (-aLat) * scale;   // 左转为正 → 屏幕左侧
  const Y = aLon => cy + (-aLon) * scale;   // 加速为正 → 屏幕上方
  // 背景盘
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI);
  ctx.fillStyle = '#0f1e30'; ctx.fill();
  // G 值环
  ctx.font = '9px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  for (const gv of [0.3, 0.6, 0.9, 1.2]) {
    const r = gv * g * scale;
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, 2 * Math.PI);
    ctx.strokeStyle = gv >= maxG ? '#37474f' : '#22374f'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#5a7186'; ctx.fillText(`${gv}g`, cx + 3, cy - r + 7);
  }
  // 十字轴
  ctx.strokeStyle = '#2a4258'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R); ctx.stroke();
  // 轴标签（四周留白，互不重叠）
  ctx.fillStyle = '#7d94a8'; ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillText('加速', cx, cy - R - 22);
  ctx.fillText('刹车', cx, cy + R + 22);
  ctx.textAlign = 'right'; ctx.fillText('左弯', cx - R - 8, cy);
  ctx.textAlign = 'left'; ctx.fillText('右弯', cx + R + 8, cy);
  // 尾迹
  if (trail.length > 1) {
    for (let i = 1; i < trail.length; i++) {
      const a = i / trail.length;
      ctx.beginPath();
      ctx.moveTo(X(trail[i - 1].lat), Y(trail[i - 1].lon));
      ctx.lineTo(X(trail[i].lat), Y(trail[i].lon));
      ctx.strokeStyle = `rgba(128,203,196,${(a * 0.6).toFixed(3)})`;
      ctx.lineWidth = 1 + a * 2; ctx.stroke();
    }
  }
  // 当前点（限幅在环内，避免压住轴标签）
  const mag = Math.sqrt(lon * lon + lat * lat) / g;
  const color = mag < 0.3 ? '#66bb6a' : mag < 0.6 ? '#ffd54f' : mag < 0.9 ? '#ffa726' : '#ef5350';
  const cl = Math.min(1, (maxG * g) / (Math.sqrt(lon * lon + lat * lat) || 1));
  const px = X(lat * cl), py = Y(lon * cl);
  ctx.beginPath(); ctx.arc(px, py, 12, 0, 2 * Math.PI); ctx.fillStyle = color + '33'; ctx.fill();
  ctx.beginPath(); ctx.arc(px, py, 7, 0, 2 * Math.PI); ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = '#0d1b2a'; ctx.lineWidth = 2; ctx.stroke();
  // 合成 G 值读数：左上角，避免与底部「刹车」标签重叠
  ctx.fillStyle = color; ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(`${mag.toFixed(2)}g`, 6, 5);
}

// 自绘 GPS 轨迹对比地图：叠加两位司机真实轨迹，共同路段加粗并按胜负着色，偏离段淡化
export function drawRouteMap(canvas, { seriesA, seriesB, matched, off }) {
  const cssW = canvas.clientWidth || 320, cssH = Math.round(cssW * 0.72);
  const { ctx, w, h } = setup(canvas, cssW, cssH);
  const pad = 26;
  ctx.fillStyle = '#0f1e30'; ctx.fillRect(0, 0, w, h);
  const pts = [];
  const collect = s => { for (let i = 0; i < s.n; i++) if (s.valid[i] && isFinite(s.lat[i]) && isFinite(s.lon[i])) pts.push([s.lat[i], s.lon[i]]); };
  collect(seriesA); collect(seriesB);
  if (pts.length < 2) {
    ctx.fillStyle = '#8fa3b8'; ctx.font = '13px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('无足够 GPS 轨迹', w / 2, h / 2); return;
  }
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [la, lo] of pts) { minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la); minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo); }
  const k = Math.cos((minLat + maxLat) / 2 * Math.PI / 180);
  const minX = minLon * k, maxX = maxLon * k, minY = minLat, maxY = maxLat;
  const spanX = Math.max(maxX - minX, 1e-6), spanY = Math.max(maxY - minY, 1e-6);
  const plotW = w - 2 * pad, plotH = h - 2 * pad;
  const scale = Math.min(plotW / spanX, plotH / spanY);
  const ox = pad + (plotW - spanX * scale) / 2, oy = pad + (plotH - spanY * scale) / 2;
  const PX = lo => ox + (lo * k - minX) * scale;
  const PY = la => h - oy - (la - minY) * scale;
  // 网格
  ctx.strokeStyle = '#16273d'; ctx.lineWidth = 1;
  for (let g = 0; g <= 4; g++) {
    const x = pad + plotW * g / 4, y = pad + plotH * g / 4;
    ctx.beginPath(); ctx.moveTo(x, pad); ctx.lineTo(x, h - pad); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(pad, y); ctx.lineTo(w - pad, y); ctx.stroke();
  }
  const matchedA = new Set(matched.map(m => m.b));
  const matchedB = new Set(matched.map(m => (m.bB != null ? m.bB : m.b + off)));
  const winByB = new Map(matched.map(m => [m.b, m.winner]));
  const drawPath = (s, matchedSet, baseColor, matchedPass) => {
    for (let i = 1; i < s.n; i++) {
      if (!s.valid[i] || !s.valid[i - 1] || !isFinite(s.lat[i]) || !isFinite(s.lat[i - 1])) continue;
      const inM = matchedSet.has(Math.floor(s.dist[i] / BIN_M));
      if (matchedPass ? !inM : inM) continue;
      ctx.beginPath();
      ctx.moveTo(PX(s.lon[i - 1]), PY(s.lat[i - 1]));
      ctx.lineTo(PX(s.lon[i]), PY(s.lat[i]));
      if (matchedPass) {
        const wn = winByB.get(Math.floor(s.dist[i] / BIN_M));
        ctx.strokeStyle = wn === 'A' ? COLORS.A : wn === 'B' ? COLORS.B : '#90a4ae';
        ctx.lineWidth = 4; ctx.globalAlpha = 0.95;
      } else { ctx.strokeStyle = baseColor; ctx.lineWidth = 1.5; ctx.globalAlpha = 0.3; }
      ctx.stroke(); ctx.globalAlpha = 1;
    }
  };
  drawPath(seriesA, matchedA, COLORS.A, false);
  drawPath(seriesB, matchedB, COLORS.B, false);
  drawPath(seriesA, matchedA, COLORS.A, true); // 共同路段加粗着色置顶
  // 起点/终点标记（A 轨迹）
  let fi = -1, li = -1;
  for (let i = 0; i < seriesA.n; i++) if (seriesA.valid[i] && isFinite(seriesA.lat[i])) { if (fi < 0) fi = i; li = i; }
  const marker = (x, y, color, label) => {
    ctx.beginPath(); ctx.arc(x, y, 6, 0, 2 * Math.PI); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = '#0d1b2a'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#e0e6ed'; ctx.font = 'bold 11px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(label, x, y - 10);
  };
  if (fi >= 0) marker(PX(seriesA.lon[fi]), PY(seriesA.lat[fi]), '#66bb6a', '起');
  if (li >= 0) marker(PX(seriesA.lon[li]), PY(seriesA.lat[li]), '#ef5350', '终');
  // 指北
  ctx.fillStyle = '#b0bec5'; ctx.font = '12px system-ui, sans-serif'; ctx.textAlign = 'right';
  ctx.fillText('N ↑', w - 8, 16);
  // 比例尺
  const mPerPx = 111320 / scale;
  let barM = 50; for (const c of [50, 100, 200, 500, 1000, 2000, 5000]) if (c / mPerPx <= plotW * 0.4) barM = c;
  const barPx = barM / mPerPx, bx = pad, by = h - 10;
  ctx.strokeStyle = '#b0bec5'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + barPx, by); ctx.stroke();
  ctx.fillStyle = '#b0bec5'; ctx.font = '10px system-ui, sans-serif'; ctx.textAlign = 'left';
  ctx.fillText(barM >= 1000 ? (barM / 1000) + 'km' : barM + 'm', bx, by - 4);
}

// 多记录趋势曲线：总分（粗）+ 五维（细）随记录次序变化
export const DIM_COLORS = { comfort: '#4fc3f7', crisp: '#80cbc4', safety: '#66bb6a', efficiency: '#ffb74d', consistency: '#ba68c8' };
export function drawTrend(canvas, points, dimLabels) {
  const cssW = canvas.clientWidth || 320, cssH = 220;
  const { ctx, w, h } = setup(canvas, cssW, cssH);
  const padL = 30, padR = 12, padT = 12, padB = 30;
  const plotW = w - padL - padR, plotH = h - padT - padB;
  ctx.fillStyle = '#0f1e30'; ctx.fillRect(0, 0, w, h);
  const Y = v => padT + plotH - (Math.max(0, Math.min(100, v)) / 100) * plotH;
  const X = i => points.length <= 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW;
  // 网格 + y 轴
  ctx.font = '10px system-ui, sans-serif'; ctx.fillStyle = '#7d94a8'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let g = 0; g <= 4; g++) {
    const v = g * 25, y = Y(v);
    ctx.strokeStyle = '#1b2f4a'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.fillText(v, padL - 4, y);
  }
  if (!points.length) { ctx.fillStyle = '#8fa3b8'; ctx.textAlign = 'center'; ctx.fillText('暂无数据', w / 2, h / 2); return; }
  // 维度细线
  const dims = Object.keys(DIM_COLORS);
  for (const d of dims) {
    ctx.beginPath();
    points.forEach((p, i) => { const x = X(i), y = Y(p.scores[d] ?? 0); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
    ctx.strokeStyle = DIM_COLORS[d]; ctx.lineWidth = 1.3; ctx.globalAlpha = 0.75; ctx.stroke(); ctx.globalAlpha = 1;
  }
  // 总分粗线 + 点
  ctx.beginPath();
  points.forEach((p, i) => { const x = X(i), y = Y(p.overall); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
  ctx.strokeStyle = '#e0e6ed'; ctx.lineWidth = 2.5; ctx.stroke();
  points.forEach((p, i) => {
    ctx.beginPath(); ctx.arc(X(i), Y(p.overall), 3.5, 0, 2 * Math.PI); ctx.fillStyle = '#e0e6ed'; ctx.fill();
    ctx.fillStyle = '#e0e6ed'; ctx.font = 'bold 10px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.fillText(p.overall.toFixed(0), X(i), Y(p.overall) - 6);
  });
  // x 轴标签
  ctx.fillStyle = '#7d94a8'; ctx.font = '9px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  points.forEach((p, i) => ctx.fillText(p.label, X(i), h - padB + 6));
}

export { COLORS };
