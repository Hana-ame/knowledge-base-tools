#!/usr/bin/env node
// tag-audit.mjs —— 标签词表审计：notes/ 的全部 tag 有没有人承接（口径见 [[tags-vocabulary]]）
// 三类判据：
//   1) 已承接    —— 某个 indexes/**/tags-*.md 里有 `## <tag>` 小节（主题类或形态类分类索引）
//   2) 局部路由  —— indexes/tags-vocabulary.md 的「局部路由标签登记表」表格里以反引号登记，由所属二级索引承接
//   3) 无人认领  —— 两者都不是 → 需要归入某个分类索引，或补进登记表
// 用法:
//   node tools/tag-audit.mjs                # 完整报告（无人认领 / 空挂小节；有则退出码 1）
//   node tools/tag-audit.mjs --stray        # 只列无人认领的 tag（tab 分隔：命中数 tag 承接处 命中节点）
//   node tools/tag-audit.mjs --unowned      # 列全部未进标签索引的 tag（含已登记的局部路由标签）
//   node tools/tag-audit.mjs --emit a,b,c   # 为给定 tag 生成可直接粘贴进标签索引的 `## tag` 小节
//   node tools/tag-audit.mjs --json         # 机器可读输出
// 本脚本只读，不改文件。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOTES = path.join(ROOT, 'notes');
const INDEXES = path.join(ROOT, 'indexes');
const arg = process.argv.slice(2);

const mdFiles = (dir) => {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...mdFiles(p));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
};

const fmOf = (text) => {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  return m ? m[1] : '';
};
const tagsOf = (fm) => {
  const m = /^tags:[ \t]*\[(.*?)\]/m.exec(fm);
  if (!m) return [];
  return m[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
};
const unquote = (s) => {
  const t = s.trim();
  if (t.length > 1 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))) return t.slice(1, -1);
  return t;
};
const titleOf = (fm) => {
  const m = /^title:[ \t]*(.+)$/m.exec(fm);
  return m ? unquote(m[1]) : '';
};

// 1) notes/ 的 tag → 命中节点
const hits = new Map();
const noteCount = (() => {
  const files = mdFiles(NOTES);
  for (const f of files) {
    const fm = fmOf(fs.readFileSync(f, 'utf8'));
    const id = /^id:[ \t]*(\S+)/m.exec(fm)?.[1] ?? path.basename(f, '.md');
    for (const t of tagsOf(fm)) {
      if (!hits.has(t)) hits.set(t, []);
      hits.get(t).push({ id, title: titleOf(fm) });
    }
  }
  return files.length;
})();

