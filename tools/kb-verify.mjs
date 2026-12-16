#!/usr/bin/env node
// kb-verify.mjs —— 不依赖 bash 的全库自检（与 tools/check-links.sh 同口径，便于在无 shell 的 preset 里自查）
// 用法: node tools/kb-verify.mjs [--jobs N]   （N 默认 64；0 = 同步串行，便于排查）
// 检查：悬空链接 / notes 是否被索引层（INDEX.md 或 indexes/*.md）登记 / 每个节点 frontmatter 六字段 / 文件末尾换行
// 链接格式：兼容 Obsidian [[双链]] 与标准 Markdown [标题](相对路径)
// 性能：每个文件只读一次，所有检查在内存里从同一份内容派生；并发读用于掩盖 /mnt/e (drvfs) 的单文件往返延迟。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOTES = path.join(ROOT, 'notes');
const INDEXES = path.join(ROOT, 'indexes');

const jobsArg = process.argv.indexOf('--jobs');
const JOBS = jobsArg > -1 ? Math.max(0, Number(process.argv[jobsArg + 1]) | 0) : 64;

const allMd = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== '.git' && e.name !== 'uploads') walk(p); }
    else if (e.name.endsWith('.md')) allMd.push(p);
  }
};
walk(ROOT);
const ids = new Set(allMd.map((f) => path.basename(f, '.md')));
const stripCode = (t) => t.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
// 双格式解析：兼容 Obsidian [[双链]] 与标准 Markdown [标题](相对路径)；md 链接取目标 basename 为 id；glob 通配目标（* ?）不算链接
const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|\[[^\]]*\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g;
const targetOf = (m) => {
  if (m[1]) return m[1].trim();
  if (/[*?]/.test(m[2])) return null;
  if (/^https?:\/\//.test(m[2])) return null; // 外链（http/https 绝对 URL）不算库内目标
  return m[2].split('/').pop().replace(/\.md$/, '').trim();
};
const isRegistry = (f) => f === path.join(ROOT, 'INDEX.md') || f.startsWith(INDEXES + path.sep);

// 每个文件只读一次：读完立刻派生 4 项结果（链接目标 / 登记 / frontmatter / 末尾换行），随后丢弃正文，避免峰值内存翻倍。
const noteSet = new Set(allMd.filter((f) => f.startsWith(NOTES + path.sep)));
const danglingPer = new Array(allMd.length);   // [from, target][]
const regPer = new Array(allMd.length);       // Set<target> | null
const fmPer = new Map();                       // index -> [what][]
const nlPer = new Array(allMd.length);        // boolean

const REQUIRED = ['id', 'title', 'tags', 'related', 'source', 'updated'];

// 单一实现：读到的正文一次性派生全部四项结果。
// 关键：stripCode 与 frontmatter 都基于原始 text（frontmatter 不该被代码块剥离影响）。
const analyze = (i, text) => {
  const f = allMd[i];
  const base = path.basename(f, '.md');

  // 1) 末尾换行：只看最后一个字符
  nlPer[i] = !text.endsWith('\n');

  // 2) 链接扫描（去掉代码块与行内代码）
  const stripped = stripCode(text);
  const d = [];
  const seen = new Set();
  linkRe.lastIndex = 0;
  let m;
  while ((m = linkRe.exec(stripped)) !== null) {
    const t = targetOf(m);
    if (t === null) continue;
    if (t === base) continue;
    if (!ids.has(t)) d.push([base, t]);
    if (isRegistry(f)) seen.add(t);
  }
  danglingPer[i] = d;
  if (isRegistry(f)) regPer[i] = seen;

  // 3) frontmatter 六字段（仅 notes）
  if (noteSet.has(f)) {
    const issues = [];
    const fm = /^---\n([\s\S]*?)\n---/.exec(text);
    if (!fm) { issues.push('no frontmatter'); }
    else {
      for (const k of REQUIRED) if (!new RegExp(`^${k}:`, 'm').test(fm[1])) issues.push(k);
      const idLine = /^id:\s*(\S+)/m.exec(fm[1]);
      if (!idLine || idLine[1] !== base) issues.push(`id mismatch (${idLine ? idLine[1] : '?'})`);
    }
    fmPer.set(i, issues);
  }
};

const t0 = Date.now();
if (JOBS === 0) {
  for (let i = 0; i < allMd.length; i++) analyze(i, fs.readFileSync(allMd[i], 'utf8'));
} else {
  const fsp = fs.promises;
  let next = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= allMd.length) return;
      analyze(i, await fsp.readFile(allMd[i], 'utf8'));
    }
  };
  await Promise.all(Array.from({ length: Math.min(JOBS, allMd.length) }, worker));
}
const scanMs = Date.now() - t0;

// 汇总（保持与旧版一致：按 walk 顺序输出 dangling / frontmatter / newline；孤儿按字典序）
const dangling = danglingPer.flat();
const registered = new Set();
for (const s of regPer) if (s) for (const t of s) registered.add(t);
const noteIdx = [];
for (let i = 0; i < allMd.length; i++) if (noteSet.has(allMd[i])) noteIdx.push(i);
const noteIds = noteIdx.map((i) => path.basename(allMd[i], '.md'));
const orphans = noteIds.filter((id) => !registered.has(id)).sort();
const missingFm = [];
for (const i of noteIdx) for (const w of (fmPer.get(i) || [])) missingFm.push([path.basename(allMd[i], '.md'), w]);
const endsNl = [];
for (let i = 0; i < allMd.length; i++) if (nlPer[i]) endsNl.push(path.relative(ROOT, allMd[i]));

const out = [];
out.push(`root: ${ROOT}`);
out.push(`scanned .md: ${allMd.length} | note ids: ${noteIds.length}`);
out.push(`== dangling links (${dangling.length}) ==`);
for (const [from, t] of dangling) out.push(`  ${from} -> [[${t}]]`);
out.push(`== orphans (${orphans.length}) ==`);
for (const o of orphans) out.push(`  ${o}`);
out.push(`== frontmatter issues (${missingFm.length}) ==`);
for (const [id, what] of missingFm) out.push(`  ${id}: ${what}`);
out.push(`== files not ending with newline (${endsNl.length}) ==`);
for (const f of endsNl) out.push(`  ${f}`);
out.push(`index coverage: ${noteIds.length - orphans.length}/${noteIds.length}`);
out.push(`result: ${dangling.length === 0 && orphans.length === 0 && missingFm.length === 0 ? 'OK' : 'ISSUES FOUND'}`);
console.log(out.join('\n'));
if (JOBS !== 0) console.error(`[kb-verify] scanned ${allMd.length} files in ${(scanMs / 1000).toFixed(1)}s (jobs=${JOBS})`);
process.exit(dangling.length === 0 && orphans.length === 0 && missingFm.length === 0 ? 0 : 1);
