#!/usr/bin/env node
// check-related-paths.mjs —— related 字段路径可达性检查
// 为什么需要它：tools/check-links.sh 用 basename 匹配 id 判定链接有效，
//   所以 notes/foo.md 里写 `../ts-code-pitfalls.md`（实际在 indexes/troubleshooting/）
//   会被判为「有效」（basename ts-code-pitfalls 确实存在），但真实路径不可达。
// 本工具用 path.resolve 按「文件所在目录」解析真实路径，是 check-links 的补充门。
// 用法: node tools/check-related-paths.mjs [--json]
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');

// 扫描 notes/ 与 indexes/（含子目录）的全部 .md 的 frontmatter related 字段
const files = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.md')) files.push(p);
  }
};
walk(join(ROOT, 'notes'));
walk(join(ROOT, 'indexes'));

let total = 0;
const bad = [];
for (const p of files) {
  const t = readFileSync(p, 'utf8');
  const m = t.match(/^related:\s*(.+)$/m);
  if (!m) continue;
  for (const mm of m[1].matchAll(/\]\(([^)]+\.md)\)/g)) {
    total++;
    const target = mm[1];
    if (!existsSync(resolve(dirname(p), target))) {
      bad.push({ from: p.slice(ROOT.length + 1), target });
    }
  }
}

if (json) {
  console.log(JSON.stringify({ total, broken: bad.length, items: bad }, null, 2));
} else {
  console.log('related 路径可达性检查（按文件所在目录解析真实路径）');
  console.log('root:', ROOT);
  console.log('related 链接总数:', total, '| 不可达:', bad.length);
  for (const b of bad.slice(0, 30)) console.log('  ' + b.from + ' → ' + b.target);
  if (bad.length > 30) console.log('  … 共 ' + bad.length + ' 条');
  console.log('result:', bad.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exit(bad.length === 0 ? 0 : 1);