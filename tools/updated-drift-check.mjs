#!/usr/bin/env node
// updated-drift-check.mjs —— updated 字段漂移检查（README 纪律：updated 只写日期，改文件即更新）
// 判据：文件 git 提交日期 > frontmatter updated 字段 = 漂移（文件改了但日期没同步）
// 用法: node tools/updated-drift-check.mjs [--since=YYYY-MM-DD]   # 默认 30 天窗口
// 实现：单次 git log --name-only 构建 提交日期→文件 映射，避免逐文件 git log（26k 文件会超时）
import { readFileSync, readdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = process.argv.slice(2);
const sinceMatch = arg.find(a => a.startsWith('--since='));
const SINCE = sinceMatch ? sinceMatch.slice(8) : '30 days ago';

// 单次扫描：提交日期 → 该提交触碰的文件
const out = execSync(`git log --since="${SINCE}" --name-only --format=%cs`, { cwd: ROOT, encoding: 'utf8' });
const commitDates = new Map(); // file → 最近提交日期
let currentDate = null;
for (const line of out.split('\n')) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(line.trim())) { currentDate = line.trim(); continue; }
  if (!currentDate || !line.trim()) continue;
  // git log 默认新→旧：首次遇到即最新提交，后面的旧提交不应覆盖
  if (!commitDates.has(line.trim())) commitDates.set(line.trim(), currentDate);
}

const drift = [];
let checked = 0;
for (const rel of commitDates.keys()) {
  const [firstDir, ...rest] = rel.split('/');
  if (firstDir !== 'notes' && firstDir !== 'indexes') continue;
  const p = join(ROOT, rel);
  try { if (!readFileSync(p, 'utf8').startsWith('---')) continue; } catch { continue; }
  checked++;
  const commitDate = commitDates.get(rel);
  const t = readFileSync(p, 'utf8');
  const m = /^updated:[ \t]*(.+)$/m.exec(t);
  if (!m) { drift.push([rel, '无 updated 字段', commitDate]); continue; }
  const updated = m[1].trim().replace(/^["']|["']$/g, '');
  if (updated < commitDate) drift.push([rel, 'updated=' + updated, 'commit=' + commitDate]);
}

console.log('updated 漂移检查（git 提交晚于 updated 的文件）');
console.log('窗口: ' + SINCE + ' 内提交的文件: ' + checked);
if (drift.length === 0) { console.log('result: OK'); process.exit(0); }
console.log('漂移: ' + drift.length);
for (const [f, detail, commit] of drift.slice(0, 50)) console.log('  ' + f + ' :: ' + detail + ' (' + commit + ')');
if (drift.length > 50) console.log('  … 共 ' + drift.length + ' 条');
console.log('result: GAPS FOUND');
process.exit(1);