#!/usr/bin/env node
// check-related-quality.mjs —— related 字段**结构质量**检查（不是可达性）
//
// 为什么要它：现有 4 道链接门都只查「related 指向的路径能不能打开」
//   （check-links 按 basename、check-related-paths 按真实路径）。
//   它们查不出「打开成功但语义上无意义」的引用：
//     · 指向自己 —— 节点 A 的 related 里有 A，纯噪声
//     · 目标重复 —— 同一节点 related 里两条指向同一个文件（label 不同也算）
//   2026-12-14 实测：6 个节点自引用、5 个节点重复引用，全部通过现有 10 道门。
//
// 判据（只报机器可判的，不猜「相关性够不够」）：
//   E1 自引用   —— related 里出现节点自己的 id
//   E2 目标重复 —— 同一节点 related 里两条的 target basename 相同
//   E3 tags 重复 —— tags 数组里同一 tag 出现两次
//   E4 空 related 但段有链接 —— related 是 []，正文「## 相关节点」段却有真链接
//      （README:92 说两者都算一条边、不要求同步；但头部字段全空而段里有内容就是字段失真）
//   E5 source 混入改动叙事 —— source 里「日期 + 编辑动作」（如「2026-10-02 修订：删去…」）
//      权威判据见 notes/agent-source-field-no-history-discipline.md:40
//      「source 里出现 ≥2 个日期在推进叙事就是历史，不是依据」
//      实现上只认「日期紧邻编辑动词」，避开视频标题/用户原话里的同形词（实测 103 条命中里
//      仅 4 条为真，其余是标题「补充维生素D」这类）
//
// 用法: node tools/check-related-quality.mjs [--json]
// 退出码：0 = E1-E4 全零（E5 仅提示不计退出码）；1 = 有 E1/E2/E3/E4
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
walk(join(ROOT, 'indexes'));   // 2026-12-15：索引层同样有 related 字段，实测 5 处缺陷（3 自引用 + 2 目标重复）而旧版只扫 notes 漏掉

const selfRefs = [];
const dupRefs = [];
const tagDups = [];
const emptyRelWithSection = [];
const sourceNarrative = [];
const placeholderConflict = [];
const labelMismatch = [];
let emptyRelated = 0;
let totalLinks = 0;

// E5 判据：日期紧邻「编辑动作」动词，才是改动叙事
const DATE_RE = /20\d{2}-\d{2}-\d{2}/g;
const EDIT_VERB = /(?:修订|更新为|追加|补记|删去|删除|改写|重写|拆分|合并|迁移|重命名|改名|订正|修正|清空|移入|移至)/;

