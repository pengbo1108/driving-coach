// ui.js — 界面主控：记录 / 历史 / 对比报告 / 设置
import { analyzeSession, compareSessions, DIMENSIONS, DEFAULT_WEIGHTS, normalizeWeights, THRESHOLDS, GEO_TOL_M, BIN_M, generateSuggestions } from './analysis.js';
import { APP_VERSION, BUILD_DATE, APP_NAME } from './version.js';
import * as store from './store.js';
import * as github from './github.js';
import { makeDemoSessions, makeDemoTrend, makeDemoProfile } from './demo.js';
import { driverName, makeName, baseName, recordLabel } from './naming.js';
import { buildProfile, compareProfiles } from './profile.js';
import { Recorder, sensorSupport, requestMotionPermission } from './sensors.js';
import { drawRadar, drawHeatmap, drawSpeedProfile, drawLegend, drawGBall, drawRouteMap, drawTrend, DIM_COLORS, COLORS } from './charts.js';

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const state = {
  page: 'record',
  metas: [],
  selected: new Set(),
  profileSelected: new Set(),
  weights: { ...DEFAULT_WEIGHTS },
  gh: { owner: '', repo: '', token: '', branch: 'main', auto: true },
  recorder: null,
  recording: false,
  lastReport: null,
};

// 时间戳默认名（精确到毫秒，保证不重复）
function tsName(prefix) {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${prefix}-${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${ms}`;
}

// ---------------- 通用 ----------------
let toastTimer = null;
function toast(msg, ms = 2600) {
  const el = $('#toast');
  el.textContent = msg; el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}
function fmtTime(s) {
  s = Math.max(0, Math.round(s));
  const m = Math.floor(s / 60), ss = s % 60;
  return `${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}
function fmtDate(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function confBadge(c) {
  const name = { high: '高', medium: '中', low: '低' }[c] || '低';
  return `<span class="badge ${c}">置信${name}</span>`;
}

function showPage(name) {
  state.page = name;
  $$('.page').forEach(p => p.classList.toggle('active', p.id === `page-${name}`));
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.page === name));
  if (name === 'history') { refreshMeta().then(() => renderHistory()); }
  if (name === 'compare') { refreshMeta().then(() => renderComparePicker()); }
  if (name === 'trend') { refreshMeta().then(() => renderTrend()); }
  if (name === 'profile') { refreshMeta().then(() => renderProfile()); }
  if (name === 'settings') renderWeights();
  window.scrollTo(0, 0);
}

// ---------------- 记录 ----------------
function initRecord() {
  const sup = sensorSupport();
  const hints = [];
  if (!sup.secure) hints.push('⚠️ 当前非安全上下文（需 HTTPS 或在 Chrome 标记可信），GPS/传感器可能不可用，见 README。');
  if (!sup.motion) hints.push('⚠️ 此浏览器不支持运动传感器。');
  if (!sup.geo) hints.push('⚠️ 此浏览器不支持定位。');
  if (!sup.wakeLock) hints.push('提示：浏览器不支持自动常亮，请在系统设置里延长屏幕休眠。');
  $('#support-hint').innerHTML = hints.join('<br>') || '✅ 传感器就绪。记录时请保持屏幕常亮、页面在前台，手机固定不动。';

  $('#btn-start').addEventListener('click', startRecording);
  $('#btn-stop').addEventListener('click', stopRecording);
  $('#btn-again').addEventListener('click', () => {
    $('#record-result').classList.add('hidden');
    $('#record-setup').classList.remove('hidden');
    // 保留司机/线路输入；时间戳后缀在每次开始记录时重新生成
  });
  $('#btn-to-history').addEventListener('click', () => showPage('history'));
  bindHistoryCombo('#in-driver', '#btn-driver-history', '#driver-history-menu', 'driverBase');
  bindHistoryCombo('#in-route', '#btn-route-history', '#route-history-menu', 'routeBase');
  document.addEventListener('click', e => {
    if (!e.target.closest('.combo')) $$('.combo-menu').forEach(m => m.classList.add('hidden'));
  });
}

function bindHistoryCombo(inputSel, btnSel, menuSel, key) {
  const input = $(inputSel), btn = $(btnSel), menu = $(menuSel);
  if (!input || !btn || !menu) return;
  btn.addEventListener('click', () => {
    $$('.combo-menu').forEach(m => { if (m !== menu) m.classList.add('hidden'); });
    const vals = [...new Set(state.metas.map(m => m[key]).filter(Boolean))];
    menu.innerHTML = vals.length
      ? vals.map(v => `<div class="combo-item" data-value="${esc(v)}">${esc(v)}</div>`).join('')
      : '<div class="combo-empty">暂无历史记录</div>';
    menu.classList.toggle('hidden');
  });
  menu.addEventListener('click', e => {
    const item = e.target.closest('.combo-item');
    if (!item) return;
    input.value = item.dataset.value;
    menu.classList.add('hidden');
  });
}

async function startRecording() {
  const driverInput = $('#in-driver').value.trim();
  const routeInput = $('#in-route').value.trim();
  const note = $('#in-note').value.trim();
  if (!driverInput) { toast('请输入司机名称'); return; }
  if (!routeInput) { toast('请输入线路名称'); return; }
  const driverBase = driverName(driverInput, '司机');
  const routeBase = routeInput;
  const driver = driverBase;                      // 司机名称不带时间戳
  const route = makeName(routeInput, '线路');     // 线路名 = 线路名称 + -年月日-小时分钟
  const sup = sensorSupport();
  if (!sup.motion || !sup.geo) { toast('传感器不可用，无法记录'); return; }
  if (sup.needsPermission) {
    const p = await requestMotionPermission();
    if (p !== 'granted') { toast('未获得运动传感器授权'); return; }
  }
  // 记住司机/线路名称（下次预填，便于同司机/同线路多次记录）
  const s = store.loadSettings();
  s.lastDriverBase = driverBase; s.lastRouteBase = routeBase; store.saveSettings(s);

  $('#record-setup').classList.add('hidden');
  $('#record-result').classList.add('hidden');
  $('#record-live').classList.remove('hidden');
  $('#warn-mount').classList.add('hidden');
  $('#warn-hidden').classList.add('hidden');

  state.recorder = new Recorder(onLiveUpdate);
  state.recording = true;
  await state.recorder.start({ driver, route, driverBase, routeBase, note, startedAt: Date.now() });
  toast('开始记录：请先静止约 3 秒完成标定');
}

function onLiveUpdate(d) {
  $('#g-speed').textContent = Math.round(d.speedKmh);
  $('#g-x').textContent = d.aLat.toFixed(1);
  $('#g-y').textContent = d.aLon.toFixed(1);
  $('#g-z').textContent = (d.bump || 0).toFixed(2);
  const bp = Math.min(100, (d.bump || 0) / 0.8 * 100);
  $('#bump-fill').style.width = bp + '%';
  $('#bump-label').textContent = d.bump < 0.15 ? '平稳' : d.bump < 0.35 ? '轻微' : d.bump < 0.6 ? '明显' : '颠簸';
  drawGBall($('#gball'), { lon: d.aLon, lat: d.aLat, trail: d.trail || [] });
  $('#gball-note').classList.toggle('hidden', !d.provisional);
  $('#g-time').textContent = fmtTime(d.elapsed);
  $('#g-gps').textContent = d.gpsCount;
  $('#g-samples').textContent = d.motionCount;
  $('#g-events').textContent = d.events;

  const cs = $('#calib-state'), ct = $('#calib-tip'), cf = $('#calib-fill');
  if (d.state === 'static') {
    cs.textContent = '① 静止标定中'; cs.style.color = 'var(--warn)';
    ct.textContent = '请保持车辆静止，正在确定竖直方向…';
    cf.style.width = '33%';
  } else if (d.state === 'aligning') {
    cs.textContent = '② 方向标定中'; cs.style.color = 'var(--warn)';
    ct.textContent = '可以出发了。正常加减速几次，正在确定车头方向…';
    cf.style.width = `${33 + Math.min(60, d.forwardConf * 60)}%`;
  } else if (d.state === 'ready') {
    cs.textContent = '③ 标定完成 ✓'; cs.style.color = 'var(--ok)';
    ct.textContent = `方向置信度 ${(d.forwardConf * 100).toFixed(0)}% · 手机任意姿态均可，保持固定即可`;
    cf.style.width = '100%';
  }
  $('#warn-mount').classList.toggle('hidden', !d.mountWarned);
  $('#warn-hidden').classList.toggle('hidden', d.hiddenGaps === 0);
  const geoWarn = $('#warn-geo');
  if (d.geoError) { geoWarn.textContent = '⚠️ 定位错误：' + d.geoError; geoWarn.classList.remove('hidden'); }
  else geoWarn.classList.add('hidden');
  $('#event-flash').classList.toggle('hidden', !d.flash);
}

async function stopRecording() {
  if (!state.recorder) return;
  $('#btn-stop').disabled = true;
  toast('正在分析…', 4000);
  const session = await state.recorder.stop();
  state.recording = false;
  if (!session || session.motion.length < 100) {
    toast('数据太少，未保存'); $('#btn-stop').disabled = false;
    $('#record-live').classList.add('hidden'); $('#record-setup').classList.remove('hidden');
    return;
  }
  // 让 UI 先刷新再算
  await new Promise(r => setTimeout(r, 30));
  const r = analyzeSession(session, state.weights);
  if (r.error) {
    toast('分析失败：' + r.error); $('#btn-stop').disabled = false;
    return;
  }
  session.meta = {
    duration: r.quality.duration, distance: r.quality.distance,
    overall: r.result.overall, confidence: r.quality.confidence, scores: r.result.scores,
    driverBase: session.driverBase, routeBase: session.routeBase,
  };
  await store.putSession(session);
  $('#btn-stop').disabled = false;
  $('#record-live').classList.add('hidden');
  $('#record-result').classList.remove('hidden');
  renderMiniResult(session, r);
  await refreshMeta();
  if (state.gh.auto && github.validConfig(state.gh)) {
    toast('正在上传到 GitHub…', 5000);
    try {
      await github.uploadSession(session, state.gh);
      session.meta.uploaded = true;
      await store.putSession(session);
      toast('已保存到本地并上传 GitHub ☁');
    } catch (e) { toast('本地已存，上传失败：' + e.message, 4500); }
  } else {
    toast('已保存到本地');
  }
}

function renderMiniResult(session, r) {
  const scores = r.result.scores;
  const rows = DIMENSIONS.map(d =>
    `<div class="dim-row"><div class="dim-name">${d.name}</div>
     <div class="dim-bars"><div class="dim-bar a"><i style="width:${scores[d.key]}%"></i></div></div>
     <div class="dim-nums">${scores[d.key].toFixed(0)}</div></div>`).join('');
  $('#mini-result').innerHTML = `
    <div class="verdict"><div class="winner">${esc(baseName(session.driver))} · ${r.result.overall.toFixed(1)} 分</div>
    <div class="margin">${esc(session.route)} · ${(r.quality.distance / 1000).toFixed(2)} km · ${fmtTime(r.quality.duration)} ${confBadge(r.quality.confidence)}</div></div>
    ${rows}
    <div class="section-title">改进建议</div>
    ${generateSuggestions(r.result).map(s => `<div class="sug"><span class="sug-dim tag-a">${s.dim}</span><span>${esc(s.tip)}</span></div>`).join('')}
    <p class="hint">单条记录仅供自检；要评判谁更好，请在历史页再记一条同路线记录后对比。</p>`;
}

// ---------------- 历史 ----------------
async function refreshMeta() {
  state.metas = await store.getAllMeta();
  // datalist 与筛选用司机/线路名称（不含时间戳）
  const drivers = [...new Set(state.metas.map(m => m.driverBase))];
  const routes = [...new Set(state.metas.map(m => m.routeBase))];
  $('#driver-list').innerHTML = drivers.map(d => `<option value="${esc(d)}">`).join('');
  $('#route-list').innerHTML = routes.map(d => `<option value="${esc(d)}">`).join('');
  const fr = $('#filter-route'), fd = $('#filter-driver');
  const curR = fr.value, curD = fd.value;
  fr.innerHTML = '<option value="">路线</option>' + routes.map(r => `<option value="${esc(r)}">${esc(r)}</option>`).join('');
  fd.innerHTML = '<option value="">司机</option>' + drivers.map(d => `<option value="${esc(d)}">${esc(d)}</option>`).join('');
  fr.value = [...fr.options].some(o => o.value === curR) ? curR : '';
  fd.value = [...fd.options].some(o => o.value === curD) ? curD : '';
  renderComparePicker();
}

function renderComparePicker() {
  const sa = $('#compare-a'), sb = $('#compare-b');
  if (!sa || !sb) return;
  const curA = sa.value, curB = sb.value;
  const opts = '<option value="">请选择记录</option>' +
    state.metas.map(m => `<option value="${esc(m.id)}">${esc(recordLabel(m))}</option>`).join('');
  sa.innerHTML = opts; sb.innerHTML = opts;
  sa.value = state.metas.some(m => m.id === curA) ? curA : '';
  sb.value = state.metas.some(m => m.id === curB) ? curB : '';
}

function renderHistory() {
  const fr = $('#filter-route').value, fd = $('#filter-driver').value;
  let list = state.metas;
  if (fr) list = list.filter(m => (m.routeBase || '').startsWith(fr));
  if (fd) list = list.filter(m => m.driverBase === fd);
  const box = $('#session-list');
  if (!list.length) {
    box.innerHTML = '<div class="empty">还没有记录。去「记录」页开一圈吧。</div>';
    $('#btn-compare').classList.add('hidden');
    return;
  }
  box.innerHTML = list.map(m => {
    const sel = state.selected.has(m.id);
    return `<div class="session ${sel ? 'selected' : ''}" data-id="${esc(m.id)}">
      <div class="check">${sel ? '✓' : ''}</div>
      <div class="info">
        <div class="title">${esc(recordLabel(m))} ${confBadge(m.confidence)}</div>
        <div class="sub">${(m.distance / 1000).toFixed(2)}km · ${fmtTime(m.duration)}${m.note ? ' · 线路备注：' + esc(m.note) : ''}</div>
      </div>
      <div class="score">${m.overall != null ? m.overall.toFixed(0) : '—'}</div>
      <button class="del" data-del="${esc(m.id)}" title="删除">🗑</button>
    </div>`;
  }).join('');

  box.querySelectorAll('.session').forEach(el => {
    el.addEventListener('click', e => {
      if (e.target.closest('.del')) return;
      toggleSelect(el.dataset.id);
    });
  });
  box.querySelectorAll('.del').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const id = btn.dataset.del;
      if (!confirm('删除这条记录？')) return;
      await store.deleteSession(id);
      state.selected.delete(id);
      await refreshMeta(); renderHistory(); toast('已删除');
    });
  });
  updateCompareBtn();
}

