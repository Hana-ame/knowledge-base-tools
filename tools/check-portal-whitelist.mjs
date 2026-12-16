#!/usr/bin/env node
// check-portal-whitelist.mjs —— portal 白名单匹配模拟
// 判据来源：README 维护提示「结构改造后必须复核 portal 白名单」——
//   拆分/迁移/重命名文件后，检查 portals/*/filelist.txt 是否还匹配新路径。
// 语义：白名单一行一条，相对 KB 根目录；支持 * 通配（Go filepath.Match 语义，* 不跨 /）。
// 用法:
//   node tools/check-portal-whitelist.mjs            # 全部 portal，报告未覆盖的知识文件
//   node tools/check-portal-whitelist.mjs --portal=open
//   node tools/check-portal-whitelist.mjs --dir=indexes/bili-up-23191782   # 只看某目录
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const arg = process.argv.slice(2);
const onlyPortal = (arg.find(a => a.startsWith('--portal=')) || '').split('=')[1];
const onlyDir = (arg.find(a => a.startsWith('--dir=')) || '').split('=')[1];

// Go filepath.Match 语义：* 匹配任意非 / 字符序列；? 匹配单个非 / 字符
function goMatch(pattern, name) {
  // 逐段匹配（按 / 切分）
  const ps = pattern.split('/');
  const ns = name.split('/');
  if (ps.length !== ns.length) return false;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i], n = ns[i];
    // 段内 * 与 ?
    let re = '';
    for (const ch of p) {
      if (ch === '*') re += '[^/]*';
      else if (ch === '?') re += '[^/]';
      else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    if (!new RegExp('^' + re + '$').test(n)) return false;
  }
  return true;
}

// 遍历知识文件（notes/*.md、indexes/**/*.md、archives/**）
function walk(dir, out, depth = 0) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    const rel = relative(ROOT, p).split('\\').join('/');
    if (e.isDirectory()) { if (depth < 8) walk(p, out, depth + 1); }
    else out.push(rel);
  }
}

const targets = [];
walk(join(ROOT, 'notes'), targets);
walk(join(ROOT, 'indexes'), targets);
walk(join(ROOT, 'archives'), targets);

const portals = readdirSync(join(ROOT, 'portals')).filter(p => existsSync(join(ROOT, 'portals', p, 'filelist.txt')));
let totalIssues = 0;
for (const portal of portals) {
  if (onlyPortal && portal !== onlyPortal) continue;
  const lines = readFileSync(join(ROOT, 'portals', portal, 'filelist.txt'), 'utf8')
    .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  const uncovered = targets.filter(t => {
    if (onlyDir && !t.startsWith(onlyDir + '/')) return false;
    return !lines.some(p => goMatch(p, t));
  });

  // 判据：portal 是否自述「全库暴露」决定是否要求 100% 覆盖。
  // bilibili 等受限切片按设计只暴露子集，其 uncovered 是预期内的，不计入 result。
  const portalDir = join(ROOT, 'portals', portal);
  const declaresFull = ['INDEX.md', 'AGENTS.md', 'README.md']
    .map(f => existsSync(join(portalDir, f)) ? readFileSync(join(portalDir, f), 'utf8') : '')
    .some(txt => /全库暴露|全库开放|白名单覆盖整个/.test(txt));

  console.log(`[portal: ${portal}] 规则 ${lines.length} 条 | 目标 ${targets.length} 个 | 未覆盖 ${uncovered.length} | 自述全库暴露: ${declaresFull ? '是（要求 100%）' : '否（受限切片，未覆盖属预期）'}`);
  if (declaresFull) {
    for (const u of uncovered.slice(0, 20)) console.log('  ✗ ' + u);
    if (uncovered.length > 20) console.log(`  … 共 ${uncovered.length} 个`);
    totalIssues += uncovered.length;
  } else {
    for (const u of uncovered.slice(0, 3)) console.log('  · ' + u);
  }
}
console.log('result:', totalIssues === 0 ? 'OK' : 'GAPS FOUND');
process.exit(totalIssues === 0 ? 0 : 1);