for (const f of files) {
  const t = readFileSync(f, 'utf8');
  const m = t.match(/^---\n([\s\S]*?)\n---/);
  if (!m) continue;
  const fm = m[1];
  const idm = fm.match(/^id:\s*(.+)$/m);
  const id = idm ? idm[1].trim() : null;

  // E5：source 混入改动叙事（日期 + 编辑动词）
  const sm = fm.match(/^source:\s*(.*)$/m);
  if (sm) {
    const src = sm[1].trim();
    const dates = [...new Set(src.match(DATE_RE) || [])];
    if (dates.length >= 2) {
      // 豁免①：source 里已有 history-* 节点路标——作者已按规约把历史分离到独立节点
      const hasHistoryRef = /history-[A-Za-z0-9_-]+\.md/.test(fm);
      if (!hasHistoryRef) {
        for (const mm of src.matchAll(DATE_RE)) {
          const after = src.slice(mm.index + mm[0].length, mm.index + mm[0].length + 24);
          if (!EDIT_VERB.test(after)) continue;
          // 豁免②：日期后紧邻文件路径/视频标题——`f/<UP>/改写…`、`archives/…`
          // 这类是**引用素材的标题**，不是本节点的改动叙事
          const before = src.slice(Math.max(0, mm.index - 40), mm.index);
          if (/f\/[^/\s]*$/.test(before) || /archives\/[^/\s]*$/.test(before)) continue;
          if (/^[）)；;：:，,\s]*[^（(]{0,4}?(?:[！!？?【】])/.test(after)) continue;
          sourceNarrative.push({ file: relative(ROOT, f), date: mm[0], ctx: after.trim().slice(0, 40) });
          break;
        }
      }
    }
  }

  // E3：tags 数组内部重复（同一 tag 出现两次）
  const tm = fm.match(/^tags:\s*\[(.*)\]$/m);
  if (tm) {
    const tags = tm[1].split(',').map((x) => x.trim()).filter(Boolean);
    const seenTag = new Set();
    for (const tg of tags) {
      if (seenTag.has(tg)) { tagDups.push({ file: relative(ROOT, f), tag: tg }); break; }
      seenTag.add(tg);
    }
  }

  const rm = fm.match(/^related:\s*(.+)$/m);
  if (!rm) continue;
  const raw = rm[1].trim();
  if (raw === '[]') {
    emptyRelated++;
    // E4：related 为 [] 但正文「## 相关节点」段有链接——头部字段失真
    const body = t.slice(t.indexOf('---', 3) + 3);
    const secM = body.match(/^##\s*(相关节点|关联)\s*$/m);
    if (secM) {
      const after = body.slice(body.indexOf(secM[0]));
      const nextH = after.slice(3).search(/^##\s/m);
      const section = nextH >= 0 ? after.slice(0, nextH + 3) : after;
      const n = [...section.matchAll(/\]\(([^)]+)\)/g)].length;
      if (n > 0) emptyRelWithSection.push({ file: relative(ROOT, f), sectionLinks: n });
    }
    continue;
  }

  const targets = [...raw.matchAll(/\]\(([^)]+)\)/g)].map((x) => x[1]);
  totalLinks += targets.length;

  // E6：related 有**markdown 链接语法**，正文「## 相关节点」段却写「待补/暂无」
  //     注意：related 为裸 id 列表（["a", "b"]）不算「有链接」——那 16 条误报即此类
  //     2026-12-15 实测 446 个节点（全部同一句「（待补：本节点暂无相关节点登记）」）——
  //     批量写入时 related 已填、正文段留了占位，两处自相矛盾。
  //     README:92 说两者都算一条边，段里写「暂无」会让读者以为没边。
  {
    // 剥掉围栏代码块——正文里用代码块展示「相关节点段」示例时，不该被当成真实段
    const body = t.slice(t.indexOf('---', 3) + 3).replace(/```[\s\S]*?```/g, '');
    const secM = body.match(/^##\s*(相关节点|关联)\s*$/m);
    if (secM) {
      const after = body.slice(body.indexOf(secM[0]));
      const nextH = after.slice(3).search(/^##\s/m);
      const section = nextH >= 0 ? after.slice(0, nextH + 3) : after;
      const secLinks = [...section.matchAll(/\]\(([^)]+)\)/g)].length;
      if (targets.length > 0 && secLinks === 0 && /（待补|暂无相关节点/.test(section)) {
        placeholderConflict.push({ file: relative(ROOT, f), fieldLinks: targets.length });
      }
    }
  }

  // E7：related 里 [label](path) 的 label 与 path basename 不符
  //     2026-12-15 实测 8 处 "billing-" 应为 "bili-"（拼写错），此前无门禁覆盖
  //     ⚠️ 必须先在 YAML 数组元素内匹配：直接在整行上跑 \[[^\]]+\] 会从数组的 [ 开始，
  //        把元素的引号 " 一起捕获进 label（实测制造 50 条假阳性）
  for (const elem of rm[1].matchAll(/"([^"]*)"/g)) {
    for (const m2 of elem[1].matchAll(/\[([^\]]+)\]\(([^)]+\.md)\)/g)) {
      const lab = m2[1].trim();
      const base = m2[2].split('/').pop().replace(/\.md$/, '');
      const looksLikeId = /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(lab);
      // 只报**明显拼写错**：label 与 basename 的公共前缀 ≥ 4 且整体不等，
      // 且 label 不是 basename 的前缀（合法简写如 vea- vs proj-vea- 不报）
      const commonPrefix = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
      const cp = commonPrefix(lab, base);
      const isTypo = looksLikeId && lab !== base && cp >= 3 && !base.startsWith(lab) && !lab.startsWith(base) && !lab.endsWith(base);
      if (isTypo) {
        labelMismatch.push({ file: relative(ROOT, f), label: lab.slice(0, 50), base: base.slice(0, 50) });
      }
    }
  }
  const seen = new Map();
  for (const tg of targets) {
    const base = tg.split('/').pop().replace(/\.md$/, '');
    if (id && base === id) selfRefs.push({ file: relative(ROOT, f), id });
    if (seen.has(base)) {
      dupRefs.push({ file: relative(ROOT, f), target: base, firstLabel: seen.get(base) });
    } else {
      seen.set(base, tg);
    }
  }
}

