#!/usr/bin/env node
// check-updated-vs-source.mjs —— updated 与 source 里「取回日期」的逻辑一致性
//
// 为什么要它：updated 是「节点内容最后更新日」，source 里常写「2026-09-18 由 xx.py 生成」
//   这种**取回/生成日期**。若 updated 早于取回日，说明内容是在 updated 之后才产生的——
//   读者会困惑「这节点到底什么时候写的」。updated-drift-check 查的是 git 提交日 vs updated，
//   查不出这一类（source 日期 vs updated）。
//
// 判据（2026-12-15 两次收窄后定型）：
//   · 只认「日期 + 取回/生成/下载/抓取/拉取/采集/收录/落库」这种**取回动作**紧邻的日期
//   · 不认 source 里引用的其他历史日期（如规则节点引用「2026-10-19 全库禁计数」这类）
//   · updated < 该取回日期 → 报告
//
// 为什么收窄：宽口径（source 里任意最晚日期）实测 58 条，逐条核实后绝大多数是误报——
//   例：agent-source-field-no-history-discipline 的 source 里 2026-10-19 是**别的节点的历史日期**，
//   不是它自己的取回日。收窄到「日期紧邻取回动词」后只剩 1 条真缺陷（bili-up-glossary-谜之声，
//   updated=2026-06-15 而 source 写「2026-09-18 由 bili-glossary-build.py 生成」）。
//
// 用法: node tools/check-updated-vs-source.mjs [--json]
// 退出码：0 = 无矛盾；1 = 有
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const json = process.argv.includes('--json');

const files = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.md')) continue;
    files.push(p);
  }
};
walk(join(ROOT, 'notes'));

const RETRIEVE = /(?:取回|生成|下载|抓取|拉取|采集|收录|落库)/;
const DATE = /20\d{2}-\d{2}-\d{2}/g;

const bad = [];
for (const f of files) {
  const t = readFileSync(f, 'utf8');
  const m = t.match(/^---\n([\s\S]*?)\n---/);
  if (!m) continue;
  const fm = m[1];
  const um = fm.match(/^updated:\s*(\d{4}-\d{2}-\d{2})/m);
  if (!um) continue;
  const sm = fm.match(/^source:\s*(.*)$/m);
  if (!sm) continue;
  const src = sm[1];
  const retrieved = [];
  for (const mm of src.matchAll(DATE)) {
    const after = src.slice(mm.index + 10, mm.index + 40);
    if (RETRIEVE.test(after)) retrieved.push(mm[0]);
  }
  if (retrieved.length === 0) continue;
  const latest = retrieved.sort().pop();
  if (um[1] < latest) bad.push({ file: relative(ROOT, f), updated: um[1], retrieved: latest });
}

if (json) {
  console.log(JSON.stringify({ files: files.length, contradictions: bad.length, items: bad }, null, 2));
} else {
  console.log('updated 与 source 取回日一致性检查');
  console.log('root:', ROOT);
  console.log('notes 文件:', files.length);
  console.log('updated 早于 source 取回日的节点:', bad.length);
  for (const b of bad.slice(0, 30)) console.log('  ' + b.file + '  updated=' + b.updated + '  取回日=' + b.retrieved);
  console.log('');
  console.log('result:', bad.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exitCode = bad.length === 0 ? 0 : 1;
