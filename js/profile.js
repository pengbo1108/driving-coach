// profile.js — 司机画像：按基础名聚合同名司机所有驾驶数据；支持多司机画像对比（纯函数）
import { DIMENSIONS, normalizeWeights, generateSuggestions } from './analysis.js';

const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const std = a => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };

const METRIC_KEYS = ['stopNod', 'busyPerKm', 'pumpRatio', 'hesPerKm', 'hardPerKm', 'aggressiveTimeFrac',
  'msDose', 'vdv', 'macc', 'mjerk', 'wastedPerKm', 'cyclesPerKm', 'jLonP90', 'jLonRMS', 'latP95', 'exitLatency', 'accelSustain'];

// runs: [{ session, result, quality }]（同名司机的所有已分析记录）
export function buildProfile(driver, runs, weights) {
  const w = normalizeWeights(weights);
  const totalM = runs.reduce((s, r) => s + (r.quality.distance || 0), 0);
  const totalKm = totalM / 1000;
  const totalTime = runs.reduce((s, r) => s + (r.quality.duration || 0), 0);
  const scores = {};
  for (const d of DIMENSIONS) scores[d.key] = mean(runs.map(r => r.result.scores[d.key]));
  const overall = DIMENSIONS.reduce((s, d) => s + scores[d.key] * w[d.key], 0);

  const perRun = runs.map(r => ({
    id: r.session.id, startedAt: r.session.startedAt, km: (r.quality.distance || 0) / 1000,
    scores: r.result.scores,
    overall: DIMENSIONS.reduce((s, d) => s + r.result.scores[d.key] * w[d.key], 0),
  })).sort((a, b) => a.startedAt - b.startedAt);
  const consistencySD = std(perRun.map(p => p.overall));

  // 按里程加权的指标均值
  const metrics = {};
  for (const k of METRIC_KEYS) {
    let sw = 0, swv = 0;
    for (const r of runs) { const km = r.quality.distance || 0; const v = r.result.metrics[k]; if (isFinite(v)) { sw += km; swv += v * km; } }
    metrics[k] = sw > 0 ? swv / sw : mean(runs.map(r => r.result.metrics[k]).filter(isFinite));
  }
  metrics.km = totalKm;

  const evCount = {};
  for (const r of runs) for (const e of r.result.events) evCount[e.type] = (evCount[e.type] || 0) + 1;
  const eventsPerKm = {};
  for (const k in evCount) eventsPerKm[k] = totalKm > 0 ? evCount[k] / totalKm : 0;

  const suggestions = generateSuggestions({ scores, metrics });
  const best = perRun.reduce((a, b) => b.overall > a.overall ? b : a, perRun[0]);
  const worst = perRun.reduce((a, b) => b.overall < a.overall ? b : a, perRun[0]);

  return { driver, runs: runs.length, totalKm, totalTime, scores, overall, perRun, consistencySD, metrics, evCount, eventsPerKm, suggestions, best, worst };
}

export function compareProfiles(pa, pb) {
  const dims = DIMENSIONS.map(d => ({ d, a: pa.scores[d.key], b: pb.scores[d.key], w: pa.scores[d.key] >= pb.scores[d.key] ? 'A' : 'B' }));
  return {
    dims,
    winner: pa.overall >= pb.overall ? 'A' : 'B',
    margin: Math.abs(pa.overall - pb.overall),
    aWins: dims.filter(x => x.w === 'A').map(x => x.d.name),
    bWins: dims.filter(x => x.w === 'B').map(x => x.d.name),
  };
}
