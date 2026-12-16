#!/usr/bin/env python3
"""kb-data-access-catalog.py — 枚举知识库全部数据格式，给出每种格式的访问/读取方法。

设计原则（对应 AGENTS.md 禁 grep/glob）：
- 不用 grep/glob，用 os.walk + 扩展名分类（与 kb-axiom-checker 同款约束）。
- 只输出「格式 → 访问方法 → 存放位置」，不读文件内容（敏感文件如 keys/ 只列名不读体）。
- 结构化格式（sqlite/jsonl/json）给 schema 摘要；脚本格式给入口文件；文档格式给读取方式。

用法：python3 tools/kb-data-access-catalog.py [--json]
输出：stdout 分节目录；--json 输出 machine-readable 到 /tmp/kb-data-access.json
"""
import os, sys, json, sqlite3, collections

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# KB 核心数据目录（其余目录是子项目/发布产物/临时，单列）
KB_CORE_DIRS = ("notes", "indexes", "archives", "keys", "tools", "docs", "cache", "events_detail", ".qa50", ".tidy", "portals")
# 目录级说明：这些目录是"数据源"，各自有独立读取方式
DIR_META = {
    "keys/": "凭据目录（访问密钥）。读取 = source keys/README.md，不 cat 密文体。",
    "archives/": "归档数据（bili 转录、json 快照、zip）。读取 = 按子类型（json→json.load / 转录→SRT 解析 / zip→unzip -l 列）。",
    "indexes/": "索引层（209 个分类/症状索引 .md）。读取 = read 指定文件，或 rag-search.sh 语义检索。",
    "notes/": "事实语料（408 个 facts-*/pit-*/proj-* 节点）。读取 = read 指定文件 + offset/limit。",
    "tools/": "工具脚本（.py）。读取 = 直接 python3 运行，入口见各文件 docstring。",
    "docs/": "文档。读取 = read。",
    "cache/": "缓存（json）。读取 = json.load。",
    "events_detail/": "事件详情（json 摘要 + 分文件）。读取 = _summary.json 为索引，其余按 key 读。",
    ".qa50/": "QA50 评测数据（jsonl）。读取 = jsonl 逐行 json.loads。",
    ".tidy/": "清洗批次（jsonl）。读取 = jsonl 逐行 json.loads。",
}
# 扩展名 → 访问方法
EXT_META = {
    ".md": "read 指定文件 + offset/limit（禁 grep/glob）；语义检索走 rag-search.sh",
    ".json": "python -c \"json.load(open(F))\"",
    ".jsonl": "逐行 json.loads；批量 wc -l 计数",
    ".db": "python3 -c \"sqlite3.connect(F); PRAGMA table_info\"（见 schema 摘要）",
    ".py": "python3 直接运行；入口见 docstring",
    ".sh": "bash 运行",
    ".js/.mjs/.cjs": "node 运行",
    ".ts": "tsc 编译后 node",
    ".go": "go run",
    ".png/.jpg/.webp": "read_image 工具（DSH）",
    ".pdf": "pdftotext / 阅读器",
    ".zip": "unzip -l 列内容；unzip 解压",
    ".html": "浏览器打开 / read",
    ".txt": "read",
    ".log": "read（tail 尾部）",
    ".env": "source 导入（仅列名，不读体，敏感）",
}
# 结构化数据源 schema 摘要（手工核对，非扫描）
SQLITE_SCHEMA = {
    "cover.db": {"bilicover": ["key", "value"], "cover": ["key", "value"]},
    "kv.db": {"query_url": ["key", "value"]},
    "peerdrive.db": {
        "local_collection_sync": ["collection_hash", "local_path", "include_filter", "exclude_filter", "synced_at"],
        "local_sync_files": ["id", "collection_hash", "file_path", "is_saved", "last_modified"],
        "file_meta": ["hash", "size", "created_at", "mime_type", "gziped", "filename", "type", "cid"],
        "file_providers": ["id", "hash", "provider_type", "path", "available"],
        "collections": ["id", "username", "collection_name", "current_hash", "tags", "created_at", "visibility", "follow_redirects"],
        "collection_entries": ["id", "collection_id", "path", "file_hash", "providers_json"],
        "collection_versions": ["id", "collection_id", "version_number", "commit_message", "created_at", "parent_version_id"],
        "version_entries": ["id", "version_id", "path", "file_hash", "providers_json"],
        "download_progress": ["hash", "total_size", "received_size", "last_chunk", "chunks_total", "chunks_done", "peers_used", "started_at"],
        "share_links": ["id", "token", "hash", "type", "filename", "created_at", "expires_at"],
        "ipfs_pins": ["cid", "hash", "size", "filename", "pinned_at"],
        "file_index": ["hash", "path", "name", "size", "deleted", "seq", "created_at", "updated_at"],
        "sha_tags": ["sha", "tag", "created_at"],
        "schema_migrations": ["version", "name", "applied_at"],
    },
}
JSONL_SCHEMA = {
    ".qa50/questions.jsonl": ["id", "q"],
    ".qa50/bank.jsonl": ["id", "type", "domain", "q", "gt_source", "gt_answer", "gt_anchor", "tier"],
    ".qa50/grades.jsonl": ["id", "type", "tier", "content", "top1", "expectTop", "top1ok", "reg", "q"],
    ".tidy/batches/batch-01.jsonl": ["lineno", "id", "summary", "fmt"],
}


