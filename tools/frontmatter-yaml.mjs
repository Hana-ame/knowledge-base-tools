#!/usr/bin/env node
// tools/frontmatter-yaml.mjs — 全库 frontmatter 的 **YAML 解析**体检（kb-verify 只查六字段在不在，查不出"写了但解析不过"）
//
// 为什么要它：2026-09-15 实测，6 个节点的 frontmatter 从来没被任何 YAML 解析器读成功过——
//   · `title: preset: standard` 这种**裸 ASCII 冒号**被当成嵌套映射（"Nested mappings are not allowed in compact mappings"）；
//   · `source: "…含"期待回答"合格线…"` 这种**双引号里再放裸双引号**直接截断标量（"Unexpected scalar at node end"）。
// 两者都不报错地通过 `kb-verify.mjs`（它按行找字段名），所以标签与 related 在真解析器眼里可能是另一套值。
//
// 用法：node tools/frontmatter-yaml.mjs [目录或文件…]   # 默认 notes 与 indexes
//       node tools/frontmatter-yaml.mjs --yaml <yaml 包目录>
// 退出码：0 = 全部解析通过；1 = 有异常；2 = 找不到 yaml 包或参数不合法（**不会静默通过**）
//
// 2026-10-05 起支持直接传**文件**路径。此前只吃目录，传文件会在 readdirSync 抛 ENOTDIR——
// 那个报错形似「数据坏了」实为用法缺陷，极易被误读成 frontmatter 有问题。
//
// yaml 包解析顺序：--yaml 参数 → 环境变量 KB_YAML_PATH → 从本脚本与 cwd 的 require.resolve → ~/.nvm 下的 dsh 安装树。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const require = createRequire(import.meta.url);
const REQUIRED = ['id', 'title', 'tags', 'related', 'source', 'updated'];

function loadYaml() {
  const ai = process.argv.indexOf('--yaml');
  const cands = [];
  if (ai > -1 && process.argv[ai + 1]) cands.push(process.argv[ai + 1]);
  if (process.env.KB_YAML_PATH) cands.push(process.env.KB_YAML_PATH);
  cands.push('yaml', path.join(os.homedir(), '.nvm/versions/node/' + process.version + '/lib/node_modules/@deepseek-ai/dsh/node_modules/yaml'));
  for (const c of cands) {
    try { return { Y: require(c), from: c }; } catch (_) { /* 试下一个候选 */ }
  }
  try { return { Y: require('yaml'), from: 'yaml' }; } catch (_) { return null; }
}

function checkFile(file, Y) {
  const t = fs.readFileSync(file, 'utf8');
  const m = /^---\n([\s\S]*?)\n---/.exec(t);
  if (!m) return ['无 frontmatter'];
  let d;
  try { d = Y.parse(m[1]); } catch (e) { return ['YAML 解析失败：' + String(e.message).split('\n')[0]]; }
  if (d === null || typeof d !== 'object') return ['frontmatter 不是映射'];
  const miss = REQUIRED.filter((k) => !(k in d));
  if (miss.length) return ['缺字段：' + miss.join(',')];
  const badDate = !/^\d{4}-\d{2}-\d{2}$/.test(String(d.updated ?? ''));
  if (badDate) return [`updated 不是裸日期：${JSON.stringify(d.updated)}`];
  // 2026-12-15 新增：title 被 YAML 注释符截断（未加引号的 title 里含「 #」时，# 之后被当注释丢弃）
  //   实测 28 个节点的 title 原文与解析值不一致，例「…（PR #1，未 merge）」解析成「…（PR」
  //   此前的检查只验「能否解析」，不验「解析值是否等于原意」，故全部放过
  const rawTitle = /^title:[ \t]*(.*)$/m.exec(m[1]);
  if (rawTitle && !/^["']/.test(rawTitle[1].trim()) && typeof d.title === 'string' && d.title !== rawTitle[1]) {
    return [`title 被 YAML 截断：原文「${rawTitle[1].slice(0, 60)}」→ 解析「${d.title.slice(0, 60)}」`];
  }
  // 2026-12-15 新增：tags 里的裸数字被 YAML 解析成 number 而非 string
  //   实测 11 个节点（如 `443`、`400`、`810114`、`2.0`），tag-audit 用正则按字符串比较所以看不出来，
  //   但任何按 YAML 解析结果读 tags 的消费者会拿到 number，与字符串 tag 不等价
  if (Array.isArray(d.tags)) {
    const nonStr = d.tags.filter((tg) => typeof tg !== 'string');
    if (nonStr.length) {
      return ['tags 含非字符串元素：' + nonStr.map((x) => JSON.stringify(x) + '(' + typeof x + ')').join(',')];
    }
  }
  return null;
}

function checkDir(dir, Y) {
  const out = [];
  let n = 0;
  // 2026-12-13 扩展：递归子目录（此前只扫平级，漏 notes/ 子目录 26 个 + indexes/ 子目录 146 个）
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.md')) continue;
      n++;
      const bad = checkFile(p, Y);
      if (bad) out.push([path.relative(dir, p), bad[0]]);
    }
  };
  walk(dir);
  return { n, out };
}

function main() {
  const loaded = loadYaml();
  if (!loaded) { console.error('找不到 yaml 包。用 --yaml <目录> 或环境变量 KB_YAML_PATH 指定。'); process.exit(2); }
  const rest = process.argv.slice(2);
  const vi = rest.indexOf('--yaml');
  if (vi > -1) rest.splice(vi, 2); // 去掉 --yaml 与它的值，剩下的是目录参数
  const targets = (rest.length ? rest : ['notes', 'indexes']).map((d) => path.resolve(ROOT, d));
  console.log('frontmatter YAML 解析体检');
  console.log(`root: ${ROOT} | yaml 包：${loaded.from}`);
  let total = 0, bad = 0;
  for (const t of targets) {
    // 文件路径：单文件体检。2026-10-05 加——此前一律丢给 checkDir，readdirSync 抛 ENOTDIR。
    if (fs.existsSync(t) && fs.statSync(t).isFile()) {
      if (!t.endsWith('.md')) { console.error(`不是 .md 文件：${t}`); process.exit(2); }
      total++;
      const bad1 = checkFile(t, loaded.Y);
      if (bad1) { bad++; console.log(`\n${path.relative(ROOT, t)}: 1 个文件 | 异常 1`); console.log(`  → ${bad1[0]}`); }
      else { console.log(`\n${path.relative(ROOT, t)}: 1 个文件 | 异常 0`); }
      continue;
    }
    if (!fs.existsSync(t)) {
      // 路径不存在：明确区分「是 .md 文件路径却不存在」与「目录不存在」，不再含糊地报目录。
      console.error(t.endsWith('.md') ? `文件不存在：${t}` : `目录不存在：${t}`);
      process.exit(2);
    }
    const { n, out } = checkDir(t, loaded.Y);
    total += n; bad += out.length;
    console.log(`\n${path.relative(ROOT, t)}: ${n} 个文件 | 异常 ${out.length}`);
    for (const [f, w] of out) console.log(`  ${f} → ${w}`);
  }
  console.log(`\n合计 ${total} 个文件，异常 ${bad} 个`);
  console.log('注：本工具查的是"能不能被真解析器读出来"；`kb-verify.mjs` 查的是"字段在不在"。两者都要跑。');
  process.exit(bad ? 1 : 0);
}

main();
