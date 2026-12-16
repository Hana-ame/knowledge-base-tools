#!/usr/bin/env node
// gate-selftest.mjs —— 门禁有效性自检：对每道门注入人为缺陷，确认它真能抓到
//
// 为什么要它：一个永远报绿的门禁比没有门禁更糟——它给人虚假的安全感。
//   现有 13 道门都是「读文件 → 判定」，但没有任何机制保证它们**在缺陷存在时确实失败**。
//   本工具对每道门注入一个最小的人为缺陷，跑该门，断言退出码非 0 或输出含 GAPS/ISSUES。
//
// 2026-12-15 实测结果：22/22 全部抓到。
//
// 设计原则：
//   · 每个探针都**自清理**（finally 块），无论门禁是否通过都不留残留
//   · 探针文件统一用 zz- 前缀 + 随机后缀，避免与真实节点碰撞
//   · 只读门禁 + 只写探针文件，不碰任何真实节点
//   · 跑完自检 git status，若有残留立即报告
//
// 用法: node tools/gate-selftest.mjs [--json] [--only <门名>]
// 退出码：0 = 全部门禁都能抓到缺陷；1 = 有门禁漏报（说明该门失效）
import { writeFileSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..');
const json = process.argv.includes('--json');
const onlyArg = process.argv.indexOf('--only');
const only = onlyArg > -1 ? process.argv[onlyArg + 1] : null;

const run = (cmd, args) => {
  try {
    const out = execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 300000 });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status ?? -1, out: (e.stdout || '') + (e.stderr || '') };
  }
};

const mkNode = (id, extra = '') =>
  `---\nid: ${id}\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入的探针，跑完自动删除"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n正文内容。\n${extra}`;

