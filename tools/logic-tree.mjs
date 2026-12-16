#!/usr/bin/env node
/**
 * tools/logic-tree.mjs —— 知识库逻辑树查看器
 *
 * 从总索引（INDEX.md）出发，沿"索引文件列表项里登记的链接"逐层读取各索引
 * 文件的 frontmatter（title/tags）与正文，构建整库的逻辑树：
 *
 *   INDEX.md（一级总索引）
 *     └── indexes/*.md（二级索引）
 *           └── indexes/section-*.md（三级 section 索引）
 *                 └── notes/*.md（叶子节点，不再向下展开）
 *
 * 设计要点（与 README.md 的库约定对齐）：
 * - 只有"索引层文件"会被展开：根 INDEX.md 与 indexes/ 目录下的 .md 文件；
 *   notes/ 下的文件一律视为叶子。节点正文里的链接（如"相关节点"章节，
 *   无论 [[双链]] 还是 [标题](相对路径)）是知识图谱的边、不是树结构的登记，故不参与本树，避免误挂。
 * - 子节点登记 = 正文里的【列表项链接】（"- [文本](路径)" 或 "- [[节点]]"）；
 *   段落正文里的链接（如"返回：[总索引]"、说明文字里的同级引用）不算登记。
 * - 显示标题优先取 frontmatter 的 title；缺失时依次回退：
 *   正文第一个 H1（自动剥掉"文件名 —"前缀）→ 列表项链接文本 → 文件名。
 * - 节点数（N 节点）= 该索引子树中真实登记的叶子节点数（全树遍历统计，
 *   因此 --depth 截断显示时父节点仍能看到准确计数）。
 *
 * 用法：
 *   node tools/logic-tree.mjs [--root <库根目录>] [--depth <N>] [--tag <标签>]
 *
 *   --depth N   显示深度（相对根的层级数）：1=只到二级索引，2=到三级 section 索引，
 *               3=到叶子节点；缺省 = 完整树（0 = 只显示根）
 *   --tag X     按 frontmatter tags 过滤：只保留含该标签的节点及其祖先分支
 *               （过滤后的计数按过滤后的子树重新统计）
 *   --root DIR  库根目录；默认为本脚本所在目录的上一级
 *   -h/--help   显示本说明
 *
 * 输出约定：stdout 只输出树本身（便于管道使用）；缺失链接 / 循环引用 /
 * 重复登记等告警与统计行输出到 stderr。
 *
 * 退出码：0 正常；1 根索引缺失或 --tag 无匹配；2 参数错误。
 */

import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// ---------------------------------------------------------------------------
// 基础小工具
// ---------------------------------------------------------------------------

/** 转义正则元字符 */
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 去掉成对的首尾引号（处理 YAML 里的 "..." 与 '...'） */
function stripQuotes(s) {
  const t = s.trim();
  const m = /^["'](.*)["']$/s.exec(t);
  return m ? m[1] : t;
}

/** 判断路径是否存在且为普通文件 */
function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** 相对路径（统一用 / 分隔，便于展示） */
function toRel(abs, root) {
  const rel = path.relative(root, abs);
  return rel.split(path.sep).join("/");
}

// ---------------------------------------------------------------------------
// frontmatter 解析（简易 YAML 子集：key: value / key: [a, b] / 块列表）
// ---------------------------------------------------------------------------

/**
 * 拆分 frontmatter 与正文。没有 frontmatter 或格式不对时，返回空 data 与原文。
 * 只提取本工具关心的字段，不追求完整 YAML 支持。
 */
function parseFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return { data: {}, body: text };

  const data = {};
  let currentKey = null; // 记录"待填充块列表"的键

  for (const raw of m[1].split(/\r?\n/)) {
    // 块列表项（缩进的 "- 值"），归属上一个键
    const listItem = /^\s+-\s*(.*)$/.exec(raw);
    if (listItem && currentKey) {
      if (!Array.isArray(data[currentKey])) data[currentKey] = [];
      const v = stripQuotes(listItem[1]);
      if (v !== "") data[currentKey].push(v);
      continue;
    }
    // 键值行
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(raw);
    if (!kv) continue; // 无法识别的行：跳过（容错）
    currentKey = kv[1];
    const v = kv[2].trim();
    if (v === "") {
      data[currentKey] = null; // 可能是块列表的开始，也可能是空值
      continue;
    }
    if (v.startsWith("[") && v.endsWith("]")) {
      // 行内数组：tags: [a, b, c]
      const inner = v.slice(1, -1).trim();
      data[currentKey] =
        inner === ""
          ? []
          : inner.split(",").map((x) => stripQuotes(x)).filter((x) => x !== "");
    } else {
      data[currentKey] = stripQuotes(v);
    }
  }
  return { data, body: text.slice(m[0].length) };
}