function toggleSelect(id) {
  const m = state.metas.find(x => x.id === id);
  if (state.selected.has(id)) state.selected.delete(id);
  else {
    if (state.selected.size >= 2) { toast('最多选两条'); return; }
    // 同路线校验
    const others = [...state.selected].map(sid => state.metas.find(x => x.id === sid)).filter(Boolean);
    if (others.length && others[0].routeBase !== m.routeBase) { toast('请选择同一条路线的两条记录'); return; }
    state.selected.add(id);
  }
  renderHistory();
}

function updateCompareBtn() {
  const btn = $('#btn-compare');
  btn.classList.toggle('hidden', state.selected.size !== 2);
}

async function doCompare(idsArg) {
  const ids = Array.isArray(idsArg) ? idsArg : [...state.selected];
  if (ids.length !== 2) { toast('请选择两条记录'); return; }
  if (ids[0] === ids[1]) { toast('请选择两条不同的记录'); return; }
  const pairs = ids.map(id => state.metas.find(m => m.id === id));
  if (pairs.every(Boolean) && pairs[0].routeBase !== pairs[1].routeBase) { toast('请选择同一条线路的两条记录'); return; }
  state.selected = new Set(ids);
  const ca = $('#compare-a'), cb = $('#compare-b');
  if (ca && state.metas.some(m => m.id === ids[0])) ca.value = ids[0];
  if (cb && state.metas.some(m => m.id === ids[1])) cb.value = ids[1];
  toast('正在对齐路线并计算…', 4000);
  const [sa, sb] = await Promise.all([store.getSession(ids[0]), store.getSession(ids[1])]);
  if (!sa || !sb) { toast('记录读取失败'); return; }
  const all = await store.getAllSessions();
  await new Promise(r => setTimeout(r, 30));
  const report = compareSessions(sa, sb, state.weights, all);
  if (report.error) { toast(report.error); return; }
  state.lastReport = report;
  renderReport(report);
  showPage('compare');
}

