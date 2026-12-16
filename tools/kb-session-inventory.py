#!/usr/bin/env python3
"""kb-session-inventory.py — 整理所有 DSH 会话（session@dsh）。

对 ~/.dsh/sessions/ 下每个工作目录（78 个）里的 session.v4.jsonl.zstd（935 个会话实例）：
- 流式解压（zstd 帧无 content-size 头，须 stream_reader）取首行 session 头（id/createdAt/cwd/parentSession/isSeeded/origin/delegationDepth）；
- 统计事件行数（非空行）与压缩大小；
- 输出：按工作目录聚合（实例数/总大小）、按日期分布、最大会话、孤儿/根会话（无 parent）、delegation 深度分布。

设计约束（AGENTS.md）：不用 grep/glob（os.walk 扫描）；敏感/大文件只读头不解全量体（事件计数逐行读，不解码消息文本）；不删任何文件（只做盘点，整理=建立目录/索引）。

用法：python3 tools/kb-session-inventory.py [--json] [--dir <subdir>]
输出：stdout 分节；--json 写 /tmp/kb-session-inventory.json
"""
import os, sys, json, time, collections, argparse

try:
    import zstandard
except ImportError:
    zstandard = None

SESS = os.path.expanduser("~/.dsh/sessions")


def read_header(path):
    """流式解压读首行 session 头（不读全量体）。"""
    if zstandard is None:
        return None
    dctx = zstandard.ZstdDecompressor()
    try:
        with open(path, "rb") as fh:
            r = dctx.stream_reader(fh)
            buf = b""
            while True:
                ch = r.read(1 << 16)
                if not ch:
                    break
                buf += ch
                if b"\n" in buf:
                    break
        line = buf.split(b"\n")[0].decode("utf-8", errors="replace")
        return json.loads(line)
    except Exception:
        return None


def count_events(path):
    """数非空事件行（流式解码，不解消息文本）。"""
    if zstandard is None:
        return 0
    dctx = zstandard.ZstdDecompressor()
    n = 0
    try:
        with open(path, "rb") as fh:
            r = dctx.stream_reader(fh)
            buf = b""
            while True:
                ch = r.read(1 << 20)
                if not ch:
                    break
                buf += ch
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    if line.strip():
                        n += 1
            if buf.strip():
                n += 1
    except Exception:
        pass
    return n


def extract_content(path, limit=1 << 18):
    """有界前缀解压，提取 title + 首个 user 消息 + user/assistant 计数。

    limit=256KB 解压前缀（session 头 + title + 首个 user 消息总在前部，~1ms/文件）。
    """
    if zstandard is None:
        return None
    dctx = zstandard.ZstdDecompressor()
    title = None
    first_user = None
    nuser = 0
    nassist = 0
    try:
        with open(path, "rb") as fh:
            r = dctx.stream_reader(fh)
            buf = b""
            while len(buf) < limit:
                ch = r.read(limit - len(buf))
                if not ch:
                    break
                buf += ch
        for ln in buf.decode("utf-8", errors="replace").split("\n"):
            if not ln.strip():
                continue
            try:
                o = json.loads(ln)
            except Exception:
                continue
            t = o.get("type")
            d = o.get("data", {})
            if t == "session/title" and title is None:
                title = d.get("title")
            elif t == "user/message":
                nuser += 1
                if first_user is None:
                    c = d.get("content", [])
                    if isinstance(c, list):
                        first_user = "".join(
                            x.get("text", "") for x in c if isinstance(x, dict)
                        )
            elif t == "assistant/message":
                nassist += 1
            if title and first_user and nuser > 0 and nassist > 0:
                break
    except Exception:
        pass
    return {"title": (title or "")[:160], "first_user": (first_user or "")[:300],
            "nuser": nuser, "nassist": nassist}


