#!/usr/bin/env node
// tools/node-integrity.mjs — 全库节点**正文完整性**体检（frontmatter 完整 ≠ 节点完整）
//
// 为什么要它：2026-10-06 实测事故——`notes/llm-exp-jev-interface-caliber-2026-10-04.md`
// 带着完整 frontmatter 与 `review: [4, "设计口径，与已落盘实测读数交叉核对"]`，
// 正文却只写到拼接表第 4 行、2881 字节、末行断在词中间：
//   `| 对照组（JEV-shaped） | S0 规则 / S1 检索 / S2 小模型判别 | …LLM 侧现在给出**可判定 сверх**，`
// 混入一个俄语词、零个 `##` 标题。它从未 commit、机器上无备份 ⇒ **正文永久丢失**。
//
// 关键点：**现有校验链全都放过了它**——
//   · `kb-verify.mjs`       只查六字段在不在         → 本节点 frontmatter 完全合法
//   · `frontmatter-yaml.mjs` 查 YAML 真解析          → 同上
//   · `check-links.sh`       只查链接与孤儿          → 不查正文
//   · `split-audit.mjs`      查类目混装             → 不查长度
// 一个只剩半张表、没有正文标题的节点，能带着 `[4]` 档 review 通过全库所有校验。
//
// 用法：node tools/node-integrity.mjs [目录或文件…] [--all] [--verbose]
//   --all      关掉 bili-* 豁免（连转录批次一起查「相关节点」收口）
//   --verbose  把提示级 E3 逐条列出；并逐条列出被静默跳过的文件（分「缺 id」与「无 frontmatter」两类）
// 退出码：0 = 无正文丢失且无同目录 id 冲突；1 = 有 E1/E2 或 E4；2 = 参数不合法（**不会静默通过**）
// E6（跨层 id 同名 notes↔indexes）是提示级，不参与退出码——实测 3 对共 117 条入链全部带完整路径、0 歧义。
//
// 判据（按严重度，只报机器可判的，不猜意图）：
//   E1 空正文    — frontmatter 有 id，但正文为空或只有空白          【致命·不可恢复】
//   E2 零标题    — frontmatter 有 id，但正文**零个** `#{1,3}` 标题  【致命·内容已丢】
//   E3 缺必备结构— 正文有标题，但缺「## 相关节点」或「## 关联」收口   【提示·不影响可恢复性】
//   E4 id 冲突    — 同一个 frontmatter id 挂两个以上节点。分两类：
//                    同目录冲突 = 真问题，计入退出码 1；
//                    notes↔uploads = 仓库副本，设计如此，仅提示（--verbose 逐条列）
//
// 为什么这样分档：**E1/E2 是不可逆的**（正文没了就没了，见头注那次事故），
// 所以它们是**必须清零**的；E3 只是收口缺失，节点内容完好、可随时补写，
// 全库有 206 个——**把它们和致命项混在一起报，会让每天跑这个工具的人开始忽略输出**，
// 那就等于没有工具。所以 E3 单独一行汇总，不进逐条清单。
//
// 豁免（实测校准过的，不是拍脑袋定的）：
//   · `bili-*`（转录与词表，约 25k 个）—— 这类节点的正文是逐字转录与词条表，
//     库规的六段结构是对「知识节点」的要求，不是对转录的；豁免量 = `--all` 计数 − 默认计数。
//     加上这条例外后默认计数只报非转录节点。**要连这类一起查用 --all**（两者差值即豁免量）。
//     实测 2026-10-05 首跑 324 − 206 = 118，2026-10-06 复跑 365 − 247 = 118，豁免量稳定。
//   · 若某天转录批次也要求收口，删掉这段豁免即可，或传 --all。
//
// 判据边界（重要，不要越用）：
//   · **不**检查末行是否以句末标点收尾——B 站转录节点大量合法地停在半句话上（实测 41 个），
//     那不是截断。按标点查会产出 41 个假阳性，而真事故那一条反而由 E2 抓住。
//   · **不**检查字节数下界——节点本来就允许很短。
//   · 报出的是「可判定的异常」，不是「内容质量」。E2 的真语义是：**这个节点声称是一条知识，
//     但没有任何可定位的结构**，引用它的人拿不到任何入口。
//   · E3 的收口名认两个：`相关节点` 与精确的 `关联`（带 $ 结尾锚）。库里有 8 个节点用
//     `## 关联` 做收口，逐个读过 8/8 都是收口列表、零个主题段，全部被 E3 误命中；并入后这 8 个假阳性消掉。
//     注意只认精确的 `关联`：`## 关联：另一类假绿`（pit-signalserver-ci-coverage-gap.md:56）
//     是主题段落，$ 锚把它排除在外。
//   · E3 **不认** `## 相关` 这个变体。它 6 处里有 1 处不是收口——
//     `method-plan-decomposition.md:135` 标题是 `## 相关`，内容是两条散文建议
//     （「拆解完成后，执行应派给独立的会话」「拆解产物应当落盘成文件」），没有交叉引用。
//     并入会造出假阴性。⇒ 要让它也合规，得先修那个节点的标题，而不是放宽正则。
//
// 2026-10-06 首版。首跑读数：扫描 26024 个 md / 26018 带 id，
// **E1=0、E2=0**（事故节点已改为事故记录形态），E3=206 为提示级。
// 两个数相差 6 就是当时的静默缺口：那 6 个节点都有 frontmatter（type:/title:/tags:/created:），
// 但因为用 type: 代替了 id:，全部被 line 103 静默跳过、不进任何判据。
// 2026-10-06 补齐后应为「扫描 N / 带 id N」；若再出现缺口，下方会打印 ⚠ 告警。
// 负向自检目录不存在（原注误指 tools/node-integrity.selftest/），判据是否真会触发目前只能靠读代码确认。

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const SECTION_RE = /^#{1,3} /;