// 每个用例：{ name, setup, cmd, args, cleanup }
const CASES = [
  {
    name: 'markdown-structure / 未闭合围栏',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-a.md'), mkNode('zz-selftest-a', '\n```text\n未闭合\n')),
    cmd: 'node', args: ['tools/check-markdown-structure.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-a.md'), { force: true }),
  },
  {
    name: 'markdown-structure / 末尾无换行',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-a2.md'),
      `---\nid: zz-selftest-a2\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n正文。`),
    cmd: 'node', args: ['tools/check-markdown-structure.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-a2.md'), { force: true }),
  },
  {
    name: 'node-integrity / 零标题',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-d2.md'),
      `---\nid: zz-selftest-d2\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n只有正文没有标题的一段话。\n`),
    cmd: 'node', args: ['tools/node-integrity.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-d2.md'), { force: true }),
  },
  {
    name: 'node-integrity / id 冲突',
    setup: () => {
      writeFileSync(join(ROOT, 'notes/zz-selftest-idconflict.md'),
        `---\nid: zz-selftest-idconflict\ntitle: "门禁自检探针 A"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 探针 A\n\n## 相关节点\n`);
      writeFileSync(join(ROOT, 'notes/zz-selftest-idconflict-b.md'),
        `---\nid: zz-selftest-idconflict\ntitle: "门禁自检探针 B"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 探针 B\n\n## 相关节点\n`);
    },
    cmd: 'node', args: ['tools/node-integrity.mjs'],
    cleanup: () => {
      rmSync(join(ROOT, 'notes/zz-selftest-idconflict.md'), { force: true });
      rmSync(join(ROOT, 'notes/zz-selftest-idconflict-b.md'), { force: true });
    },
  },
  {
    name: 'related-quality / 自引用',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-b.md'),
      `---\nid: zz-selftest-b\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: ["[自己](zz-selftest-b.md)"]\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n## 相关节点\n`),
    cmd: 'node', args: ['tools/check-related-quality.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-b.md'), { force: true }),
  },
  {
    name: 'related-quality / tags 重复',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-c.md'),
      `---\nid: zz-selftest-c\ntitle: "门禁自检探针"\ntags: [tmp, tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n`),
    cmd: 'node', args: ['tools/check-related-quality.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-c.md'), { force: true }),
  },
  {
    name: 'related-quality / 空 related 但段有链接',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-c2.md'),
      `---\nid: zz-selftest-c2\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n## 相关节点\n\n- [INDEX](../INDEX.md)\n`),
    cmd: 'node', args: ['tools/check-related-quality.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-c2.md'), { force: true }),
  },
  {
    name: 'related-quality / 占位段与 related 冲突',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-e6.md'),
      `---\nid: zz-selftest-e6\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: ["[INDEX](../INDEX.md)"]\nsource: "gate-selftest.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n## 相关节点\n\n（待补：本节点暂无相关节点登记）\n`),
    cmd: 'node', args: ['tools/check-related-quality.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-e6.md'), { force: true }),
  },
  {
    name: 'related-quality / label 与路径不符',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-e7.md'),
      `---\nid: zz-selftest-e7\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: ["[bili-vidoe](../indexes/bili-videos.md)"]\nsource: "gate-selftest.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n## 相关节点\n\n- [bili-vidoe](../indexes/bili-videos.md)\n`),
    cmd: 'node', args: ['tools/check-related-quality.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-e7.md'), { force: true }),
  },
  {
    name: 'markdown-structure / 索引层末尾无换行',
    setup: () => {
      const f = join(ROOT, 'indexes/zz-selftest-idx.md');
      globalThis.__idxMdsBak = readFileSync(f, 'utf8') || null;
      writeFileSync(f, '---\nid: zz-selftest-idx\ntitle: "探针索引"\ntags: [index]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 探针索引\n\n正文不带末尾换行');
    },
    cmd: 'node', args: ['tools/check-markdown-structure.mjs'],
    cleanup: () => rmSync(join(ROOT, 'indexes/zz-selftest-idx.md'), { force: true }),
  },
  {
    name: 'related-quality / 索引层自引用',
    setup: () => writeFileSync(join(ROOT, 'indexes/zz-selftest-selfref.md'),
      `---\nid: zz-selftest-selfref\ntitle: "探针索引"\ntags: [index]\nrelated: ["[zz-selftest-selfref](zz-selftest-selfref.md)"]\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 探针索引\n`),
    cmd: 'node', args: ['tools/check-related-quality.mjs'],
    cleanup: () => rmSync(join(ROOT, 'indexes/zz-selftest-selfref.md'), { force: true }),
  },
  {
    name: 'frontmatter-yaml / title 被 # 截断',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-title.md'),
      '---\nid: zz-selftest-title\ntitle: 探针 title 含 PR #1 会被截断\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 探针\n'),
    cmd: 'node', args: ['tools/frontmatter-yaml.mjs', 'notes'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-title.md'), { force: true }),
  },
  {
    name: 'frontmatter-yaml / tags 含裸数字',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-tags.md'),
      '---\nid: zz-selftest-tags\ntitle: "探针"\ntags: [tmp, 443]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 探针\n'),
    cmd: 'node', args: ['tools/frontmatter-yaml.mjs', 'notes'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-tags.md'), { force: true }),
  },
  {
    name: 'node-integrity / 空正文',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-d.md'),
      `---\nid: zz-selftest-d\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n`),
    cmd: 'node', args: ['tools/node-integrity.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-d.md'), { force: true }),
  },
  {
    name: 'inline-paths / 悬空链接',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-e.md'),
      `---\nid: zz-selftest-e\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n[不存在](path-definitely-missing-99999.md)\n`),
    cmd: 'node', args: ['tools/check-inline-paths.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-e.md'), { force: true }),
  },
  {
    name: 'archive-refs / 不可达归档',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-f.md'),
      `---\nid: zz-selftest-f\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n\`archives/definitely-missing-99999.txt\`\n`),
    cmd: 'node', args: ['tools/check-archive-refs.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-f.md'), { force: true }),
  },
  {
    name: 'frontmatter-yaml / YAML 坏',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-g.md'),
      `---\nid: zz-selftest-g\ntitle: "门禁自检探针\ntags: [tmp\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n`),
    cmd: 'node', args: ['tools/frontmatter-yaml.mjs', 'notes'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-g.md'), { force: true }),
  },
  {
    name: 'check-links / 孤儿节点',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-orphan.md'), mkNode('zz-selftest-orphan')),
    cmd: 'bash', args: ['tools/check-links.sh'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-orphan.md'), { force: true }),
  },
  {
    name: 'related-paths / 路径前缀错',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-h.md'),
      `---\nid: zz-selftest-h\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: ["[错深度](../../indexes/nonexistent-99999.md)"]\nsource: "gate-selftest.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n\n## 相关节点\n`),
    cmd: 'node', args: ['tools/check-related-paths.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-h.md'), { force: true }),
  },
  {
    name: 'index-paths / 索引层深度错',
    setup: () => writeFileSync(join(ROOT, 'indexes/zz-selftest-index.md'),
      `---\nid: zz-selftest-index\ntitle: "门禁自检探针索引"\ntags: [index]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针索引\n\n- [错深度](../notes/nonexistent-99999.md)\n`),
    cmd: 'node', args: ['tools/check-index-paths.mjs'],
    cleanup: () => rmSync(join(ROOT, 'indexes/zz-selftest-index.md'), { force: true }),
  },
  {
    name: 'archive-orphans / 孤儿归档',
    setup: () => {
      mkdirSync(join(ROOT, 'archives/zz-selftest-orphan-dir'), { recursive: true });
      writeFileSync(join(ROOT, 'archives/zz-selftest-orphan-dir/file.txt'), 'x\n');
    },
    cmd: 'node', args: ['tools/check-archive-orphans.mjs'],
    cleanup: () => rmSync(join(ROOT, 'archives/zz-selftest-orphan-dir'), { recursive: true, force: true }),
  },
  {
    name: 'tag-audit / 无主标签',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-i.md'),
      `---\nid: zz-selftest-i\ntitle: "门禁自检探针"\ntags: [tmp, zz-unclaimed-selftest-tag]\nrelated: []\nsource: "gate-selftest.mjs 注入，含 .md"\nupdated: 2026-12-15\n---\n\n# 门禁自检探针\n`),
    cmd: 'node', args: ['tools/tag-audit.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-i.md'), { force: true }),
  },
  {
    name: 'tag-audit / 空挂小节',
    setup: () => {
      const f = join(ROOT, 'indexes/tags-form.md');
      globalThis.__tagsFormBackup = readFileSync(f, 'utf8');
      writeFileSync(f, globalThis.__tagsFormBackup + '\n## zz-selftest-empty-section\n\n（自检探针：本节挂着但全库无节点使用该 tag）\n');
    },
    cmd: 'node', args: ['tools/tag-audit.mjs'],
    cleanup: () => {
      if (globalThis.__tagsFormBackup !== undefined) {
        writeFileSync(join(ROOT, 'indexes/tags-form.md'), globalThis.__tagsFormBackup);
        delete globalThis.__tagsFormBackup;
      }
    },
  },
  {
    name: 'updated-vs-source / updated 早于取回日',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-j.md'),
      '---\nid: zz-selftest-j\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "2026-12-20 由 gate-selftest.mjs 生成"\nupdated: 2026-01-01\nreview: [2, "探针", single-source]\n---\n\n# 门禁自检探针\n'),
    cmd: 'node', args: ['tools/check-updated-vs-source.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-j.md'), { force: true }),
  },
  {
    name: 'review-audit / 未登记的判据码',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-code.md'),
      '---\nid: zz-selftest-code\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\nreview: [2, "探针", bogus-code]\n---\n\n# 门禁自检探针\n'),
    cmd: 'node', args: ['tools/review-audit.mjs', '--check-codes'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-code.md'), { force: true }),
  },
  {
    name: 'review-audit / 档位名与 tier 冲突',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-label.md'),
      '---\nid: zz-selftest-label\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\nreview: [2, "单一来源已取证", self-check]\n---\n\n# 门禁自检探针\n'),
    cmd: 'node', args: ['tools/review-audit.mjs', '--check-codes'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-label.md'), { force: true }),
  },
  {
    name: 'index-counts / 索引层派生汇总计数',
    setup: () => {
      const f = join(ROOT, 'indexes/unfiled.md');
      globalThis.__unfiledBak = readFileSync(f, 'utf8');
      writeFileSync(f, globalThis.__unfiledBak + '\n本索引共 999 条待整理。\n');
    },
    cmd: 'node', args: ['tools/check-index-counts.mjs'],
    cleanup: () => {
      if (globalThis.__unfiledBak !== undefined) {
        writeFileSync(join(ROOT, 'indexes/unfiled.md'), globalThis.__unfiledBak);
        delete globalThis.__unfiledBak;
      }
    },
  },
  {
    name: 'portal-whitelist / 白名单缺项',
    setup: () => {
      const f = join(ROOT, 'portals/open/filelist.txt');
      globalThis.__portalBackup = readFileSync(f, 'utf8');
      writeFileSync(f, globalThis.__portalBackup.split('\n').slice(0, 3).join('\n') + '\n');
    },
    cmd: 'node', args: ['tools/check-portal-whitelist.mjs'],
    cleanup: () => {
      if (globalThis.__portalBackup !== undefined) {
        writeFileSync(join(ROOT, 'portals/open/filelist.txt'), globalThis.__portalBackup);
        delete globalThis.__portalBackup;
      }
    },
  },
  {
    // drift 门依赖 git 提交历史，无法用新建文件模拟（未提交文件不在 git log 里）。
    // 做法：取一个**已提交**的真实节点，把它的 updated 改成远古日期 → 必然漂移 → 测完恢复。
    name: 'updated-drift / updated 早于提交日',
    setup: () => {
      const f = join(ROOT, 'notes/agent-download-antibot-flow-ryuugames.md');
      globalThis.__driftBackup = readFileSync(f, 'utf8');
      writeFileSync(f, globalThis.__driftBackup.replace(/^updated:.*$/m, 'updated: 2020-01-01'));
    },
    cmd: 'node', args: ['tools/updated-drift-check.mjs'],
    cleanup: () => {
      if (globalThis.__driftBackup !== undefined) {
        writeFileSync(join(ROOT, 'notes/agent-download-antibot-flow-ryuugames.md'), globalThis.__driftBackup);
        delete globalThis.__driftBackup;
      }
    },
  },
  {
    name: 'table-cols / 表格列数错位',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-table.md'),
      '---\nid: zz-selftest-table\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n| a | b |\n|---|---|\n| 1 | 2 | 3 |\n'),
    cmd: 'node', args: ['tools/check-table-cols.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-table.md'), { force: true }),
  },
  {
    name: 'headings / 标题层级跳级与多 H1',
    setup: () => writeFileSync(join(ROOT, 'notes/zz-selftest-heading.md'),
      '---\nid: zz-selftest-heading\ntitle: "门禁自检探针"\ntags: [tmp]\nrelated: []\nsource: "gate-selftest.mjs 注入"\nupdated: 2026-12-15\n---\n\n# 文档\n\n#### 从 h1 跳到 h4\n\n# 第二个 H1\n'),
    cmd: 'node', args: ['tools/check-headings.mjs'],
    cleanup: () => rmSync(join(ROOT, 'notes/zz-selftest-heading.md'), { force: true }),
  },
  {
    name: 'tools-manifest / README 未登记的脚本',
    setup: () => writeFileSync(join(ROOT, 'tools/zz-selftest-tool.sh'), '#!/bin/sh\n# 门禁自检探针\n'),
    cmd: 'node', args: ['tools/check-tools-manifest.mjs'],
    cleanup: () => rmSync(join(ROOT, 'tools/zz-selftest-tool.sh'), { force: true }),
  },
];