/** 从正文提取第一个 H1 作为候选标题，并剥掉"文件名 —"式前缀 */
function cleanH1(body, display) {
  const m = /^#\s+(.+?)\s*$/m.exec(body);
  if (!m) return null;
  let t = m[1].trim();
  // INDEX.md 的 H1 是 "INDEX.md — 总索引"，去掉文件名前缀得到 "总索引"
  for (const n of [display, display.replace(/\.md$/i, "")]) {
    if (!n) continue;
    const re = new RegExp("^" + esc(n) + "\\s*[—–-]+\\s*");
    if (re.test(t)) {
      t = t.replace(re, "").trim();
      break;
    }
  }
  return t || null;
}

// ---------------------------------------------------------------------------
// 链接提取与解析
// ---------------------------------------------------------------------------

/** 是否外部链接 / 纯锚点（跳过不处理） */
function isExternal(t) {
  return /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(t.trim());
}

/**
 * 提取正文里"列表项"中登记的链接。每个列表项取最先出现的一个链接
 * （一个列表项登记一个子节点）。段落正文中的链接不在此列。
 *
 * 支持：
 *   - [文本](相对路径.md)        —— 索引层导航链接
 *   - [[节点标识]]               —— section 索引的节点登记（约定解析到 notes/；兼容旧库）
 *   - [[节点标识|别名]]
 */
function extractChildLinks(body) {
  const links = [];
  for (const line of body.split(/\r?\n/)) {
    // 列表项：无序列表（- * +）或有序列表（1. 1)），行首最多 3 个空格
    if (!/^\s{0,3}(?:[-*+]|\d+[.)])\s+/.test(line)) continue;
    const md = /\[([^\]]*)\]\(([^()\s]+)(?:\s+"[^"]*")?\)/.exec(line);
    const wl = /\[\[([^\[\]|]+?)(?:\|([^\[\]]*))?\]\]/.exec(line);
    let pick = null;
    if (md && wl) {
      // 同一行两种链接都出现时，取位置靠前的那个
      pick =
        md.index < wl.index
          ? { kind: "md", text: md[1].trim(), target: md[2].trim() }
          : { kind: "wiki", text: (wl[2] || "").trim(), target: wl[1].trim() };
    } else if (md) {
      pick = { kind: "md", text: md[1].trim(), target: md[2].trim() };
    } else if (wl) {
      pick = { kind: "wiki", text: (wl[2] || "").trim(), target: wl[1].trim() };
    }
    if (pick) links.push(pick);
  }
  return links;
}

/**
 * 解析一个已提取的链接到库内绝对路径。
 * - Markdown 链接：相对当前文件目录解析（忽略外部链接与纯锚点）。
 * - Wikilink：按库约定依次尝试 notes/<名>.md、当前目录/<名>.md、
 *   <根>/<名>.md、indexes/<名>.md，取第一个存在的。
 * 返回 { skip: true } 表示跳过；{ abs } 为解析结果（可能不存在）；
 * wikilink 全部候选都不存在时返回 { abs: null, name, cands }。
 */
