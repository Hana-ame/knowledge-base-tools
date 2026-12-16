#!/usr/bin/env node
// unfiled-migrate.mjs — 一次性迁移：把 indexes/unfiled.md 的挂入节点路由到正式索引
// 用法: node tools/unfiled-migrate.mjs           # dry-run，输出计划（不写文件）
//       node tools/unfiled-migrate.mjs --apply   # 应用迁移
// 原则：
//   - 每条都落到“合适的索引”；没有合适索引时新建（本脚本新建 people.md / placeholders.md / per-UP 页）。
//   - 只删“本脚本迁移成功”的 unfiled 行；不删除任何 note 文件。
//   - 写回 unfiled 前重新读当前文件，按 id 集合过滤，避免并行会话并发写入被吞。
//   - 校验语义与 tools/check-links.sh 一致：登记边 = INDEX.md 与 indexes/* 的链接（不含 unfiled 自身）。
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(import.meta.dirname, '..');
const notesDir = path.join(ROOT, 'notes');
const indexesDir = path.join(ROOT, 'indexes');
const APPLY = process.argv.includes('--apply');

// ---------- 1) 全库登记边（排除 unfiled） ----------
const allMd = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (!['node_modules', '.git', 'troubleshooting'].includes(e.name)) walk(p); } else if (e.name.endsWith('.md')) allMd.push(p); } };
walk(ROOT);
const stripCode = (t) => t.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]|\[[^\]]*\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g;
const targetOf = (m) => { if (m[1]) return m[1].trim(); if (/[*?]/.test(m[2])) return null; return m[2].split('/').pop().replace(/\.md$/, '').trim(); };
const registry = new Map();
for (const f of allMd) {
  const id = path.basename(f, '.md');
  const text = stripCode(fs.readFileSync(f, 'utf8'));
  if (!(f === path.join(ROOT, 'INDEX.md') || (f.startsWith(indexesDir + path.sep) && !f.endsWith('unfiled.md')))) continue;
  let m;
  while ((m = linkRe.exec(text)) !== null) {
    const t = targetOf(m);
    if (t === null || t === id) continue;
    if (!registry.has(t)) registry.set(t, new Set());
    registry.get(t).add(id);
  }
}
const hasReg = (id) => registry.has(id) && registry.get(id).size > 0;
const readNote = (id) => { const f = path.join(notesDir, id + '.md'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
const isShell = (id) => { const t = readNote(id); return t !== null && /tags:\s*\[[^\]]*metadata-only[^\]]*\]/.test(t); };
// 标题解析：兼容 title: "x" / title: 'x' / title: x（不带引号；库内大量不带引号）
const oneLine = (id) => {
  const t = readNote(id); if (!t) return '';
  const m = t.match(/^title:[ \t]*(?:"([^"]*)"|'([^']*)'|([^\n#][^\n]*?))[ \t]*$/m);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').replace(/\s+/g, ' ').trim() : '';
};

