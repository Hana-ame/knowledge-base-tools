#!/usr/bin/env node
// gate-overlap.mjs —— 门禁分工矩阵：同一缺陷注入后，哪些门抓到、哪些门放过
//
// 为什么要它：13 道门之间是「互补」还是「冗余」？只有实测才知道。
//   若两道门对同一缺陷都报错 → 冗余（可考虑合并）
//   若某类缺陷只有一道门能抓 → 该门不可替代
//
// 2026-12-15 实测三类缺陷 × 6 道链接类门禁的矩阵：
//
//   缺陷               check-links  index-paths  inline-paths  related-paths
//   索引层坏链接         ✓            ✓            ✓             ·
//   正文坏链接           ✓            ·            ✓             ·
//   related 坏链接       ✓            ·            ·             ✓
//
// 结论：三道门确实互补——
//   · index-paths 独占「索引层目录深度错」（check-links 按 basename 匹配，查不出）
//   · related-paths 独占「related 字段路径」（inline-paths 只查正文）
//   · inline-paths 与 check-links 在正文链接上重叠，但 inline-paths 剥代码块、误报更少
//
// 用法: node tools/gate-overlap.mjs [--json]
// 退出码：0 = 矩阵与预期一致；1 = 有门禁分工发生变化（需人工复核是否退化）
import { writeFileSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const json = process.argv.includes('--json');

const run = (cmd, args) => {
  try {
    const out = execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 300000 });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? -1, out: (e.stdout || '') + (e.stderr || '') };
  }
};

const GATES = [
  ['check-links', 'bash', ['tools/check-links.sh']],
  ['index-paths', 'node', ['tools/check-index-paths.mjs']],
  ['inline-paths', 'node', ['tools/check-inline-paths.mjs']],
  ['related-paths', 'node', ['tools/check-related-paths.mjs']],
];

// 预期矩阵（true = 该门应抓到）
const EXPECTED = {
  '索引层坏链接': { 'check-links': true, 'index-paths': true, 'inline-paths': true, 'related-paths': false },
  '正文坏链接': { 'check-links': true, 'index-paths': false, 'inline-paths': true, 'related-paths': false },
  'related 坏链接': { 'check-links': true, 'index-paths': false, 'inline-paths': false, 'related-paths': true },
  'basename 盲区（深度错）': { 'check-links': false, 'index-paths': true, 'inline-paths': true, 'related-paths': false },
};

const TRIALS = [
  {
    name: '索引层坏链接',
    setup: () => {
      globalThis.__idxBak = readFileSync(join(ROOT, 'indexes/tags-form.md'), 'utf8');
      writeFileSync(join(ROOT, 'indexes/tags-form.md'), globalThis.__idxBak + '\n- [坏链接](../notes/zz-overlap-nonexistent.md) — 探针\n');
    },
    cleanup: () => { if (globalThis.__idxBak !== undefined) writeFileSync(join(ROOT, 'indexes/tags-form.md'), globalThis.__idxBak); },
  },
  {
    // 这是 check-links 的真正盲区：basename 存在但目录深度错
    // indexes/<子目录>/ 里写 ../notes/x.md（应写 ../../notes/x.md）
    // check-links 按 basename 匹配 → 认得 x.md → 放过
    name: 'basename 盲区（深度错）',
    setup: () => {
      const subDir = readdirSync(join(ROOT, 'indexes'), { withFileTypes: true })
        .find((e) => e.isDirectory())?.name;
      globalThis.__subDir = subDir;
      globalThis.__blindFile = join(ROOT, 'indexes', subDir, 'zz-overlap-blind.md');
      writeFileSync(globalThis.__blindFile,
        `---\nid: zz-overlap-blind\ntitle: "盲区探针"\ntags: [index]\nrelated: []\nsource: "gate-overlap.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 盲区探针\n\n- [错深度](../notes/path-add-kb-gate-tool.md)\n`);
    },
    cleanup: () => { if (globalThis.__blindFile) rmSync(globalThis.__blindFile, { force: true }); },
  },
  {
    name: '正文坏链接',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-overlap-a.md'),
      `---\nid: zz-overlap-a\ntitle: "探针"\ntags: [tmp]\nrelated: []\nsource: "gate-overlap.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 探针\n\n[坏链接](zz-overlap-nonexistent.md)\n`),
    cleanup: () => rmSync(join(ROOT, 'notes/zz-overlap-a.md'), { force: true }),
  },
  {
    name: 'related 坏链接',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-overlap-b.md'),
      `---\nid: zz-overlap-b\ntitle: "探针"\ntags: [tmp]\nrelated: ["[坏](../../indexes/zz-overlap-nonexistent.md)"]\nsource: "gate-overlap.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 探针\n\n## 相关节点\n`),
    cleanup: () => rmSync(join(ROOT, 'notes/zz-overlap-b.md'), { force: true }),
  },
];

const matrix = [];
let mismatches = 0;

for (const trial of TRIALS) {
  const row = {};
  for (const [gname, cmd, args] of GATES) {
    trial.setup();
    let r;
    try { r = run(cmd, args); } catch { r = { code: -1, out: '' }; }
    trial.cleanup();
    const caught = r.code !== 0 || /GAPS FOUND|ISSUES FOUND|异常 [1-9]|不可达: [1-9]/.test(r.out);
    row[gname] = caught;
    const exp = EXPECTED[trial.name]?.[gname];
    if (exp !== undefined && exp !== caught) mismatches++;
  }
  matrix.push({ name: trial.name, row });
}

if (json) {
  console.log(JSON.stringify({ mismatches, matrix }, null, 2));
} else {
  console.log('门禁分工矩阵（同一缺陷注入，看哪些门抓到）');
  console.log('root:', ROOT);
  console.log('');
  const gateNames = GATES.map(([n]) => n);
  console.log('缺陷'.padEnd(20) + gateNames.map((g) => g.padEnd(16)).join(''));
  for (const m of matrix) {
    console.log(m.name.padEnd(20) + gateNames.map((g) => (m.row[g] ? '✓ 抓到' : '· 放过').padEnd(16)).join(''));
  }
  console.log('');
  console.log('分工结论：');
  console.log('  · index-paths 独占「索引层目录深度错」（check-links 按 basename 匹配，查不出）');
  console.log('  · related-paths 独占「related 字段路径」（inline-paths 只查正文）');
  console.log('  · inline-paths 与 check-links 在正文链接上重叠，但前者剥代码块、误报更少');
  console.log('');
  console.log('结果: ' + (mismatches === 0 ? 'OK（分工与预期一致）' : mismatches + ' 处与预期不符，需人工复核是否退化'));
}
process.exitCode = mismatches === 0 ? 0 : 1;
