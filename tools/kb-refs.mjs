#!/usr/bin/env node
// kb-refs.mjs —— 把「索引层引用到的每个节点标识」写成一个可 grep 的文件，供无 shell 会话逐个核对
// 用法: node tools/kb-refs.mjs [--out /tmp/kb-index-node-refs.txt]
// 说明：本脚本只读 + 只写一个汇总文件（默认写到 /tmp），不改知识库内容。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEXES = path.join(ROOT, 'indexes');
const outArg = process.argv.indexOf('--out');
const OUT = outArg > -1 ? process.argv[outArg + 1] : '/tmp/kb-index-node-refs.txt';

const walk = (dir, acc = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name.endsWith('.md')) acc.push(p);
  }
  return acc;
};

const noteIds = new Set(walk(path.join(ROOT, 'notes')).map((f) => path.basename(f, '.md')));
const indexIds = new Set([...walk(INDEXES).map((f) => path.basename(f, '.md')), 'INDEX']);
const stripCode = (t) => t.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
const wiki = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const md = /\[[^\]]*\]\(([^)\s#]+\.md)\)/g;

const lines = [];
const registry = new Map();
for (const f of [path.join(ROOT, 'INDEX.md'), ...walk(INDEXES)]) {
  const from = path.basename(f, '.md');
  const text = stripCode(fs.readFileSync(f, 'utf8'));
  const found = new Set();
  const dang = new Set();
  const idxRef = new Set();
  const handle = (base) => {
    if (noteIds.has(base)) found.add(base);
    else if (indexIds.has(base)) { if (base !== from) idxRef.add(base); }
    else dang.add(base);
  };
  text.replace(wiki, (_a, t) => { const x = t.trim(); if (x && x !== from) { if (noteIds.has(x)) found.add(x); else if (indexIds.has(x)) idxRef.add(x); else dang.add(x); } return ' '; });
  text.replace(md, (_a, t) => { if (!/^https?:/.test(t)) handle(path.basename(t, '.md')); return ' '; });
  for (const n of found) {
    if (!registry.has(n)) registry.set(n, new Set());
    registry.get(n).add(from);
  }
  for (const n of [...found].sort()) lines.push(`NODE\t${n}`);
  for (const n of [...idxRef].sort()) lines.push(`INDEXREF\t${n}`);
  for (const n of [...dang].sort()) lines.push(`DANGLING\t${n}`);
}

const orphans = [...noteIds].filter((n) => !registry.has(n));
const deg = [...noteIds].map((n) => ({ n, d: (registry.get(n) || new Set()).size }));
deg.sort((a, b) => a.d - b.d || a.n.localeCompare(b.n));
const hist = {};
for (const r of deg) hist[r.d] = (hist[r.d] || 0) + 1;

const header = [
  `# notes 总数: ${noteIds.size}`,
  `# 索引层来源数: ${walk(INDEXES).length + 1}`,
  `# 孤儿（未被任何索引登记）: ${orphans.length} ${orphans.length ? orphans.join(' ') : ''}`,
  `# 登记密度直方图 (degree: 节点数): ${JSON.stringify(hist)}`,
  `# 单边节点: ${deg.filter((r) => r.d === 1).map((r) => r.n).join(' ') || '(none)'}`,
  `# 双边节点: ${deg.filter((r) => r.d === 2).map((r) => r.n).join(' ') || '(none)'}`,
  '# 行格式: NODE<TAB>节点标识 | DANGLING<TAB>悬空链接目标 | INDEXREF<TAB>索引层引用',
];
fs.writeFileSync(OUT, header.join('\n') + '\n' + lines.join('\n') + '\n');
console.log(`wrote ${OUT}`);
console.log(header.join('\n'));