function resolveTarget(link, fromDir, root) {
  if (link.kind === "md") {
    let t = link.target;
    if (isExternal(t)) return { skip: true };
    if (/[*?]/.test(t)) return { skip: true }; // glob 通配（如 notes/up-*.md）不是真链接
    t = t.split("#")[0].trim(); // 去掉 #锚点
    if (!t) return { skip: true };
    try {
      t = decodeURIComponent(t); // 容忍 %20 等编码
    } catch {
      /* 编码非法则按原文处理 */
    }
    return { abs: path.resolve(fromDir, t) };
  }
  // wikilink
  const name = link.target;
  const cands = [
    path.join(root, "notes", name + ".md"),
    path.join(fromDir, name + ".md"),
    path.join(root, name + ".md"),
    path.join(root, "indexes", name + ".md"),
  ];
  for (const c of cands) if (isFile(c)) return { abs: c };
  return { abs: null, name, cands };
}

// ---------------------------------------------------------------------------
// 建树
// ---------------------------------------------------------------------------

/** 是否索引层文件（索引层才会被展开；其余视为叶子） */
function isIndexPath(abs, root) {
  const rel = path.relative(root, abs);
  if (rel === "INDEX.md") return true;
  const parts = rel.split(path.sep);
  return parts[0] === "indexes" && parts.length >= 2;
}

