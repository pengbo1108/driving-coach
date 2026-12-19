// naming.js — 命名规则：司机名称不带时间戳；线路名 = 基础名 + 「-年月日-小时分钟」后缀
// 时间戳格式 YYYYMMDD-HHmm（如 20261220-0430）。后缀仅区分单次线路记录，画像/对比/趋势按基础名聚合。

export function formatTs(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

// 司机名称：原样使用（留空用 fallback），系统内不带时间戳
export function driverName(input, fallback = '司机') {
  return (input || '').trim() || fallback;
}

// 用户输入基础名（留空用 fallback）+ 时间戳后缀（用于线路名）
export function makeName(input, fallback, d = new Date()) {
  const base = (input || '').trim() || fallback;
  return `${base}-${formatTs(d)}`;
}

// 提取基础名：去掉尾部时间戳后缀（新格式 -YYYYMMDD-HHmm；兼容旧格式 -YYYYMMDDHHmm 与 -MMDD-HHMMSS-mmm）
export function baseName(name) {
  return String(name || '')
    .replace(/-\d{8}-\d{4}$/, '')
    .replace(/-\d{12}$/, '')
    .replace(/-\d{4}-\d{6}-\d{3}$/, '');
}

// 对比等场景的记录展示名：司机名 · 线路基础名 · 时间戳
export function recordLabel(session) {
  const driver = baseName(session?.driverBase || session?.driver || '司机');
  const route = baseName(session?.routeBase || session?.route || '线路');
  const ts = session?.startedAt != null ? formatTs(new Date(session.startedAt)) : '';
  return [driver, route, ts].filter(Boolean).join(' · ');
}
