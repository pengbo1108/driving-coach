// github.mjs — GitHub 同步模块纯函数测试（无网络）
import { b64Encode, b64Decode, sessionPath, validConfig, buildTreeBody } from '../js/github.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { if (c) { pass++; console.log(`  ✔ ${n}${d ? ' [' + d + ']' : ''}`); } else { fail++; console.error(`  ✘ ${n} ${d}`); } };

console.log('[1] Base64 UTF-8 往返');
for (const s of ['hello', '司机-张三 路线-上班', JSON.stringify({ a: 1, b: '中文🚗' }), 'x'.repeat(200000)]) {
  const round = b64Decode(b64Encode(s));
  check(`往返一致 (len=${s.length})`, round === s);
}
check('编码结果为纯 ASCII base64', /^[A-Za-z0-9+/=]+$/.test(b64Encode('中文测试')));

console.log('[2] 路径与配置');
check('正常路径', sessionPath('张三-上班-1000') === 'sessions/张三-上班-1000.json');
check('非法字符被替换', sessionPath('a/b\\c:d*e') === 'sessions/a_b_c_d_e.json');
check('完整配置有效', validConfig({ owner: 'o', repo: 'r', token: 't' }));
check('缺令牌无效', !validConfig({ owner: 'o', repo: 'r' }));
check('空配置无效', !validConfig(null));

console.log('[3] 树体构造');
const t1 = buildTreeBody('sessions/x.json', 'blobsha', null);
check('空仓库无 base_tree', !('base_tree' in t1) && t1.tree[0].sha === 'blobsha' && t1.tree[0].mode === '100644');
const t2 = buildTreeBody('sessions/x.json', 'blobsha', 'basesha');
check('非空仓库带 base_tree', t2.base_tree === 'basesha' && t2.tree.length === 1);

console.log(`\n结果: ${pass}/${pass + fail} 通过`);
if (fail) process.exit(1);
console.log('GitHub 纯函数测试全部通过 ✔');
