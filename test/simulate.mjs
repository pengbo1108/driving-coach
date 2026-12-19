// ============================================================
// simulate.mjs — 合成数据仿真测试（生成逻辑见 gen.mjs）
// 三种驾驶风格 × 任意安装姿态，验证标定、五维排序、姿态不变性、距离对齐。
// 运行：node test/simulate.mjs
// ============================================================
import { analyzeSession, compareSessions, DIMENSIONS, DEFAULT_WEIGHTS, BumpMeter, generateSuggestions } from '../js/analysis.js';
import { drive, toSession, M1, M2, matVec, resetSeed } from './gen.mjs';

let failures = 0, checks = 0;
function check(name, cond, detail = '') {
  checks++;
  if (cond) console.log(`  ✔ ${name}${detail ? '  [' + detail + ']' : ''}`);
  else { failures++; console.error(`  ✘ ${name}  ${detail}`); }
}
const fmt = r => DIMENSIONS.map(d => `${d.name}=${r.result.scores[d.key].toFixed(1)}`).join(' ') + ` 总分=${r.result.overall.toFixed(1)}`;

console.log('生成仿真数据…');
resetSeed(42);
const sSmooth = toSession(drive('smooth'), M1, '张三', '测试路线', 1000);
const sJerky = toSession(drive('jerky'), M1, '李四', '测试路线', 2000);
const sHes = toSession(drive('hesitant'), M1, '王五', '测试路线', 3000);
const sSmoothM2 = toSession(drive('smooth'), M2, '张三', '测试路线', 4000);
console.log(`  样本量: smooth=${sSmooth.motion.length} jerky=${sJerky.motion.length} hesitant=${sHes.motion.length} (IMU 50Hz)`);

console.log('\n[1] 单条分析');
const rSmooth = analyzeSession(sSmooth), rJerky = analyzeSession(sJerky), rHes = analyzeSession(sHes), rM2 = analyzeSession(sSmoothM2);
for (const [n, r] of [['smooth', rSmooth], ['jerky', rJerky], ['hesitant', rHes], ['smooth@竖放', rM2]]) {
  if (r.error) { console.error(`  ${n} 分析失败: ${r.error}`); failures++; continue; }
  console.log(`  ${n.padEnd(10)} ${fmt(r)}  置信度=${r.quality.confidence} 前向置信=${r.quality.forwardConf.toFixed(2)}`);
}

console.log('\n[2] 前向轴标定（任意安装姿态）');
for (const [name, r, M] of [['斜放', rSmooth, M1], ['竖放', rM2, M2]]) {
  if (r.error) continue;
  const trueF = matVec(M, [1, 0, 0]);
  const cosA = Math.min(1, Math.max(-1, r.series.f.reduce((s, v, i) => s + v * trueF[i], 0)));
  const ang = Math.acos(cosA) * 180 / Math.PI;
  check(`${name} 前向轴误差 < 12°`, ang < 12, `实际 ${ang.toFixed(1)}°`);
}

console.log('\n[3] 维度排序');
if (!rSmooth.error && !rJerky.error && !rHes.error) {
  const S = rSmooth.result.scores, J = rJerky.result.scores, H = rHes.result.scores;
  // 维度正交性：舒适与干脆是不同轴。激进=果断但不舒适；犹豫=舒适但不果断。
  check('舒适: 激进最低', J.comfort < S.comfort && J.comfort < H.comfort, `激进${J.comfort.toFixed(1)} < 平顺${S.comfort.toFixed(1)}, 犹豫${H.comfort.toFixed(1)}`);
  check('干脆: 犹豫最低', H.crisp < S.crisp && H.crisp < J.crisp, `犹豫${H.crisp.toFixed(1)} < 平顺${S.crisp.toFixed(1)}, 激进${J.crisp.toFixed(1)}`);
  check('干脆: 平顺 > 犹豫', S.crisp > H.crisp, `${S.crisp.toFixed(1)} vs ${H.crisp.toFixed(1)}`);
  check('安全: 激进最低', J.safety < S.safety && J.safety < H.safety, `${J.safety.toFixed(1)} vs ${S.safety.toFixed(1)}, ${H.safety.toFixed(1)}`);
  check('效率: 平顺 > 激进', S.efficiency > J.efficiency, `${S.efficiency.toFixed(1)} vs ${J.efficiency.toFixed(1)}`);
  check('总分: 平顺 > 激进', rSmooth.result.overall > rJerky.result.overall, `${rSmooth.result.overall.toFixed(1)} vs ${rJerky.result.overall.toFixed(1)}`);
  check('舒适与干脆权衡: 犹豫更舒适但更不干脆', H.comfort > S.comfort && S.crisp > H.crisp, `舒适${H.comfort.toFixed(0)}>${S.comfort.toFixed(0)}, 干脆${S.crisp.toFixed(0)}>${H.crisp.toFixed(0)}`);
  check('激进司机有急刹/急加速事件', rJerky.result.events.some(e => e.type === '急刹') && rJerky.result.events.some(e => e.type === '急加速'));
  check('激进司机刹停点头被识别', rJerky.result.metrics.stopNod > 1.0, `stopNod=${rJerky.result.metrics.stopNod.toFixed(2)} m/s²`);
  check('平顺司机刹停点头小', rSmooth.result.metrics.stopNod < 1.1, `stopNod=${rSmooth.result.metrics.stopNod.toFixed(2)} m/s²`);
  check('犹豫司机油门反复多', rHes.result.metrics.busyPerKm > rSmooth.result.metrics.busyPerKm + 1, `${rHes.result.metrics.busyPerKm.toFixed(1)} vs ${rSmooth.result.metrics.busyPerKm.toFixed(1)} /km`);
}

