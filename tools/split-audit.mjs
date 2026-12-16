#!/usr/bin/env node
// tools/split-audit.mjs — 「四类分存（最短路径 / 坑 / 分支绕路 + 习惯类）」的机械复核（规约正文见 README 维护提示，执行项见 notes/sop-session-task-execution.md E7）
//
// 2026-10-05 订正：README:90/:27 已把本脚本定位由「三分家粗筛」改为「四类分存的机械复核」，
// 但本文件头部与输出行仍写「三分家」——规则文本与脚本输出对不上，而脚本才是判据执行者。
// 下方 screenCi / screenHabit 的实现早已按四类，故本次只改过期文字，不动逻辑。
//
// 干什么：
//   1) 给每个 notes/ 节点定角色：pit（坑类，按 README 的坑类收录口径）｜guide（写"怎么做"的路径类）｜habit（习惯/纪律类）｜other
//   2) guide 节点：正文（描述→值得注意之前，含关键事实与怎么用）里出现坑词或绕路词 → 记违规，除非该行是"路标行"（整行只是在指向别的节点）
//   3) 所有节点：同一条命令出现在 ≥2 个节点 → 记"复述"（命令与判据各只留一处）
//   4) guide 节点的「怎么用」若一条命令都没有 → 记"无路径"（它其实不是路径节点，或路径没写出来）
//
// 用法：node tools/split-audit.mjs            # 完整报告
//       node tools/split-audit.mjs --json     # 机器可读
//       node tools/split-audit.mjs --only pit,guide
// 退出码：0 = 无违规；1 = 有违规；2 = 脚本自身跑不动（不要信"没报错就是过了"）
//
// 边界：这是**粗筛**，不是判定。词表命中之外的混写它看不见；guide 判定靠文件名/标签启发，误判时以人工核对为准（报告里每行都带行号与原文）。

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const NOTES = path.join(ROOT, 'notes');

const PIT_WORDS = /坑|误判|静默|陷阱|写坏|否则会|注意别|不对称|漏报|装死|假绿|恒报/;
const DETOUR_WORDS = /也可以|另一种做法|另一法|替代|旁路|绕路|若仍|不生效时|试一下|先试|备选|反查/; // 「对拍」2026-09-22 列为禁用词（对照验证 / cross-check），已从检测表移除；不换「对照验证」以免误报日常用法
// 「验证状态」自证行按定义要点名"走过/没走过/未实测"，会被 PIT_WORDS 里的"未实测/待验证"旁带命中——
// 那行是**规约要求的内容**，不是把坑夹进路径。逐行豁免它（2026-09-15 实测：path-parallel-delegation 因此被误报）。
const SELF_CERT = /^\s*[-*>]?\s*\*{0,2}验证状态\*{0,2}\s*[：:]/m; // 注意要 m：自证行在正文中间，不加 m 只匹配全文首行
const VERIFIED_MARK = SELF_CERT;
// tags 字段原文形如 `[a, b, c]`（带方括号），边界不能只认逗号与空白——否则 `[counterintuitive, ...]` 判不出。
function hasTag(tags, name) {
  return new RegExp('(^|[\\[,\\s])' + name + '([\\],;\\s]|$)').test(tags);
}

function classify(id, title, tags) {
  const isPit = id.startsWith('pit-') || /^坑[：:]/.test(title) || hasTag(tags, 'pitfall') || hasTag(tags, 'bug') || hasTag(tags, 'incident');
  // 反直觉类（2026-09-15 新开并当日校准）：认三种声明——文件名 `ci-` 前缀、文件名 `*-counterintuitive` 后缀、
  // 标题以「反直觉：」开头、tags 带 `counterintuitive`。**类名以实际做法为准**：平行会话已在用
  // `delegation-counterintuitive` 这种"领域-反直觉"命名，硬规定单一前缀会把它的成果判成违规。
  // 这类节点的形态要求是「预期 → 实际（含读数）→ 判据」，**不要求**可执行步骤与验证状态行（它不是路径）。
  // ci 类 = 反直觉（counterintuitive），不是持续集成。
  // 2026-10-21 整理：去掉纯前缀 /^ci-/ 判定——库内 38 个 ci-* 节点实为「CI 系统相关的
  // 事实/调查/根因」（15 个真 CI 流程 + 32 个事实/审查），与反直觉形态无关，
  // 纯前缀触发会把 84% 误判为需「预期→实际→判据」形态校验。改为仅 title/tag 声明触发。
  const isCi =
    /-counterintuitive$/.test(id) ||
    /^反直觉[：:]/.test(title) ||
    hasTag(tags, 'counterintuitive');
  const isHabit = /^习惯[：:]/.test(title) || (hasTag(tags, 'discipline') && /习惯/.test(title));
  const isGuide = hasTag(tags, 'sop') || /^(sop-|.*-guide$|.*-sop$)/.test(id) || /怎么用|如何|最短回路|最短路径/.test(title);
  // 习惯类（2026-09-15 与"四类分存"同批落库，用户原话"总结经验，总结习惯"）：标题「习惯：」声明。
  // 与路径类的分界：习惯**没有步骤**，是一条长期生效的默认动作（如"闸门设在事实核对上"）。
  // `-hand-feel` 不算路径：agent-tool-hand-feel 的 A 段就是"失效模式清单（每条都实际发生过）"，是经验记录。
  // 首版把它当 guide 是因为文件名后缀——后缀猜角色会错，所以角色最终以**声明**为准（split-audit:path）。
  if (isPit) return 'pit';
  if (isCi) return 'ci';
  if (isHabit) return 'habit';
  if (isGuide) return 'guide';
  return 'other';
}

