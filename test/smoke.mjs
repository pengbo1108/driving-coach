// smoke.mjs — 浏览器级集成冒烟测试（jsdom + fake-indexeddb）
// 加载真实 index.html 与 ui.js，注入两条仿真记录，走通：历史渲染→选择→对比报告→设置。
// 运行：node test/smoke.mjs
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { drive, toSession, M1, resetSeed } from './gen.mjs';
import { analyzeSession, compareSessions, DEFAULT_WEIGHTS } from '../js/analysis.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'http://localhost:8080/', pretendToBeVisual: true });
const { window } = dom;

// ---- 全局环境 ----
const g = globalThis;
const def = (k, v) => Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
def('window', window); def('document', window.document); def('navigator', window.navigator);
def('localStorage', window.localStorage);
// 不覆盖 global performance：Node 原生 performance 可用，避免 jsdom Performance 自递归
g.requestAnimationFrame = window.requestAnimationFrame.bind(window);
g.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
g.URL = window.URL; g.Blob = window.Blob; g.HTMLElement = window.HTMLElement;
g.Element = window.Element; g.Node = window.Node; g.HTMLCanvasElement = window.HTMLCanvasElement;
g.confirm = () => true; g.alert = () => {};
window.confirm = () => true; window.alert = () => {};
window.scrollTo = () => {};
window.Element.prototype.scrollIntoView = function () {};
def('indexedDB', indexedDB); window.indexedDB = indexedDB; def('IDBKeyRange', IDBKeyRange); window.IDBKeyRange = IDBKeyRange;