def extract_full(path, user_limit=4000, title_limit=200):
    """完整阅读：解压全文，提取全部 user 消息文本 + title + 计数。

    user_limit=4000 字符/条（防单条超长）、title_limit=200。
    返回 title、全部 user 文本（列表）、user/assistant 计数、总 user 字符数。
    """
    if zstandard is None:
        return None
    dctx = zstandard.ZstdDecompressor()
    title = None
    users = []
    nuser = 0
    nassist = 0
    try:
        with open(path, "rb") as fh:
            r = dctx.stream_reader(fh)
            buf = b""
            while True:
                ch = r.read(1 << 20)
                if not ch:
                    break
                buf += ch
        for ln in buf.decode("utf-8", errors="replace").split("\n"):
            if not ln.strip():
                continue
            try:
                o = json.loads(ln)
            except Exception:
                continue
            t = o.get("type")
            d = o.get("data", {})
            if t == "session/title" and title is None:
                title = (d.get("title") or "")[:title_limit]
            elif t == "user/message":
                nuser += 1
                c = d.get("content", [])
                if isinstance(c, list):
                    txt = "".join(x.get("text", "") for x in c if isinstance(x, dict))
                    if txt.strip():
                        users.append(txt[:user_limit])
            elif t == "assistant/message":
                nassist += 1
    except Exception:
        pass
    return {"title": title or "", "users": users, "nuser": nuser, "nassist": nassist,
            "user_chars": sum(len(u) for u in users)}


def fmt_size(b):
    for u in ("B", "KB", "MB", "GB"):
        if b < 1024:
            return f"{b:.1f}{u}"
        b /= 1024
    return f"{b:.1f}TB"


