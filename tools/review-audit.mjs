#!/usr/bin/env node
// review-audit.mjs —— 审阅置信度分级：只读审计 / 按批写入 / 新节点初始化
// 判据与统计口径见 notes/proposal-kb-review-confidence-tier.md（六档表 + 抽样分布）。
//
// 分档（编号即分值，可排序可过滤；判定顺序固定，先命中先落档）：
//   0 无出处占位   —— 无 frontmatter / tags 含 metadata-only / source 是「未确认转录正文」类占位 / source 过短
//   5 人工审阅过   —— 正文/头部含核对记录块（验证状态： / 状态：✅⚠️❌ / 查证结果 / 已核对 / 核对原文 …）
//   1 自标注待核对 —— 含 需回视频核对 / 口述，需回 / 待验证 / 未确认 / 需核对 / 存疑
//   3 单一来源已取证 —— source 含硬读数（commit SHA / file:line / 行号 / pid / 版本号）
//   2 单一来源未取证 —— 有出处但无硬读数（兜底）
//   4 多源交叉核对 —— **默认关闭**（--tier4 开启）。抽样中该形态未稳定成型，见方案 R1。
//
// ⚠️ 已知语义缺陷（2026-10-04 审计，**存量未修复**）—— 读这个数之前先看这里
//
//   档 3 名为「单一来源已取证」，但触发器证明不了取证。RE_HARD 只匹配形态，不匹配语义：
//   出现 `1.2.3`（版本号）或 `foo.md`（裸路径）就算「已取证」，而版本号与路径都不是读数。
//
//   实测（全量 3,242 个档 3 节点，逐类 token 计数 + 人工核对样本）：
//     强证据一类都没命中的有 2,997 个，占 92.4%。
//     强证据的定义：commit SHA / file:line 行号 / 反引号包裹的可执行命令 / 带单位的读数。
//     人工核对反例：
//       agent-canvas-probes   —— source 写「session-11ee2b0b 的 cwd 与标题」，session id 不是读数；
//       api-pack-http-header-handling —— 指到 maskHeaderValue 但无行号、无命令、无读数；
//       agent-multi-writer-discipline —— 只给了 cwd，无命令与读数。
//     人工核对正例：
//       agent-code-not-in-kb-discipline —— 「`git ls-tree -r HEAD --name-only | grep -c jev-playbooks` = 0」，
//       有可复现命令 + 明确读数，且该命令在正文出现。
//
//   拟定的正确判据（三条同时满足才算档 3）：
//     ① source 非空且长度 >= 12；
//     ② 含至少一种强证据 token（commit SHA / file:line / 反引号命令 / 带单位读数）；
//     ③ 该 token 能在正文非代码块中找到对应上下文。
//
//   按新判据重算的分布（只读模拟，未落盘）：
//     档 2  18,271 -> 21,255（+2,984）
//     档 3   3,242 ->    258（-2,984）
//     其余档位不变（0/1/5 档无变化）。
//     即：新判据下 2,997 个存量档 3 会被降为档 2（92.4%）。
//
//   **本轮只修「新节点」，存量不追溯**——理由是降档会让确实读过源码的节点
//   （如 api-pack-http-header-handling）丢掉标记，属于惩罚过度；且 2,997 次逐文件写入
//   应在并发静默窗口内做，不该在有其它会话在写 KB 时执行。
//   重写存量前请先跑 --drift 看判据重算与已存字段的差，确认影响面再动手。
//
//   配套口径声明（引用读数时必须连同这句一起引用）：
//     「格式合法性 100%」—— 仅指 frontmatter 能被真 YAML 解析器读出、字段结构合法；
//     「判据语义正确性」—— 未独立验证，且档 3 已知 92.4% 为弱信号。两者不可混用。
//     审计证据见 notes/audit-review-tier-semantics-2026-10-04.md。
//
// 顺序说明：自标注（1）优先于硬读数（3）。ASR 转录节点的 source 常带「41,579 字」这类
// 计数，但正文整篇待核对；先判 1 可避免转录节点被硬读数抬高到 3。该顺序即抽样所用顺序。
//
// 用法：
//   node tools/review-audit.mjs --stats                 # 只读全库分级统计（不改文件）
//   node tools/review-audit.mjs --stats --json          # 机器可读
//   node tools/review-audit.mjs --select 5:15,3:20,0:10 --dry-run   # 选批预演
//   node tools/review-audit.mjs --select 5:15 --apply --since <iso>  # 写入（带 mtime 门禁）
//   node tools/review-audit.mjs --init notes/<new>.md    # 新节点：建档时直接落初始档位
//   node tools/review-audit.mjs --check-codes          # 校验判据码是否都在登记表内（登记表在 proposal-kb-review-confidence-tier 三·补节）
//   node tools/review-audit.mjs --template               # 打印新节点 frontmatter 模板
//
// 门禁：--apply 只写 mtime 早于 --since 的文件（默认进程启动时刻），避免与并发会话撞车。
// 本脚本默认只读；只有显式 --apply / --init 才写文件。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOTES = path.join(ROOT, 'notes');
const START = Date.now();

