#!/usr/bin/env node
// check-inline-paths.mjs —— 正文内联 .md 链接真实路径可达性检查
// 与 check-related-paths.mjs 互补：那个查 frontmatter related，这个查正文内联链接。
// 排除两类误报：
//   ① 外部 URL（https?:// 开头）
//   ② 代码块（```...```）与行内代码（`...`）中的格式示例（如 [x](path.md)）
// 用法: node tools/check-inline-paths.mjs [--json]
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');

// 剥离代码块与行内代码，避免把格式示例当真实链接
function stripCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`\n]*`/g, '');
}

// 扫描 notes/ 与 indexes/（含子目录）的全部 .md 的正文内联链接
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
  let t = readFileSync(p, 'utf8');
  // 去掉 frontmatter（related 由另一工具查）
  t = t.replace(/^---\n[\s\S]*?\n---\n?/, '');
  const body = stripCode(t);
  for (const mm of body.matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
    const target = mm[1];
    if (/^https?:\/\//.test(target)) continue; // 外部 URL
    total++;
    if (!existsSync(resolve(dirname(p), target))) {
      bad.push({ from: p.slice(ROOT.length + 1), target });
    }
  }
}

if (json) {
  console.log(JSON.stringify({ total, broken: bad.length, items: bad }, null, 2));
} else {
  console.log('正文内联 .md 链接真实路径检查（已剥离代码块与外部 URL）');
  console.log('root:', ROOT);
  console.log('内联链接总数:', total, '| 不可达:', bad.length);
  for (const b of bad.slice(0, 30)) console.log('  ' + b.from + ' → ' + b.target);
  if (bad.length > 30) console.log('  … 共 ' + bad.length + ' 条');
  console.log('result:', bad.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exit(bad.length === 0 ? 0 : 1);