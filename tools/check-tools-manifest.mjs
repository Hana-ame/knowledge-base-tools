#!/usr/bin/env node
// check-tools-manifest.mjs — 第 18 道门：README 的 tools/ 清单与实际脚本一致
//
// 为什么需要这道门：README:57-59 用三行文字描述 tools/ 目录（门禁 N 个 + 诊断工具 + 业务脚本）。
// 这个描述是**手写维护**的，新增脚本后极易忘记更新——2026-12-15 实测：
// README 写「收尾自检门 15 个」，实际已加到 17 道；随后又发现 kb-node-validator 被
// 归在「诊断工具」但它在自检段是正式一道检查。
//
// 判据（三档，全部可机检）：
//   E1 实际脚本未在 README 出现任何一次        —— 新增脚本必须登记
//   E2 README 提到的脚本实际不存在            —— 删除脚本必须清登记
//   E3 README:57 的门禁计数 ≠ 该行括号内条目数 —— 计数与清单必须自洽
//
// 不做的事：不校验「哪个脚本算门禁」——那是判断，脚本只管登记完整性与计数自洽。
//
// 退出码：0 = 一致；1 = 有 E1/E2/E3；2 = 参数不合法

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const TOOLS = path.join(ROOT, 'tools');
const readmePath = path.join(ROOT, 'README.md');

if (!fs.existsSync(readmePath)) { console.error('✗ 找不到 README.md'); process.exit(2); }
const readme = fs.readFileSync(readmePath, 'utf8');
const rlines = readme.split('\n');

// 实际脚本（排除 selftest 辅助目录、__pycache__）
const actual = fs.readdirSync(TOOLS)
  .filter((f) => /\.(mjs|sh|py)$/.test(f))
  .filter((f) => fs.statSync(path.join(TOOLS, f)).isFile())
  .sort();

// README 里出现的脚本名：两种形态都收
//   a) 带路径 tools/xxx.mjs
//   b) tools/ 树描述里的裸名（无扩展名）
const mentioned = new Set();
for (const m of readme.matchAll(/tools\/([A-Za-z0-9._-]+\.(?:mjs|sh|py))/g)) mentioned.add(m[1]);
const bareMentioned = new Set();
for (let i = 0; i < rlines.length; i++) {
  if (!/tools\//.test(rlines[i]) && !/^\s+#/.test(rlines[i])) continue;
  for (const m of rlines[i].matchAll(/([A-Za-z0-9._-]+)(?= \/|）|，|,)/g)) bareMentioned.add(m[1]);
}
const bareOf = (f) => f.replace(/\.(mjs|sh|py)$/, '');
const isMentioned = (f) => mentioned.has(f) || bareMentioned.has(bareOf(f));

// E1
const missing = actual.filter((f) => !isMentioned(f));
// E2
const ghost = [...mentioned].filter((f) => !actual.includes(f));
// E3：找「收尾自检门 N 个（...）」那一行
let e3 = null;
const gateLine = rlines.find((l) => /收尾自检门 \d+ 个/.test(l));
if (gateLine) {
  const num = Number(/收尾自检门 (\d+) 个/.exec(gateLine)[1]);
  const inner = /（([^）]+)）/.exec(gateLine);
  const listed = inner ? inner[1].split(' / ').map((s) => s.trim()).filter(Boolean) : [];
  if (num !== listed.length) e3 = { claimed: num, listed: listed.length };
}

console.log('tools/ 清单一致性检查');
console.log('实际脚本: ' + actual.length + ' | README 已登记: ' + (actual.length - missing.length));
console.log('E1 实际有但 README 未登记: ' + missing.length);
console.log('E2 README 登记但实际不存在: ' + ghost.length);
console.log('E3 门禁计数与清单不符: ' + (e3 ? 1 : 0));

if (missing.length) {
  console.log('\nE1 未登记脚本：');
  for (const f of missing) console.log('  [E1] ' + f);
  console.log('  · 处置：在 README 第 57-59 行对应的分类里补上名字');
}
if (ghost.length) {
  console.log('\nE2 幽灵登记：');
  for (const f of ghost) console.log('  [E2] ' + f);
}
if (e3) {
  console.log('\nE3 计数不符：');
  console.log('  [E3] README 写「' + e3.claimed + ' 个」，括号内实列 ' + e3.listed + ' 项');
}

const bad = missing.length + ghost.length + (e3 ? 1 : 0);
console.log('');
console.log('result: ' + (bad === 0
  ? 'OK（tools/ 清单与 README 一致）'
  : 'GAPS FOUND（E1=' + missing.length + ' E2=' + ghost.length + ' E3=' + (e3 ? 1 : 0) + '）'));
process.exit(bad === 0 ? 0 : 1);
