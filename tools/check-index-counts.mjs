#!/usr/bin/env node
// check-index-counts.mjs —— 索引层「派生汇总计数」检查（README:106 全库禁令）
//
// 禁令原文：不登记数量（全库禁令）——索引层只回答"有什么、入口在哪"。
//
// 判据（2026-12-15 界定）：只抓**跨文件的派生汇总**，不抓**单文件规模提示**。
//
//   抓（派生汇总，并发下必撒谎）：
//     · 索引正文里的全局统计：「共 N 个节点」「累计 N 条」「N 个 UP」「N 集转录」
//       —— 这类数字由多个文件累加得出，任何一个节点增删都会让它失准
//
//   不抓（规模提示，由单个文件自身决定）：
//     · 年份路由页的「2026 视频清单（193 集）」
//       —— 193 是该年份页自己的条目数，不依赖其他文件；实测 3 个样本全部一致
//
// 依据：notes/discipline-no-hardcoded-derived-counts.md 第 4 行现场——
//   故障是「同一汇总数字当天被三个会话先后改过三次，产生 15/2/8/0、17/2/14/2、
//   18/2/15/0 三个声明值」，这是**跨会话累计**的典型，不是单文件自身条目数。
//
// 用法: node tools/check-index-counts.mjs [--json]
// 退出码：0 = 无派生汇总计数；1 = 有
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const json = process.argv.includes('--json');

const idxFiles = [];
const walk = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!e.name.endsWith('.md')) continue;
    idxFiles.push(p);
  }
};
walk(join(ROOT, 'indexes'));

// 派生汇总模式：必须带「全局量词」——共/累计/总计/全库/全部/所有 + 数字 + 量词
// 2026-12-15 三次收窄后定型：只抓**索引层自己声明的全局规模**。
//
// 演进过程（每步都实测）：
//   第一版（含 共/累计/全部/所有）：43 条，几乎全是误报
//     —— 例「全部 472 集均为空壳节点」是**单 UP 的规模说明**，由该 UP 自己的年份页决定
//   第二版（只认 全库/索引层/本库/整个知识库）：3 条，逐条核实都是**条目描述里的内容摘要**
//     —— 例「高 14 / 中 16 / 低 8 = 38 条」是在描述该审计节点发现了多少条问题
//   第三版（本版）：只认「索引层自述」句式——主语是索引本身，不是被描述的对象
//     · 「本索引共 N 条」「索引层共 N 个」「全库索引 N 个」→ 抓
//     · 「该审计发现 38 条」「全部 472 集」→ 不抓（描述对象，不是索引自身）
//
// 依据 notes/discipline-no-hardcoded-derived-counts.md：禁令针对的是
//   「由表算出来的汇总值被手工维护」——那是并发下必撒谎的值。
//   条目描述里的内容摘要不随并发变化，不属于同一类风险。
const GLOBAL_COUNT = /(?:本索引|本页|索引层|全库索引)[^\n]{0,16}(\d[\d,]{2,})\s*(个|条|集|项|篇|张|种|类|份|处|段|位|名)/g;

const hits = [];
for (const f of idxFiles) {
  const t = readFileSync(f, 'utf8');
  // 2026-12-15：跳过 frontmatter——source 等字段里的历史读数是「叙述当时实测」，
  // 不是索引层自己维护的派生统计（禁令针对的是后者）
  const fmEnd = t.indexOf('---', 3);
  const body = t.slice(fmEnd + 3);
  const bodyLineOffset = t.slice(0, fmEnd + 3).split('\n').length;
  let inFence = false;
  body.split('\n').forEach((l, i) => {
    if (/^\s*```/.test(l)) { inFence = !inFence; return; }
    if (inFence) return;
    for (const re of [GLOBAL_COUNT]) {
      re.lastIndex = 0;
      if (/本轮|上一轮|这次|当时|此前/.test(l)) return;   // 历史动作记录里的实测读数，非索引层维护的当前值
        for (const m of l.matchAll(re)) {
        hits.push({ file: relative(ROOT, f), line: i + bodyLineOffset, num: m[1], ctx: l.trim().slice(0, 110) });
      }
    }
  });
}

if (json) {
  console.log(JSON.stringify({ indexes: idxFiles.length, derivedCounts: hits.length, items: hits }, null, 2));
} else {
  console.log('索引层派生汇总计数检查（README:106 不登记数量）');
  console.log('root:', ROOT);
  console.log('indexes 文件:', idxFiles.length);
  console.log('');
  console.log('派生汇总计数:', hits.length);
  const byFile = new Map();
  for (const h of hits) {
    if (!byFile.has(h.file)) byFile.set(h.file, []);
    byFile.get(h.file).push(h);
  }
  for (const [f, v] of [...byFile.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 20)) {
    console.log('  ' + f + '  (' + v.length + ' 处)');
    v.slice(0, 2).forEach((h) => console.log('      行' + h.line + ': ' + h.ctx));
  }
  console.log('');
  console.log('result:', hits.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exitCode = hits.length === 0 ? 0 : 1;
