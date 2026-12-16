#!/usr/bin/env node
// check-table-cols.mjs — 第 16 道门：GFM 表格列数一致性
//
// 为什么需要这道门：check-markdown-structure.mjs 只查代码围栏闭合 / 围栏内标题 / 末尾换行，
// 不查表格结构。表格列数错位在渲染时表现为「整行错列」，但纯文本读起来几乎察觉不到——
// 2026-12-15 实测：bili-up-167352829 的 4 个年索引共 423 行数据行全是 7 列而表头只有 6 列
// （缺「字数」列），这些文件此前通过了全部 15 道门。
//
// 判据（只用 GFM 规定的硬约束，不做启发式）：
//   E1 表头列数 ≠ 分隔行列数   —— GFM 要求两者必须一致，这是规范级错误
//   E2 数据行列数 ≠ 分隔行列数 —— 同上
//
// 解析规则（每条都是踩坑后确定的，改之前先看对应的反例）：
//   · 以分隔行（只含 - : | 空格且含 -）作为「真实列数」基准，不用表头——
//     表头可能含 $ / ` 等字符干扰切分，而分隔行只含 -: |，切分无歧义。
//   · `\|` 在代码区外表示一个字面管道，不计为列分隔符。
//   · 反引号只有当整行出现偶数次时才当代码定界符；奇数说明引号不配对
//     （如 `dzxb_journal_draft.md:323`/:329` 这种真实笔误），按普通字符处理。
//   · 不处理 $ 数学定界符：表格里的 $ 绝大多数是货币单位（$0.15 / $/M），
//     当定界符反而把「输入 $ | 缓存 $ | 输出 $」整行吞掉，制造假阳性。
//
// 退出码：0 = 无列数错位；1 = 有错位；2 = 参数不合法（不会静默通过）
//
// 用法：node tools/check-table-cols.mjs [目录...]   默认 notes/ indexes/
//       node tools/check-table-cols.mjs --verbose  逐条列出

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

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const bt = (s.match(/`/g) || []).length;
  const useCode = bt >= 2 && bt % 2 === 0;
  const cells = [];
  let cur = '';
  let i = 0;
  let inCode = false;
  while (i < s.length) {
    const c = s[i];
    if (useCode && c === '`') { inCode = !inCode; cur += c; i++; continue; }
    if (!inCode && c === '\\' && s[i + 1] === '|') { cur += '|'; i += 2; continue; }
    if (c === '|' && !inCode) { cells.push(cur); cur = ''; i++; continue; }
    cur += c; i++;
  }
  cells.push(cur);
  return cells;
}

const SEP_RE = /^\|?[\s:|-]+\|?$/;
const isRow = (t) => t.startsWith('|') && (t.match(/\|/g) || []).length >= 2;

const files = targets.flatMap(collect);
const bad = [];
let tables = 0;

for (const f of files) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  const rel = path.relative(ROOT, f);
  let inFence = false;
  let i = 0;
  while (i < lines.length) {
    if (/^\s*(```|~~~)/.test(lines[i])) { inFence = !inFence; i++; continue; }
    if (inFence) { i++; continue; }
    if (!isRow(lines[i].trim())) { i++; continue; }
    const start = i;
    while (i < lines.length && !/^\s*(```|~~~)/.test(lines[i]) && isRow(lines[i].trim())) i++;
    const block = lines.slice(start, i);
    let sepIdx = -1;
    for (let k = 0; k < block.length; k++) {
      if (SEP_RE.test(block[k].trim()) && /-/.test(block[k])) { sepIdx = k; break; }
    }
    if (sepIdx < 1) continue; // 无分隔行 = 不是 GFM 表格
    tables++;
    const sepCols = splitRow(block[sepIdx]).length;
    const headCols = splitRow(block[sepIdx - 1]).length;
    if (headCols !== sepCols) {
      bad.push({ file: rel, line: start + sepIdx, kind: 'E1', msg: `表头 ${headCols} 列 vs 分隔行 ${sepCols} 列` });
    }
    for (let k = sepIdx + 1; k < block.length; k++) {
      const c = splitRow(block[k]).length;
      if (c !== sepCols) {
        bad.push({ file: rel, line: start + k + 1, kind: 'E2', msg: `数据行 ${c} 列 vs 分隔行 ${sepCols} 列`, text: block[k].trim().slice(0, 120) });
      }
    }
  }
}

const e1 = bad.filter((b) => b.kind === 'E1');
const e2 = bad.filter((b) => b.kind === 'E2');

console.log('GFM 表格列数一致性检查');
console.log('扫描文件: ' + files.length + ' | 识别出 GFM 表格块: ' + tables);
console.log('E1 表头 vs 分隔行: ' + e1.length);
console.log('E2 数据行 vs 分隔行: ' + e2.length);
if (bad.length) {
  const show = verbose ? bad : bad.slice(0, 20);
  for (const b of show) {
    console.log('  [' + b.kind + '] ' + b.file + ':' + b.line + '  ' + b.msg + (b.text ? '  «' + b.text + '»' : ''));
  }
  if (!verbose && bad.length > show.length) console.log('  · 还有 ' + (bad.length - show.length) + ' 条，加 --verbose 全部列出');
}
console.log('');
console.log('result: ' + (bad.length === 0 ? 'OK（全部表格列数一致）' : 'GAPS FOUND（' + bad.length + ' 处列数错位）'));
process.exit(bad.length === 0 ? 0 : 1);