// ---------- 2) unfiled 真实条目 ----------
const entryRe = /^\- \[\[([^\]|#]+)[^\]]*\]\]\s*(?:—\s*(.*))?$|^\- \[([^\]]+)\]\((\.\.\/notes\/[^)]+\.md)\)\s*(?:—\s*(.*))?$/;
const readUf = () => fs.readFileSync(path.join(indexesDir, 'unfiled.md'), 'utf8').split('\n');
function parseUf(lines) {
  const out = [];
  for (const line of lines) { const m = entryRe.exec(line); if (m) out.push({ id: (m[1] || m[3]).trim(), desc: (m[2] || m[5] || '').trim(), line }); }
  return out;
}
const entries = parseUf(readUf());
console.log('unfiled entries:', entries.length);

// ---------- 3) UP 映射 ----------
const upPages = new Set(fs.readdirSync(indexesDir).filter((f) => /^bili-up-.*\.md$/.test(f)).map((f) => f.replace(/\.md$/, '')));
const upNameToMid = {};
const upIdxText = fs.readFileSync(path.join(indexesDir, 'bili-up-index.md'), 'utf8');
const rowRe = /\|\s*([^|]+?)\s*\|\s*\[[^\]]+\]\((bili-up-(\d+))(?:\.md)?\)/g;
let m;
while ((m = rowRe.exec(upIdxText)) !== null) upNameToMid[m[1].replace(/⚠️.*/, '').trim()] = m[3];
// 新 UP（unfiled 补建页）：切片达人 / 老北京南城人 / 帝都南城人 / 固液（mid 从节点正文取证）
const NEW_UP_MID = { '切片达人': '672607711', '老北京南城人': '43851337', '帝都南城人': '5814222', '固液': '99142218' };
const KNOWN_UPS = new Set([...Object.keys(upNameToMid), ...Object.keys(NEW_UP_MID)]);
function resolveUp(id) {
  const t = readNote(id);
  if (t === null) return null;
  const relM = t.match(/related:\s*\[([\s\S]*?)\n\]/);
  if (relM) {
    const rr = /bili-up-([a-zA-Z0-9\u4e00-\u9fa5]+)/g; let z;
    while ((z = rr.exec(relM[1])) !== null) {
      const v = z[1];
      if (['glossary', 'index', 'videos', 'categories'].includes(v)) continue; // 词表/索引引用不是 UP
      return v;
    }
  }
  const archM = t.match(/archives\/bili-transcripts-[0-9a-zA-Z-]+?\/([^\/]+?)\//);
  if (archM && !/^BV/.test(archM[1])) return archM[1].trim();
  // tags 里出现已知 UP 名（牢节/牢A 等系列节点 tags 带「切片达人」）
  const tagsM = t.match(/^tags:\s*\[([^\]]+)\]/m);
  if (tagsM) { for (const tg of tagsM[1].split(',').map((s) => s.trim())) if (KNOWN_UPS.has(tg)) return tg; }
  const tiM = t.match(/（([^（·]+?)\s*·\s*\d{4}/);
  if (tiM) return tiM[1].trim();
  if (/小艾同学|万马飞腾/.test(t)) return '万马飞腾';
  return null;
}
function pageForUp(up) {
  if (!up) return null;
  if (/^\d+$/.test(up)) return 'bili-up-' + up;
  if (NEW_UP_MID[up]) return 'bili-up-' + NEW_UP_MID[up];
  if (upNameToMid[up]) return 'bili-up-' + upNameToMid[up];
  return null;
}

// ---------- 4) 目的地表 ----------
const KNOWLEDGE_DEST = {
  'proj-langgraph-eval': 'proj-chatto.md', 'proj-chatto-langgraph-report': 'proj-chatto.md',
  'ci-langflow-is-not-langgraph-frontend': 'tags-form.md', 'path-langgraph-topology-ab': 'proj-chatto.md',
  'ci-wrong-topology-fails-silently': 'tags-form.md', 'ci-pynput-x11-unmapped-key-hangs': 'tags-form.md',
  'facts-audio-to-text-methods': 'model-features.md',
  'kb-audit-2026-09-19': 'section-engineering.md', 'kb-ntfs-migration-2026-09-19': 'section-engineering.md',
  'kb-merge-d2e-2026-09-25': 'section-engineering.md',
  'facts-moc3-json-viewer-deploy': 'tags-form.md', 'pit-web-tool-ui-issue-categories': 'section-troubleshooting.md',
  'proj-api-pack-gemini-aistudio-2026-09-24': 'proj-api-pack.md',
  'facts-google-aistudio-gemini-openai-2026-09-24': 'proj-api-pack.md',
  'ci-gemma-4-openai-compat-quirks-2026-09-24': 'proj-api-pack.md',
  'record-format-user-requirements': 'user-profile.md',
  'practice-handle-interrupted-task': 'tags-form.md', 'agent-talk-plain-words-discipline': 'tags-form.md',
  'discipline-kb-log-recurring-pitfalls': 'tags-form.md',
  'facts-recurring-pitfalls-2026-09': 'section-troubleshooting.md',
  'facts-cf-pages-deploy-2026-09': 'proj-peerdrive.md',
  'facts-path-traversal-audit-2026-09': 'proj-peerdrive.md',
  'facts-security-audit-other-attacks-2026-09': 'proj-peerdrive.md',
  'discipline-privacy-gate-before-sharing': 'tags-form.md',
  'file-adult-content-locations': 'device-wsl.md',
  'simple-ai-stx-etx-format': 'proj-simple-ai.md', 'simple-ai-chain-source-x10': 'proj-simple-ai.md',
  'simple-ai-subtraction-coverage-gap': 'proj-simple-ai.md', 'simple-ai-neg-rate-exploration': 'proj-simple-ai.md',
  'simple-ai-length-generalization-md8': 'proj-simple-ai.md',
};
const PREFIX_DEST = {
  'proj-': 'project.md', 'pit-': 'section-troubleshooting.md', 'method-': 'tags-form.md',
  'design-': 'tags-form.md', 'ref-': 'tags-form.md', 'patch-': 'tags-form.md', 'practice-': 'tags-form.md',
  'record-': 'user-profile.md', 'file-': 'file-management.md', 'zen-': 'tags-form.md',
};
// 某 UP 的批次登记节点 → 该 UP 页
const BATCH_UP = [[/^bili-切片达人-\d{8}/, '切片达人'], [/^bili-奇异脑博士-\d{8}/, '奇异脑博士'], [/^bili-瓜熟迪落拉-\d{8}/, '瓜熟迪落拉'], [/^bili-万马飞腾-\d{8}/, '万马飞腾']];

// ---------- 5) 分类 ----------
const plan = [];
const summary = {};
const addP = (p) => { plan.push(p); summary[p.action] = (summary[p.action] || 0) + 1; };
for (const e of entries) {
  const id = e.id;
  if (readNote(id) === null) { addP({ ...e, action: 'DELETE-LINE', note: '行指向不存在文件（悬空行，删行）' }); continue; }
  if (hasReg(id)) { addP({ ...e, action: 'DELETE-REDUNDANT', note: '已另有登记边（冗余行）' }); continue; }

  // 词表（真实）→ bili-glossaries.md
  if (!isShell(id) && /^(bili-field-glossary|bili-up-glossary|bili-transcription-glossary)/.test(id)) {
    addP({ ...e, action: 'GLOSSARY', dest: 'bili-glossaries.md', note: '词表 → bili-glossaries.md' }); continue;
  }
  // UP 档案 → 对应 per-UP 页（没有页面时退到 bili-up-index.md）
  if (/^up-\d+/.test(id)) {
    const mid = id.replace('up-', '');
    const page = upPages.has('bili-up-' + mid) ? 'bili-up-' + mid : 'bili-up-index.md';
    addP({ ...e, action: 'KNOWLEDGE', dest: page + '.md', note: `UP 档案 → ${page}` }); continue;
  }
  // 人物（含壳）→ 新建 people.md
  if (/^person-/.test(id)) { addP({ ...e, action: 'PERSON', note: '人物档案 → indexes/people.md' }); continue; }
  // space 档案 → 对应 per-UP 页
  if (/^bi-space-老北京南城人/.test(id)) { addP({ ...e, action: 'KNOWLEDGE', dest: 'bili-up-43851337.md', note: '空间档案 → 老北京 per-UP 页' }); continue; }
  if (/^bi-space-帝都南城人/.test(id)) { addP({ ...e, action: 'KNOWLEDGE', dest: 'bili-up-5814222.md', note: '空间档案 → 帝都 per-UP 页' }); continue; }
  // 批次登记（bili-<UP>-日期-...）→ 该 UP 页
  let batchUp = null;
  for (const [re, up] of BATCH_UP) if (re.test(id)) { batchUp = up; break; }
  if (batchUp) { addP({ ...e, action: 'VIDEO-APPEND', page: pageForUp(batchUp), up: batchUp, note: `批次登记 → ${pageForUp(batchUp)}` }); continue; }
  // bili- 万马飞腾/小艾 slug 节点
  if (/^(bili-万马飞腾-|小艾同学|【小艾同学|小艾夜电台)/.test(id)) {
    addP({ ...e, action: 'VIDEO-APPEND', page: 'bili-up-3117227', up: '万马飞腾', note: '万马飞腾/小艾 slug → bili-up-3117227' }); continue;
  }
  // 视频节点：按 UP 路由
  if (/^(bili-BV|bi-BV|bli-BV|bi-li-BV|bi\d{4,}|billing-BV|bilir-)/.test(id)) {
    const up = resolveUp(id);
    const page = pageForUp(up);
    if (page) {
      const act = upPages.has(page) ? 'VIDEO-APPEND' : 'VIDEO-NEWPAGE';
      addP({ ...e, action: act, page, up, note: `UP=${up} → ${page}(${upPages.has(page) ? '追加' : '新建'})` });
    } else if (isShell(id)) {
      addP({ ...e, action: 'PLACEHOLDER', note: '元数据壳且 UP 未知 → placeholders.md' });
    } else {
      addP({ ...e, action: 'PLACEHOLDER', note: 'UP 无法确定 → placeholders.md（占位待归类）' });
    }
    continue;
  }
  // 元数据壳（非视频）→ placeholders.md（新建索引）
  if (isShell(id)) { addP({ ...e, action: 'PLACEHOLDER', note: '元数据壳 → placeholders.md' }); continue; }
  // 知识节点
  if (KNOWLEDGE_DEST[id]) { addP({ ...e, action: 'KNOWLEDGE', dest: KNOWLEDGE_DEST[id], note: `→ ${KNOWLEDGE_DEST[id]}` }); continue; }
  let pd = null;
  for (const [pre, dest] of Object.entries(PREFIX_DEST)) if (id.startsWith(pre)) { pd = dest; break; }
  if (pd) { addP({ ...e, action: 'KNOWLEDGE', dest: pd, note: `${id.split('-')[0]}-* → ${pd}` }); continue; }
  if (/^(opinion-|guide-|naming-)/.test(id)) { addP({ ...e, action: 'KNOWLEDGE', dest: 'INDEX.md', note: 'note 级索引 → INDEX.md' }); continue; }
  if (/^(ci-|facts-|path-|agent-|discipline-)/.test(id)) { addP({ ...e, action: 'KNOWLEDGE', dest: 'tags-form.md', note: '形态标签节点 → tags-form.md' }); continue; }
  // 兜底：真实节点但无合适索引 → placeholders.md（占位待归类，保证不出孤儿）
  addP({ ...e, action: 'PLACEHOLDER', note: '无合适索引 → placeholders.md（待归类）' });
}
console.log('\n== 计划汇总 ==');
for (const [k, v] of Object.entries(summary).sort((a, b) => b[1] - a[1])) console.log(' ', String(v).padStart(4), k);
fs.writeFileSync('/tmp/unfiled-plan.json', JSON.stringify(plan, null, 1));
if (!APPLY) {
  console.log('\n[dry-run] 各动作明细（前若干行）');
  const groups = {};
  for (const p of plan) (groups[p.action] = groups[p.action] || []).push(p);
  for (const [act, arr] of Object.entries(groups)) {
    console.log(`\n-- ${act} (${arr.length}) --`);
    for (const p of arr.slice(0, 10)) console.log('  ', p.id, '|', p.note, '|', (p.desc || '').slice(0, 26));
    if (arr.length > 10) console.log(`   ... 其余 ${arr.length - 10}`);
  }
  console.log('\ndry-run 完成：未写任何文件。确认后用 node tools/unfiled-migrate.mjs --apply 执行。');
  process.exit(0);
}

// ---------- 6) 应用 ----------
const addBuffer = new Map();
const addRow = (file, line) => { if (!addBuffer.has(file)) addBuffer.set(file, new Set()); addBuffer.get(file).add(line); };
const migratedIds = new Set();
const newPerUpPages = new Map();
for (const p of plan) {
  if (p.action === 'DELETE-REDUNDANT' || p.action === 'DELETE-LINE') { migratedIds.add(p.id); continue; }
  // 描述取节点标题；标题缺失或等于 id（metadata-only 壳）时写明占位。不要搬运 unfiled 的队列过程说明。
  const t = oneLine(p.id);
  const desc = (!t || t === p.id) ? '元数据占位（正文待补）' : t;
  const line = `- [${p.id}](../notes/${p.id}.md) — ${desc}`;
  if (p.action === 'PERSON') { addRow('people.md', line); migratedIds.add(p.id); }
  else if (p.action === 'PLACEHOLDER') { addRow('placeholders.md', line); migratedIds.add(p.id); }
  else if (p.action === 'GLOSSARY') { addRow(p.dest, line); migratedIds.add(p.id); }
  else if (p.action === 'KNOWLEDGE') { addRow(p.dest, line); migratedIds.add(p.id); }
  else if (p.action === 'VIDEO-APPEND') { addRow(p.page + '.md', line); migratedIds.add(p.id); }
  else if (p.action === 'VIDEO-NEWPAGE') { (newPerUpPages.get(p.page) || (newPerUpPages.set(p.page, []), newPerUpPages.get(p.page))).push(line); migratedIds.add(p.id); }
}
// 6.1 新建 per-UP 页
for (const [page, rows] of newPerUpPages) {
  const mid = page.replace('bili-up-', '');
  const name = Object.entries(NEW_UP_MID).find(([, mm]) => mm === mid)?.[0] || mid;
  const content = `---
id: ${page}
title: "B 站 · ${name}（${rows.length} 集 / 2026-09-25 批，整理自 unfiled）"
tags: [video, bilibili]
related: ["[bili-videos](bili-videos.md)", "[bili-up-index](bili-up-index.md)"]
source: "2026-09-26 整理 unfiled 时补建：节点由转录/元数据批生成，登记边从 unfiled 迁入。"
updated: 2026-09-26
---

# B 站 · ${name}

mid \`${mid}\` · 种类：待定（分类登记见 [bili-up-index](bili-up-index.md)）

## 视频清单（2026-09-25 转录/元数据批）

${rows.join('\n')}

## 相关节点

- [bili-videos](bili-videos.md) — B 站视频转录库总入口
- [bili-up-index](bili-up-index.md) — UP 总索引
`;
  const p = path.join(indexesDir, page + '.md');
  if (!fs.existsSync(p)) fs.writeFileSync(p, content);
  else addRow(page + '.md', ...rows);
  addRow('bili-up-index.md', `- [${page}](${page}.md) — ${name}（mid \`${mid}\`，${rows.length} 集，2026-09-25 批）`);
  addRow('bili-videos.md', `- ${name}（mid \`${mid}\`，${rows.length} 集，2026-09-25 批）`);
}
// 6.2 新建 people.md
if (addBuffer.has('people.md')) {
  const people = [...addBuffer.get('people.md')].sort();
  addBuffer.delete('people.md');
  fs.writeFileSync(path.join(indexesDir, 'people.md'), `---
id: people
title: "索引 · 人物档案（person-* 登记处）"
tags: [index, person]
related: ["[INDEX](../INDEX.md)", "[index-people](../notes/index-people.md)"]
source: "2026-09-26 整理 unfiled：person-* note 的 indexed 登记处（check-links 只认 indexes/* 的链接为登记边；notes/index-people.md 是内容版索引）。"
updated: 2026-09-26
---

# 索引 · 人物档案

人物档案 \`notes/person-*.md\` 的登记索引（由 unfiled 迁入，2026-09-26）。

${people.join('\n')}

## 相关节点

- [index-people](../notes/index-people.md) — 内容版人物总索引（按提及次数）
- [index-up-people](../notes/index-up-people.md) — UP × 人物交叉引用
`);
  addRow('INDEX.md', '- [索引 · 人物档案](indexes/people.md) —— person-* note 登记处（2026-09-26 由 unfiled 迁入）');
}
// 6.3 新建 placeholders.md
if (addBuffer.has('placeholders.md')) {
  const ph = [...addBuffer.get('placeholders.md')].sort();
  addBuffer.delete('placeholders.md');
  fs.writeFileSync(path.join(indexesDir, 'placeholders.md'), `---
id: placeholders
title: "索引 · 占位与待归类节点（metadata-only / 悬空自动落地）"
tags: [index, placeholders]
related: ["[INDEX](../INDEX.md)", "[unfiled](unfiled.md)"]
source: "2026-09-26 整理 unfiled：2026-09-25 悬空引用清理时自动落地的元数据占位节点（metadata-only），及少量 UP 无法确定的节点。它们已不属“未整理队列”，集中登记于此待补正文或归类；正文补齐后应迁入对应正式索引。"
updated: 2026-09-26
---

# 索引 · 占位与待归类节点

本索引承接 **metadata-only 占位节点**（2026-09-25 悬空引用自动落地）与少量 UP 待确认的节点。

- 这些节点被真实节点引用，**文件不可删**（删则悬空），但正文未确认，不属任何主题索引。
- 新条目：补齐正文后迁入对应正式索引（项目 / 设备 / 联网 / 词表 …），**迁移时删行**。
- 与 [unfiled](unfiled.md) 的分工：unfiled 是**写入者默认队列**，本页是**占位壳的登记处**。

${ph.join('\n')}

## 相关节点

- [unfiled](unfiled.md) — 新知识默认落点（临时队列）
- [INDEX](../INDEX.md) — 总索引
`);
  addRow('INDEX.md', '- [索引 · 占位与待归类](indexes/placeholders.md) —— metadata-only 占位节点登记处（2026-09-26 由 unfiled 迁入）');
}
// 6.4 目标文件追加
for (const [file, rows] of addBuffer) {
  const p = path.join(indexesDir, file);
  if (!fs.existsSync(p)) { console.error('!! 目标索引不存在，跳过:', file); continue; }
  let text = fs.readFileSync(p, 'utf8');
  const existing = new Set(text.split('\n').map((s) => s.trim()));
  const newOnes = [...rows].filter((r) => !existing.has(r.trim()));
  if (!newOnes.length) continue;
  const block = '\n' + newOnes.join('\n') + '\n';
  // 插入位置：优先「## 相关节点」之前；否则最后一个「返回：…」尾注之前；否则文件末尾。
  // （曾在 tags-form 等无「## 相关节点」的索引上误插到尾注之后——见 2026-09-26 订正）
  const anchorM = text.match(/^## 相关节点\s*$/m);
  const lines = text.split('\n');
  let tailIdx = -1;
  lines.forEach((l, i) => { if (/^返回：/.test(l)) tailIdx = i; });
  if (anchorM) {
    text = text.slice(0, anchorM.index) + block + '\n' + text.slice(anchorM.index);
  } else if (tailIdx >= 0) {
    const prefix = lines.slice(0, tailIdx).join('\n').replace(/\n+$/, '');
    text = prefix + block + '\n' + lines.slice(tailIdx).join('\n');
  } else { if (!/\n$/.test(text)) text += '\n'; text += block; }
  fs.writeFileSync(p, text);
  console.log('  追加', file, '+', newOnes.length, '行');
}
// 6.5 INDEX.md 追加
if (addBuffer.has('INDEX.md')) {
  const p = path.join(ROOT, 'INDEX.md');
  let text = fs.readFileSync(p, 'utf8');
  const existing = new Set(text.split('\n').map((s) => s.trim()));
  const newOnes = [...addBuffer.get('INDEX.md')].filter((r) => !existing.has(r.trim()));
  if (newOnes.length) { if (!/\n$/.test(text)) text += '\n'; text += '\n' + newOnes.join('\n') + '\n'; fs.writeFileSync(p, text); console.log('  追加 INDEX.md +', newOnes.length, '行'); }
}
// 6.6 unfiled 写回（重新读，按 id 过滤）
const ufLines = readUf();
let removed = 0, kept = 0;
const outLines = [];
for (const l of ufLines) {
  const mm = entryRe.exec(l);
  if (mm && migratedIds.has((mm[1] || mm[3]).trim())) { removed++; continue; }
  outLines.push(l);
  if (mm) kept++;
}
const cleaned = [];
for (const l of outLines) { if (l.trim() === '' && cleaned.length && cleaned[cleaned.length - 1].trim() === '') continue; cleaned.push(l); }
fs.writeFileSync(path.join(indexesDir, 'unfiled.md'), cleaned.join('\n'));
console.log('\n迁移完成：unfiled 删条目行', removed, '，保留条目', kept, '；新建 per-UP 页', newPerUpPages.size);
console.log('请随后运行 bash tools/check-links.sh 校验（orphan ≤ 基线 1、dangling 0）。');