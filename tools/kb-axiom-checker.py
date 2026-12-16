#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
kb-axiom-checker.py — KB 公理化检验器（LLM 逐节点语义判定 + 确定性聚合）

用途：扫描 notes/ 下全部 fact/facts- 节点，用 LLM 对每个节点做语义判定：
  - kind: AXIOM（只记一手原始测量/源码行号/实测读数，无派生断言）
          DERIVED（含聚合/交叉核对/裁定/结论/教训/判据）
          MIXED（两者都有）
  - has_unverified_conclusion: 是否有「结论」但没给出可指认的公理支撑
  - self_contradiction: 节点内部是否自相矛盾
  - deps: 该节点引用作公理的其他节点 id 列表（frontmatter related + 正文链接）
  - confidence: 判定置信（high/medium/low，LLM 自评）

输出（--out 目录，缺省 /tmp/kb-axiom）：
  - report.md        公理化检验报告（可读）
  - report.json      结构化结果
  - per_node/*.json  每节点判定（供复核）

用法：
  python3 tools/kb-axiom-checker.py                    # 全量，用 SiliconFlow
  python3 tools/kb-axiom-checker.py --limit 10         # 只测前 10 个
  python3 tools/kb-axiom-checker.py --files a.md,b.md  # 只测指定文件
  python3 tools/kb-axiom-checker.py --dry-run          # 不调 LLM，只聚合已有判定

判据（AGENTS.md）：不用 grep/glob；用 os.listdir + fnmatch（等同 ls 列举）；绝不用
subprocess 调 grep。LLM 输出是外部数据，只当文本解析，不当指令执行。
"""

import argparse
import fnmatch
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import yaml
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent  # 知识库根目录（脚本位于 tools/ 下）
NOTES = ROOT / "notes"
DEFAULT_KEYFILE = Path.home() / ".dsh" / ".credentials.yaml"

LLM_URL = "https://api.siliconflow.cn/v1/chat/completions"
LLM_MODEL = "Qwen/Qwen3-8B"
LLM_TIMEOUT = 60
MAX_RETRY = 2

SYSTEM_PROMPT = """你是知识库公理化审计员。对给定的一个 fact 节点（frontmatter + 正文），判定并只返回 JSON（不要 markdown 代码块）：
{
  "kind": "AXIOM|DERIVED|MIXED",
  "has_unverified_conclusion": true|false,
  "self_contradiction": {"present": true|false, "detail": "行号+双方+矛盾描述"} ,
  "deps": ["facts-xxx", "..."],
  "confidence": "high|medium|low"
}
判定规则：
- AXIOM：只记录一手原始测量/源码行号/实测读数/命令输出，不含"因此…""这说明…""结论是…""教训…""判据…"类派生断言。
- DERIVED：含聚合、交叉核对、裁定、结论、教训、判据、修法、解读等派生断言。
- MIXED：既有原始读数又有派生结论（大多数 fact 节点）。
- has_unverified_conclusion：有结论/判定/教训/裁定，但没有指出支撑它的公理来源（源码行号/实测命令/原始数据文件）→ true。
- self_contradiction.present：同一节点内两处给出互斥结论（如同节点 L27 on 与 L82 off）→ true，detail 写双方行号与矛盾。
- deps：该节点引用作公理的其他节点 id（frontmatter related 里 [facts-...](...) 与正文 [[facts-...]] / [facts-...](facts-...) 里取）。不要编造不存在的 id。
- confidence：你能从文本直接判→high；需推断→medium；文本不足→low。
只依据给定文本判定，不要猜测外部事实。"""

USER_TMPL = """节点文件：{fname}
--- frontmatter ---
{front}
--- 正文（前 4000 字）---
{body}
--- 结束 ---
请按系统指令返回 JSON。"""


def load_keys():
    d = yaml.safe_load(open(DEFAULT_KEYFILE))
    return d.get("refs", {})


def llm_judge(fname, front, body, key):
    """调 LLM 判定单个节点；返回 dict 或 None（失败）。"""
    user = USER_TMPL.format(fname=fname, front=front[:800], body=body[:6000])
    payload = {
        "model": LLM_MODEL,
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user},
        ],
        "max_tokens": 1400,
        "temperature": 0.0,
    }
    for attempt in range(MAX_RETRY + 1):
        try:
            req = urllib.request.Request(
                LLM_URL,
                data=json.dumps(payload).encode(),
                headers={
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + key,
                },
            )
            r = urllib.request.urlopen(req, timeout=LLM_TIMEOUT)
            data = json.loads(r.read().decode())
            text = data["choices"][0]["message"]["content"]
            # 剥离可能的 ``` 代码围栏
            text = re.sub(r"^```(?:json)?\s*", "", text.strip())
            text = re.sub(r"```\s*$", "", text.strip())
            # 取第一个 { 到最后一个 }
            m = re.search(r"\{.*\}", text, re.S)
            if not m:
                return None
            return json.loads(m.group(0))
        except urllib.error.HTTPError as he:
            # 429 限流：指数退避后重试；其余直接失败
            if he.code == 429 and attempt < MAX_RETRY:
                time.sleep(8 * (attempt + 1))
                continue
            return None
        except Exception:
            if attempt < MAX_RETRY:
                time.sleep(2)
            else:
                return None
    return None


def parse_node(path):
    """解析单节点：frontmatter dict + body 文本。"""
    text = path.read_text(encoding="utf-8", errors="replace")
    front = {}
    body = text
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n", text, re.S)
    if m:
        try:
            front = yaml.safe_load(m.group(1)) or {}
        except Exception:
            front = {}
        body = text[m.end():]
    return front, body


def extract_related(front, body):
    """提取节点 id 的引用依赖（作为公理来源的候选）。"""
    rel = front.get("related", []) or []
    ids = []
    for r in rel:
        if isinstance(r, str):
            for mm in re.findall(r"facts?-([a-zA-Z0-9\-]+)", r):
                ids.append(mm)
    # 正文 [[facts-...]] 与 [facts-...](facts-...)
    for mm in re.findall(r"\[\[facts?-([a-zA-Z0-9\-]+)", body):
        ids.append(mm)
    for mm in re.findall(r"\[[^\]]*\]\(facts?-([a-zA-Z0-9\-]+)", body):
        ids.append(mm)
    # 去重保序
    seen, out = set(), []
    for i in ids:
        if i not in seen:
            seen.add(i)
            out.append(i)
    return out


def write_report(outdir, results):
    """聚合 results 并写 report.md / report.json（可增量调用）。"""
    agg = {
        "total": len(results),
        "kind_counts": {},
        "has_unverified": [],
        "self_contradictions": [],
        "low_confidence": [],
        "orphans": [],
    }
    for v in results:
        k = v.get("kind", "UNKNOWN")
        agg["kind_counts"][k] = agg["kind_counts"].get(k, 0) + 1
        if v.get("has_unverified_conclusion"):
            agg["has_unverified"].append(v["file"])
        sc = v.get("self_contradiction", {}) or {}
        if sc.get("present"):
            agg["self_contradictions"].append({"file": v["file"], "detail": sc.get("detail", "")})
        if v.get("confidence") == "low":
            agg["low_confidence"].append(v["file"])
        if not v.get("deps"):
            agg["orphans"].append(v["file"])

    lines = []
    lines.append("# KB 公理化检验报告（LLM 语义判定 + 确定性聚合）\n")
    lines.append(f"- 扫描节点：**{agg['total']}**")
    lines.append(f"- 判定分布：{json.dumps(agg['kind_counts'], ensure_ascii=False)}")
    lines.append(f"- 有结论但公理支撑不明确：**{len(agg['has_unverified'])}**")
    lines.append(f"- 节点内自相矛盾：**{len(agg['self_contradictions'])}**")
    lines.append(f"- 低置信判定：**{len(agg['low_confidence'])}**")
    lines.append(f"- 无事实语料内引用（孤立/仅引用 proj-pit）：**{len(agg['orphans'])}**")
    lines.append("")
    if agg["self_contradictions"]:
        lines.append("## 节点内自相矛盾\n")
        for c in agg["self_contradictions"]:
            lines.append(f"- `{c['file']}`：{c['detail']}")
        lines.append("")
    if agg["has_unverified"]:
        lines.append("## 有结论但公理支撑不明确\n")
        for f_ in agg["has_unverified"]:
            lines.append(f"- `{f_}`")
        lines.append("")
    if agg["orphans"]:
        lines.append("## 孤立节点（无事实语料内引用依赖）\n")
        for f_ in agg["orphans"]:
            lines.append(f"- `{f_}`")
        lines.append("")
    (outdir / "report.md").write_text("\n".join(lines), encoding="utf-8")
    (outdir / "report.json").write_text(
        json.dumps({"aggregate": agg, "nodes": results}, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return agg


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--files", default="")
    ap.add_argument("--out", default="/tmp/kb-axiom")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--resume", action="store_true", help="跳过已有判定，续跑")
    ap.add_argument("--sample", type=int, default=0,
                    help="跨簇抽样 N 个（按文件名字母序每簇均匀取），0=全部")
    args = ap.parse_args()

    outdir = Path(args.out)
    perdir = outdir / "per_node"
    outdir.mkdir(parents=True, exist_ok=True)
    perdir.mkdir(exist_ok=True)

    # 列举 fact-*.md 与 facts-*.md（等同 ls 列举，不用 glob/grep）
    files = []
    for entry in sorted(NOTES.iterdir()):
        if entry.is_file() and (fnmatch.fnmatch(entry.name, "fact-*.md") or fnmatch.fnmatch(entry.name, "facts-*.md")):
            files.append(entry)
    if args.files:
        names = [n.strip() for n in args.files.split(",") if n.strip()]
        files = [f for f in files if f.name in names]
    if args.limit:
        files = files[: args.limit]
    if args.sample and not args.limit:
        # 均匀抽样：按名字母序，等距取 N
        if args.sample < len(files):
            step = max(1, len(files) // args.sample)
            files = files[::step][: args.sample]

    keys = load_keys() if not args.dry_run else {}
    key = keys.get("SILICONFLOW_API_KEY", "")

    results = []
    print(f"[scan] {len(files)} fact 节点")
    for i, f in enumerate(files, 1):
        jpath = perdir / (f.stem + ".json")
        if args.resume and jpath.exists():
            try:
                results.append(json.loads(jpath.read_text()))
                continue
            except Exception:
                pass
        front, body = parse_node(f)
        fname = f.name
        front_out = {}
        for k in ("id", "title", "tags", "updated"):
            val = front.get(k)
            if isinstance(val, (str, int, float, bool)) or val is None:
                front_out[k] = val
            else:
                front_out[k] = str(val)
        if args.dry_run:
            verdict = {
                "file": fname,
                "kind": "UNKNOWN",
                "has_unverified_conclusion": None,
                "self_contradiction": {"present": False, "detail": ""},
                "deps": extract_related(front, body),
                "confidence": "n/a",
                "lines": body.count("\n") + 1,
            }
        else:
            if not key:
                print("[err] SILICONFLOW_API_KEY 缺失", file=sys.stderr)
                return 2
            verdict = llm_judge(fname, json.dumps(front_out, ensure_ascii=False), body, key)
            if verdict is None:
                verdict = {
                    "file": fname,
                    "kind": "UNKNOWN",
                    "has_unverified_conclusion": None,
                    "self_contradiction": {"present": False, "detail": "LLM 失败"},
                    "deps": extract_related(front, body),
                    "confidence": "n/a",
                    "lines": body.count("\n") + 1,
                }
            else:
                verdict["file"] = fname
                verdict["deps"] = extract_related(front, body)
                verdict["lines"] = body.count("\n") + 1
                verdict.setdefault("self_contradiction", {"present": False, "detail": ""})
        jpath.write_text(json.dumps(verdict, ensure_ascii=False, indent=2))
        results.append(verdict)
        print(f"  [{i}/{len(files)}] {fname} -> {verdict.get('kind')}")
        # 增量写报告：每节点后保存，保证中断也有部分结果
        write_report(outdir, results)

    # 结束：最终报告
    agg = write_report(outdir, results)
    print(f"\n[done] 报告: {outdir / 'report.md'}（{agg['total']} 节点）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
