#!/usr/bin/env bash
# check-links.sh — 扫描 DSH 知识库的链接（[[双链]] 与 [标题](相对路径)）
# 用法: bash tools/check-links.sh
# 输出: 悬空链接（指向不存在的节点）与孤儿节点（未被任一索引登记的节点）+ 覆盖统计
#
# 登记语义（2026-09-15 随"INDEX 只链索引"架构调整；2026-09-25 双链迁移后兼容两种格式）：
#   - "节点须被任一索引登记"：只有来自 INDEX.md 与 indexes/*.md 的链接（[[双链]] 或 [标题](相对路径)）算登记边；
#     notes/ 节点之间的 related/内联互链算引用，不算登记（防止节点互相兜底掩盖漏登记）。
#   - 悬空检查仍覆盖全库所有 .md 的链接（两种格式）。
#   检查前剔除 fenced code block 与 inline code 中的内容（代码里的示例不算链接）。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node - "$ROOT" <<'NODE'
const fs = require('fs');
const path = require('path');
const root = process.argv[2];
const notesDir = path.join(root, 'notes');
const indexesDir = path.join(root, 'indexes');
const allMd = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git' && e.name !== 'uploads') walk(p); }
    else if (e.name.endsWith('.md')) allMd.push(p);
  }
};
walk(root);
const idOfFile = new Map();
const ids = new Set();
for (const f of allMd) {
  const id = path.basename(f, '.md');
  idOfFile.set(f, id);
  ids.add(id);
}
const stripCode = (text) => text
  .replace(/```[\s\S]*?```/g, '')
  .replace(/`[^`\n]*`/g, '');
// 双格式解析：兼容 Obsidian [[双链]] 与标准 Markdown [标题](相对路径)；
// md 链接取目标路径的 basename 作为节点 id；含 glob 通配（* ?）的目标不算链接（如 notes/up-*.md 是提示一类文件）
const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|\[[^\]]*\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g;
const targetOf = (m) => {
  if (m[1]) {
    const t = m[1].trim();
    if (/…/.test(t) || /[*?]/.test(t)) return null; // 占位符（facts-…）与 glob 通配不算链接
    return t;
  }
  if (/[*?]/.test(m[2])) return null;
  if (/^https?:\/\//.test(m[2])) return null; // 外链（http/https 绝对 URL）不算库内目标
  return m[2].split('/').pop().replace(/\.md$/, '').trim();
};
const outbound = new Map();
const isRegistrySource = (f) => f === path.join(root, 'INDEX.md') || f.startsWith(indexesDir + path.sep);
const registryEdges = new Map(); // target -> sources（仅索引层来源）
for (const f of allMd) {
  const id = idOfFile.get(f);
  const text = stripCode(fs.readFileSync(f, 'utf8'));
  const set = new Set();
  let m;
  while ((m = linkRe.exec(text)) !== null) {
    const t = targetOf(m);
    if (t !== null) set.add(t);
  }
  outbound.set(id, set);
  if (isRegistrySource(f)) {
    for (const t of set) {
      if (!registryEdges.has(t)) registryEdges.set(t, new Set());
      registryEdges.get(t).add(id);
    }
  }
}
// 悬空：全库任何链接（[[双链]] 或 [标题](相对路径)）指向不存在的 id
const dangling = [];
for (const [id, set] of outbound) {
  for (const t of set) {
    if (t === id) continue;
    if (!ids.has(t)) dangling.push({ from: id, target: t });
  }
}
// 孤儿：notes/* 未被任一索引层来源登记
const orphans = [];
let covered = 0;
const noteIds = [...idOfFile.entries()].filter(([f]) => f.startsWith(notesDir)).map(([, id]) => id);
for (const id of noteIds) {
  if (registryEdges.has(id)) covered += 1;
  else orphans.push(id);
}
console.log('DSH knowledge-base link check');
console.log('root:', root);
console.log('scanned .md files:', allMd.length, '| node ids:', ids.size);
console.log('');
console.log('== dangling links (' + dangling.length + ') ==');
if (dangling.length === 0) console.log('  (none)');
for (const d of dangling) console.log('  ' + d.from + ' -> [[' + d.target + ']]');
console.log('');
console.log('== index coverage ==');
console.log('  notes registered by index layer (INDEX.md or indexes/*): ' + covered + '/' + noteIds.length);
console.log('');
console.log('== orphan nodes (' + orphans.length + ') ==');
if (orphans.length === 0) console.log('  (none)');
for (const o of orphans.sort()) console.log('  ' + o);
console.log('');
const ok = dangling.length === 0 && orphans.length === 0 && covered === noteIds.length;
console.log('result:', ok ? 'OK' : 'ISSUES FOUND');
process.exit(ok ? 0 : 1);
NODE
