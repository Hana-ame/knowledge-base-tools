#!/usr/bin/env node
// check-headings.mjs — 第 17 道门：标题结构一致性
//
// 为什么需要这道门：node-integrity 的 E2 只查「零标题」（正文完全没有标题），
// 不查层级是否合理。2026-12-15 实测 27287 个文件 / 142502 个标题，查出三类问题：
//   E1 层级跳级（h1 → h3，中间缺 h2）     —— 6 处，渲染时目录层级错乱
//   E2 多个 H1                            —— 16 处，H1 是文档标题，多个等于多个文档
//   E3 无 H1 但有小节标题                 —— 26 处，其中 12 处是 split 子节点（合法）
//
// 判据说明（每条都有踩坑记录，改之前先看反例）：
//   · **必须先剥掉 frontmatter 再扫标题**。frontmatter 内的 YAML 注释行以 `#` 开头
//     （如 method-plan-decomposition.md 第 6-9 行的 `# 2026-10-06 修正：...`），
//     不剥 frontmatter 会把它们当成 H1，造成「多个 H1」假阳性——本门第一版就是这么错的。
//   · split 子节点（`<主节点>-sN.md`，且主节点有 H1）允许无 H1：它们是主文件的章节切片，
//     直接从 H2 开始。判据是「主文件存在且有 H1」，不是文件名模式本身。
//   · E2 允许「首个 H1 是文档标题」，即 E2 只在 H1 数 > 1 时报，不是「有 H1 就报」。
//
// 退出码：0 = 无问题；1 = 有 E1/E2（E3 提示级不计）；2 = 参数不合法
//
// 用法：node tools/check-headings.mjs [目录...]   默认 notes/ indexes/
//       node tools/check-headings.mjs --verbose

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const given = args.filter((a) => a !== '--verbose');
const targets = given.length ? given : [path.join(ROOT, 'notes'), path.join(ROOT, 'indexes')];

function collect(target) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push(p);
    }
  };
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return [target];
  if (!fs.existsSync(target)) { console.error(`✗ 找不到路径：${target}`); process.exit(2); }
  walk(target);
  return out;
}

function parseHeadings(text) {
  const lines = text.split('\n');
  let start = 0;
  if (lines.length && lines[0].trim() === '---') {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i].trim() === '---') { start = i + 1; break; }
    }
  }
  let inFence = false;
  const hs = [];
  for (let i = start; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*$/.exec(lines[i]);
    if (m) hs.push({ line: i + 1, lv: m[1].length, text: m[2] });
  }
  return hs;
}

// split 子节点判定：<main>-sN.md 或 <dir>/<dir>-sN.md，且主文件存在且有 H1
function isSplitChild(file) {
  const dir = path.dirname(file);
  const base = path.basename(file, '.md');
  const m = /^(.*)-s\d+$/.exec(base);
  if (m) {
    const main = path.join(dir, m[1] + '.md');
    if (main !== file && fs.existsSync(main)) {
      return parseHeadings(fs.readFileSync(main, 'utf8')).some((h) => h.lv === 1);
    }
  }
  const dirName = path.basename(dir);
  if (dirName !== 'notes' && dirName !== 'indexes' && base.startsWith(dirName + '-s')) {
    const main = path.join(path.dirname(dir), dirName + '.md');
    if (fs.existsSync(main)) return parseHeadings(fs.readFileSync(main, 'utf8')).some((h) => h.lv === 1);
  }
  return false;
}

const files = targets.flatMap(collect);
const jumps = [], multiH1 = [], noH1 = [];
let totalH = 0;

for (const f of files) {
  const hs = parseHeadings(fs.readFileSync(f, 'utf8'));
  totalH += hs.length;
  const rel = path.relative(ROOT, f);
  const h1 = hs.filter((h) => h.lv === 1);
  if (h1.length > 1) multiH1.push({ rel, h1 });
  if (h1.length === 0 && hs.length > 0 && !isSplitChild(f)) noH1.push({ rel, heads: hs.length });
  for (let i = 1; i < hs.length; i++) {
    if (hs[i].lv - hs[i - 1].lv > 1) {
      jumps.push({ rel, line: hs[i].line, from: hs[i - 1].lv, to: hs[i].lv, prev: hs[i - 1].text, text: hs[i].text });
    }
  }
}

console.log('标题结构一致性检查');
console.log('扫描文件: ' + files.length + ' | 标题总数: ' + totalH);
console.log('E1 层级跳级: ' + jumps.length);
console.log('E2 多个 H1: ' + multiH1.length);
console.log('E3 无 H1（非 split 子节点）: ' + noH1.length);

const showList = (arr, fmt) => {
  const s = verbose ? arr : arr.slice(0, 20);
  for (const x of s) console.log('  ' + fmt(x));
  if (!verbose && arr.length > s.length) console.log('  · 还有 ' + (arr.length - s.length) + ' 条，加 --verbose 全部列出');
};

if (jumps.length) { console.log('\nE1 层级跳级：'); showList(jumps, (j) => `[E1] ${j.rel}:${j.line}  h${j.from} → h${j.to}  «${j.text.slice(0, 60)}»`); }
if (multiH1.length) { console.log('\nE2 多个 H1：'); showList(multiH1, (m) => `[E2] ${m.rel}  ${m.h1.length} 个 H1（行 ${m.h1.map((x) => x.line).join(', ')}）`); }
if (noH1.length) { console.log('\nE3 无 H1：'); showList(noH1, (n) => `[E3] ${n.rel}  标题数 ${n.heads}`); }

const fatal = jumps.length + multiH1.length;
console.log('');
console.log('result: ' + (fatal === 0
  ? 'OK（E1=0 E2=0' + (noH1.length ? '，E3 提示 ' + noH1.length + ' 个' : '') + '）'
  : 'GAPS FOUND（E1=' + jumps.length + ' E2=' + multiH1.length + '）'));
process.exit(fatal === 0 ? 0 : 1);