console.log('\n[4] 安装姿态不变性（同一驾驶风格，两种姿态）');
if (!rSmooth.error && !rM2.error) {
  let maxDiff = 0;
  for (const d of DIMENSIONS) maxDiff = Math.max(maxDiff, Math.abs(rSmooth.result.scores[d.key] - rM2.result.scores[d.key]));
  check('各维度分差 < 6 分', maxDiff < 6, `最大差 ${maxDiff.toFixed(2)} 分`);
}

console.log('\n[5] 双记录对比（距离对齐 + 共同路段计分）');
const cmp = compareSessions(sSmooth, sJerky, DEFAULT_WEIGHTS, [sSmooth, sJerky, sHes, sSmoothM2]);
if (cmp.error) { console.error('  对比失败: ' + cmp.error); failures++; }
else {
  console.log(`  对齐偏移=${cmp.fairness.offsetM}m 重叠=${cmp.fairness.overlapPct.toFixed(0)}% 共同路段=${cmp.fairness.matchedKm.toFixed(2)}km 置信度=${cmp.fairness.confidence}`);
  console.log(`  A(张三) ${fmt({ result: cmp.A.result })}`);
  console.log(`  B(李四) ${fmt({ result: cmp.B.result })}`);
  console.log(`  分段胜负: A=${cmp.winsA} B=${cmp.winsB} / ${cmp.matched.length}`);
  check('路线重叠 > 70%', cmp.fairness.overlapPct > 70, `${cmp.fairness.overlapPct.toFixed(0)}%`);
  check('共同路段 > 1.5km', cmp.fairness.matchedKm > 1.5);
  check('对比总分 A > B', cmp.A.result.overall > cmp.B.result.overall);
  check('分段胜负 A 占优', cmp.winsA > cmp.winsB);
  check('跨记录一致性已计算（张三有2条）', cmp.fairness.crossA && cmp.fairness.crossA.runs >= 2);
}

console.log('\n[6] Z 轴颠簸度计（BumpMeter）');
{
  const calm = new BumpMeter(50);
  for (let i = 0; i < 120; i++) calm.push(0, 0.02);
  check('平稳路面颠簸度≈0', calm.value < 0.02, calm.value.toFixed(3));
  const rough = new BumpMeter(50);
  for (let i = 0; i < 250; i++) rough.push(0.5 * Math.sin(2 * Math.PI * 8 * i * 0.02), 0.02);
  check('颠簸路面颠簸度显著（≈0.35）', rough.value > 0.25 && rough.value < 0.45, rough.value.toFixed(3));
  check('颠簸度 > 平稳', rough.value > calm.value);
}

console.log('\n[7] 地理邻近聚焦（不同道路自动排除）');
{
  // 把 B 的 GPS 整体横移约 950m（远超阈值，且避免弯曲路线自我重叠）→ 不同道路，共同路段应趋零
  const sShift = { ...sJerky, id: 'shifted', gps: sJerky.gps.map(r => [r[0], r[1], r[2] + 0.01, r[3], r[4], r[5]]) };
  const cmpShift = compareSessions(sSmooth, sShift, DEFAULT_WEIGHTS, null);
  check('横移950m后共同路段趋零', cmpShift.matched.length < cmp.matched.length * 0.1, `${cmpShift.matched.length} vs ${cmp.matched.length}`);
  check('同路线共同路段仍充足', cmp.matched.length > 100, `${cmp.matched.length}`);
}

console.log('\n[8] ISO 2631 指标与改进建议');
{
  const mj = rJerky.result.metrics, ms = rSmooth.result.metrics;
  check('激进时间占比: 激进 > 平顺', mj.aggressiveTimeFrac > ms.aggressiveTimeFrac, `${(mj.aggressiveTimeFrac * 100).toFixed(1)}% vs ${(ms.aggressiveTimeFrac * 100).toFixed(1)}%`);
  check('VDV / 晕车剂量 / Wk 已计算', isFinite(mj.vdv) && isFinite(mj.msDose) && isFinite(mj.wkRMS));
  check('Macc / Mjerk 已计算', isFinite(mj.macc) && isFinite(mj.mjerk));
  const sugJ = generateSuggestions(rJerky.result), sugS = generateSuggestions(rSmooth.result);
  check('激进司机生成改进建议', sugJ.length > 0 && sugJ[0].tip.length > 0, `${sugJ.length}条`);
  check('平顺司机建议不激进司机多', sugS.length <= sugJ.length, `${sugS.length} vs ${sugJ.length}`);
}

console.log(`\n结果: ${checks - failures}/${checks} 通过`);
if (failures) { console.error(`${failures} 项失败`); process.exit(1); }
console.log('全部通过 ✔');