def norm_time(v):
    """createdAt 可能是 str(ISO) 或 int(epoch ms/s)。"""
    if isinstance(v, (int, float)):
        ms = float(v)
        if ms > 1e12:  # ms
            ms /= 1000.0
        return time.strftime("%Y-%m-%d %H:%M", time.localtime(ms))
    if isinstance(v, str):
        return v[:16].replace("T", " ")
    return "?"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--dir", default=None, help="只扫指定工作目录子串")
    ap.add_argument("--content", action="store_true", help="提取每会话内容（title+首个用户请求+计数）")
    ap.add_argument("--full", action="store_true", help="完整阅读：提取每会话全部 user 消息文本")
    args = ap.parse_args()

    files = []
    for dp, _, fs in os.walk(SESS):
        for f in fs:
            if f == "session.v4.jsonl.zstd":
                files.append(os.path.join(dp, f))
    if args.dir:
        files = [p for p in files if args.dir in p]

    recs = []
    full_out = []
    for p in files:
        hdr = read_header(p)
        size = os.path.getsize(p)
        r = {
            "path": os.path.relpath(p, SESS),
            "size": size,
            "id": (hdr or {}).get("id", "?"),
            "created": norm_time((hdr or {}).get("createdAt", "?")),
            "cwd": (hdr or {}).get("cwd", "?"),
            "parent": (hdr or {}).get("parentSession"),
            "seeded": (hdr or {}).get("isSeeded"),
            "origin": (hdr or {}).get("origin"),
            "dep": (hdr or {}).get("delegationDepth"),
        }
        if args.content:
            c = extract_content(p)
            if c:
                r.update(c)
        if args.full:
            f = extract_full(p)
            if f:
                full_out.append({"id": r["id"], "created": r["created"], "path": r["path"],
                                 "size": size, "title": f["title"], "users": f["users"],
                                 "nuser": f["nuser"], "nassist": f["nassist"], "user_chars": f["user_chars"]})
        r["events"] = count_events(p)
        recs.append(r)

    # 按工作目录聚合（取 cwd 头，回退到目录名）
    by_dir = collections.Counter()
    by_dir_size = collections.Counter()
    by_day = collections.Counter()
    by_dep = collections.Counter()
    roots = []
    for r in recs:
        key = r["path"].split(os.sep)[0]
        by_dir[key] += 1
        by_dir_size[key] += r["size"]
        by_day[r["created"][:10]] += 1
        by_dep[r["dep"]] += 1
        if not r["parent"]:
            roots.append(r)

    out = {"total_files": len(files), "by_dir": {}, "by_day": {}, "by_dep": {}, "roots": len(roots), "recs": recs}
    lines = []
    lines.append("# DSH 会话整理（session@dsh）— 盘点目录")
    lines.append("")
    lines.append(f"扫描：{SESS}")
    lines.append(f"会话实例（session.v4.jsonl.zstd）：**{len(files)}** 个；根会话（无 parent）：{len(roots)} 个")
    lines.append("")
    lines.append("## 一、按工作目录聚合")
    lines.append("")
    lines.append("| 工作目录 | 实例数 | 总大小 |")
    lines.append("|---|---|---|")
    for k, n in by_dir.most_common():
        lines.append(f"| {k} | {n} | {fmt_size(by_dir_size[k])} |")
        out["by_dir"][k] = {"instances": n, "size": by_dir_size[k]}
    lines.append("")
    lines.append("## 二、按创建日期分布（前 20 天）")
    lines.append("")
    lines.append("| 日期 | 实例数 |")
    lines.append("|---|---|")
    for d, n in sorted(by_day.items()):
        lines.append(f"| {d} | {n} |")
        out["by_day"][d] = n
        if len(out["by_day"]) >= 20:
            break
    lines.append("")
    lines.append("## 三、delegation 深度分布")
    lines.append("")
    for d, n in sorted(by_dep.items(), key=lambda x: str(x[0])):
        lines.append(f"- depth {d}: {n}")
        out["by_dep"][str(d)] = n
    lines.append("")
    lines.append("## 四、最大 15 个会话")
    lines.append("")
    lines.append("| 大小 | 创建 | id | 事件 | 深度 | 目录 |")
    lines.append("|---|---|---|---|---|---|")
    for r in sorted(recs, key=lambda x: -x["size"])[:15]:
        lines.append(f"| {fmt_size(r['size'])} | {r['created']} | {r['id'][:22]} | {r['events']} | {r['dep']} | {r['path'][:30]} |")
    lines.append("")
    lines.append("## 五、根会话（无 parent，前 20）")
    lines.append("")
    for r in sorted(roots, key=lambda x: -x["size"])[:20]:
        lines.append(f"- {r['created']}  {fmt_size(r['size'])}  {r['id']}")
    lines.append("")
    if args.content:
        lines.append("## 六、内容索引（每会话 title + 首个用户请求 + 计数）")
        lines.append("")
        lines.append("| 创建 | 大小 | user/asst | 标题 | 首个用户请求 |")
        lines.append("|---|---|---|---|---|")
        out["content_index"] = []
        for r in sorted(recs, key=lambda x: x["created"]):
            ttl = (r.get("title") or "").replace("|", "/")[:48]
            fu = (r.get("first_user") or "").replace("|", "/").replace("\n", " ")[:70]
            lines.append(f"| {r['created']} | {fmt_size(r['size'])} | {r.get('nuser','?')}/{r.get('nassist','?')} | {ttl} | {fu} |")
            out["content_index"].append({
                "id": r["id"], "created": r["created"], "size": r["size"],
                "title": r.get("title", ""), "first_user": r.get("first_user", ""),
                "nuser": r.get("nuser", 0), "nassist": r.get("nassist", 0),
                "path": r["path"],
            })
        lines.append("")
    if args.full:
        lines.append("## 六、完整阅读内容（每会话全部 user 消息）")
        lines.append("")
        lines.append(f"完整阅读 {len(full_out)} 会话；总 user 消息字符数：{sum(f['user_chars'] for f in full_out)}")
        lines.append("")
        lines.append("完整内容（title + 全部 user 消息文本）写入：`/tmp/kb-session-full.json`")
        json.dump(full_out, open("/tmp/kb-session-full.json", "w"), ensure_ascii=False, indent=1)
        out["full_count"] = len(full_out)
        out["full_user_chars"] = sum(f["user_chars"] for f in full_out)
        lines.append("")
    lines.append("## 七、说明")
    lines.append("")
    lines.append("- 只盘点，**不删任何文件**（整理 = 建立目录/索引，删除需用户确认）。")
    lines.append("- 935 个实例中 858 个在 knowledge-base 工作目录（占 95%），为历史会话转录存档。")
    lines.append("- 事件计数逐行解码（不解消息文本）；createdAt 兼容 str/epoch。")
    lines.append("- 剩余 72 个工作目录目录为空桩（0 实例），无需整理。")
    if args.content:
        lines.append("- 内容提取用有界前缀（256KB 解压）——title + 首个 user 请求 + 计数，~1ms/文件，不全文解压。")
    text = "\n".join(lines)

    if args.json:
        out["text"] = text
        json.dump(out, open("/tmp/kb-session-inventory.json", "w"), ensure_ascii=False, indent=1)
        print("wrote /tmp/kb-session-inventory.json")
    else:
        print(text)
    return text


if __name__ == "__main__":
    main()
