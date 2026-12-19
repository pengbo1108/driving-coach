// profile.mjs — 命名规则 + 司机画像聚合纯函数测试
import { formatTs, driverName, makeName, baseName, recordLabel } from '../js/naming.js';
import { buildProfile, compareProfiles } from '../js/profile.js';
import { analyzeSession, DIMENSIONS, DEFAULT_WEIGHTS } from '../js/analysis.js';
import { makeDemoSessions, makeDemoTrend, makeDemoProfile } from '../js/demo.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { if (c) { pass++; console.log(`  ✔ ${n}${d ? ' [' + d + ']' : ''}`); } else { fail++; console.error(`  ✘ ${n} ${d}`); } };
const D = new Date(2026, 11, 20, 4, 30); // 2026-12-20 04:30

console.log('[1] 命名规则');
check('时间戳=年月日-小时分钟', formatTs(D) === '20261220-0430', formatTs(D));
check('司机名称不带时间戳', driverName('张三', '司机') === '张三');
check('司机留空用默认名称', driverName('  ', '司机') === '司机');
check('线路输入基础名+后缀', makeName('张三', '司机', D) === '张三-20261220-0430');
check('留空用默认司机', makeName('', '司机', D) === '司机-20261220-0430');
check('空白用默认线路', makeName('   ', '线路', D) === '线路-20261220-0430');
check('提取基础名(新格式)', baseName('张三-20261220-0430') === '张三');
check('提取基础名(默认)', baseName('司机-20261220-0430') === '司机');
check('无后缀不变', baseName('演示·平顺') === '演示·平顺');
check('兼容旧12位格式', baseName('张三-202612200440') === '张三');
check('兼容旧格式', baseName('司机-1220-000627-386') === '司机');
check('对比记录名=司机·线路·时间戳', recordLabel({ driverBase: '张三', routeBase: '上班路线', startedAt: D.getTime() }) === '张三 · 上班路线 · 20261220-0430', recordLabel({ driverBase: '张三', routeBase: '上班路线', startedAt: D.getTime() }));
check('对比记录名兼容旧时间戳后缀', recordLabel({ driver: '张三-202612200440', route: '上班路线-202612200440', startedAt: D.getTime() }) === '张三 · 上班路线 · 20261220-0430');

console.log('[2] 画像聚合');
const sessions = [...makeDemoSessions(), ...makeDemoTrend()];
const byDriver = {};
for (const s of sessions) {
  const r = analyzeSession(s, DEFAULT_WEIGHTS);
  if (r.error) continue;
  const k = s.driverBase;
  (byDriver[k] = byDriver[k] || []).push({ session: s, result: r.result, quality: r.quality });
}
const pa = buildProfile('演示·平顺', byDriver['演示·平顺'], DEFAULT_WEIGHTS);
const pb = buildProfile('演示·激进', byDriver['演示·激进'], DEFAULT_WEIGHTS);
check('平顺画像含6次记录', pa.runs === 6, `${pa.runs}`);
check('画像总里程>0', pa.totalKm > 0, `${pa.totalKm.toFixed(1)}km`);
check('五维平均齐全', DIMENSIONS.every(d => isFinite(pa.scores[d.key])));
check('平均总分有限', isFinite(pa.overall), pa.overall.toFixed(1));
check('历次按时间排序', pa.perRun.every((p, i) => i === 0 || p.startedAt >= pa.perRun[i - 1].startedAt));
check('最佳>=最低', pa.best.overall >= pa.worst.overall);
check('画像有改进建议', Array.isArray(pa.suggestions) && pa.suggestions.length > 0);
check('事件每公里率有限', Object.values(pa.eventsPerKm).every(isFinite));

console.log('[3] 多司机画像对比');
const cmp = compareProfiles(pa, pb);
check('对比含5维', cmp.dims.length === 5);
check('有综合胜者', cmp.winner === 'A' || cmp.winner === 'B');
check('分差>=0', cmp.margin >= 0);
check('平顺画像总分>激进', pa.overall > pb.overall, `${pa.overall.toFixed(1)} vs ${pb.overall.toFixed(1)}`);

console.log('[4] 演示数据构成');
const dCompare = makeDemoSessions();
const dTrend = makeDemoTrend();
const dProfile = makeDemoProfile();
const dAll = [...dCompare, ...dTrend, ...dProfile];
check('演示司机名称不带时间戳', dAll.every(s => s.driver === s.driverBase && !/\d{8}-\d{4}$/.test(s.driver)));
check('演示线路名=线路名+新时间戳', dAll.every(s => new RegExp('^' + s.routeBase + '-\\d{8}-\\d{4}$').test(s.route)));
check('演示记录id=司机+线路+时间戳', dAll.every(s => s.id === `${s.driver}-${s.route}-${s.startedAt}`));
check('演示记录带线路备注', dAll.every(s => s.note && s.note.includes('演示数据')));
check('趋势演示同司机同线路5次', dTrend.length === 5 && dTrend.every(s => s.driverBase === dTrend[0].driverBase && s.routeBase === dTrend[0].routeBase) && new Set(dTrend.map(s => s.route)).size === 5);
const profCounts = {};
for (const s of dProfile) profCounts[s.driverBase] = (profCounts[s.driverBase] || 0) + 1;
check('画像演示按两个司机生成', profCounts['演示·平顺'] === 4 && profCounts['演示·激进'] === 3, JSON.stringify(profCounts));
check('画像演示同一司机含多条线路', new Set(dProfile.filter(s => s.driverBase === '演示·平顺').map(s => s.routeBase)).size === 2);

console.log(`\n结果: ${pass}/${pass + fail} 通过`);
if (fail) process.exit(1);
console.log('命名与画像测试全部通过 ✔');
