#!/usr/bin/env node
// check-markdown-structure.mjs —— Markdown 渲染结构完整性检查
//
// 为什么要它：现有 12 道门都不查 Markdown 语法本身。
//   frontmatter-yaml 查 YAML 解析、node-integrity 查正文非空、链接门查路径可达，
//   但没有一道查「代码围栏是否闭合」——围栏未闭合会让其后**整篇**被渲染成代码块，
//   标题/链接/表格全部失效，而所有门都报绿。
//
// 2026-12-14 实测发现 2 处：
//   · notes/dsh-session-manager-prompt.md 第 11 行 `​```text` 后无闭合 → 196 行文件后 185 行全成代码块
//   · notes/audit-completed-repos-optimization-2026-10-06.md 第 464 行 `​```go` 后无闭合 →
//     连带 16 个「代码块内含 Markdown 标题」的错位块，1395 行文件中段全部失效
//
// 判据（只报机器可判的）：
//   E1 围栏未闭合 —— ``` 出现次数为奇数（含缩进围栏）
//   E2 代码块内含 Markdown 标题 —— 围栏内出现 ^#{1,6}\s，几乎必然是配对错位
//      2026-12-14 收窄：单级 `# xxx` 在代码块里多是 shell/Python 注释（`# Go`、`# 1) 候选`），
//      实测 332 条命中里绝大多数是注释。只认两类真信号：
//        · `##` 及以上（shell 注释不会写 ##）
//        · `# ` + 中文（中文一级标题，注释极少以中文 # 开头且带空格）
//   E3 末尾无换行 —— 文件不以 \n 结尾
//
// 用法: node tools/check-markdown-structure.mjs [--json]
// 退出码：0 = E1/E3 全零（E2 仅提示）；1 = 有 E1 或 E3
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
walk(join(ROOT, 'indexes'));   // 2026-12-15：索引层同样受三条判据约束（实测 indexes/science.md 缺末尾换行而旧版只扫 notes 漏掉）

const unclosed = [];
const headingInsideFence = [];
const noFinalNewline = [];

for (const f of files) {
  const t = readFileSync(f, 'utf8');
  const rel = relative(ROOT, f);
  const ls = t.split('\n');

  // E1/E2：交替配对
  let inFence = false;
  let startLine = null;
  const spans = [];
  for (let i = 0; i < ls.length; i++) {
    if (/^\s*```/.test(ls[i])) {
      if (!inFence) { inFence = true; startLine = i + 1; }
      else { inFence = false; spans.push([startLine, i + 1]); }
    }
  }
  if (inFence) unclosed.push({ file: rel, startLine });

  for (const [a, b] of spans) {
    const inner = ls.slice(a, b - 1);
    const hit = inner.findIndex((l) => /^#{2,6}\s+\S/.test(l) || /^#\s+[\u4e00-\u9fff]/.test(l));
    if (hit >= 0) {
      headingInsideFence.push({ file: rel, from: a, to: b, heading: inner[hit].slice(0, 60) });
      break;
    }
  }

  // E3
  if (t.length > 0 && !t.endsWith('\n')) noFinalNewline.push(rel);
}

const e1 = unclosed.length;
const e2 = headingInsideFence.length;
const e3 = noFinalNewline.length;

if (json) {
  console.log(JSON.stringify({ files: files.length, unclosed: e1, headingInsideFence: e2, noFinalNewline: e3,
    items: { unclosed, headingInsideFence, noFinalNewline } }, null, 2));
} else {
  console.log('Markdown 渲染结构检查（代码围栏闭合 / 块内标题 / 末尾换行）');
  console.log('root:', ROOT);
  console.log('notes 文件:', files.length);
  console.log('');
  console.log('E1 围栏未闭合:', e1);
  for (const x of unclosed.slice(0, 20)) console.log('  ' + x.file + '  起始行 ' + x.startLine);
  if (e1 > 20) console.log('  … 共 ' + e1 + ' 条');
  console.log('E2 代码块内含 Markdown 标题（**提示级**，实测多为 shell 注释 `# 读某一集`）:', e2);
  for (const x of headingInsideFence.slice(0, 15)) console.log('  ' + x.file + '  行' + x.from + '-' + x.to + '  ' + x.heading);
  if (e2 > 15) console.log('  … 共 ' + e2 + ' 条（需人工判是否 shell 注释）');
  console.log('E3 末尾无换行:', e3);
  for (const x of noFinalNewline.slice(0, 20)) console.log('  ' + x);
  console.log('');
  const ok = e1 === 0 && e3 === 0;
  console.log('result:', ok ? 'OK' : 'GAPS FOUND');
}
process.exitCode = (e1 === 0 && e3 === 0) ? 0 : 1;
