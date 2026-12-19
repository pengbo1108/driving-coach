// github.js — 把记录数据同步到用户的私有 GitHub 仓库（浏览器直连 GitHub API）
// 设计：应用代码在公开 Pages（不含个人数据）；数据写入另一个私有仓库。
// 令牌（细粒度 PAT）仅存手机本地 localStorage，绝不进入公开代码。
// 上传用 Git Data API（blobs/trees/commits/ref），支持大文件（>1MB），避免 contents API 限制。

const API = 'https://api.github.com';

// ---------------- 纯工具（可在 Node 测试） ----------------
export function b64Encode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = ''; const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  return btoa(bin);
}
export function b64Decode(b64) {
  const bin = atob(String(b64).replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}
export function sessionPath(id) { return `sessions/${String(id).replace(/[^\p{L}\p{N}_.\-]/gu, '_')}.json`; }
export function validConfig(cfg) {
  return !!(cfg && cfg.owner && cfg.repo && cfg.token);
}
export function buildTreeBody(path, blobSha, baseTreeSha) {
  const entry = { path, mode: '100644', type: 'blob', sha: blobSha };
  return baseTreeSha ? { base_tree: baseTreeSha, tree: [entry] } : { tree: [entry] };
}

// ---------------- HTTP ----------------
function headers(cfg) {
  return {
    Authorization: `Bearer ${cfg.token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
  };
}
async function ghFetch(cfg, path, { method = 'GET', body } = {}) {
  const url = path.startsWith('http') ? path : API + path;
  let resp;
  try {
    resp = await fetch(url, { method, headers: headers(cfg), body: body ? JSON.stringify(body) : undefined });
  } catch (e) {
    throw new Error('网络请求失败（检查网络/CORS）：' + e.message);
  }
  const text = await resp.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!resp.ok) {
    const msg = (data && data.message) || resp.statusText;
    const err = new Error(friendlyError(resp.status, msg));
    err.status = resp.status; err.data = data;
    throw err;
  }
  return data;
}
function friendlyError(status, msg) {
  if (status === 401) return '令牌无效或已过期（401）';
  if (status === 403) return '权限不足或触发限流（403）：' + msg;
  if (status === 404) return '仓库/路径不存在（404）：检查用户名、仓库名、分支';
  if (status === 409) return '冲突（409）：远端已被其他设备更新';
  if (status === 422) return '请求被拒绝（422）：' + msg;
  return `GitHub 错误 ${status}：${msg}`;
}
const repoBase = cfg => `/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
const branchOf = cfg => cfg.branch || 'main';

// ---------------- 连接测试 ----------------
export async function testConnection(cfg) {
  if (!validConfig(cfg)) throw new Error('请先填写用户名、仓库名和令牌');
  const info = await ghFetch(cfg, repoBase(cfg));
  return {
    ok: true, name: info.full_name, private: info.private,
    canWrite: !!(info.permissions && (info.permissions.push || info.permissions.admin)),
    defaultBranch: info.default_branch,
  };
}

// ---------------- 上传单条记录（Git Data API，含冲突重试） ----------------
export async function uploadSession(session, cfg) {
  if (!validConfig(cfg)) throw new Error('未配置 GitHub 同步');
  const path = sessionPath(session.id);
  const content = b64Encode(JSON.stringify(session));
  const branch = branchOf(cfg);
  const base = repoBase(cfg);
  const blob = await ghFetch(cfg, `${base}/git/blobs`, { method: 'POST', body: { content, encoding: 'base64' } });

  for (let attempt = 0; attempt < 2; attempt++) {
    let ref = null;
    try { ref = await ghFetch(cfg, `${base}/git/ref/heads/${branch}`); }
    catch (e) { if (e.status !== 404) throw e; }

    if (!ref) {
      // 空仓库：无 base tree、无 parent，直接建 ref
      const tree = await ghFetch(cfg, `${base}/git/trees`, { method: 'POST', body: buildTreeBody(path, blob.sha, null) });
      const commit = await ghFetch(cfg, `${base}/git/commits`, { method: 'POST', body: { message: `记录 ${session.driver} ${session.route} (${session.id})`, tree: tree.sha } });
      await ghFetch(cfg, `${base}/git/refs`, { method: 'POST', body: { ref: `refs/heads/${branch}`, sha: commit.sha } });
      return { ok: true, created: true, path };
    }
    const headSha = ref.object.sha;
    const baseCommit = await ghFetch(cfg, `${base}/git/commits/${headSha}`);
    const tree = await ghFetch(cfg, `${base}/git/trees`, { method: 'POST', body: buildTreeBody(path, blob.sha, baseCommit.tree.sha) });
    const commit = await ghFetch(cfg, `${base}/git/commits`, { method: 'POST', body: { message: `更新记录 ${session.id}`, tree: tree.sha, parents: [headSha] } });
    try {
      await ghFetch(cfg, `${base}/git/refs/heads/${branch}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
      return { ok: true, path };
    } catch (e) {
      if ((e.status === 409 || e.status === 422) && attempt === 0) continue; // 远端前进 → 重读重试
      throw e;
    }
  }
  throw new Error('上传冲突，请重试');
}

// ---------------- 列出远端记录 ----------------
export async function listRemote(cfg) {
  if (!validConfig(cfg)) throw new Error('未配置 GitHub 同步');
  const branch = branchOf(cfg);
  let files;
  try { files = await ghFetch(cfg, `${repoBase(cfg)}/contents/sessions?ref=${encodeURIComponent(branch)}`); }
  catch (e) { if (e.status === 404) return []; throw e; }
  if (!Array.isArray(files)) return [];
  return files.filter(f => f.type === 'file' && f.name.endsWith('.json'))
    .map(f => ({ name: f.name, path: f.path, sha: f.sha, size: f.size }));
}

// ---------------- 拉取全部远端记录 ----------------
export async function pullAll(cfg, onProgress) {
  const files = await listRemote(cfg);
  const out = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    if (onProgress) onProgress(i + 1, files.length, f.name);
    // 用 blobs API（api.github.com 确定支持 CORS），避免 raw 域名 CORS 不确定性
    const blob = await ghFetch(cfg, `${repoBase(cfg)}/git/blobs/${f.sha}`);
    try {
      const session = JSON.parse(b64Decode(blob.content));
      if (session && session.id && Array.isArray(session.motion)) out.push(session);
    } catch { /* 跳过损坏文件 */ }
  }
  return out;
}

// ---------------- 删除远端记录 ----------------
export async function deleteRemote(cfg, id) {
  if (!validConfig(cfg)) throw new Error('未配置 GitHub 同步');
  const path = sessionPath(id);
  const branch = branchOf(cfg);
  let file;
  try { file = await ghFetch(cfg, `${repoBase(cfg)}/contents/${path}?ref=${encodeURIComponent(branch)}`); }
  catch (e) { if (e.status === 404) return { ok: true, absent: true }; throw e; }
  await ghFetch(cfg, `${repoBase(cfg)}/contents/${path}`, { method: 'DELETE', body: { message: `删除记录 ${id}`, sha: file.sha, branch } });
  return { ok: true };
}