function compareFromPicker() {
  const a = $('#compare-a').value, b = $('#compare-b').value;
  if (!a || !b) { toast('请选择两条记录'); return; }
  if (a === b) { toast('请选择两条不同的记录'); return; }
  doCompare([a, b]);
}

// ---------------- 对比报告 ----------------
let leafletMap = null;
function buildStreetMap(rp) {
  const el = $('#leafletmap');
  if (!el) return;
  if (leafletMap) { leafletMap.remove(); leafletMap = null; }
  if (!window.L) { // Leaflet 未加载 → 回退轨迹简图
    $('#map-street').classList.add('hidden');
    $('#map-simple').classList.add('active');
    el.classList.add('hidden'); $('#routemap').classList.remove('hidden');
    return;
  }
  const A = rp.A.series, B = rp.B.series;
  const pathOf = s => { const p = []; for (let i = 0; i < s.n; i++) if (s.valid[i] && isFinite(s.lat[i]) && isFinite(s.lon[i])) p.push([s.lat[i], s.lon[i]]); return p; };
  const pathA = pathOf(A), pathB = pathOf(B);
  if (pathA.length < 2 && pathB.length < 2) { el.innerHTML = '<div class="empty">无足够 GPS 轨迹</div>'; return; }
  leafletMap = L.map(el, { zoomControl: true, attributionControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© OpenStreetMap contributors',
  }).addTo(leafletMap);
  L.control.scale({ imperial: false }).addTo(leafletMap);
  if (pathA.length > 1) L.polyline(pathA, { color: COLORS.A, weight: 2, opacity: 0.45 }).addTo(leafletMap);
  if (pathB.length > 1) L.polyline(pathB, { color: COLORS.B, weight: 2, opacity: 0.45 }).addTo(leafletMap);
  // 共同路段加粗按胜负着色（沿 A 轨迹）
  const winByB = new Map(rp.matched.map(m => [m.b, m.winner]));
  const seg = new Map();
  for (let i = 0; i < A.n; i++) {
    if (!A.valid[i] || !isFinite(A.lat[i])) continue;
    const b = Math.floor(A.dist[i] / BIN_M);
    if (!winByB.has(b)) continue;
    if (!seg.has(b)) seg.set(b, []);
    seg.get(b).push([A.lat[i], A.lon[i]]);
  }
  for (const [b, pts] of seg) {
    if (pts.length < 2) continue;
    const wn = winByB.get(b);
    L.polyline(pts, { color: wn === 'A' ? COLORS.A : wn === 'B' ? COLORS.B : '#90a4ae', weight: 5, opacity: 0.9 }).addTo(leafletMap);
  }
  if (pathA.length) {
    L.circleMarker(pathA[0], { radius: 7, color: '#0d1b2a', weight: 2, fillColor: '#66bb6a', fillOpacity: 1 }).addTo(leafletMap).bindTooltip('起点');
    L.circleMarker(pathA[pathA.length - 1], { radius: 7, color: '#0d1b2a', weight: 2, fillColor: '#ef5350', fillOpacity: 1 }).addTo(leafletMap).bindTooltip('终点');
  }
  const bounds = L.latLngBounds(pathA.concat(pathB));
  leafletMap.fitBounds(bounds, { padding: [24, 24] });
  setTimeout(() => leafletMap && leafletMap.invalidateSize(), 120);
}