// 2) 标签分类索引里已有的 `## 标签` 小节 = 承接关系（tags-vocabulary.md 是词表登记处，不是分类索引，排除）
const owners = new Map();
for (const f of mdFiles(INDEXES).filter((p) => {
  const b = path.basename(p, '.md');
  return b.startsWith('tags-') && b !== 'tags-vocabulary';
})) {
  const rel = path.relative(ROOT, f);
  for (const m of fs.readFileSync(f, 'utf8').matchAll(/^## +(.+?) *$/gm)) {
    const t = m[1].trim();
    // 暂存伪小节（tags-orphan.md 的「临时落点（待专题索引）」）：小节名不是真标签，
    // 条目是给协调者的待归类队列，不承接任何 tag 的登记关系；当作真标签会误报空小节。
    if (t === '临时落点（待专题索引）') continue;
    if (!owners.has(t)) owners.set(t, []);
    owners.get(t).push(rel);
  }
}
const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
const ownerIndex = new Map([...owners].map(([k, v]) => [norm(k), v]));

// 3) indexes/tags-vocabulary.md 的「局部路由标签登记表」：表格里反引号标出的 tag 视为已登记（由所属二级索引承接，不进标签索引）
const declared = new Set();
const vocabPath = path.join(INDEXES, 'tags-vocabulary.md');
if (fs.existsSync(vocabPath)) {
  const vtext = fs.readFileSync(vocabPath, 'utf8');
  const inTable = /### 局部路由标签登记表[\s\S]*?(?=\n## |$)/.exec(vtext);
  if (inTable) {
    for (const line of inTable[0].split('\n')) {
      if (!line.trimStart().startsWith('|')) continue;
      // 2026-10-11 订正：首字符类原先只有 `a-zA-Z\u4e00-\u9fff`，漏了数字——
      // 以数字开头的合法 tag（`3d-refactor`、`90后`、`2026-10-07`）无论怎么登记
      // 都匹配不上，永远报「无人认领」。数字与英文/中文同权，一律放行。
      for (const t of line.matchAll(/`([A-Za-z0-9\u4e00-\u9fff][\w\u4e00-\u9fff.-]*)`/g)) declared.add(norm(t[1]));
    }
  }
}

// 类型标签（四类分存 + 附属类）：即使命中节点恰好全是 bili-*，也不得被 allBili 判据豁免——
// 它们是知识形态标签，必须由 tags-form / tags-troubleshooting 承接（2026-12-13 修复：
// 此前 facts 标签因「命中节点恰好都是 bili-*」被误判为 B 站局部标签，导致 103 个 facts-* 节点缺标签不被发现）。
const TYPE_TAGS = new Set([
  'facts', 'fact', 'path', 'counterintuitive', 'discipline',
  'pitfall', 'pit', 'troubleshooting', 'history', 'evidence',
]);

const rows = [...hits.entries()]
  .map(([tag, nodes]) => {
    // B 站视频转录内容标签：所有命中节点都在 bili-*/bi-* 文件中 → 视为局部路由标签（由 B 站分类索引承接）
    // 但类型标签除外（见 TYPE_TAGS）
    const allBili = nodes.every(n => n.id.startsWith('bili-') || n.id.startsWith('bi-') || n.id.startsWith('up-'))
      && !TYPE_TAGS.has(norm(tag));
    return {
      tag,
      count: nodes.length,
      nodes: nodes.map((n) => n.id).sort(),
      owner: ownerIndex.get(norm(tag)) ?? null,
      declared: declared.has(norm(tag)) || allBili,
      biliLocal: allBili && !declared.has(norm(tag)) && !ownerIndex.get(norm(tag)),
    };
  })
  .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

const unowned = rows.filter((r) => !r.owner);
const stray = unowned.filter((r) => !r.declared);
const emptySections = [...owners.keys()].filter((t) => !hits.has(t) && !hits.has(t.trim()));

const emitSection = (tag) => {
  const r = rows.find((x) => x.tag === tag);
  if (!r) return `## ${tag}\n\n(库内无节点使用该 tag)`;
  const lines = mdFiles(NOTES)
    .map((f) => ({ fm: fmOf(fs.readFileSync(f, 'utf8')) }))
    .filter((x) => tagsOf(x.fm).includes(tag))
    .map((x) => `- [${/^id:[ \t]*(\S+)/m.exec(x.fm)?.[1]}](../notes/${/^id:[ \t]*(\S+)/m.exec(x.fm)?.[1]}.md) — ${titleOf(x.fm)}`)
    .sort();
  return `## ${tag}\n\n${lines.join('\n')}`;
};

if (arg.includes('--emit')) {
  const list = (arg[arg.indexOf('--emit') + 1] || '').split(',').map((s) => s.trim()).filter(Boolean);
  console.log(list.map(emitSection).join('\n\n'));
  process.exit(0);
}
if (arg.includes('--json')) {
  console.log(JSON.stringify({ notes: noteCount, distinctTags: rows.length, owned: rows.length - unowned.length, localRouting: unowned.filter((r) => r.declared), stray, emptySections }, null, 2));
  process.exit(0);
}
if (arg.includes('--unowned') || arg.includes('--stray')) {
  const only = arg.includes('--stray');
  for (const r of (only ? stray : unowned)) {
    if (only && r.declared) continue;
    console.log(`${r.count}\t${r.tag}\t${r.owner ? r.owner.join(',') : r.declared ? '词表登记' : '无人认领'}\t${r.nodes.join(' ')}`);
  }
  process.exit(0);
}

const bad = stray.length + emptySections.length;
console.log('DSH knowledge-base tag audit');
console.log(`root: ${ROOT}`);
console.log(`notes: ${noteCount} | distinct tags: ${rows.length} | 由标签分类索引承接: ${rows.length - unowned.length} | 词表登记的局部路由标签: ${unowned.filter((r) => r.declared && !r.biliLocal).length} | B 站局部标签(由分类索引承接): ${unowned.filter((r) => r.biliLocal).length} | 无人认领: ${stray.length}`);
console.log(`\n== 无人认领的 tag (${stray.length})：既无 "## 标签" 小节，也不在 tags-vocabulary 的登记表 ==`);
for (const r of stray) console.log(`  ${String(r.count).padStart(3)}  ${r.tag}  →  ${r.nodes.join(', ')}`);
console.log(`\n== empty sections in tags-*.md (${emptySections.length})：小节挂着但全库无节点使用该 tag ==`);
for (const t of emptySections.sort()) console.log(`  ${t}  (${owners.get(t).join(', ')})`);
console.log(`\nresult: ${bad === 0 ? 'OK' : 'GAPS FOUND'}`);
process.exit(bad === 0 ? 0 : 1);