const e1 = selfRefs.length;
const e2 = dupRefs.length;
const e3 = tagDups.length;
const e4 = emptyRelWithSection.length;
const e5 = sourceNarrative.length;
const e6 = placeholderConflict.length;
const e7 = labelMismatch.length;

if (json) {
  console.log(JSON.stringify({
    files: files.length, totalLinks, emptyRelated,
    selfRefs: e1, dupTargets: e2, tagDups: e3, emptyRelWithSection: e4, sourceNarrative: e5, placeholderConflict: e6, labelMismatch: e7,
    items: { selfRefs, dupRefs, tagDups, emptyRelWithSection, sourceNarrative, placeholderConflict, labelMismatch },
  }, null, 2));
} else {
  console.log('related / tags / source 结构质量检查（E1-E4 计入退出码，E5 仅提示）');
  console.log('root:', ROOT);
  console.log('notes 文件:', files.length, '| related 链接:', totalLinks, '| related 为空数组:', emptyRelated);
  console.log('');
  console.log('E1 自引用:', e1);
  for (const s of selfRefs.slice(0, 20)) console.log('  ' + s.file + '  (id=' + s.id + ')');
  if (e1 > 20) console.log('  … 共 ' + e1 + ' 条');
  console.log('E2 目标重复:', e2);
  for (const d of dupRefs.slice(0, 20)) console.log('  ' + d.file + '  -> ' + d.target);
  if (e2 > 20) console.log('  … 共 ' + e2 + ' 条');
  console.log('E3 tags 内部重复:', e3);
  for (const d of tagDups.slice(0, 20)) console.log('  ' + d.file + '  :: ' + d.tag);
  if (e3 > 20) console.log('  … 共 ' + e3 + ' 条');
  console.log('E4 related 为空但「相关节点」段有链接:', e4);
  for (const d of emptyRelWithSection.slice(0, 20)) console.log('  ' + d.file + '  (段内 ' + d.sectionLinks + ' 条)');
  if (e4 > 20) console.log('  … 共 ' + e4 + ' 条');
  console.log('E5 source 混入改动叙事（提示级，需人工判是否视频标题/原话同形词）:', e5);
  for (const d of sourceNarrative.slice(0, 20)) console.log('  ' + d.file + '  [' + d.date + '] ' + d.ctx);
  if (e5 > 20) console.log('  … 共 ' + e5 + ' 条');
  console.log('E6 related 有链接但正文段写「待补/暂无」:', e6);
  for (const d of placeholderConflict.slice(0, 20)) console.log('  ' + d.file + '  (related ' + d.fieldLinks + ' 条)');
  if (e6 > 20) console.log('  … 共 ' + e6 + ' 条');
  console.log('E7 label 与路径 basename 不符:', e7);
  for (const d of labelMismatch.slice(0, 20)) console.log('  ' + d.file + '  «' + d.label + '» → ' + d.base);
  if (e7 > 20) console.log('  … 共 ' + e7 + ' 条');
  console.log('');
  const ok = e1 === 0 && e2 === 0 && e3 === 0 && e4 === 0 && e6 === 0 && e7 === 0;
  console.log('result:', ok ? 'OK' : 'GAPS FOUND');
}
process.exitCode = (e1 === 0 && e2 === 0 && e3 === 0 && e4 === 0 && e6 === 0) ? 0 : 1;