function renderReport(rp) {
  $('#compare-empty').classList.add('hidden');
  const box = $('#compare-report');
  box.classList.remove('hidden');
  const A = rp.A, B = rp.B;
  const nameA = recordLabel(A.session), nameB = recordLabel(B.session);
  const routeBaseA = baseName(A.session.routeBase || A.session.route);
  const sa = A.result.scores, sb = B.result.scores;
  const overallWinner = A.result.overall >= B.result.overall ? 'A' : 'B';
  const winName = overallWinner === 'A' ? nameA : nameB;
  const loseName = overallWinner === 'A' ? nameB : nameA;
  const margin = Math.abs(A.result.overall - B.result.overall);

  // 各维度胜者
  const dimWin = DIMENSIONS.map(d => ({ d, w: sa[d.key] >= sb[d.key] ? 'A' : 'B', a: sa[d.key], b: sb[d.key] }));
  const aWins = dimWin.filter(x => x.w === 'A').map(x => x.d.name);
  const bWins = dimWin.filter(x => x.w === 'B').map(x => x.d.name);
  const verdictShort = `🏆 ${esc(winName)} 综合更优`;
  let verdictDetail = `领先 ${margin.toFixed(1)} 分`;
  if (aWins.length) verdictDetail += ` · ${esc(nameA)} 赢 ${aWins.join('、')}`;
  if (bWins.length) verdictDetail += ` · ${esc(nameB)} 赢 ${bWins.join('、')}`;
  const chipsHtml = dimWin.map(({ d, w }) => `<span class="chip ${w === 'A' ? 'ca' : 'cb'}"><i></i>${d.name}</span>`).join('');

  const dimRows = dimWin.map(({ d, w, a, b }) => {
    const total = a + b || 1;
    const ap = a / total * 100, bp = 100 - ap;
    const delta = Math.abs(a - b).toFixed(0);
    return `
    <div class="dim-row">
      <div class="dim-name">${d.name}</div>
      <div class="tug">
        <div class="tug-a" style="width:${ap.toFixed(1)}%"><span>${a.toFixed(0)}</span></div>
        <div class="tug-b" style="width:${bp.toFixed(1)}%"><span>${b.toFixed(0)}</span></div>
      </div>
      <div class="dim-delta ${w === 'A' ? 'da' : 'db'}">+${delta}</div>
    </div>`;
  }).join('');

  const evTable = (res, tag) => {
    const evs = [...res.events].sort((x, y) => y.severity - x.severity).slice(0, 6);
    if (!evs.length) return '<p class="hint">无显著剧烈事件 👍</p>';
    return `<table class="event-table"><tr><th>类型</th><th>位置</th><th>强度</th><th>车速</th></tr>
      ${evs.map(e => `<tr><td class="${tag}">${e.type}</td><td>${(e.dist / 1000).toFixed(2)}km</td><td class="sev">${Math.abs(e.peak).toFixed(1)}</td><td>${e.speed.toFixed(0)}km/h</td></tr>`).join('')}</table>`;
  };
  const sugList = (res, tag) => generateSuggestions(res).map(s => `<div class="sug"><span class="sug-dim ${tag}">${s.dim}</span><span>${esc(s.tip)}</span></div>`).join('');
  const refRow = res => `Macc ${res.metrics.macc.toFixed(2)} · Mjerk ${res.metrics.mjerk.toFixed(2)} · VDV ${res.metrics.vdv.toFixed(2)} · 晕车剂量 ${res.metrics.msDose.toFixed(2)} · 激进占比 ${(res.metrics.aggressiveTimeFrac * 100).toFixed(1)}%`;

  const f = rp.fairness;
  const confName = { high: '高', medium: '中', low: '低' }[f.confidence];
  const fairnessHtml = `
    <div class="fairness">
      <div class="stat-grid">
        <div class="stat"><b>${f.overlapPct.toFixed(0)}%</b><span>路线重叠</span></div>
        <div class="stat"><b>${f.matchedKm.toFixed(2)}</b><span>共同 km</span></div>
        <div class="stat"><b><span class="tag-a">${rp.winsA}</span>:<span class="tag-b">${rp.winsB}</span></b><span>分段胜负</span></div>
        <div class="stat"><b>${confName}</b><span>置信度</span></div>
      </div>
      <div class="fair-note">起点对齐偏移 ${f.offsetM}m · 用时 A ${fmtTime(f.durationA)} / B ${fmtTime(f.durationB)} · 停车差异箱 ${f.stopBins} 个（红绿灯/拥堵已尽量剔除）</div>
      <div class="fair-note">${f.singleRun ? '⚠ 每位司机仅 1 条记录，建议各多跑几次取统计，单次对比受路况影响较大' : '✓ 已纳入多次记录的一致性'}</div>
      ${f.crossA ? `<div class="fair-note">${esc(nameA)} 跨 ${f.crossA.runs} 次记录总分波动 σ=${f.crossA.sd.toFixed(1)}</div>` : ''}
      ${f.crossB ? `<div class="fair-note">${esc(nameB)} 跨 ${f.crossB.runs} 次记录总分波动 σ=${f.crossB.sd.toFixed(1)}</div>` : ''}
    </div>`;

  box.innerHTML = `
    <div class="card report-hero">
      <div class="verdict">
        <div class="winner">${verdictShort}</div>
        <div class="margin">${verdictDetail}</div>
        <div class="chips">${chipsHtml}</div>
        <div class="route-line">${esc(routeBaseA)} · ${fmtDate(A.session.startedAt)}</div>
      </div>
      <div class="vs-cards">
        <div class="vs-card a ${overallWinner === 'A' ? 'win' : ''}">
          <div class="crown">${overallWinner === 'A' ? '👑' : ''}</div>
          <div class="name tag-a">${esc(nameA)}</div>
          <div class="total">${A.result.overall.toFixed(1)}</div>
          <div class="meta">${fmtDate(A.session.startedAt)} ${confBadge(A.quality.confidence)}</div>
        </div>
        <div class="vs-card b ${overallWinner === 'B' ? 'win' : ''}">
          <div class="crown">${overallWinner === 'B' ? '👑' : ''}</div>
          <div class="name tag-b">${esc(nameB)}</div>
          <div class="total">${B.result.overall.toFixed(1)}</div>
          <div class="meta">${fmtDate(B.session.startedAt)} ${confBadge(B.quality.confidence)}</div>
        </div>
      </div>
      <canvas id="radar"></canvas>
      <div class="legend" id="radar-legend"></div>
    </div>

    <div class="card">
      <div class="section-title">五维对比 <span class="st-sub">左蓝 ${esc(nameA)} · 右橙 ${esc(nameB)}</span></div>
      ${dimRows}
      <p class="hint">权重：${DIMENSIONS.map(d => `${d.name} ${(normalizeWeights(state.weights)[d.key] * 100).toFixed(0)}%`).join(' · ')}（设置页可调）</p>
    </div>

    <div class="card">
      <div class="section-title">路线轨迹对比 <span class="st-sub">共同路段加粗着色 · 偏离段淡化</span></div>
      <div class="map-toggle">
        <button class="btn active" id="map-street">街道底图</button>
        <button class="btn" id="map-simple">轨迹简图</button>
      </div>
      <div id="leafletmap"></div>
      <canvas id="routemap" class="hidden"></canvas>
      <div class="legend" id="route-legend"></div>
      <p class="hint">基于真实 GPS 轨迹叠加。只有两条轨迹地理上靠近的路段才计入对比（阈值 ${GEO_TOL_M}m），不同道路自动排除。街道底图需联网加载瓦片。</p>
    </div>

    <div class="card">
      <div class="section-title">分段热力图 <span class="st-sub">谁在该路段更平顺</span></div>
      <canvas id="heatmap"></canvas>
      <div class="legend" id="heat-legend"></div>
      <div class="section-title">速度-距离曲线 <span class="st-sub">按距离对齐</span></div>
      <canvas id="speedprofile"></canvas>
      <div class="legend" id="speed-legend"></div>
    </div>

    <div class="card">
      <div class="section-title">显著事件 <span class="st-sub">按强度前 6</span></div>
      <div class="ev-head"><span class="tag-a">${esc(nameA)}（${A.result.events.length} 个）</span></div>
      ${evTable(A.result, 'tag-a')}
      <div class="ev-head"><span class="tag-b">${esc(nameB)}（${B.result.events.length} 个）</span></div>
      ${evTable(B.result, 'tag-b')}
    </div>

    <div class="card">
      <div class="section-title">改进建议 <span class="st-sub">按优先级</span></div>
      <div class="ev-head"><span class="tag-a">${esc(nameA)}</span></div>
      ${sugList(A.result, 'tag-a')}
      <div class="ev-head"><span class="tag-b">${esc(nameB)}</span></div>
      ${sugList(B.result, 'tag-b')}
    </div>

    <div class="card">
      <div class="section-title">参考指标 <span class="st-sub">ISO 2631 / TU Delft</span></div>
      <div class="ref-metrics">
        <div><span class="tag-a">${esc(nameA)}</span><p>${refRow(A.result)}</p></div>
        <div><span class="tag-b">${esc(nameB)}</span><p>${refRow(B.result)}</p></div>
      </div>
      <p class="hint">Macc/Mjerk：平均绝对加速度/加加速度；VDV：振动剂量（四次方，对冲击敏感）；晕车剂量：0.1–0.5Hz 水平低频分量；激进占比：|纵向|&gt;0.3g 或 |横向|&gt;0.35g 的时间比例。</p>
    </div>

    <div class="card">
      <div class="section-title">公平性与置信度</div>
      ${fairnessHtml}
    </div>

    <div class="report-actions">
      <button class="btn" id="btn-back-hist">返回历史</button>
      <button class="btn primary" id="btn-recompare">重新对比</button>
    </div>`;

  requestAnimationFrame(() => {
    const labels = DIMENSIONS.map(d => d.name);
    drawRadar($('#radar'), labels, [
      { name: nameA, color: COLORS.A, values: DIMENSIONS.map(d => sa[d.key]) },
      { name: nameB, color: COLORS.B, values: DIMENSIONS.map(d => sb[d.key]) },
    ]);
    drawLegend($('#radar-legend'), [{ name: nameA, color: COLORS.A }, { name: nameB, color: COLORS.B }]);
    drawRouteMap($('#routemap'), { seriesA: A.series, seriesB: B.series, matched: rp.matched, off: rp.off });
    drawLegend($('#route-legend'), [{ name: nameA + ' 更优', color: COLORS.A }, { name: nameB + ' 更优', color: COLORS.B }, { name: '相当', color: '#90a4ae' }]);
    drawHeatmap($('#heatmap'), rp.matched);
    drawLegend($('#heat-legend'), [{ name: nameA + ' 更优', color: COLORS.A }, { name: nameB + ' 更优', color: COLORS.B }, { name: '相当', color: COLORS.tie }]);
    drawSpeedProfile($('#speedprofile'), A.series, B.series, rp.off);
    drawLegend($('#speed-legend'), [{ name: nameA, color: COLORS.A }, { name: nameB, color: COLORS.B }]);
    buildStreetMap(rp);
  });

  // 底图切换：街道 / 轨迹简图
  const showStreet = () => {
    $('#map-street').classList.add('active'); $('#map-simple').classList.remove('active');
    $('#leafletmap').classList.remove('hidden'); $('#routemap').classList.add('hidden');
    if (leafletMap) setTimeout(() => leafletMap.invalidateSize(), 60); else buildStreetMap(rp);
  };
  const showSimple = () => {
    $('#map-simple').classList.add('active'); $('#map-street').classList.remove('active');
    $('#routemap').classList.remove('hidden'); $('#leafletmap').classList.add('hidden');
    drawRouteMap($('#routemap'), { seriesA: A.series, seriesB: B.series, matched: rp.matched, off: rp.off });
  };
  $('#map-street').addEventListener('click', showStreet);
  $('#map-simple').addEventListener('click', showSimple);
  if (!window.L) showSimple();

  $('#btn-back-hist').addEventListener('click', () => showPage('history'));
  $('#btn-recompare').addEventListener('click', compareFromPicker);
}