def scan():
    """os.walk 分类，不用 grep/glob。返回 (counts, by_ext, sensitive, core_count, core_exts)."""
    counts = collections.Counter()
    by_ext = collections.defaultdict(list)
    sensitive = []
    core_count = collections.Counter()
    core_exts = collections.defaultdict(list)
    for dirpath, dirnames, filenames in os.walk(ROOT):
        # 跳过 .git、node_modules、__pycache__
        dirnames[:] = [d for d in dirnames if d not in (".git", "node_modules", "__pycache__", ".venv", "tmp_merge10", "tmp_merge6", "tmp_merge7", "tmp_merge8", "tmp_merge9")]
        for fn in filenames:
            if fn == ".gitignore":
                continue
            ext = os.path.splitext(fn)[1].lower()
            rel = os.path.relpath(os.path.join(dirpath, fn), ROOT)
            counts[ext] += 1
            by_ext[ext].append(rel)
            top = rel.split(os.sep)[0]
            if top in KB_CORE_DIRS:
                core_count[ext] += 1
                core_exts[ext].append(rel)
            if "/keys/" in rel or rel.startswith("keys/"):
                sensitive.append(rel)
    return counts, by_ext, sensitive, core_count, core_exts


def main():
    counts, by_ext, sensitive, core_count, core_exts = scan()
    out = {"formats": {}, "core_formats": {}, "dirs": DIR_META, "sqlite": SQLITE_SCHEMA, "jsonl": JSONL_SCHEMA, "sensitive_files": sensitive}
    lines = []
    lines.append("# 知识库数据访问目录（kb-data-access-catalog）")
    lines.append("")
    lines.append(f"扫描根：{ROOT}；KB 核心数据目录：{', '.join(KB_CORE_DIRS)}")
    lines.append("")
    lines.append("## 一、KB 核心数据格式 → 访问方法（notes/indexes/archives/keys/tools/…）")
    lines.append("")
    lines.append("| 扩展名 | 核心文件数 | 访问方法 |")
    lines.append("|---|---|---|")
    for ext, n in sorted(core_count.items(), key=lambda x: -x[1]):
        method = EXT_META.get(ext, "read / 按类型处理")
        lines.append(f"| {ext or '(无扩展名)'} | {n} | {method} |")
        out["core_formats"][ext or "(none)"] = {"count": n, "method": method}
    lines.append("")
    lines.append("## 二、全库格式分布（含子项目/发布产物，仅计数）")
    lines.append("")
    lines.append("| 扩展名 | 全库文件数 |")
    lines.append("|---|---|")
    for ext, n in sorted(counts.items(), key=lambda x: -x[1]):
        lines.append(f"| {ext or '(无扩展名)'} | {n} |")
        out["formats"][ext or "(none)"] = {"count": n}
    lines.append("")
    lines.append("## 三、目录 → 数据源说明")
    lines.append("")
    for d, desc in DIR_META.items():
        lines.append(f"- `{d}` — {desc}")
    lines.append("")
    lines.append("## 四、结构化数据 schema 摘要")
    lines.append("")
    for db, tables in SQLITE_SCHEMA.items():
        lines.append(f"### {db}")
        for t, cols in tables.items():
            lines.append(f"- `{t}` ({len(cols)} 列)：{', '.join(cols)}")
    lines.append("")
    for jf, cols in JSONL_SCHEMA.items():
        lines.append(f"### {jf}")
        lines.append(f"- 字段：{', '.join(cols)}")
    lines.append("")
    lines.append("## 五、敏感文件")
    lines.append("")
    lines.append("以下文件含凭据/访问密钥，**只列名不读体**，读取走各自 README：")
    for s in sensitive:
        lines.append(f"- `{s}`")
    lines.append("")
    lines.append("## 六、覆盖度")
    lines.append("")
    total = sum(counts.values())
    core_total = sum(core_count.values())
    lines.append(f"全库扫描 {total} 个文件（跳过 .git/node_modules/__pycache__/tmp_merge*），覆盖格式 {len(counts)} 种；"
                 f"KB 核心数据 {core_total} 个文件 / {len(core_count)} 种格式。"
                 f"结构化格式（sqlite/jsonl）schema 为手工核对，其余格式访问方法为通用约定。")
    text = "\n".join(lines)
    if "--json" in sys.argv:
        out["text"] = text
        json.dump(out, open("/tmp/kb-data-access.json", "w"), ensure_ascii=False, indent=1)
        print("wrote /tmp/kb-data-access.json")
    else:
        print(text)
    return text


if __name__ == "__main__":
    main()
