#!/usr/bin/env node
// check-archive-orphans.mjs —— archives 反向覆盖检查（第 10 道门 check-archive-refs 的反向盲区）
// 为什么需要它：check-archive-refs 只查「节点引用 → 文件是否存在」，
//   查不出「文件存在 → 但全库无任何节点引用它」的孤儿归档。
//   这类文件占着 archives/ 体积，读者无从发现，也无法判断是否还有价值。
// 判据：遍历 archives/ 下所有文件，收集 notes/ + indexes/ 中所有反引号/内联引用提到的
//   archives 路径，未被任何节点提及的文件记为孤儿。
// 用法: node tools/check-archive-orphans.mjs [--json] [--all]
//   --all 输出全部孤儿（默认只输出前 40 条）
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(import.meta.url), '..', '..');
const json = process.argv.includes('--json');
const all = process.argv.includes('--all');

// 1) 收集 archives 下全部文件（递归）
const archiveFiles = [];
const walkArch = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { walkArch(p); continue; }
    archiveFiles.push(relative(ROOT, p).replace(/\\/g, '/'));
  }
};
walkArch(join(ROOT, 'archives'));

// 2) 收集 notes/ + indexes/ 中所有提到的 archives 路径（反引号内 + 内联链接 + source 裸路径）
const mentioned = new Set();
const walkDocs = (d) => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) { walkDocs(p); continue; }
    if (!e.name.endsWith('.md')) continue;
    const t = readFileSync(p, 'utf8');
    for (const m of t.matchAll(/archives\/[^\s`"'()\[\]<>，。、；）】]+/g)) {
      let s = m[0].replace(/[.,;:]+$/, '');
      // 去掉 markdown 链接尾巴 ) 与引号
      s = s.replace(/[)）"']+$/, '');
      mentioned.add(s);
    }
  }
};
walkDocs(join(ROOT, 'notes'));
walkDocs(join(ROOT, 'indexes'));

// 3) 判定孤儿：archives 文件既没有被完整路径提到，也没有被「目录 + 文件名」后缀提到
// 关键修正（2026-12-14）：节点常写目录级引用（如「archives/space-lists 全部 47 UP」），
//   此时目录下所有文件都算被覆盖。只写文件名/目录尾部的简写也认。
const orphans = [];
let totalBytes = 0;
const mentionedArr = [...mentioned];
const mentionedSet = new Set(mentionedArr.map((m) => m.replace(/\/+$/, '')));
// 目录前缀索引：所有提到的路径 + 它们的祖先目录，便于 O(深度) 判定目录级覆盖
// 关键修正（2026-12-14 第二轮）：`archives` 根本身不具备覆盖力——
//   否则任何一条 `archives/xxx.txt` 引用都会让 archives 进覆盖集，全部 14823 个文件被误判为已覆盖（实测孤儿恒为 0）。
//   只允许 archives 之下至少一级子目录（如 `archives/space-lists`）作为覆盖单元。
const coveredDirs = new Set();
for (const m of mentionedSet) {
  const segs = m.split('/');
  for (let i = 2; i <= segs.length; i++) coveredDirs.add(segs.slice(0, i).join('/'));
}
for (const f of archiveFiles) {
  const st = statSync(join(ROOT, f));
  totalBytes += st.size;
  const segs = f.split('/');
  const base = segs[segs.length - 1];
  let hit = mentionedSet.has(f);
  if (!hit) {
    // 目录级覆盖：f 的任一祖先目录被提到
    for (let i = 1; i < segs.length; i++) {
      if (coveredDirs.has(segs.slice(0, i).join('/'))) { hit = true; break; }
    }
  }
  if (!hit && mentionedSet.has(base)) hit = true;   // 只写文件名
  if (!hit) orphans.push({ path: f, bytes: st.size });
}

orphans.sort((a, b) => b.bytes - a.bytes);
const orphanBytes = orphans.reduce((s, o) => s + o.bytes, 0);

if (json) {
  console.log(JSON.stringify({
    archiveFiles: archiveFiles.length,
    totalBytes,
    mentioned: mentioned.size,
    orphans: orphans.length,
    orphanBytes,
    items: all ? orphans : orphans.slice(0, 40),
  }, null, 2));
} else {
  console.log('archives 反向覆盖检查（文件 → 是否被节点引用）');
  console.log('root:', ROOT);
  console.log('归档文件:', archiveFiles.length, '| 总体积:', (totalBytes / 1048576).toFixed(1), 'MB');
  console.log('节点提到的 archives 路径:', mentioned.size);
  console.log('孤儿文件:', orphans.length, '| 孤儿体积:', (orphanBytes / 1048576).toFixed(1), 'MB');
  const show = all ? orphans : orphans.slice(0, 40);
  for (const o of show) console.log('  ' + (o.bytes / 1024).toFixed(0).padStart(8) + ' KB  ' + o.path);
  if (!all && orphans.length > 40) console.log('  … 共 ' + orphans.length + ' 条（--all 查看全部）');
  console.log('result:', orphans.length === 0 ? 'OK' : 'GAPS FOUND');
}
process.exit(orphans.length === 0 ? 0 : 1);