// ---------------- 演示数据 / 趋势 ----------------
async function clearDemoSessions() {
  const all = await store.getAllSessions();
  const demos = all.filter(s => s.demo);
  for (const s of demos) await store.deleteSession(s.id);
  state.selected.clear();
  state.profileSelected.clear();
  analysisCache.clear();
  return demos.length;
}

async function purgeLegacyDemo() {
  const all = await store.getAllSessions();
  let n = 0;
  for (const s of all) {
    if (s.demo && (/^demo-/.test(s.id) || !/-\d{8}-\d{4}$/.test(s.route || ''))) {
      await store.deleteSession(s.id);
      n++;
    }
  }
  if (n) { state.selected.clear(); state.profileSelected.clear(); analysisCache.clear(); }
  return n;
}

async function doDemoCompare() {
  toast('正在生成演示数据…', 5000);
  await new Promise(r => setTimeout(r, 40));
  await clearDemoSessions();
  const [a, b] = makeDemoSessions();
  for (const s of [a, b]) {
    const r = analyzeSession(s, state.weights);
    if (r.error) { toast('演示生成失败：' + r.error); return; }
    s.meta = { duration: r.quality.duration, distance: r.quality.distance, overall: r.result.overall, confidence: r.quality.confidence, scores: r.result.scores, driverBase: s.driverBase, routeBase: s.routeBase };
    await store.putSession(s);
  }
  await refreshMeta();
  state.selected = new Set([a.id, b.id]);
  if ($('#compare-a')) $('#compare-a').value = a.id;
  if ($('#compare-b')) $('#compare-b').value = b.id;
  const report = compareSessions(a, b, state.weights, [a, b]);
  if (report.error) { toast(report.error); return; }
  state.lastReport = report;
  renderReport(report);
  showPage('compare');
  toast('演示对比已生成（可在设置页清除演示数据）', 3500);
}

async function doDemoTrend() {
  toast('正在生成趋势演示数据…', 5000);
  await new Promise(r => setTimeout(r, 40));
  await clearDemoSessions();
  const sessions = makeDemoTrend();
  for (const s of sessions) {
    const r = analyzeSession(s, state.weights);
    if (r.error) continue;
    s.meta = { duration: r.quality.duration, distance: r.quality.distance, overall: r.result.overall, confidence: r.quality.confidence, scores: r.result.scores, driverBase: s.driverBase, routeBase: s.routeBase };
    await store.putSession(s);
  }
  analysisCache.clear();
  await refreshMeta();
  renderTrend();
  toast(`趋势演示数据已载入（${sessions.length} 次记录）`, 3500);
}