/** 读取单个文件并解析元数据（不做子链接展开） */
function loadNode(abs, root) {
  const base = {
    abs,
    rel: toRel(abs, root),
    display: path.basename(abs), // 展示用文件名
    title: null,
    tags: [],
    isIndex: isIndexPath(abs, root),
    children: [],
    missing: false, // 链接目标不存在
    body: "",
    parent: null,
  };
  let text;
  try {
    text = readFileSync(abs, "utf8");
  } catch (e) {
    return { ...base, missing: true, loadError: String(e.message || e) };
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // 去 BOM
  const { data, body } = parseFrontmatter(text);
  base.tags = Array.isArray(data.tags)
    ? data.tags.map(String)
    : data.tags
      ? [String(data.tags)]
      : [];
  base.title =
    (typeof data.title === "string" && data.title.trim()) || cleanH1(body, base.display) || null;
  base.body = body;
  return base;
}

/** 构造"链接目标不存在"的占位节点 */
function mkMissing(display, linkText, guess) {
  return {
    abs: null,
    rel: null,
    display,
    title: linkText || null,
    tags: [],
    isIndex: false,
    children: [],
    missing: true,
    guess: guess || null,
    parent: null,
  };
}

/** 判断 abs 是否为 node 自身或其祖先（循环引用检测） */
function isAncestor(node, abs) {
  for (let p = node; p; p = p.parent) if (p.abs === abs) return true;
  return false;
}

/**
 * 从根索引出发，广度优先建树。
 * 用广度优先（而非深度优先）的原因：同一层索引文件常在"说明"里互相引用，
 * 虽然只有列表项链接才算登记，但广度优先可保证先登记完同一层的全部节点，
 * 再处理下一层，天然避免兄弟节点被误挂成父子。
 */
function buildTree(entryAbs, root, warnings) {
  const rootNode = loadNode(entryAbs, root);
  if (rootNode.missing) return rootNode;

  const visited = new Set([entryAbs]); // 全局已登记集合：一个文件只在树中出现一次
  const queue = [rootNode];

  while (queue.length > 0) {
    const node = queue.shift();
    if (!node.isIndex) continue; // 叶子不再展开
    const fromDir = path.dirname(node.abs);

    for (const link of extractChildLinks(node.body)) {
      const r = resolveTarget(link, fromDir, root);
      if (r.skip) continue;

      // wikilink 找不到对应文件：登记为缺失占位节点并告警
      if (!r.abs) {
        node.children.push(mkMissing(r.name, link.text, r.cands[0]));
        warnings.push(
          "缺失链接：" + node.display + " 中登记的 [[" + r.name + "]]（或 md 链接）找不到对应文件",
        );
        continue;
      }
      // 循环 / 指向上级的引用（如"上级入口：[总索引]"）：忽略
      if (isAncestor(node, r.abs)) {
        warnings.push(
          "循环引用：" + node.display + " → " + path.basename(r.abs) + "（上级或自身，已忽略）",
        );
        continue;
      }
      // 同一文件只保留首次登记（多处分叉登记以先出现的索引为准）
      if (visited.has(r.abs)) {
        warnings.push(
          "重复登记：" + path.basename(r.abs) + " 在 " + node.display + " 中再次出现，保留首次登记",
        );
        continue;
      }
      visited.add(r.abs);

      if (!isFile(r.abs)) {
        node.children.push(mkMissing(path.basename(r.abs), link.text, r.abs));
        warnings.push(
          "缺失链接：" + node.display + " 中登记的 " + link.target + " 不存在",
        );
        continue;
      }
      const child = loadNode(r.abs, root);
      child.parent = node;
      node.children.push(child);
      queue.push(child);
    }
  }
  return rootNode;
}

// ---------------------------------------------------------------------------
// 统计与过滤
// ---------------------------------------------------------------------------

/** 子树中的叶子节点数（缺失占位计 0；叶子自身计 1） */
function leafCount(node) {
  if (node.missing) return 0;
  if (!node.isIndex) return 1;
  return node.children.reduce((s, c) => s + leafCount(c), 0);
}

/**
 * 按 --tag 过滤：就地剪枝，保留"自身含该标签"或"后代含该标签"的节点。
 * 返回是否保留该节点。
 */
function pruneByTag(node, tagLower) {
  node.children = node.children
    .map((c) => (pruneByTag(c, tagLower) ? c : null))
    .filter(Boolean);
  const selfMatch = node.tags.some((t) => String(t).toLowerCase() === tagLower);
  return selfMatch || node.children.length > 0;
}

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

/** 计数/状态后缀：索引节点显示（N 节点）；空索引按情况标注 */
function indexSuffix(node, filtering) {
  const n = leafCount(node);
  if (n > 0) return "（" + n + " 节点）";
  if (filtering) return ""; // 过滤模式下空分支直接不带计数
  if (node.children.some((c) => c.missing)) return "（0 节点，含缺失链接）";
  if (/暂时留空/.test(node.body || "")) return "（暂时留空）";
  return "（空）";
}

/** 一行的展示文本 */
function lineOf(node, filtering) {
  const title = node.title ? " — " + node.title : "";
  if (node.missing) {
    const guess = node.guess ? "（缺失：" + node.guess + " 不存在）" : "（缺失）";
    return node.display + title + guess;
  }
  if (node.isIndex) return node.display + title + indexSuffix(node, filtering);
  return node.display + title; // 叶子节点不带计数
}

/**
 * 递归渲染树。maxDepth：相对根的最大显示层级（null = 不限）。
 * level：当前节点层级（根 = 0）；子节点层级 = level + 1。
 */
function render(node, level, maxDepth, prefix, isLast, out, filtering) {
  if (level > 0) {
    out.push(prefix + (isLast ? "└── " : "├── ") + lineOf(node, filtering));
  } else {
    // 根节点：只显示 "文件名 — 标题"，不带前缀与计数
    out.push(node.display + (node.title ? " — " + node.title : ""));
  }
  // --depth 截断：子节点层级超过 maxDepth 就不再显示（计数仍按全树统计）
  if (maxDepth != null && level + 1 > maxDepth) return;

  const kids = node.children;
  const childPrefix = prefix + (level === 0 ? "" : isLast ? "    " : "│   ");
  kids.forEach((c, i) => {
    render(c, level + 1, maxDepth, childPrefix, i === kids.length - 1, out, filtering);
  });
}

// ---------------------------------------------------------------------------
// 命令行入口
// ---------------------------------------------------------------------------

const USAGE = [
  "用法：node tools/logic-tree.mjs [--root <库根目录>] [--depth <N>] [--tag <标签>]",
  "",
  "通过索引文件的 frontmatter 与正文列表项链接，构建知识库逻辑树。",
  "",
  "选项：",
  "  --depth N   显示深度（相对根）：1=二级索引 2=三级 section 索引 3=叶子节点；缺省=完整树",
  "  --tag X     只保留 frontmatter tags 含 X 的节点及其祖先分支",
  "  --root DIR  库根目录（默认：本脚本所在目录的上一级）",
  "  -h, --help  显示本说明",
].join("\n");

function parseArgs(argv) {
  const opts = { root: null, depth: null, tag: null, help: false };
  const rest = argv.slice();
  for (let i = 0; i < rest.length; i++) {
    // 支持 --depth=3 形式
    const eq = /^(--root|-d|--depth|-t|--tag)=(.+)$/.exec(rest[i]);
    if (eq) {
      rest.splice(i, 2, eq[1], eq[2]);
    }
    switch (rest[i]) {
      case "-h":
      case "--help":
        opts.help = true;
        break;
      case "--root":
        opts.root = rest[++i];
        break;
      case "-d":
      case "--depth":
        opts.depth = rest[++i];
        break;
      case "-t":
      case "--tag":
        opts.tag = rest[++i];
        break;
      default:
        throw new Error("无法识别的参数：" + rest[i]);
    }
  }
  if (opts.depth != null) {
    if (!/^\d+$/.test(String(opts.depth))) throw new Error("--depth 需要非负整数，如 --depth 2");
    opts.depth = Number(opts.depth);
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error("参数错误：" + e.message);
    console.error(USAGE);
    process.exit(2);
  }
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  // 默认库根 = 本脚本所在目录的上一级（tools/ 的上级）
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(opts.root || path.resolve(selfDir, ".."));
  const entry = path.join(root, "INDEX.md");

  if (!isFile(entry)) {
    console.error("错误：在 " + root + " 下找不到根索引 INDEX.md（可用 --root 指定库根目录）");
    process.exit(1);
  }

  const warnings = [];
  const tree = buildTree(entry, root, warnings);

  // --tag 过滤：先统计匹配数（任意层级节点），再剪枝
  let filtering = false;
  let tagMatches = 0; // 含标签的节点总数（索引 + 知识节点）
  let tagLeafMatches = 0; // 含标签的知识节点数
  if (opts.tag != null) {
    const tagLower = String(opts.tag).trim().toLowerCase();
    (function count(n) {
      if (!n.missing && n.tags.some((t) => String(t).toLowerCase() === tagLower)) {
        tagMatches++;
        if (!n.isIndex) tagLeafMatches++;
      }
      n.children.forEach(count);
    })(tree);
    if (tagMatches === 0) {
      console.error("未找到 frontmatter tags 包含「" + opts.tag + "」的节点");
      process.exit(1);
    }
    pruneByTag(tree, tagLower);
    filtering = true;
  }

  const out = [];
  render(tree, 0, opts.depth, "", true, out, filtering);
  console.log(out.join("\n"));

  // 统计与告警 → stderr，保持 stdout 只有树
  if (filtering) {
    console.error(
      "标签「" + opts.tag + "」：匹配 " + tagMatches + " 个节点（其中知识节点 " + tagLeafMatches + " 个）",
    );
  }
  const leaves = leafCount(tree);
  console.error(
    "统计：叶子节点 " + leaves + " 个" +
      (opts.depth != null ? "；显示深度 " + opts.depth : "") +
      (warnings.length ? "；告警 " + warnings.length + " 条" : ""),
  );
  for (const w of warnings) console.error("⚠ " + w);
}

main();