// 把正文按 `## ` 切段；返回关键区段（描述→值得注意之前）与各段的行号区间
function sections(text) {
  const lines = text.split('\n');
  const marks = [];
  lines.forEach((l, i) => {
    const m = /^##\s+(.*)$/.exec(l);
    if (m) marks.push({ title: m[1].trim(), from: i });
  });
  const out = [];
  marks.forEach((mk, i) => out.push({ ...mk, to: i + 1 < marks.length ? marks[i + 1].from : lines.length - 1 }));
  return { lines, sections: out };
}

function isSignpostLine(line) {
  // 整行只是在"指向别的节点"：含 见/在/→/↔ + 链接（[[双链]] 或 [标题](相对路径)），且不含可执行命令
  return (/[见在→↔|：:]/.test(line) || /^\s*[-*]\s*\*\*/) && (/\[\[[a-z0-9-]+\]\]/.test(line) || /\[[^\]]*\]\([^)\s#]+\.md\)/.test(line)) && !/(`|^\s*\$)/.test(line.replace(/`[^`]*`/g, ''));
}

function commandLines(lines, from, to) {
  // 可实测步骤＝落在 ``` 围栏里、非注释非空的行（首版只认行首命令名，把 bash/yaml 块里的赋值与缩进命令全漏了）
  const out = [];
  let fence = 0;
  for (let i = from; i <= to && i < lines.length; i++) {
    const l = lines[i];
    if (/^```/.test(l.trim())) { fence = fence ? 0 : 1; continue; }
    if (!fence) continue;
    const t = l.trim();
    if (!t || t.startsWith('#') || t.startsWith('//') || /^[-*]\s/.test(t) || /^[a-zA-Z_][\w.-]*:\s*$/.test(t)) continue;
    out.push({ n: i + 1, text: t, key: t.replace(/\s+/g, ' ').replace(/^[\d.]+\)\s*/, '') });
  }
  return out;
}

function isBoilerplate(key) {
  // 过滤"不像一条命令"的行：yaml 键值、块收尾词、纯符号、过短样板。
  // 首版没过滤，把 `api: openai-completions`、`}`、`eof` 报成复述——6 条里 4 条是噪音。
  if (/^[a-z][\w.-]*:\s/i.test(key)) return true;
  if (/^(eof|end|fi|done|esac|\}|\{|\)|\]$|---)$/i.test(key)) return true;
  if (!/[ ;|&`$]/.test(key) && key.length < 28) return true;
  return key.replace(/[^A-Za-z0-9]/g, '').length < 16;
}