async function renderTrend() {
  const metas = state.metas;
  const groups = new Map();
  for (const m of metas) {
    const k = m.driverBase + '||' + m.routeBase;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(m);
  }
  const entries = [...groups.entries()].filter(([, arr]) => arr.length >= 2);
  const box = $('#trend-list');
  if (!entries.length) {
    box.innerHTML = '<div class="card"><div class="empty">同一司机、同一线路至少 2 条记录才能看趋势。<br>可点上方「载入趋势演示数据」体验。</div></div>';
    return;
  }
  const w = normalizeWeights(state.weights);
  const chartData = [];
  box.innerHTML = entries.map(([k, arr], gi) => {
    arr.sort((a, b) => a.startedAt - b.startedAt);
    const points = arr.map(s => {
      const sc = s.scores || {};
      const overall = DIMENSIONS.reduce((t, d) => t + (sc[d.key] || 0) * w[d.key], 0);
      return { label: fmtDate(s.startedAt), scores: sc, overall };
    });
    chartData.push({ gi, points });
    const latest = points[points.length - 1].overall;
    const first = points[0].overall;
    const delta = latest - first;
    return `<div class="card">
      <div class="trend-head"><span class="t">${esc(arr[0].driverBase)} · ${esc(arr[0].routeBase)}</span><span class="trend-latest">${latest.toFixed(1)}</span></div>
      <div class="trend-sub">${arr.length} 次记录 · 较首次 ${delta >= 0 ? '+' : ''}${delta.toFixed(1)} 分 · 最新 ${fmtDate(arr[arr.length - 1].startedAt)}</div>
      <canvas id="trend-${gi}"></canvas>
      <div class="legend" id="trend-legend-${gi}"></div>
    </div>`;
  }).join('');
  requestAnimationFrame(() => {
    for (const { gi, points } of chartData) {
      drawTrend($('#trend-' + gi), points);
      drawLegend($('#trend-legend-' + gi), [{ name: '总分', color: '#e0e6ed' }, ...DIMENSIONS.map(d => ({ name: d.name, color: DIM_COLORS[d.key] }))]);
    }
  });
}

async function clearDemo() {
  const all = await store.getAllSessions();
  const demos = all.filter(s => s.demo);
  if (!demos.length) { toast('没有演示数据'); return; }
  if (!confirm(`清除 ${demos.length} 条演示数据？`)) return;
  for (const s of demos) await store.deleteSession(s.id);
  state.selected.clear();
  await refreshMeta();
  if (state.page === 'trend') renderTrend();
  if (state.page === 'history') renderHistory();
  toast(`已清除 ${demos.length} 条演示数据`);
}

// ---------------- 司机画像 ----------------
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const analysisCache = new Map();
async function analyzeDriverSessions(driverBase) {
  const all = await store.getAllSessions();
  const sessions = all.filter(s => baseName(s.driverBase || s.driver) === baseName(driverBase));
  const runs = [];
  for (const s of sessions) {
    let r = analysisCache.get(s.id);
    if (!r) { r = analyzeSession(s, state.weights); if (!r.error) analysisCache.set(s.id, r); }
    if (r && !r.error) runs.push({ session: s, result: r.result, quality: r.quality });
  }
  return runs;
}