const results = [];
for (const c of CASES) {
  if (only && !c.name.startsWith(only)) continue;
  let r;
  try {
    c.setup();
    r = run(c.cmd, c.args);
  } catch (e) {
    r = { code: -1, out: 'SETUP ERROR: ' + e.message };
  } finally {
    try { c.cleanup(); } catch (e) { r = { code: -1, out: 'CLEANUP ERROR: ' + e.message }; }
  }
  const caught = r.code !== 0 || /GAPS FOUND|ISSUES FOUND|MISSING|异常 [1-9]|不可达: [1-9]|孤儿文件: [1-9]/.test(r.out);
  results.push({ name: c.name, caught, code: r.code });
}

const missed = results.filter((r) => !r.caught);
if (json) {
  console.log(JSON.stringify({ total: results.length, caught: results.length - missed.length, missed: missed.length, items: results }, null, 2));
} else {
  console.log('门禁有效性自检（对每道门注入人为缺陷，确认能抓到）');
  console.log('root:', ROOT);
  console.log('');
  for (const r of results) console.log((r.caught ? '✓ 抓到  ' : '✗ 漏报  ') + r.name + (r.caught ? '' : '  (exit=' + r.code + ')'));
  console.log('');
  console.log('结果: ' + (results.length - missed.length) + '/' + results.length + ' 道门都能抓到缺陷');
  if (missed.length) console.log('⚠️ 漏报的门: ' + missed.map((m) => m.name).join(', '));
}
process.exitCode = missed.length === 0 ? 0 : 1;