function run() {
  const asJson = process.argv.includes('--json');
  const allPaths = process.argv.includes('--all-paths');
  const onlyIdx = process.argv.indexOf('--only');
  const only = onlyIdx > -1 ? (process.argv[onlyIdx + 1] || '').split(',') : null;
  if (!fs.existsSync(NOTES)) { console.error(`找不到 notes 目录：${NOTES}`); process.exit(2); }

  const files = fs.readdirSync(NOTES).filter((f) => f.endsWith('.md')).sort();
  const nodes = [];
  const cmdMap = new Map();

  for (const f of files) {
    const id = path.basename(f, '.md');
    const text = fs.readFileSync(path.join(NOTES, f), 'utf8');
    const fm = /^---\n([\s\S]*?)\n---/.exec(text);
    const title = (/^title:\s*(.*)$/m.exec(fm ? fm[1] : '') || [])[1] || '';
    const tags = (/^tags:\s*(.*)$/m.exec(fm ? fm[1] : '') || [])[1] || '';
    const { lines, sections: secs } = sections(text);
    const role = classify(id, title, tags);

    // 关键区段：从第一个 `## 关键事实`（没有就从 `## 描述`）起到 `## 值得注意的事项` 之前
    const start = secs.find((s) => /^关键事实/.test(s.title)) || secs.find((s) => /^描述/.test(s.title));
    const stopAt = secs.find((s) => /^值得注意/.test(s.title));
    const range = start ? { from: start.from, to: stopAt ? stopAt.from - 1 : (secs[secs.length - 1] || { to: lines.length - 1 }).to } : null;

    let violations = [];
    const suspects = [];
    const cmds = [];
    if (range) cmds.push(...commandLines(lines, range.from, range.to));
    // 是否按路径复查：**声明**决定，不靠形状猜。自称路径（tags 含 sop / 文件名 / 标题）或节点里写了
    // `<!-- split-audit:path -->` 才算。2026-09-15 实测：拿"有代码块"当形状判据跑了 160 个节点，报出 25 个，
    // 人工复核 0 个成立——项目概览里的"静默回落"、机制事实里的"坑"都是**领域词**，不是把坑夹进了路径。
    const declared = role === 'guide' || /split-audit:path/.test(text);
    // 元叙述豁免按**行**声明，不按节点：规则自身的执行层（SOP 的提问行）必须点名"坑/绕路"这些分类词，
    // 那不是在路径里夹坑。写成行尾注释 `<!-- split-audit:meta -->`；整节点豁免会把真违规一起消掉（2026-09-15 定）。
    const screen = (target) => {
      if (cmds.length === 0) target.push({ kind: '路径没有可实测的步骤', n: 0, text: '「关键事实→值得注意」区间内没有任何 ``` 围栏命令行' });
      if (!VERIFIED_MARK.test(text)) target.push({ kind: '路径没有验证状态', n: 0, text: '缺一行以「验证状态：」开头的自证（写清何时走过、留下什么读数；没走过就写"未实测"）——规约见 README 三分家条' });
      if (!range) return;
      for (let i = range.from; i <= range.to; i++) {
        const l = lines[i];
        if (!l.trim() || /split-audit:meta/.test(l) || isSignpostLine(l) || SELF_CERT.test(l)) continue;
        const kinds = [PIT_WORDS.test(l) && '坑叙述入路径', DETOUR_WORDS.test(l) && '绕路叙述入路径'].filter(Boolean);
        if (kinds.length) target.push({ kind: kinds.join('+'), n: i + 1, text: l.trim().slice(0, 110) });
      }
    };
    // 反直觉类的形态门禁（2026-09-15 新开类，当日按**实际做法**校准）：核心是"预期 vs 实际"这对反差
    // 必须成对出现且带读数；标题前缀与 tag 二者有其一即算声明到位——平行会话的 `delegation-counterintuitive`
    // 用「预期/实际」小节写明对照、tags 走 methodology/evidence，硬要它改标题或加标签是形式主义。
    const screenCi = (target) => {
      // 反差对：**预期侧**与**实际侧**都要有，但措辞不设唯一解——「预期/以为/看起来/名义/本以为」对「实际/其实/真相/结果」。
      // （2026-09-15 校准：delegation-counterintuitive 用"看起来是证据的东西其实不是"承载反差，不写"预期"二字。）
      const expectSide = /预期|以为|本以为|看起来|名义|号称|直觉/;
      const actualSide = /实际|其实|实际上|真相|实测|结果/;
      if (!(expectSide.test(text) && actualSide.test(text))) {
        target.push({ kind: '反直觉类缺反差对', n: 0, text: '必须写出"以为的那一面"与"实际的那一面"（预期/以为/看起来/名义 ↔ 实际/其实/实测）——只有观点不算这一类' });
      }
      if (!/实测|实测读数|行号|`\d+`|\d+\s*行|退出码|读数/.test(text)) target.push({ kind: '反直觉类缺读数', n: 0, text: '反差要有实测读数撑着（数字／行号／命令输出／源码位置之一）' });
      const declaredCi = /^#\s+.*反直觉[：:]/m.test(text) || hasTag(tags, 'counterintuitive');
      if (!declaredCi) target.push({ kind: '反直觉类未声明', n: 0, text: '标题写「反直觉：…」或 tags 加 counterintuitive，二者取一即可（路由要靠声明，别只靠文件名）' });
    };
    // 习惯类门禁（2026-09-15 当日**放宽过一次**）：只要声明到位（标题「习惯：」）＋有可自证的判据即可。
    // 首版还查"不许出现编号步骤"，实测 `agent-multi-writer-discipline` 这类节点用编号写"动手时怎么做"是合理形态——
    // 「习惯 vs 路径」的区别在**意图**（长期默认动作 vs 这一次的操作回路），数列表项数判不出来，不该由工具立法。
    const screenHabit = (target) => {
      if (!/^#\s+习惯[：:]/m.test(text)) target.push({ kind: '习惯类标题不合规', n: 0, text: '一级标题须以「# 习惯：」开头（路由靠声明）' });
      if (!/判据|读数|自证|合格线|命令|输出|exit|行号|实测/.test(text)) target.push({ kind: '习惯类无可自证判据', n: 0, text: '习惯要能自证：给出判据/读数/命令，不写"要注意"这类状态形容词' });
    };
    if (role === 'ci') screenCi(violations);
    else if (role === 'habit') screenHabit(violations);
    else if (declared && role !== 'pit') screen(violations);
    else if (allPaths && role !== 'pit' && cmds.length > 0) screen(suspects); // --all-paths：只出嫌疑清单，不翻退出码
    const metaLines = lines.filter((l) => /split-audit:meta/.test(l)).length;

    for (const c of cmds) {
      const key = c.key.toLowerCase().slice(0, 160);
      if (isBoilerplate(key)) continue;
      if (!cmdMap.has(key)) cmdMap.set(key, []);
      cmdMap.get(key).push({ id, role, n: c.n });
    }
    nodes.push({ id, role, declared, title, violations, suspects, metaLines });
  }

  const dupCommands = [...cmdMap.entries()].filter(([, where]) => new Set(where.map((w) => w.id)).size > 1);
  const offenders = nodes.filter((n) => n.violations.length);
  const filtered = only && only.length ? offenders.filter((n) => only.includes(n.role)) : offenders;

  if (asJson) { console.log(JSON.stringify({ offenders: filtered, dupCommands: dupCommands.map(([k, w]) => ({ cmd: k, where: w })) }, null, 1)); }
  else {
    console.log('四类分存的机械复核（规约正文：README 维护提示；执行项：SOP E7）');
    console.log(`root: ${ROOT}`);
    const declaredPaths = nodes.filter((n) => n.declared && n.role !== 'pit');
    console.log(`notes: ${nodes.length} | 按声明复查的路径节点：${declaredPaths.length}（guide ${nodes.filter((n) => n.role === 'guide').length} ＋ 标记 ` + '`split-audit:path`' + ` ${declaredPaths.filter((n) => n.role !== 'guide').length}）· pit ${nodes.filter((n) => n.role === 'pit').length}`);
    console.log(`\n== 路径节点里夹了坑或绕路的叙述（${filtered.length} 个节点）==`);
    if (!filtered.length) console.log('  (none)');
    for (const n of filtered) {
      console.log(`\n  [${n.role}${n.declared && n.role !== 'guide' ? '·显式声明' : ''}] ${n.id} — ${n.title}`);
      for (const v of n.violations) console.log(`    ${v.kind}${v.n ? ' @' + v.n : ''}｜${v.text}`);
    }
    if (allPaths) {
      const sus = nodes.filter((n) => n.suspects.length);
      console.log(`\n== 未声明但有步骤的节点里的嫌疑行（${sus.length} 个；**只报不判**，不翻退出码）==`);
      for (const n of sus) {
        console.log(`  ${n.id} — ${n.title}`);
        for (const v of n.suspects) console.log(`    ${v.kind} @${v.n}｜${v.text.slice(0, 90)}`);
      }
      console.log('  ↑ 2026-09-15 首跑 25 个人工复核 0 个成立：领域词（"静默回落""按 SNI 发 RST"）不是"把坑夹进路径"。确属路径又没声明的，在节点里加 `<!-- split-audit:path -->`。');
    }
    console.log(`\n== 同一条命令出现在多个节点（复述嫌疑：${dupCommands.length} 条）==`);
    if (!dupCommands.length) console.log('  (none)');
    for (const [cmd, where] of dupCommands) console.log(`  ${cmd.slice(0, 90)}\n    ← ${where.map((w) => `${w.id}:${w.n}`).join(', ')}`);
    const exempt = nodes.filter((n) => n.metaLines);
    console.log(`\n== 声明了行级元叙述豁免的行（${exempt.length} 个节点，只免词筛，命令复述照查）==`);
    console.log(exempt.length ? exempt.map((n) => `  ${n.id} ×${n.metaLines}`).join('\n') : '  (none)');
    console.log(`\nresult: ${offenders.length ? 'VIOLATIONS' : 'CLEAN'}   （命令复述是**嫌疑**，不影响本行；判定看报告与 README 规约）`);
    console.log('注：这是粗筛。词表命中之外的混写看不见；guide/pit 判定靠文件名与标签启发，报告每行带行号，判定以人工核对为准。');
  }
  process.exit(offenders.length ? 1 : 0);
}

try { run(); } catch (e) { console.error('split-audit 跑不动：', e && e.message ? e.message : e); process.exit(2); }