async function renderProfile() {
  const groups = new Map();
  for (const m of state.metas) { const k = m.driverBase; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const entries = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const box = $('#profile-list');
  $('#btn-profile-compare').classList.toggle('hidden', state.profileSelected.size !== 2);
  if (!entries.length) { box.innerHTML = '<div class="card"><div class="empty">还没有记录。载入演示数据或先去记录。</div></div>'; $('#profile-detail').innerHTML = ''; return; }
  const w = normalizeWeights(state.weights);
  box.innerHTML = entries.map(([driver, arr]) => {
    const totalKm = arr.reduce((s, m) => s + (m.distance || 0), 0) / 1000;
    const avg = DIMENSIONS.reduce((s, d) => s + mean(arr.map(m => (m.scores?.[d.key] || 0))) * w[d.key], 0);
    const sel = state.profileSelected.has(driver);
    return `<div class="card profile-card ${sel ? 'selected' : ''}">
      <div class="profile-head">
        <label class="check-line"><input type="checkbox" class="pf-check" data-driver="${esc(driver)}" ${sel ? 'checked' : ''}/> <span class="pf-name">${esc(driver)}</span></label>
        <span class="trend-latest">${avg.toFixed(1)}</span>
      </div>
      <div class="trend-sub">${arr.length} 次记录 · ${totalKm.toFixed(1)} km</div>
      <button class="btn small pf-view" data-driver="${esc(driver)}">查看画像</button>
    </div>`;
  }).join('');
  box.querySelectorAll('.pf-view').forEach(b => b.addEventListener('click', () => renderProfileDetail(b.dataset.driver)));
  box.querySelectorAll('.pf-check').forEach(c => c.addEventListener('change', () => {
    const d = c.dataset.driver;
    if (c.checked) {
      if (state.profileSelected.size >= 2) { toast('最多选两位司机'); c.checked = false; return; }
      state.profileSelected.add(d);
    } else state.profileSelected.delete(d);
    $('#btn-profile-compare').classList.toggle('hidden', state.profileSelected.size !== 2);
    c.closest('.profile-card').classList.toggle('selected', c.checked);
  }));
}

async function renderProfileDetail(driver) {
  const box = $('#profile-detail');
  box.innerHTML = '<div class="card"><div class="empty">分析中…</div></div>';
  const runs = await analyzeDriverSessions(driver);
  if (!runs.length) { box.innerHTML = '<div class="card"><div class="empty">无可用记录</div></div>'; return; }
  const p = buildProfile(driver, runs, state.weights);
  const dimRows = DIMENSIONS.map(d => `<div class="dim-row"><div class="dim-name">${d.name}</div><div class="dim-bars"><div class="dim-bar a"><i style="width:${p.scores[d.key]}%"></i></div></div><div class="dim-nums">${p.scores[d.key].toFixed(0)}</div></div>`).join('');
  const evRows = Object.keys(p.evCount).map(k => `<tr><td>${k}</td><td>${p.evCount[k]}</td><td>${p.eventsPerKm[k].toFixed(2)}</td></tr>`).join('') || '<tr><td colspan="3">无显著事件 👍</td></tr>';
  box.innerHTML = `<div class="card">
    <div class="verdict"><div class="winner">👤 ${esc(driver)}</div><div class="margin">${p.runs} 次记录 · ${p.totalKm.toFixed(1)} km · ${fmtTime(p.totalTime)} · 总分波动 σ=${p.consistencySD.toFixed(1)}</div></div>
    <div class="vs-cards"><div class="vs-card a"><div class="name">平均总分</div><div class="total">${p.overall.toFixed(1)}</div><div class="meta">最佳 ${p.best.overall.toFixed(1)} / 最低 ${p.worst.overall.toFixed(1)}</div></div></div>
    <canvas id="pf-radar"></canvas>
    <div class="section-title">五维平均</div>${dimRows}
    <div class="section-title">事件统计（累计 / 每公里）</div>
    <table class="event-table"><tr><th>类型</th><th>次数</th><th>每km</th></tr>${evRows}</table>
    <div class="section-title">改进建议</div>${p.suggestions.map(s => `<div class="sug"><span class="sug-dim tag-a">${s.dim}</span><span>${esc(s.tip)}</span></div>`).join('')}
    <div class="section-title">历次总分趋势</div><canvas id="pf-trend"></canvas>
  </div>`;
  requestAnimationFrame(() => {
    drawRadar($('#pf-radar'), DIMENSIONS.map(d => d.name), [{ name: driver, color: COLORS.A, values: DIMENSIONS.map(d => p.scores[d.key]) }]);
    drawTrend($('#pf-trend'), p.perRun.map(r => ({ label: fmtDate(r.startedAt), scores: r.scores, overall: r.overall })));
  });
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function renderProfileCompare() {
  const [da, db] = [...state.profileSelected];
  const box = $('#profile-detail');
  box.innerHTML = '<div class="card"><div class="empty">分析中…</div></div>';
  const [ra, rb] = await Promise.all([analyzeDriverSessions(da), analyzeDriverSessions(db)]);
  if (!ra.length || !rb.length) { toast('所选司机需有记录'); return; }
  const pa = buildProfile(da, ra, state.weights), pb = buildProfile(db, rb, state.weights);
  const cmp = compareProfiles(pa, pb);
  const winName = cmp.winner === 'A' ? da : db;
  const tug = cmp.dims.map(({ d, w, a, b }) => {
    const ap = a / (a + b || 1) * 100, delta = Math.abs(a - b).toFixed(0);
    return `<div class="dim-row"><div class="dim-name">${d.name}</div><div class="tug"><div class="tug-a" style="width:${ap.toFixed(1)}%"><span>${a.toFixed(0)}</span></div><div class="tug-b" style="width:${(100 - ap).toFixed(1)}%"><span>${b.toFixed(0)}</span></div></div><div class="dim-delta ${w === 'A' ? 'da' : 'db'}">+${delta}</div></div>`;
  }).join('');
  const sug = p => p.suggestions.map(s => `<div class="sug"><span class="sug-dim ${p === pa ? 'tag-a' : 'tag-b'}">${s.dim}</span><span>${esc(s.tip)}</span></div>`).join('');
  box.innerHTML = `<div class="card">
    <div class="verdict"><div class="winner">🏆 ${esc(winName)} 画像综合更优</div><div class="margin">领先 ${cmp.margin.toFixed(1)} 分 · ${esc(da)} ${pa.runs}次 vs ${esc(db)} ${pb.runs}次</div></div>
    <div class="vs-cards">
      <div class="vs-card a ${cmp.winner === 'A' ? 'win' : ''}"><div class="name tag-a">${esc(da)}</div><div class="total">${pa.overall.toFixed(1)}</div><div class="meta">${pa.totalKm.toFixed(1)}km · σ${pa.consistencySD.toFixed(1)}</div></div>
      <div class="vs-card b ${cmp.winner === 'B' ? 'win' : ''}"><div class="name tag-b">${esc(db)}</div><div class="total">${pb.overall.toFixed(1)}</div><div class="meta">${pb.totalKm.toFixed(1)}km · σ${pb.consistencySD.toFixed(1)}</div></div>
    </div>
    <canvas id="pfc-radar"></canvas><div class="legend" id="pfc-legend"></div>
    <div class="section-title">五维平均对比 <span class="st-sub">左蓝 ${esc(da)} · 右橙 ${esc(db)}</span></div>${tug}
    <div class="section-title">改进建议</div>
    <div class="ev-head"><span class="tag-a">${esc(da)}</span></div>${sug(pa)}
    <div class="ev-head"><span class="tag-b">${esc(db)}</span></div>${sug(pb)}
  </div>`;
  requestAnimationFrame(() => {
    drawRadar($('#pfc-radar'), DIMENSIONS.map(d => d.name), [
      { name: da, color: COLORS.A, values: DIMENSIONS.map(d => pa.scores[d.key]) },
      { name: db, color: COLORS.B, values: DIMENSIONS.map(d => pb.scores[d.key]) },
    ]);
    drawLegend($('#pfc-legend'), [{ name: da, color: COLORS.A }, { name: db, color: COLORS.B }]);
  });
  box.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function doDemoProfile() {
  toast('正在生成画像演示数据…', 6000);
  await new Promise(r => setTimeout(r, 40));
  await clearDemoSessions();
  const sessions = makeDemoProfile();
  for (const s of sessions) {
    const r = analyzeSession(s, state.weights);
    if (r.error) continue;
    s.meta = { duration: r.quality.duration, distance: r.quality.distance, overall: r.result.overall, confidence: r.quality.confidence, scores: r.result.scores, driverBase: s.driverBase, routeBase: s.routeBase };
    await store.putSession(s);
  }
  analysisCache.clear();
  await refreshMeta();
  renderProfile();
  $('#profile-detail').innerHTML = '';
  const counts = {};
  for (const s of sessions) counts[s.driverBase] = (counts[s.driverBase] || 0) + 1;
  toast(`画像演示数据已载入（${Object.entries(counts).map(([k, v]) => `${k} ${v} 次`).join(' / ')}）`, 4000);
}

// ---------------- 设置 ----------------
function renderWeights() {
  const w = normalizeWeights(state.weights);
  $('#weight-sliders').innerHTML = DIMENSIONS.map(d => `
    <div class="weight-row">
      <div class="weight-head"><span>${d.name} <span style="color:var(--muted);font-size:11px">${d.desc}</span></span><span class="pct" id="pct-${d.key}">${(w[d.key] * 100).toFixed(0)}%</span></div>
      <input type="range" min="0" max="50" step="1" value="${state.weights[d.key]}" data-w="${d.key}" />
    </div>`).join('');
  $$('#weight-sliders input[type=range]').forEach(inp => {
    inp.addEventListener('input', () => {
      state.weights[inp.dataset.w] = +inp.value;
      const nw = normalizeWeights(state.weights);
      DIMENSIONS.forEach(d => { const el = $(`#pct-${d.key}`); if (el) el.textContent = (nw[d.key] * 100).toFixed(0) + '%'; });
      const s = store.loadSettings(); s.weights = state.weights; store.saveSettings(s);
    });
  });
}

function initSettings() {
  $('#btn-reset-weights').addEventListener('click', () => {
    state.weights = { ...DEFAULT_WEIGHTS };
    const s = store.loadSettings(); s.weights = state.weights; store.saveSettings(s);
    renderWeights(); toast('已恢复默认权重');
  });
  $('#btn-export2').addEventListener('click', doExport);
  $('#btn-clear').addEventListener('click', async () => {
    if (!confirm('确定清空全部记录？此操作不可恢复，建议先导出备份。')) return;
    await store.clearAll(); state.selected.clear(); await refreshMeta(); toast('已清空');
  });
  $('#about-text').innerHTML = `
    <p><b>版本：</b>v${APP_VERSION}（构建 ${BUILD_DATE}）。页面底部始终显示当前加载版本；若与最新版不符，请彻底关闭页面重开以刷新缓存。</p>
    <p><b>原理：</b>融合 GPS（1Hz 速度/位置）与加速度计+陀螺仪（约 50Hz）。用重力向量定“上”方向、用加速度与速度变化率的相关性定“车头”方向，因此<b>手机斜放/竖放/平放均可</b>，无需特定姿态，但记录中请勿移动手机。</p>
    <p><b>五维：</b>舒适（jerk 与刹停点头）、干脆（油门反复/点刹/出弯果断）、平稳安全（急刹急加速急弯）、效率（无谓加减速）、一致性（段间与多次记录波动）。</p>
    <p><b>公平对比：</b>两条记录按沿路线累计距离对齐（10m 分箱），只在共同行驶路段计分，红绿灯停车段尽量剔除。路况差异仍会影响结果，建议每位司机同路线多跑几次。</p>
    <p><b>阈值：</b>急刹 &lt; ${THRESHOLDS.hardBrake} m/s²，急加速 &gt; ${THRESHOLDS.hardAccel} m/s²，急弯 &gt; ${THRESHOLDS.hardLat} m/s²。</p>
    <p><b>隐私：</b>全部数据仅存本机浏览器，不上传。本工具用于驾驶风格自评与对比，非专业安全鉴定。</p>`;
}

// ---------------- 导出/导入 ----------------
async function doExport() {
  try {
    const json = await store.exportAll();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `driving-coach-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已导出 JSON 备份');
  } catch (e) { toast('导出失败：' + e.message); }
}

function initHistoryTools() {
  $('#btn-export').addEventListener('click', doExport);
  $('#btn-import').addEventListener('click', () => $('#file-import').click());
  $('#file-import').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const n = await store.importAll(text, { merge: true });
      await refreshMeta(); renderHistory(); toast(`已导入 ${n} 条记录`);
    } catch (err) { toast('导入失败：' + err.message); }
    e.target.value = '';
  });
  $('#filter-route').addEventListener('change', renderHistory);
  $('#filter-driver').addEventListener('change', renderHistory);
  $('#btn-compare').addEventListener('click', () => doCompare());
  $('#btn-compare-run').addEventListener('click', compareFromPicker);
}

// ---------------- GitHub 同步 ----------------
function ghCfgFromFields() {
  return {
    owner: $('#gh-owner').value.trim(),
    repo: $('#gh-repo').value.trim(),
    token: $('#gh-token').value.trim(),
    branch: $('#gh-branch').value.trim() || 'main',
    auto: $('#gh-auto').checked,
  };
}
function loadGhFields() {
  const s = store.loadSettings();
  if (s.gh) state.gh = { ...state.gh, ...s.gh };
  $('#gh-owner').value = state.gh.owner || '';
  $('#gh-repo').value = state.gh.repo || '';
  $('#gh-token').value = state.gh.token || '';
  $('#gh-branch').value = state.gh.branch || 'main';
  $('#gh-auto').checked = state.gh.auto !== false;
}
function setGhStatus(msg, cls) {
  const el = $('#gh-status'); el.textContent = msg; el.className = 'hint ' + (cls || '');
}
function initGitHub() {
  loadGhFields();
  $('#btn-gh-save').addEventListener('click', () => {
    state.gh = ghCfgFromFields();
    const s = store.loadSettings(); s.gh = state.gh; store.saveSettings(s);
    setGhStatus('配置已保存（令牌仅存本机）', 'ok'); toast('GitHub 配置已保存');
  });
  $('#btn-gh-test').addEventListener('click', async () => {
    const cfg = ghCfgFromFields();
    setGhStatus('测试中…');
    try {
      const info = await github.testConnection(cfg);
      state.gh = cfg; const s = store.loadSettings(); s.gh = cfg; store.saveSettings(s);
      setGhStatus(`✓ 连接成功：${info.name}（${info.private ? '私有' : '公开'}）${info.canWrite ? '可写' : '⚠ 无写权限'}`, 'ok');
    } catch (e) { setGhStatus('✗ ' + e.message, 'err'); }
  });
  $('#btn-pull').addEventListener('click', doPull);
}
async function doPull() {
  if (!github.validConfig(state.gh)) { toast('请先在设置页配置 GitHub 同步'); showPage('settings'); return; }
  toast('正在从 GitHub 拉取…', 8000);
  try {
    const sessions = await github.pullAll(state.gh, (i, n) => toast(`拉取中 ${i}/${n}…`, 8000));
    const existing = new Set((await store.getAllMeta()).map(m => m.id));
    let added = 0;
    for (const s of sessions) if (!existing.has(s.id)) { await store.putSession(s); added++; }
    await refreshMeta(); renderHistory();
    toast(`拉取完成：远端 ${sessions.length} 条，新增 ${added} 条`, 4000);
  } catch (e) { toast('拉取失败：' + e.message, 4500); }
}

// ---------------- 启动 ----------------
async function init() {
  const s = store.loadSettings();
  if (s.weights) state.weights = { ...DEFAULT_WEIGHTS, ...s.weights };
  $('#in-driver').value = s.lastDriverBase || '';        // 默认显示上次司机名称
  $('#in-route').value = s.lastRouteBase || '';          // 默认显示上次线路名称
  $('#version-stamp').textContent = `v${APP_VERSION} · ${BUILD_DATE}`;
  document.title = APP_NAME;

  $$('.tab').forEach(t => t.addEventListener('click', () => showPage(t.dataset.page)));
  initRecord();
  initHistoryTools();
  initSettings();
  initGitHub();
  $('#btn-demo-compare').addEventListener('click', doDemoCompare);
  $('#btn-demo-trend').addEventListener('click', doDemoTrend);
  $('#btn-demo-profile').addEventListener('click', doDemoProfile);
  $('#btn-profile-compare').addEventListener('click', renderProfileCompare);
  $('#btn-clear-demo').addEventListener('click', clearDemo);
  await purgeLegacyDemo();
  await refreshMeta();
  // 无上次输入记录时，用最近一条记录的司机/线路名称作为默认值
  if (!$('#in-driver').value && state.metas.length) $('#in-driver').value = state.metas[0].driverBase;
  if (!$('#in-route').value && state.metas.length) $('#in-route').value = state.metas[0].routeBase;

  // Service Worker（仅安全上下文注册；module 类型以便缓存名跟随版本源）
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js', { type: 'module' }).catch(() => {});
  }
}

init().catch(e => { console.error(e); toast('初始化失败：' + e.message); });
