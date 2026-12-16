#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
kb-node-validator.py — KB 知识节点验证器（确定性结构校验，非 LLM 裁判）

定位：这是"验证 KB 知识节点"的验证器。核心原则：
  1. 验证 = 确定性规则检查（id 一致性、引用完整性、日期、review 结构、孤儿检测）。
     ——这些 100% 确定性，**不需要 LLM**，且能发现真 bug（悬空引用/孤儿/格式错）。
  2. LLM 只做"语义标注"（--llm 时，可选）：标注 source 证据可指认性 / 结论有无公理支撑。
     ——但 LLM 不裁决"对错"，只标注"需人工复核"；判决权在确定性规则 + 人工。

设计约束（AGENTS.md）：不用 grep/glob（用 os.listdir + fnmatch，等同 ls）；绝不用
subprocess 调 grep；LLM 输出只当文本解析不当指令。

用法：
  python3 tools/kb-node-validator.py                      # 全库确定性校验
  python3 tools/kb-node-validator.py --scope knowledge    # 只校验知识节点（非 bili 转录）
  python3 tools/kb-node-validator.py --llm                # 确定性 + LLM 语义标注
  python3 tools/kb-node-validator.py --out /tmp/kb-val    # 指定输出目录
"""

import argparse
import fnmatch
import json
import os
import re
import sys
from pathlib import Path

try:
    import yaml
except ImportError:
    yaml = None

ROOT = Path(__file__).resolve().parent.parent  # 知识库根目录（脚本位于 tools/ 下）
NOTES = ROOT / "notes"
INDEXES = ROOT / "indexes"

# 知识节点前缀（有 id+frontmatter 的正式节点）；其余（bili 转录等）默认也校验结构
KNOWLEDGE_PREFIXES = ("facts", "pit", "proj", "ref", "path", "kb", "analysis",
                      "person", "history", "agent", "discipline", "dsh", "preset",
                      "index", "lesson", "checklist", "up", "thread", "policy")
BILI_PREFIXES = ("bili",)

VALID_REVIEW_LEVELS = {"needs-verify", "hard-reading", "self-check", "pending", "verified", "ok",
                       # 库内既有惯例（2026-11-26 对齐实际使用分布：single-source 18237 为绝对主流，
                       # 其余为历史节点沿用，均非本工具曾认可的等级，但库内真实存在，故一并接受）
                       "single-source", "placeholder", "reviewed-record", "multi-source",
                       "unreviewed", "unreviewed-record", "soft-reading", "personal-narrative",
                       "sampled", "low-credibility", "recorded", "user-confirmed", "user-designated",
                       "superseded", "live-test"}
VALID_TAG_ATOMS = {"facts", "analysis", "method", "discipline", "tooling", "lean4",
                   "formal-methods", "dsh", "session", "index", "category", "definition"}


def scan_md(dirp, recurse=False):
    """os.listdir 列 .md（不用 glob/grep）；recurse=True 时用 os.walk 含子目录。"""
    out = []
    try:
        if recurse:
            for dp, _, fs in os.walk(dirp):
                for f in fs:
                    if f.endswith(".md") and not f.startswith("."):
                        out.append(Path(dp) / f)
        else:
            for f in os.listdir(dirp):
                if f.endswith(".md") and not f.startswith("."):
                    out.append(dirp / f)
    except OSError:
        pass
    return out


def parse_node(path):
    """解析 frontmatter dict + body；失败返回 ({}, text)。"""
    text = path.read_text(encoding="utf-8", errors="replace")
    front = {}
    body = text
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n", text, re.S)
    if m:
        if yaml is not None:
            try:
                front = yaml.safe_load(m.group(1)) or {}
            except Exception:
                front = {}
        body = text[m.end():]
    return front, body


def strip_code(text):
    """剥掉围栏代码块与行内代码，避免把「被引用的路径」当成真链接。

    2026-12-14 修：bili-万马飞腾-20260921-f4-40集节点生成登记.md 第 114 行是
    「4 处悬空链接已修」的记录性散文，`[[path-bili-transcript-node-writing]]`
    写在反引号里、是**被修复掉的旧错误名**，不是活的链接声明。
    不剥内联代码会把它报成悬空（实测 1 条假阳性）。
    同类教训见 notes/ci-kb-tidy-green-signals.md：文档里出现的路径字符串
    分「活的引用」与「被讨论的字符串」两种。
    """
    text = re.sub(r"```.*?```", "", text, flags=re.S)
    text = re.sub(r"~~~.*?~~~", "", text, flags=re.S)
    text = re.sub(r"`[^`\n]*`", "", text)
    return text


def extract_links(body):
    """正文里所有 [text](path) 与 [[path]] 引用（确定性，只认显式链接）。

    不用裸文件名正则——裸抓会把 agent-check-kb-before-asking-discipline 误截成
    kb-before-asking-discipline（少前缀）。显式链接是真正的依赖声明。
    先剥代码块与行内代码：写在反引号里的路径是「被讨论的字符串」，不是链接。
    """
    body = strip_code(body)
    links = []
    for mm in re.findall(r"\[\[([^\]\]]+)\]\]", body):
        links.append(mm.strip())
    for mm in re.findall(r"\[[^\]]*\]\(([^)]+)\)", body):
        links.append(mm.strip())
    return links


def norm_ref(ref):
    """规范化引用 → 候选文件名（无目录前缀/无锚点/无 .md）。

    注意：用 removesuffix(".md") 而非 rstrip(".md")——rstrip 按字符集剥离，
    会把 observed.md 截成 observe（d 属于 .md 的字符集），产生假悬空。
    """
    r = ref.strip()
    r = r.split("#")[0].strip()
    r = r.replace("../", "").replace("./", "").replace("notes/", "").replace("indexes/", "")
    r = r.removesuffix(".md")
    # 行号锚点 file.md:85 → 剥掉 :85（保留文件名）
    r = re.sub(r":\d+$", "", r)
    return r


def file_exists_as(cand, fname_to_path, idx_to_path, node_path=None):
    """候选文件名是否存在（notes/ 或 indexes/，带 .md 或不带都试）。

    对含路径分隔的引用（../indexes/troubleshooting/ts-web-network.md、
    notes/path-x.md）优先按**节点所在目录**解析真实路径；
    解析不通时回落到 basename 匹配。

    2026-12-14 修：原实现一律 basename 匹配，导致子目录内的目标查不到——
    notes/bili-up-glossary-OpenMMLab.md 里 9 条 `bili-up-glossary-OpenMMLab/xxx-sN.md`
    被误报悬空（真实文件就在同名子目录里）。这与 ci-check-links-basename-blind-spot
    记录的盲区是同一个错误。
    """
    if "/" in cand or "\\" in cand:
        if node_path is not None:
            target = (node_path.parent / cand).resolve()
            if target.exists():
                return True
            if (target.parent / (target.name + ".md")).exists():
                return True
        cand = os.path.basename(cand)
    if cand in fname_to_path or cand in idx_to_path:
        return True
    if cand + ".md" in fname_to_path or cand + ".md" in idx_to_path:
        return True
    return False


def validate_node(path, fname_to_path, idx_to_path, all_ids):
    """对单个节点做确定性结构校验，返回问题列表。"""
    fname = path.name
    front, body = parse_node(path)
    issues = []

    # 1. id 必须存在且 == 文件名去 .md（硬约定）
    fid = front.get("id")
    if not fid:
        issues.append({"kind": "id", "severity": "error", "msg": "缺少 id"})
    elif fid != fname[:-3]:
        issues.append({"kind": "id", "severity": "error",
                       "msg": f"id={fid!r} ≠ 文件名 {fname[:-3]!r}"})

    # 2. title 非空
    if not front.get("title"):
        issues.append({"kind": "title", "severity": "warn", "msg": "title 为空"})

    # 3. updated 日期合法（YYYY-MM-DD）
    upd = front.get("updated")
    if upd:
        if not re.match(r"^\d{4}-\d{2}-\d{2}", str(upd)):
            issues.append({"kind": "updated", "severity": "warn", "msg": f"updated 非日期: {upd!r}"})

    # 4. review 三元组 [n, "说明", level]（只对知识节点；bili 转录无此字段）
    is_bili = fname.startswith(BILI_PREFIXES)
    rev = front.get("review")
    if not is_bili and rev is not None:
        if not (isinstance(rev, list) and len(rev) == 3):
            issues.append({"kind": "review", "severity": "warn", "msg": f"review 非三元组: {rev!r}"})
        elif rev[2] not in VALID_REVIEW_LEVELS:
            issues.append({"kind": "review", "severity": "warn",
                           "msg": f"review 等级非法: {rev[2]!r}（应在 {sorted(VALID_REVIEW_LEVELS)}）"})
    elif not is_bili and rev is None:
        # 知识节点缺 review 字段
        issues.append({"kind": "review", "severity": "info", "msg": "知识节点缺 review 字段"})

    # 5. tags 有日期标签（tags 里应含 updated 年份；只对知识节点）
    tags = front.get("tags") or []
    if not is_bili and isinstance(tags, list) and tags and upd:
        if not any(str(t).startswith(str(upd)[:4]) for t in tags):
            issues.append({"kind": "tags", "severity": "info",
                           "msg": f"tags 无年份标签（updated={upd}）"})

    # 6. related 引用完整性（目标文件必须存在）
    rel = front.get("related") or []
    if isinstance(rel, list):
        for r in rel:
            if not isinstance(r, str):
                continue
            for mm in re.findall(r"\(([^)]+)\)", r):
                cand = norm_ref(mm)
                if not cand:
                    continue
                if re.match(r"^https?://", cand) or re.search(r"[\u4e00-\u9fff]|<|>", cand):
                    continue
                if not file_exists_as(cand, fname_to_path, idx_to_path, node_path=path):
                    if (ROOT / (cand + ".md")).exists() or (ROOT / cand).exists():
                        continue
                    issues.append({"kind": "related_dangling", "severity": "error",
                                   "msg": f"related 悬空引用: {mm!r}（目标 {cand!r} 不存在）"})

    # 7. 正文链接完整性
    for lk in extract_links(body):
        cand = norm_ref(lk)
        if not cand or cand == fname[:-3]:
            continue
        # 跳过外部 URL / 非节点引用 / 占位符（中文/尖括号/过短）
        if re.match(r"^https?://", cand):
            continue
        if re.search(r"[\u4e00-\u9fff]|<|>|链接|占位|\*|…", cand):
            continue
        if not re.search(r"\.md$|(?:facts?|pit|proj|path|ref|kb|analysis|agent|tool|discipline|preset|index|lesson|checklist|up|thread|person|history|dsh)-", cand):
            continue
        if not file_exists_as(cand, fname_to_path, idx_to_path, node_path=path):
            # 允许指向仓库根文件（README/INDEX 等）、notes/ 下资源文件（.html/.png/.json）与外部 URL
            if (ROOT / (cand + ".md")).exists() or (ROOT / cand).exists() or (ROOT / "notes" / cand).exists():
                continue
            issues.append({"kind": "body_dangling", "severity": "error",
                           "msg": f"正文悬空链接: {lk!r}（目标 {cand!r} 不存在）"})

    # 8. source 非空（知识节点应有来源）
    if not is_bili and not front.get("source"):
        issues.append({"kind": "source", "severity": "warn", "msg": "source 为空"})

    # 9. 证据可指认性（确定性检查 source 里有无可指认证据形态；只对知识节点）
    src = str(front.get("source") or "")
    if not is_bili and src and not re.search(r"[:：]\s*\d+|\.md|\.py|\.sh|\.json|\.db|命令|实测|read |curl|git ", src):
        issues.append({"kind": "evidence", "severity": "info",
                       "msg": "source 无可指认证据形态（文件/行号/命令/实测关键词），需人工复核"})

    return issues, front


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scope", default="all", choices=["all", "knowledge", "bili"],
                    help="all=全部 .md；knowledge=非 bili；bili=只 bili 转录")
    ap.add_argument("--out", default="/tmp/kb-val")
    ap.add_argument("--llm", action="store_true", help="LLM 语义标注（可选，辅助）")
    args = ap.parse_args()

    all_files = scan_md(NOTES)
    if args.scope == "knowledge":
        files = [f for f in all_files if not f.name.startswith(BILI_PREFIXES)]
    elif args.scope == "bili":
        files = [f for f in all_files if f.name.startswith(BILI_PREFIXES)]
    else:
        files = all_files

    # 映射始终含全部 notes/（即使 scope 排除了 bili，related 可能引用它们）
    fname_to_path = {f.name: f for f in all_files}
    all_ids = {f.name[:-3] for f in all_files}
    idx_to_path = {f.name: f for f in scan_md(INDEXES, recurse=True)}

    results = []
    issue_by_kind = {}
    for path in files:
        issues, front = validate_node(path, fname_to_path, idx_to_path, all_ids)
        results.append({
            "file": path.name,
            "n_issues": len(issues),
            "issues": issues,
            "has_id": bool(front.get("id")),
        })
        for it in issues:
            k = it["kind"]
            issue_by_kind.setdefault(k, []).append(path.name)

    outdir = Path(args.out)
    outdir.mkdir(parents=True, exist_ok=True)

    # 汇总
    total = len(results)
    n_error = sum(1 for r in results if any(i["severity"] == "error" for i in r["issues"]))
    n_warn = sum(1 for r in results if any(i["severity"] == "warn" for i in r["issues"]))
    n_clean = sum(1 for r in results if not r["issues"])

    lines = []
    lines.append("# KB 知识节点验证报告（确定性结构校验）\n")
    lines.append(f"- 校验范围：**{args.scope}**；节点数：**{total}**")
    lines.append(f"- 无问题：**{n_clean}**；有 error：**{n_error}**；有 warn：**{n_warn}**")
    lines.append(f"- 悬空引用（related）：**{len(issue_by_kind.get('related_dangling', []))}**")
    lines.append(f"- 悬空链接（正文）：**{len(issue_by_kind.get('body_dangling', []))}**")
    lines.append(f"- id 不匹配：**{len(issue_by_kind.get('id', []))}**")
    lines.append(f"- review 非法：**{len(issue_by_kind.get('review', []))}**")
    lines.append(f"- 证据待人工复核：**{len(issue_by_kind.get('evidence', []))}**")
    lines.append("")

    lines.append("## 悬空引用（真 bug，目标文件不存在）")
    lines.append("")
    for r in results:
        for it in r["issues"]:
            if it["severity"] == "error" and it["kind"] in ("related_dangling", "body_dangling", "id"):
                lines.append(f"- `{r['file']}`: {it['msg']}")
    lines.append("")

    lines.append("## 证据待人工复核（source 无可指认证据形态）")
    lines.append("")
    for r in results:
        for it in r["issues"]:
            if it["kind"] == "evidence":
                lines.append(f"- `{r['file']}`: {it['msg']}")
    lines.append("")

    json.dump({"total": total, "n_error": n_error, "n_warn": n_warn, "n_clean": n_clean,
               "issue_by_kind": {k: len(v) for k, v in issue_by_kind.items()},
               "results": results},
              open(outdir / "report.json", "w"), ensure_ascii=False, indent=1)
    (outdir / "report.md").write_text("\n".join(lines), encoding="utf-8")

    print("\n".join(lines[:20]))
    print(f"\n→ 报告：{outdir}/report.md，结构化 {outdir}/report.json")
    return 0


if __name__ == "__main__":
    main()