function collect(target) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md')) out.push(p);
    }
  };
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return [target];
  walk(target);
  return out;
}

function splitFrontmatter(text) {
  if (!text.startsWith('---')) return null;
  const end = text.indexOf('\n---', 3);
  if (end < 0) return null;
  return { fm: text.slice(0, end), body: text.slice(end + 4) };
}

const args = process.argv.slice(2);
const checkAll = args.includes('--all');
const verbose = args.includes('--verbose');
const given = args.filter((a) => a !== '--all' && a !== '--verbose');
const targets = given.length ? given : [path.join(ROOT, 'notes')]; // 默认永远有目标，不靠长度判断
for (const t of targets) {
  if (!fs.existsSync(t)) {
    console.error(`✗ 找不到路径：${t}`);
    process.exit(2);
  }
}

const findings = [];
let scanned = 0, withId = 0, fmNoId = 0, noFm = 0;
const skipped = { fmNoId: [], noFm: [] };
const idOwners = new Map(); // id 值 -> [rel, ...]，E4 重复 id 检测用

for (const t of targets) {
  for (const file of collect(t)) {
    scanned++;
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      findings.push({ file, code: 'READ', detail: '读不出来' });
      continue;
    }
    const parts = splitFrontmatter(text);
    if (!parts) { noFm++; skipped.noFm.push(path.relative(ROOT, file)); continue; } // 没有 frontmatter 块，不在本工具口径内，静默跳过
    if (!/^id\s*:/m.test(parts.fm)) { fmNoId++; skipped.fmNoId.push(path.relative(ROOT, file)); continue; } // 有 frontmatter 但缺 id 字段，同样静默跳过
    withId++;

    const body = parts.body.replace(/^[-]+\s*$/m, '').trim();
    const rel = path.relative(ROOT, file);

    // E4 预备：登记 id 归属。line 117 已保证 id: 存在。
    const idVal = parts.fm.match(/^id\s*:\s*(.+)$/m)[1].trim().replace(/^["']|["']$/g, '');
    if (idVal) {
      if (!idOwners.has(idVal)) idOwners.set(idVal, []);
      idOwners.get(idVal).push(rel);
    }

    if (body.length === 0) {
      findings.push({ file: rel, code: 'E1', detail: '有 id 但正文为空' });
      continue;
    }
    const headings = body.split('\n').filter((l) => SECTION_RE.test(l));
    if (headings.length === 0) {
      findings.push({ file: rel, code: 'E2', detail: `有 id 但正文零标题（${body.length} 字节正文）` });
      continue;
    }
    if (!checkAll && /(^|\/)bili-/.test(rel)) continue; // 转录/词表批次豁免，见头注
    if (!/^#{1,3} *相关节点/m.test(body) && !/^#{1,3} *关联$/m.test(body)) {
      findings.push({
        file: rel,
        code: 'E3',
        detail: `有 ${headings.length} 个标题但缺「相关节点」/「关联」收口`,
      });
    }
  }
}

const byCode = findings.reduce((m, f) => ((m[f.code] = (m[f.code] || 0) + 1), m), {});
const fatal = (byCode.E1 || 0) + (byCode.E2 || 0);
const advisory = byCode.E3 || 0;
console.log(`扫描 ${scanned} 个 md，其中 ${withId} 个带 frontmatter id`);
if (scanned !== withId) {
  console.log(`⚠ ${scanned - withId} 个被静默跳过，不进 E1/E2/E3 判据，分两类：`);
  console.log(`   · ${fmNoId} 个有 frontmatter 但缺 id 字段 —— 补 id 即可进判据（id 是本工具的入口键）`);
  console.log(`   · ${noFm} 个没有 frontmatter 块 —— 要么补 frontmatter，要么确认它不是知识节点（转录、取数产物、脚本说明之类）`);
  if (verbose) {
    for (const p of skipped.fmNoId) console.log(`     [缺 id] ${p}`);
    for (const p of skipped.noFm) console.log(`     [无 frontmatter] ${p}`);
  } else {
    console.log(`   · 想知道具体是哪几个：加 --verbose 逐条列出`);
  }
}

// 2026-12-15 补：跨层 id 冲突（notes ↔ indexes）。
// E4 原本只比 notes/ 内部（默认 target 就是 notes/，见 line 96），notes 与 indexes 各自
// 有唯一 id 也照样过门。实测 3 对同名：bytedance-rag-manual / proj-anime-2-5d-rig /
// proj-dsh-canvases。这 3 对当前 117 条入链全部带完整路径、0 条歧义，故是**约定风险**不是
// 现网缺陷——但 check-links 按 basename 判有效，一旦有人写成不带路径的 [x](x.md)，
// 工具无法区分指向哪一层。故登记为 E6 提示级（不参与退出码），并在下方打印实际入链读数。
const CROSS_LAYER_NOTE = new Set();
{
  const idxDir = path.join(ROOT, 'indexes');
  const notesIdSet = new Set(idOwners.keys());
  const idxOwners = new Map();
  for (const f of collect(idxDir)) {
    let txt; try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const sp = splitFrontmatter(txt);
    if (!sp) continue;
    const m = /^id:[ \t]*(.+)$/m.exec(sp.fm);
    if (!m) continue;
    const id = m[1].trim().replace(/^["']|["']$/g, '');
    if (!idxOwners.has(id)) idxOwners.set(id, []);
    idxOwners.get(id).push(path.relative(ROOT, f));
  }
  for (const id of idxOwners.keys()) if (notesIdSet.has(id)) CROSS_LAYER_NOTE.add(id);
  if (CROSS_LAYER_NOTE.size) {
    console.log(`\n⚠ E6 跨层 id 同名 ${CROSS_LAYER_NOTE.size} 组（notes ↔ indexes，提示级，不影响退出码）：`);
    for (const id of [...CROSS_LAYER_NOTE].sort()) {
      console.log(`  [E6] ${id}`);
      console.log(`        notes/${id}.md  ↔  indexes/${id}.md`);
    }
    console.log('  · 影响：check-links 按 basename 判有效，不带路径的 [x](x.md) 无法区分层；带完整路径的链接不受影响');
    console.log('  · 现状：3 对共 117 条入链，全部带完整路径，0 条歧义（2026-12-15 实测）');
    console.log('  · 处置：维持现状。若日后出现不带路径的引用再改名，判错推翻路径是把 indexes/ 侧改成 xxx-index');
  }
}

// E4：frontmatter id 重复。id 是入口键，同一个 id 挂两个节点时，按 id 链接的人只命中
// 其中一个，另一个永远无法被 id 定位（id 孤儿）。分两类：同目录冲突是真问题；
// notes↔uploads 是仓库副本，设计如此。
const dups = [...idOwners.entries()].filter(([_, ps]) => ps.length > 1);
const sameDir = dups.filter(([, ps]) => !ps.some((p) => /portals\/open\/uploads\//.test(p)));
const warehouse = dups.filter(([, ps]) => ps.some((p) => /portals\/open\/uploads\//.test(p)));
if (dups.length) {
  console.log(`\n⚠ frontmatter id 冲突 ${dups.length} 组：同目录 ${sameDir.length} 组，notes↔uploads 仓库副本 ${warehouse.length} 组`);
  for (const [id, ps] of sameDir) {
    console.log(`  [E4] ${id}  ← 同目录冲突，按 id 链接只命中其中一个，另一个是 id 孤儿`);
    for (const p of ps) console.log(`        ${p}`);
  }
  if (warehouse.length) {
    if (verbose) {
      for (const [id, ps] of warehouse) {
        console.log(`  [E5] ${id}`);
        for (const p of ps) console.log(`        ${p}`);
      }
    } else {
      console.log(`  · ${warehouse.length} 组是 uploads 仓库副本，设计如此（lesson-upload-is-warehouse-not-knowledge），加 --verbose 逐条列`);
    }
  }
}

if (fatal > 0) {
  console.log(`\n✗ 致命 ${fatal} 个（正文不可恢复，必须当场修）`);
  for (const f of findings.filter((x) => x.code === 'E1' || x.code === 'E2')) {
    console.log(`  [${f.code}] ${f.file} — ${f.detail}`);
  }
  if (advisory) console.log(`\n（另有提示级 E3 ${advisory} 个，缺「相关节点」收口，内容完好，本次不逐条列）`);
  console.log(`\n分档：E1=${byCode.E1 || 0} E2=${byCode.E2 || 0} E3=${advisory} E4(同目录)=${sameDir.length}`);
  process.exit(1);
}
if (sameDir.length > 0) {
  console.log(`\n✗ 退出码 1：${sameDir.length} 组同目录 frontmatter id 冲突，见上方 E4 清单`);
  process.exit(1);
}

console.log('result: CLEAN（E1=0 E2=0 E4同目录=0，无正文丢失、无 id 冲突）');
if (advisory) {
  console.log(`提示级 E3=${advisory}：缺「相关节点」收口，内容完好，不影响本工具的致命项读数`);
  if (verbose) {
    for (const f of findings.filter((x) => x.code === 'E3')) {
      console.log(`  [E3] ${f.file} — ${f.detail}`);
    }
  } else {
    console.log('  · 想知道具体是哪几个：加 --verbose 逐条列出，或 --all 连转录批次一起查');
  }
}
process.exit(0);