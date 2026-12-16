#!/usr/bin/env node
// check-index-paths.mjs —— 索引层链接真实路径可达性检查
// 为什么需要它：check-links.sh 用「链接目标的 basename」作为节点 id 判定链接有效，
//   所以 indexes/foo.md 里写 `../notes/<ID>-part1.md`（实际文件在 notes/<ID>/<ID>-part1.md）
//   会被判为「有效」（basename 恰好等于 id），但真实路径不可达。
// 本工具用 path.resolve 按「索引文件所在目录」解析真实路径，是 check-links 的第 4 类盲区。
// 用法: node tools/check-index-paths.mjs [--json]
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IDX = join(ROOT, 'indexes');
const json = process.argv.includes('--json');

function stripCode(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

const idxFiles = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.name.endsWith('.md')) idxFiles.push(p);
  }
};
walk(IDX);

let total = 0;
const bad = [];
for (const p of idxFiles) {
  const rel = p.slice(ROOT.length + 1);
  let t = readFileSync(p, 'utf8');
  t = stripCode(t);
  for (const m of t.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
    const target = m[1];
    if (/^https?:\/\//.test(target)) continue;
    if (/[*?…<>]/.test(target)) continue;  // 占位符/通配
    total++;
    if (!existsSync(resolve(dirname(p), target))) {
      bad.push({ from: rel, target });
    }
  }
}

if (json) {
  console.log(JSON.stringify({ total, broken: bad.length, items: bad }, null, 2));
} else {
  console.log('索引层链接真实路径检查（已剥离代码块与占位符）');
  console.log('root:', ROOT);
  console.log('索引文件:', idxFiles.length, '| 链接总数:', total, '| 不可达:', bad.length);
  for (const b of bad.slice(0, 30)) console.log('  ' + b.from + ' → ' + b.target);
  if (bad.length > 30) console.log('  … 共 ' + bad.length + ' 条');
  console.log('result:', bad.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exit(bad.length === 0 ? 0 : 1);