const LABEL = { 0: '无出处占位', 1: '自标注待核对', 2: '单一来源未取证', 3: '单一来源已取证', 4: '多源交叉核对', 5: '人工审阅过' };
const PLACEHOLDER = { 0: 'placeholder', 5: 'reviewed-record', 1: 'needs-verify', 3: 'hard-reading', 2: 'single-source', 4: 'cross-source' };

// 2026-12-14 扩展：原正则只认「未确认转录正文|稿件不可见|元数据节点」，
// 漏掉了实际批量写法的「未找到本地转录正文，节点先按元数据空壳登记」——
// 793 个 bili-* 空壳节点 source 非空且长度 >= 12，被误判为档 2「单一来源未取证」，
// 而字段标档 0「无出处占位」才是对的（--drift 实测 1444 -> 651，一致率 94.5% -> 97.5%）。
const RE_PLACEHOLDER = /未确认转录正文|稿件不可见|元数据节点|未找到[^。；;"]{0,12}(正文|转录|原文)|空壳登记|先按元数据/;
const RE_REVIEW = /验证状态[:：]|状态[:：]\s*(?:✅|⚠️|❌|正确|约正确|有争议)|查证结果|已核对|核对原文|人工核对|已回视频|交叉验证/;
const RE_NEEDS = /需回视频核对|口述，需回|待验证|未确认|需核对|存疑|待核实/;
const RE_HARD = /\b[0-9a-f]{7,40}\b|:[0-9]+(?:-[0-9]+)?\b|\bL[0-9]{2,}\b|\bv?[0-9]+\.[0-9]+\.[0-9]+\b|\bpid\s*[0-9]+|\bSHA[0-9a-f]*\b|\/[^ \t"]{3,}\.(?:js|mjs|ts|py|go|md|json|ya?ml|txt)(?::[0-9]+)?/i;
const RE_MULTI = /[^\n]{0,40}(?:commit|测|实测|read|读数)[^\n]{0,40}[\s\S]{0,40}(?:commit|实测|read|读数|文档|对照)/i;

function mdFiles(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mdFiles(p));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}
function fmOf(t) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(t);
  return m ? m[1] : null;
}
function field(fm, k) {
  const m = new RegExp('^' + k + ':[ \t]*([\\s\\S]*?)(?=\\n[a-zA-Z_][a-zA-Z0-9_]*:|$)', 'm').exec(fm);
  return m ? m[1].trim() : '';
}

export function classify(text, { tier4 = false } = {}) {
  const fm = fmOf(text);
  if (fm === null) return { tier: 0, basis: 'no-frontmatter', why: 'frontmatter 缺失' };
  const tags = field(fm, 'tags');
  const src = field(fm, 'source');
  const body = text.slice(text.indexOf('\n---') + 4);
  const hay = body + '\n' + src;

  if (/metadata-only/.test(tags)) return { tier: 0, basis: 'placeholder', why: 'tags 含 metadata-only' };
  if (RE_PLACEHOLDER.test(src)) return { tier: 0, basis: 'placeholder', why: 'source 是未确认占位' };
  if (src.length < 12) return { tier: 0, basis: 'placeholder', why: 'source 过短（<12 字符）' };
  if (RE_REVIEW.test(hay)) return { tier: 5, basis: 'reviewed-record', why: '含核对记录块' };
  if (RE_NEEDS.test(hay)) return { tier: 1, basis: 'needs-verify', why: '含待核对自标注' };
  if (tier4 && RE_MULTI.test(src)) return { tier: 4, basis: 'cross-source', why: 'source 含多类独立出处' };
  if (RE_HARD.test(src)) return { tier: 3, basis: 'hard-reading', why: 'source 含硬读数' };
  return { tier: 2, basis: 'single-source', why: '有出处、无硬读数' };
}

