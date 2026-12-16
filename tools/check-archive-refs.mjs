#!/usr/bin/env node
// check-archive-refs.mjs —— archives 路径引用可达性检查（第 5 类链接盲区）
// 为什么需要它：check-links / check-related-paths / check-inline-paths / check-index-paths
//   都只查 .md 链接；而节点 source 字段与正文里的 `archives/xxx.txt` 是文件引用，
//   这些路径打不开时以上工具全部报绿。
// 判据：只认反引号内的 archives 路径（`archives/...`），且以 .txt/.json/.md 等结尾；
//   跳过含 * < { … 的占位符与省略号路径。
// 用法: node tools/check-archive-refs.mjs [--json]
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const json = process.argv.includes('--json');

const refs = new Map();
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.md')) continue;
    const t = readFileSync(p, 'utf8');
    for (const m of t.matchAll(/`(archives\/[^`\n]+)`/g)) {
      const path = m[1].trim();
      if (!/\.(txt|json|md|png|jpg|jpeg|html)$/.test(path)) continue;
      if (/[*<>{}…]/.test(path)) continue;
      // 占位符补充（2026-12-14）：ASCII 省略号 `....` 与示例名 `xxx.txt` 是文档示例，不是真实引用
      if (/\.{4,}/.test(path)) continue;
      if (/(^|\/)xxx\./.test(path)) continue;
      if (!refs.has(path)) refs.set(path, []);
      refs.get(path).push(p.slice(ROOT.length + 1));
    }
  }
};
walk(join(ROOT, 'notes'));
walk(join(ROOT, 'indexes'));

const broken = [];
for (const [path, from] of refs) {
  if (!existsSync(resolve(ROOT, path))) broken.push({ path, from: from[0] });
}

if (json) {
  console.log(JSON.stringify({ total: refs.size, broken: broken.length, items: broken }, null, 2));
} else {
  console.log('archives 路径引用检查（反引号内的文件路径，跳过占位符）');
  console.log('root:', ROOT);
  console.log('引用总数:', refs.size, '| 不可达:', broken.length);
  for (const b of broken.slice(0, 30)) console.log('  ' + b.path + '\n    ← ' + b.from);
  if (broken.length > 30) console.log('  … 共 ' + broken.length + ' 条');
  console.log('result:', broken.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exit(broken.length === 0 ? 0 : 1);