// ---- Canvas 桩（jsdom 无 canvas 实现）----
function ctxStub() {
  const target = {
    measureText: () => ({ width: 10 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    getImageData: () => ({ data: [] }),
  };
  return new Proxy(target, {
    get(t, p) { if (p in t) return t[p]; return () => {}; },
    set(t, p, v) { t[p] = v; return true; },
  });
}
window.HTMLCanvasElement.prototype.getContext = function () { return ctxStub(); };

// ---- 传感器/定位桩 ----
window.DeviceMotionEvent = function () {};
let geoSuccess = null;
Object.defineProperty(window.navigator, 'geolocation', {
  value: { watchPosition: (ok) => { geoSuccess = ok; return 1; }, clearWatch: () => {}, getCurrentPosition: () => {} }, configurable: true,
});
Object.defineProperty(window.navigator, 'wakeLock', { value: { request: async () => ({ release: async () => {} }) }, configurable: true });
window.isSecureContext = true;

// ---- 捕获错误 ----
const errors = [];
window.addEventListener('error', e => errors.push(e.message));
const origErr = console.error;
console.error = (...a) => { errors.push(a.join(' ')); origErr(...a); };

let pass = 0, fail = 0;
const check = (name, cond, detail = '') => {
  if (cond) { pass++; console.log(`  ✔ ${name}${detail ? ' [' + detail + ']' : ''}`); }
  else { fail++; console.error(`  ✘ ${name} ${detail}`); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitUntil = async (fn, timeout = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(100); }
  return false;
};
const $ = s => window.document.querySelector(s);

// ---- 启动 UI ----
await import('../js/ui.js');
await sleep(120); // init 异步 refreshMeta

console.log('[1] 初始化');
check('页面加载且记录页激活', $('#page-record').classList.contains('active'));
check('底部导航 6 个 tab', window.document.querySelectorAll('.tab').length === 6);
check('支持提示已渲染', $('#support-hint').textContent.length > 0);
check('品牌名为驾驶风格评估', $('.brand').textContent === '驾驶风格评估', $('.brand').textContent);
check('品牌无小汽车图标', !$('.brand').textContent.includes('🚗'));
check('底部版本号已渲染', /^v\d+\.\d+\.\d+/.test($('#version-stamp').textContent), $('#version-stamp').textContent);
check('司机名称输入默认为空', $('#in-driver').value === '');
check('线路名称输入默认为空', $('#in-route').value === '');
check('线路备注输入存在', !!$('#in-note'));
check('司机/线路历史下拉按钮存在', !!$('#btn-driver-history') && !!$('#btn-route-history'));
check('GitHub 配置字段齐全', !!$('#gh-owner') && !!$('#gh-repo') && !!$('#gh-token') && !!$('#gh-branch') && !!$('#gh-auto'));
check('拉取按钮存在', !!$('#btn-pull'));
check('演示对比按钮存在', !!$('#btn-demo-compare'));
check('趋势页签存在', !!$('.tab[data-page="trend"]'));
check('画像页签存在', !!$('.tab[data-page="profile"]'));

console.log('[2] 注入两条同路线仿真记录');
resetSeed(42);
const store = await import('../js/store.js');
const sA = toSession(drive('smooth'), M1, '张三', '上班路线', 1000);
const sB = toSession(drive('jerky'), M1, '李四', '上班路线', 2000);
for (const s of [sA, sB]) {
  const r = analyzeSession(s);
  s.meta = { duration: r.quality.duration, distance: r.quality.distance, overall: r.result.overall, confidence: r.quality.confidence, scores: r.result.scores };
  await store.putSession(s);
}
const metas = await store.getAllMeta();
check('两条记录已入库', metas.length === 2, `实际 ${metas.length}`);

console.log('[3] 历史页渲染与选择');
$('.tab[data-page="history"]').click();
await sleep(60);
check('历史页激活', $('#page-history').classList.contains('active'));
let items = window.document.querySelectorAll('#session-list .session');
check('渲染 2 条记录卡片', items.length === 2, `实际 ${items.length}`);
const histTitles = [...window.document.querySelectorAll('#session-list .title')].map(el => el.textContent);
check('历史记录标题=司机名+线路名+新时间戳', histTitles.length === 2 && histTitles.every(t => t.includes('上班路线') && /\d{8}-\d{4}/.test(t)) && histTitles.some(t => t.includes('张三')) && histTitles.some(t => t.includes('李四')), histTitles.join(' | '));
check('路线下拉默认项名称为路线', $('#filter-route').options[0].textContent === '路线', $('#filter-route').options[0].textContent);
check('司机下拉默认项名称为司机', $('#filter-driver').options[0].textContent === '司机', $('#filter-driver').options[0].textContent);
check('路线下拉选项不带时间戳', [...$('#filter-route').options].slice(1).every(o => !/-\d{8}-\d{4}$/.test(o.textContent)));
$('#filter-route').value = '上班';
$('#filter-route').dispatchEvent(new window.Event('change', { bubbles: true }));
await sleep(20);
check('选择路线前缀显示所有相关记录', window.document.querySelectorAll('#session-list .session').length === 2, `实际 ${window.document.querySelectorAll('#session-list .session').length}`);
$('#filter-route').value = '';
$('#filter-route').dispatchEvent(new window.Event('change', { bubbles: true }));
await sleep(20);
items = window.document.querySelectorAll('#session-list .session');
items[0].click(); await sleep(20);
items[1].click(); await sleep(20);
check('选中 2 条', window.document.querySelectorAll('#session-list .session.selected').length === 2);
check('对比按钮出现', !$('#btn-compare').classList.contains('hidden'));

console.log('[4] 对比报告渲染');
check('对比页有两条记录选择框', !!$('#compare-a') && !!$('#compare-b'));
const cmpOpts = [...$('#compare-a').options].slice(1).map(o => o.textContent);
check('对比页记录选项=司机名+线路名+时间戳', cmpOpts.length === 2 && cmpOpts.every(t => t.includes('上班路线') && /\d{8}-\d{4}/.test(t)), cmpOpts.join(' | '));
$('#btn-compare').click();
await sleep(250);
check('对比页激活', $('#page-compare').classList.contains('active'));
check('报告容器可见', !$('#compare-report').classList.contains('hidden'));
const report = $('#compare-report');
check('含雷达图 canvas', !!report.querySelector('#radar'));
check('含轨迹地图 canvas', !!report.querySelector('#routemap'));
check('含热力图 canvas', !!report.querySelector('#heatmap'));
check('含速度曲线 canvas', !!report.querySelector('#speedprofile'));
check('含五维得分行', report.querySelectorAll('.dim-row').length === 5, `实际 ${report.querySelectorAll('.dim-row').length}`);
check('含公平性面板', !!report.querySelector('.fairness'));
check('含改进建议', report.textContent.includes('改进建议'));
check('含参考指标', report.textContent.includes('参考指标'));
check('含结论文本', report.querySelector('.verdict .winner').textContent.includes('综合更优'));
const cardNames = [...report.querySelectorAll('.vs-card .name')].map(el => el.textContent);
check('对比记录名=司机名+线路名+时间戳', cardNames.length === 2 && cardNames.every(n => n.includes('上班路线') && /\d{8}-\d{4}/.test(n)) && cardNames.some(n => n.includes('张三')) && cardNames.some(n => n.includes('李四')), cardNames.join(' | '));
check('含事件表或无事件提示', report.querySelectorAll('.event-table').length >= 1 || report.textContent.includes('无显著'));
check('雷达图例已绘制', report.querySelector('#radar-legend').children.length === 2);
$('#compare-a').value = metas[1].id; $('#compare-b').value = metas[0].id;
$('#btn-recompare').click();
await sleep(350);
check('对比页下拉选择两条记录可生成对比报告', !$('#compare-report').classList.contains('hidden') && $('#compare-report').querySelectorAll('.vs-card').length === 2);

console.log('[5] 设置页');
$('.tab[data-page="settings"]').click();
await sleep(40);
check('设置页激活', $('#page-settings').classList.contains('active'));
check('5 个权重滑块', window.document.querySelectorAll('#weight-sliders input[type=range]').length === 5);
check('关于文本已渲染', $('#about-text').textContent.includes('重力向量'));
// 调整权重
const slider = window.document.querySelector('#weight-sliders input[data-w="comfort"]');
slider.value = 50; slider.dispatchEvent(new window.Event('input', { bubbles: true }));
await sleep(20);
check('权重百分比更新', $('#pct-comfort').textContent !== '30%');

console.log('[6] 记录链路（回放传感器事件 → 结束 → 分析 → 入库）');
// 用可控时钟回放真实格式的 devicemotion / GPS 事件
let clock = 0;
def('performance', { now: () => clock, timeOrigin: 0 });
resetSeed(7);
const short = toSession(drive('smooth'), M1, '王五', '下班路线', 9000);
const mRows = short.motion.filter(r => r[0] <= 9000);
const gRows = short.gps.filter(r => r[0] <= 9000);
const events = [
  ...mRows.map(r => ({ t: r[0], kind: 'm', r })),
  ...gRows.map(r => ({ t: r[0], kind: 'g', r })),
].sort((a, b) => a.t - b.t);

$('.tab[data-page="record"]').click(); await sleep(30);
$('#btn-driver-history').click(); await sleep(10);
const drvItems = [...window.document.querySelectorAll('#driver-history-menu .combo-item')];
check('司机右侧下拉显示历史司机项', drvItems.length === 2 && drvItems.some(i => i.textContent === '张三') && drvItems.some(i => i.textContent === '李四'), drvItems.map(i => i.textContent).join('/'));
drvItems.find(i => i.textContent === '张三').click(); await sleep(10);
check('点击历史司机项填入输入框', $('#in-driver').value === '张三');
$('#btn-route-history').click(); await sleep(10);
const rtItems = [...window.document.querySelectorAll('#route-history-menu .combo-item')];
check('线路右侧下拉显示历史线路项', rtItems.length === 1 && rtItems[0].textContent === '上班路线', rtItems.map(i => i.textContent).join('/'));
rtItems[0].click(); await sleep(10);
check('点击历史线路项填入输入框', $('#in-route').value === '上班路线');
$('#in-driver').value = ''; $('#in-route').value = ''; $('#in-note').value = '';
$('#btn-start').click(); await sleep(30);
check('未填司机名称不能开始记录', $('#record-live').classList.contains('hidden'));
$('#in-driver').value = '王五'; $('#btn-start').click(); await sleep(30);
check('未填线路名称不能开始记录', $('#record-live').classList.contains('hidden'));
$('#in-route').value = '下班路线'; $('#in-note').value = '';
$('#btn-start').click(); await sleep(60);
check('不填线路备注也可以开始记录', !$('#record-live').classList.contains('hidden'));
check('记录页进入实时状态', !$('#record-live').classList.contains('hidden'));
check('G 值球 canvas 存在', !!$('#gball'));
check('X/Y/Z 读数元素存在', !!$('#g-x') && !!$('#g-y') && !!$('#g-z'));
check('定位回调已注册', typeof geoSuccess === 'function');

for (const ev of events) {
  clock = ev.t;
  if (ev.kind === 'm') {
    const r = ev.r;
    const e = new window.Event('devicemotion');
    e.accelerationIncludingGravity = { x: r[1], y: r[2], z: r[3] };
    e.rotationRate = { beta: r[4], gamma: r[5], alpha: r[6] };
    e.interval = 20;
    window.dispatchEvent(e);
  } else {
    const r = ev.r;
    geoSuccess({ coords: { latitude: r[1], longitude: r[2], speed: r[3], heading: r[4], accuracy: r[5] } });
  }
}
await sleep(40);
check('实时速度已更新', +$('#g-speed').textContent >= 0);
check('样本计数 > 100', +$('#g-samples').textContent > 100, $('#g-samples').textContent);
$('#btn-stop').click();
await sleep(200);
check('分析完成显示结果页', !$('#record-result').classList.contains('hidden'));
check('迷你结果含总分', $('#mini-result').textContent.includes('分'));
const metas2 = await store.getAllMeta();
check('新记录已入库（共3条）', metas2.length === 3, `实际 ${metas2.length}`);
check('新记录司机正确', metas2.some(m => m.driverBase === '王五' && m.routeBase === '下班路线'));
check('新记录司机名不带时间戳', metas2.some(m => m.driverBase === '王五' && m.driver === '王五'));
check('未填线路备注时新记录备注为空', metas2.some(m => m.driverBase === '王五' && m.note === ''));
check('新记录线路名带新时间戳后缀', metas2.some(m => m.routeBase === '下班路线' && /^下班路线-\d{8}-\d{4}$/.test(m.route)));
const routeOpts = [...$('#filter-route').options].slice(1).map(o => o.textContent);
check('筛选路线选项不含时间戳', routeOpts.includes('下班路线') && routeOpts.every(t => !/-\d{8}-\d{4}$/.test(t)), routeOpts.join('/'));
const saved = JSON.parse(window.localStorage.getItem('driving-coach-settings') || '{}');
check('记录后保存上次司机/线路输入', saved.lastDriverBase === '王五' && saved.lastRouteBase === '下班路线');

console.log('[7] 演示数据与趋势');
{
  const { makeDemoSessions, makeDemoTrend } = await import('../js/demo.js');
  const [da, db] = makeDemoSessions();
  check('演示记录样本充足', da.motion.length > 1000 && db.motion.length > 1000, `${da.motion.length}/${db.motion.length}`);
  const dr = compareSessions(da, db, DEFAULT_WEIGHTS, [da, db]);
  check('演示对比有效且有共同路段', !dr.error && dr.matched.length > 50, dr.error || `${dr.matched.length}段`);
  const trend = makeDemoTrend();
  check('趋势演示5条同司机同线路', trend.length === 5 && trend.every(s => s.driver === trend[0].driver && s.routeBase === trend[0].routeBase && /-\d{8}-\d{4}$/.test(s.route)) && new Set(trend.map(s => s.route)).size === 5);
  $('.tab[data-page="trend"]').click(); await sleep(60);
  check('趋势页激活', $('#page-trend').classList.contains('active'));
  $('#btn-demo-trend').click();
  const trendDone = await waitUntil(async () => {
    const ds = (await store.getAllSessions()).filter(s => s.demo);
    return ds.length === 5 && ds.every(s => s.driverBase === '演示·平顺' && s.routeBase === '演示路线' && /-\d{8}-\d{4}$/.test(s.route)) && window.document.querySelectorAll('#trend-list canvas').length >= 1;
  }, 10000);
  check('趋势演示按最新记录构成生成并渲染', trendDone);
}

console.log('[8] 画像页');
{
  $('.tab[data-page="profile"]').click(); await sleep(60);
  check('画像页激活', $('#page-profile').classList.contains('active'));
  $('#btn-demo-profile').click();
  const profDone = await waitUntil(async () => {
    const ds = (await store.getAllSessions()).filter(s => s.demo);
    return ds.length === 7 && window.document.querySelectorAll('#profile-list .profile-card').length >= 2;
  }, 12000);
  check('画像演示载入前清除旧演示数据并生成7条', profDone);
  const demoNow = (await store.getAllSessions()).filter(s => s.demo);
  const demoCounts = {};
  for (const s of demoNow) demoCounts[s.driverBase] = (demoCounts[s.driverBase] || 0) + 1;
  check('画像演示按最新构成生成（平顺4/激进3）', demoCounts['演示·平顺'] === 4 && demoCounts['演示·激进'] === 3 && demoNow.every(s => /-\d{8}-\d{4}$/.test(s.route)), JSON.stringify(demoCounts));
  const cards = window.document.querySelectorAll('#profile-list .profile-card');
  check('画像列表渲染司机卡片', cards.length >= 2, `${cards.length}`);
  const pfNames = [...cards].map(c => c.querySelector('.pf-name').textContent);
  check('画像按不同司机去重显示', new Set(pfNames).size === pfNames.length, pfNames.join('/'));
  check('画像司机名不带时间戳', pfNames.every(n => !/-\d{8}-\d{4}$/.test(n)));
  const viewBtn = window.document.querySelector('#profile-list .pf-view');
  if (viewBtn) { viewBtn.click(); await sleep(1500); }
  check('单人画像详情渲染', $('#profile-detail').textContent.includes('平均总分'));
}

console.log('[9] 运行时错误');
check('无未捕获错误', errors.length === 0, errors.slice(0, 3).join(' | '));

console.log(`\n结果: ${pass}/${pass + fail} 通过`);
if (fail) { console.error(`${fail} 项失败`); process.exit(1); }
console.log('冒烟测试全部通过 ✔');
process.exit(0);
