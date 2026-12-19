// naming.js — 命名规则：基础名 + 「-年月日小时分钟」后缀；分组用基础名（去后缀）
// 时间戳格式 YYYYMMDDHHmm（年月日小时分钟）。后缀仅区分单次记录，画像/对比/趋势按基础名聚合。

export function formatTs(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}`;
}

// 用户输入基础名（留空用 fallback）+ 时间戳后缀
export function makeName(input, fallback, d = new Date()) {
  const base = (input || '').trim() || fallback;
  return `${base}-${formatTs(d)}`;
}

// 提取基础名：去掉尾部时间戳后缀（新格式 -YYYYMMDDHHmm；兼容旧格式 -MMDD-HHMMSS-mmm）
export function baseName(name) {
  return String(name || '')
    .replace(/-\d{12}$/, '')
    .replace(/-\d{4}-\d{6}-\d{3}$/, '');
}