// —— 新判据（--new-criterion）：只影响「本次写入的节点」，存量不追溯 ——
// 档 3 = 单一来源已取证，要求三条同时满足：
//   ① source 非空且长度 >= 12（在 classify 里已判过档 0，这里必然满足）
//   ② source 含至少一种**强证据 token**：commit SHA / file:line 行号 / 反引号包裹的可执行命令 / 带单位的读数
//   ③ 该 token 能在正文**非代码块**中找到对应上下文
// 与旧判据的差别：旧 RE_HARD 只匹配形态（版本号、裸路径也算），新判据要求 token 在正文落地。
const stripFences = (s) => s.replace(/```[\s\S]*?```/g, '');
function strongTokens(src) {
  const toks = [];
  for (const m of src.matchAll(/`([^`]+)`/g)) {
    const inner = m[1];
    if (/\b(ls|grep|cat|git|npm|node|python3?|curl|docker|tar|wc|find|jq|sed|awk|rg)\b/.test(inner)) toks.push(inner);
  }
  // commit SHA 要排除 session id / 纯路径片段这类 7-40 位十六进制误命中。
  // 反例（2026-10-04 实测）：agent-canvas-probes 的 source 写「session-11ee2b0b / session-ae9b3e90 …」，
  // 这些 session id 会被 \b[0-9a-f]{7,40}\b 命中，但它们不是 commit、也不是读数。
  // 判别：前面紧邻 session/sha/hash 之类标识词，或整体像单词而非十六进制串，一律不算。
  for (const m of src.matchAll(/(^|[^0-9a-zA-Z_-])([0-9a-f]{7,40})(?![0-9a-zA-Z])/g)) {
    const before = src.slice(Math.max(0, m.index - 12), m.index).toLowerCase();
    if (/(?:session|sess|sha1?|hash|uuid|id)[^0-9a-z]*$/.test(before)) continue;
    toks.push(m[2]);
    break;
  }
  const fl = src.match(/[\w./-]{3,}\.(?:js|mjs|ts|py|go|md|json|ya?ml|txt):[0-9]+(?:-[0-9]+)?/i); if (fl) toks.push(fl[0]);
  const rd = src.match(/\b\d+(?:\.\d+)?\s*(?:ms|MB|KB|GB|字|条|行|个|次|张|秒|分钟|px|%|B)\b|\b0x[0-9a-f]+\b/); if (rd) toks.push(rd[0]);
  return toks;
}
function classifyNew(text, opts) {
  const fm = fmOf(text);
  if (fm === null) return { tier: 0, basis: 'placeholder', why: 'frontmatter 缺失' };
  const tags = field(fm, 'tags');
  const src = field(fm, 'source');
  const rawBody = text.slice(text.indexOf('\n---') + 4);
  const hay = rawBody + '\n' + src;
  if (/metadata-only/.test(tags)) return { tier: 0, basis: 'placeholder', why: 'tags 含 metadata-only' };
  if (RE_PLACEHOLDER.test(src)) return { tier: 0, basis: 'placeholder', why: 'source 是未确认占位' };
  if (src.length < 12) return { tier: 0, basis: 'placeholder', why: 'source 过短（<12 字符）' };
  if (RE_REVIEW.test(hay)) return { tier: 5, basis: 'reviewed-record', why: '含核对记录块' };
  if (RE_NEEDS.test(hay)) return { tier: 1, basis: 'needs-verify', why: '含待核对自标注' };
  const bodyClean = stripFences(rawBody);
  for (const tok of strongTokens(src)) {
    if (bodyClean.includes(tok)) return { tier: 3, basis: 'hard-reading', why: '强证据 token 在正文落地：' + tok.slice(0, 40) };
  }
  return { tier: 2, basis: 'single-source', why: '有出处、无正文落地的强证据' };
}

function readTiers(files, opts) {
  const rows = [];
  for (const f of files) {
    let txt;
    try { txt = fs.readFileSync(f, 'utf8'); } catch (e) { rows.push({ file: f, err: String(e.message) }); continue; }
    const r = classify(txt, opts);
    rows.push({ file: f, ...r });
  }
  return rows;
}

// —— 写字段：插到 frontmatter 末尾（updated 之后），不改动既有六字段顺序 ——
function writeField(text, tier, basis) {
  const line = 'review: [' + tier + ', "' + LABEL[tier] + '", ' + basis + ']';
  const fm = fmOf(text);
  if (fm === null) return null;
  const fmText = text.slice(0, text.indexOf('\n---') + 4);
  if (/^review:/m.test(fm)) {
    const out = fmText.replace(/^review:.*$/m, line) + text.slice(text.indexOf('\n---') + 4);
    return out;
  }
  const head = fmText.replace(/\r?\n---$/, '');
  return head + '\n' + line + '\n---' + text.slice(text.indexOf('\n---') + 4);
}

function parseSelect(spec) {
  const want = [];
  for (const part of String(spec).split(',')) {
    const m = /^(\d+):(\d+)$/.exec(part.trim());
    if (!m) continue;
    want.push({ tier: Number(m[1]), n: Number(m[2]) });
  }
  return want;
}

const arg = process.argv.slice(2);
const has = (f) => arg.includes(f);
const val = (f) => { const i = arg.indexOf(f); return i > -1 ? arg[i + 1] : null; };
const tier4 = has('--tier4');
// --new-criterion：写入路径（--init / --apply）改用修正后的档 3 判据（强证据 token 需在正文落地）。
// 只影响**本次写入**的节点；已落库字段不追溯重写。--drift / --stats 仍用旧判据，
// 这样新旧读数可直接对比、不会出现「跑一次校验全库漂移」的假象。
const newCriterion = has('--new-criterion');
const opts = { tier4 };
const writeClassify = newCriterion ? classifyNew : classify;

// —— 作用域硬边界（2026-10-04 加）——
// 本工具只读、只写 notes/ 下的 .md。仓库根下的其它目录一律不碰：jev-playbooks/ 是工程代码
// 与运行产物（.py / out_*.json / __pycache__）的载体、portals/ 是公开切片、archives/ 是转录
// 原始归档、tools/ 是工具自身——分级判据是为「知识节点」设计的，对它们没有意义。
// 这里用运行期断言把越界变成错误，而不是靠约定不出错。
const scopeNotes = (p) => {
  const rel = path.relative(NOTES, p);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('越界：本工具只处理 notes/，收到 ' + p);
  return p;
};
const files = mdFiles(NOTES).map(scopeNotes).sort();

// --prefix <前缀>：把选批范围限到某类文件名（如 facts-），实现「一次只碰一类」
const PREFIX = val('--prefix');
const pool = PREFIX ? files.filter((f) => path.basename(f).startsWith(PREFIX)) : files;

// —— --template ——
if (has('--template')) {
  console.log('---');
  console.log('id: <node-id>');
  console.log('title: "<中文标题>"');
  console.log('tags: [method]');
  console.log('related: []');
  console.log('source: "<依据来源：路径+行号 / 实测命令与读数 / commit+日期>"');
  console.log('updated: YYYY-MM-DD');
  console.log('review: [2, "单一来源未取证", single-source]   # 建档后跑 --init 由判据改写');
  console.log('---');
  process.exit(0);
}

// —— --init <file>：新节点建档时落初始档位 ——
if (has('--init')) {
  const target = path.resolve(ROOT, val('--init'));
  scopeNotes(target); // 越界即报错：不给 jev-playbooks/ 之类的工程目录落字段
  if (!fs.existsSync(target)) { console.error('文件不存在：' + target); process.exit(2); }
  const txt = fs.readFileSync(target, 'utf8');
  const r = writeClassify(txt, opts);
  const out = writeField(txt, r.tier, r.basis);
  if (out === null) { console.error('无 frontmatter，无法落字段：' + target); process.exit(1); }
  fs.writeFileSync(target, out);
  console.log('init ' + path.relative(ROOT, target) + ' -> review: [' + r.tier + ', "' + LABEL[r.tier] + '", ' + r.basis + ']  (' + r.why + ')');
  process.exit(0);
}

// —— --stats：只读全库 ——
if (has('--stats')) {
  const rows = readTiers(pool, opts);
  const by = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const why = {};
  for (const r of rows) { if (r.tier !== undefined) by[r.tier]++; why[r.basis] = (why[r.basis] || 0) + 1; }
  const bili = pool.filter((f) => path.basename(f).startsWith('bili-')).length;
  if (has('--json')) {
    console.log(JSON.stringify({ at: new Date().toISOString(), scope: PREFIX || 'all-notes', total: pool.length, bili, nonBili: pool.length - bili, byTier: by, byBasis: why }, null, 2));
    process.exit(0);
  }
  console.log('审阅置信度分级 · 只读统计（不改文件）');
  console.log('root: ' + ROOT + ' | 作用域: notes/' + (PREFIX ? ' 前缀 ' + PREFIX : ' 全部'));
  console.log('本作用域文件数: ' + pool.length + ' | bili-*: ' + bili + ' | 非 bili: ' + (pool.length - bili));
  const pct = (k) => (100 * (by[k] || 0) / pool.length).toFixed(1) + '%';
  console.log('\n档位分布：');
  for (const k of [5, 4, 3, 2, 1, 0]) {
    const n = by[k] || 0;
    console.log('  ' + k + ' ' + LABEL[k] + '\t' + String(n).padStart(6) + '\t' + pct(k));
  }
  console.log('\n判据码分布：');
  for (const [k, v] of Object.entries(why).sort((a, b) => b[1] - a[1])) console.log('  ' + k.padEnd(16) + v);
  if (!tier4) console.log('\n注：档 4 未启用（--tier4 开启）。');
  process.exit(0);
}

// —— --drift：只读漂移复核（不写任何文件）——
// 作用：全库重算判据，与已落库的 review 字段逐条比对，回答「字段有没有随时间腐化」。
// 判读三类结果：
//   consistent  = 重算档位与字段一致（字段仍然可信）
//   drift      = 有 review 字段但重算判据算出别的档位 —— 人工看是判据该改还是字段该改
//   unlabelled = 没有 review 字段 —— 通常是并发会话刚建的新节点，等内容落定再补
// 全程只读：此分支在任何 fs.writeFileSync 之前 return，天然不会与并发写入打架。
if (has('--drift')) {
  const rows = readTiers(pool, opts);
  const byPrefix = {};
  const driftList = [];
  const unlabelledList = [];
  let consistent = 0, drift = 0, unlabelled = 0, badField = 0;
  for (const r of rows) {
    const p = path.basename(r.file).split('-')[0];
    let txt;
    try { txt = fs.readFileSync(r.file, 'utf8'); } catch { continue; }
    const fm = fmOf(txt);
    if (fm === null || !/^review:/m.test(fm)) { unlabelled++; unlabelledList.push(r.file); continue; }
    const m = /^review:[ \t]*\[\s*([0-9]+)\s*,\s*"([^"]*)"\s*,\s*([A-Za-z0-9-]+)\s*\]/m.exec(fm);
    if (!m) { badField++; driftList.push({ file: r.file, why: '字段格式解析不了', stored: fm.match(/^review:.*$/m)[0] }); continue; }
    const storedTier = Number(m[1]);
    if (storedTier === r.tier) { consistent++; byPrefix[p] = (byPrefix[p] || 0) + 1; }
    else {
      drift++;
      driftList.push({ file: r.file, stored: '[' + storedTier + ', ' + m[2] + ', ' + m[3] + ']', computed: '[' + r.tier + ', ' + LABEL[r.tier] + ', ' + r.basis + ']', why: '判据重算与字段不一致' });
    }
  }
  console.log('审阅置信度 · 漂移复核（只读，不写任何文件）');
  console.log('root: ' + ROOT + ' | 作用域: notes/' + (PREFIX || '全部') + ' | 池 ' + pool.length);
  console.log('一致 consistent: ' + consistent + ' | 漂移 drift: ' + drift + ' | 字段格式坏: ' + badField + ' | 未标注 unlabelled: ' + unlabelled);
  const pctN = pool.length ? (100 * consistent / pool.length).toFixed(1) : '0.0';
  console.log('一致率: ' + pctN + '%（一致 / 作用域内全部文件）');
  if (driftList.length) {
    console.log('\n== 漂移明细（人工判：判据过宽还是字段写错）==');
    for (const d of driftList.slice(0, 60)) {
      console.log('  ' + path.relative(ROOT, d.file));
      console.log('    已存: ' + (d.stored || '?'));
      console.log('    重算: ' + (d.computed || '?') + '  — ' + d.why);
    }
    if (driftList.length > 60) console.log('  … 共 ' + driftList.length + ' 条');
  }
  if (unlabelledList.length) {
    console.log('\n== 未标注（多为并发会话刚建的新节点，等内容落定后补）==');
    for (const f of unlabelledList.slice(0, 40)) console.log('  ' + path.relative(ROOT, f));
    if (unlabelledList.length > 40) console.log('  … 共 ' + unlabelledList.length + ' 条');
  }
  process.exit(drift || badField ? 1 : 0);
}

// —— --check-codes：校验 review 第三元素（判据码）是否在登记表内 ——
// 判据码登记表在 notes/proposal-kb-review-confidence-tier.md「三·补」节。
// review-audit 只**生成** 6 种码；人工可自定义码，但每个新码必须登记，否则无法审计。
// 退出码：0 = 全部码已登记；1 = 有未登记码（说明新增了码但没更新登记表）。
if (has('--check-codes')) {
  const MACHINE = new Set(['no-frontmatter', 'placeholder', 'reviewed-record', 'needs-verify', 'cross-source', 'hard-reading', 'single-source']);
  const MANUAL = new Set(['self-check', 'verified', 'multi-source', 'unreviewed', 'unreviewed-record', 'soft-reading', 'personal-narrative', 'sampled', 'low-credibility', 'recorded', 'user-confirmed', 'user-designated', 'superseded', 'live-test']);
  const STD_LABELS = new Set(Object.values(LABEL));
  const counts = new Map();
  const unknown = [];
  // 2026-12-15 补：label 与 tier 冲突。label 允许写描述性长文本（485 种变体，合法），
  // 但若 label 恰好用了**某个标准档位名**且与自身 tier 不符，就是填错档位——语义直接相反，
  // 例如 L2「单一来源未取证」被写成 L2「单一来源已取证」。实测全库 20 处，已全部改正。
  const labelConflicts = [];
  const rowsAll = readTiers(pool, opts);
  for (const r of rowsAll) {
    let txt; try { txt = fs.readFileSync(r.file, 'utf8'); } catch { continue; }
    const fm = fmOf(txt);
    if (fm === null) continue;
    const m = /^review:[ \t]*\[\s*([0-9]+)\s*,\s*"([^"]*)"\s*,\s*([A-Za-z0-9-]+)\s*\]/m.exec(fm);
    if (!m) continue;
    const tier = Number(m[1]);
    const label = m[2];
    const code = m[3];
    counts.set(code, (counts.get(code) || 0) + 1);
    if (!MACHINE.has(code) && !MANUAL.has(code)) unknown.push({ file: r.file, code });
    if (STD_LABELS.has(label) && label !== LABEL[tier]) {
      labelConflicts.push({ file: r.file, tier, label, shouldBe: LABEL[tier] });
    }
  }
  console.log('判据码登记表校验');
  console.log('root: ' + ROOT + ' | 池 ' + pool.length);
  console.log('');
  console.log('机器生成的 7 种码：');
  for (const c of [...MACHINE].sort()) console.log('  ' + c.padEnd(20) + (counts.get(c) || 0));
  console.log('人工自定义的 14 种码：');
  for (const c of [...MANUAL].sort()) console.log('  ' + c.padEnd(20) + (counts.get(c) || 0));
  console.log('');
  const total = [...counts.values()].reduce((a2, b2) => a2 + b2, 0);
  console.log('码总数: ' + counts.size + ' | 条目总数: ' + total + ' | 未登记: ' + unknown.length);
  for (const u of unknown.slice(0, 20)) console.log('  [未登记] ' + path.relative(ROOT, u.file) + '  code=' + u.code);
  console.log('档位名与 tier 冲突: ' + labelConflicts.length);
  for (const c of labelConflicts.slice(0, 20)) {
    console.log('  [冲突] ' + path.relative(ROOT, c.file) + '  L' + c.tier + ' «' + c.label + '» 应为 «' + c.shouldBe + '»');
  }
  console.log('');
  const bad = unknown.length + labelConflicts.length;
  console.log('result: ' + (bad === 0
    ? 'OK（全部码已登记，无档位名冲突）'
    : 'GAPS FOUND（' + (unknown.length ? unknown.length + ' 个未登记码，需补进 proposal-kb-review-confidence-tier 三·补节' : '')
      + (unknown.length && labelConflicts.length ? '；' : '')
      + (labelConflicts.length ? labelConflicts.length + ' 处档位名与 tier 冲突' : '') + '）'));
  process.exit(bad === 0 ? 0 : 1);
}

// —— 选批 ——
if (!val('--select')) { console.error('需要 --select <tier:n,...> 或 --stats / --init / --template'); process.exit(2); }
const want = parseSelect(val('--select'));

// --only-new：只挑还没 review 字段的文件。加它是因为不加时每档取「前 N 个」，
// 已标注的文件会把未标注的挤出配额，第二轮 pass 就写入 0 个。
// 判定内联进 readTiers（读一次就定），避免为每个候选再全量读一遍盘——全库 25k 文件下那是分钟级。
const onlyNew = has('--only-new');
function readTiersOne(f) {
  let txt;
  try { txt = fs.readFileSync(f, 'utf8'); } catch (e) { return { file: f, err: String(e.message) }; }
  const fm = fmOf(txt);
  const already = fm !== null && /^review:/m.test(fm);
  const r = writeClassify(txt, opts);
  return { file: f, ...r, already };
}
// --files-list <路径>：直接从文件清单读入作用域。补标剩余少量节点时用——
// 全库扫描一轮要读 25k 个文件（分钟级），只为处理几百个；给清单就只读清单里的。
const FL = val('--files-list');
let scopeFiles = pool;
if (FL) {
  const listPath = path.resolve(ROOT, FL);
  scopeFiles = fs.readFileSync(listPath, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)
    .map((s) => scopeNotes(path.resolve(ROOT, s)));
}
const rows = onlyNew ? scopeFiles.map(readTiersOne).filter((r) => !r.already)
  : readTiers(scopeFiles, opts);
const picked = [];
for (const w of want) {
  const cand = rows.filter((r) => r.tier === w.tier);
  for (let i = 0; i < Math.min(w.n, cand.length); i++) picked.push(cand[i]);
}
const apply = has('--apply');
const dry = has('--dry-run') || !apply;
const since = val('--since') ? Date.parse(val('--since')) : START;
const skipped = [];
const written = [];
const unchanged = [];

for (const r of picked) {
  const st = fs.statSync(r.file);
  if (st.mtimeMs > since) { skipped.push({ file: path.relative(ROOT, r.file), reason: 'mtime 新于批次起点（有会话在写）' }); continue; }
  if (/^review:/m.test(fmOf(fs.readFileSync(r.file, 'utf8')) || '')) { unchanged.push(path.relative(ROOT, r.file)); continue; }
  if (apply) {
    const txt = fs.readFileSync(r.file, 'utf8');
    const out = writeField(txt, r.tier, r.basis);
    if (out === null) { skipped.push({ file: path.relative(ROOT, r.file), reason: '无 frontmatter' }); continue; }
    fs.writeFileSync(r.file, out);
    written.push(path.relative(ROOT, r.file));
  } else {
    written.push(path.relative(ROOT, r.file) + '  -> review: [' + r.tier + ', "' + LABEL[r.tier] + '", ' + r.basis + ']');
  }
}

console.log((dry ? 'DRY-RUN' : 'APPLY') + ' 选批 ' + (val('--select')) + ' | 作用域: notes/' + (PREFIX || '全部') + ' | 池 ' + pool.length + ' | 进程启动 ' + new Date(START).toISOString());
console.log('选中: ' + picked.length + ' | 将处理: ' + written.length + ' | 已有 review 字段跳过: ' + unchanged.length + ' | 并发门禁跳过: ' + skipped.length);
const dist = {};
for (const r of picked) dist[r.tier] = (dist[r.tier] || 0) + 1;
console.log('选中档位分布: ' + Object.keys(dist).sort().map((k) => k + '(' + LABEL[k] + ')=' + dist[k]).join('  '));
if (skipped.length) { console.log('\n跳过的文件：'); for (const s of skipped) console.log('  ' + s.file + '  — ' + s.reason); }
console.log('\n' + (dry ? '以下为预演清单（未写任何文件）：' : '已写入：'));
for (const w of written.slice(0, 200)) console.log('  ' + w);
if (written.length > 200) console.log('  … 共 ' + written.length + ' 条');
if (unchanged.length) { console.log('\n已带 review 字段（幂等跳过）: ' + unchanged.length); }
process.exit(0);
