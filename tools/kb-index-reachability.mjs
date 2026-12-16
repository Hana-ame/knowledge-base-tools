#!/usr/bin/env node
// kb-index-reachability.mjs —— 索引登记可达性审计
// 三问：
//   1) 索引文件总数与「从 INDEX.md 出发经索引互链可达」的覆盖率（漏登入口）
//   2) 孤儿索引：存在但从 INDEX.md 到达不了的索引（link check 证明不了这一层）
//   3) 零入度索引：既不被 INDEX.md 直链、也不被任何索引文件指向
// 用法: node tools/kb-index-reachability.mjs
// 2026-12-13 由一次性审计 /tmp/kb-struct-audit.mjs 固化入库（先跑通再入库）。
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const idxDir = join(root, 'indexes');

// 扫全部索引文件（含子目录，如 indexes/troubleshooting/ts-*.md）
const indexFiles = [];
const walkIdx = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walkIdx(p);
    else if (e.name.endsWith('.md')) indexFiles.push(p);
  }
};
walkIdx(idxDir);
const files = indexFiles.map(p => p.slice(idxDir.length + 1));
const textCache = {};
for (const f of files) textCache[f] = readFileSync(join(idxDir, f), 'utf8');

// 索引 A 的输出边：指向其他索引文件的链接（相对或绝对）
function outEdgesOf(t) {
  const set = new Set();
  for (const m of t.matchAll(/\]\(([^)#]+\.md)\)/g)) {
    let tgt = m[1];
    if (tgt.startsWith('indexes/')) tgt = tgt.slice('indexes/'.length);
    else if (tgt.startsWith('../indexes/')) tgt = tgt.slice('../indexes/'.length);
    else if (tgt.startsWith('../')) tgt = tgt.slice('../');   // ../troubleshooting/ts-x.md → troubleshooting/ts-x.md
    else if (tgt.startsWith('./')) tgt = tgt.slice(2);
    if (tgt.startsWith('notes/')) continue;
    if (files.includes(tgt)) set.add(tgt);
  }
  return set;
}

// INDEX.md（根）→ indexes/ 的边
const indexText = readFileSync(join(root, 'INDEX.md'), 'utf8');
const indexEdges = new Map();
indexEdges.set('INDEX.md', outEdgesOf(indexText));

const edges = new Map(files.map(f => [f, outEdgesOf(textCache[f])]));

// BFS：从根出发
const seen = new Set();
const queue = ['INDEX.md'];
while (queue.length) {
  const cur = queue.shift();
  if (seen.has(cur)) continue;
  seen.add(cur);
  for (const nxt of (edges.get(cur) || indexEdges.get(cur) || [])) if (!seen.has(nxt)) queue.push(nxt);
}

// 入度：被任何索引文件指向，或被 INDEX.md 直链（直链即登记）
const directFromIndex = new Set([...indexEdges.get('INDEX.md')]);
const inbound = new Map(files.map(f => [f, 0]));
for (const [f, es] of edges) for (const e of es) inbound.set(e, (inbound.get(e) || 0) + 1);
for (const f of directFromIndex) inbound.set(f, (inbound.get(f) || 0) + 1);

const orphans = files.filter(f => !seen.has(f));
const noInbound = files.filter(f => (inbound.get(f) || 0) === 0);

console.log('indexes/*.md total:', files.length, '| reachable from INDEX.md:', seen.size - 1);
console.log('orphan indexes (unreachable):', orphans.length);
for (const f of orphans) console.log('  ' + f);
console.log('no-inbound indexes (not linked by INDEX.md nor any index):', noInbound.length);
for (const f of noInbound) console.log('  ' + f);
console.log('result:', orphans.length === 0 && noInbound.length === 0 ? 'OK' : 'GAPS FOUND');
process.exit(orphans.length === 0 && noInbound.length === 0 ? 0 : 1);