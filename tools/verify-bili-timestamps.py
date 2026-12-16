#!/usr/bin/env python3
"""严格校验节点里的 [MM:SS] 时间戳是否与 SRT 对得上。

1. 同一句话可能跨多个 SRT 条目 → 先拼成连续文本再匹配，按字符回溯所属条目时间
2. 判定用引文覆盖的时间窗口 [start,end]，[MM:SS] 落在窗口内或容差 TOL 秒内即算对
"""
import re
import sys

TOL = 3


def parse_srt(path):
    raw = open(path, encoding='utf-8').read()
    items = []
    pat = (r'(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*-->\s*'
           r'(\d{2}):(\d{2}):(\d{2}),(\d{3})\s*\n(.+?)(?=\n\s*\n|\Z)')
    for m in re.finditer(pat, raw, re.S):
        sh, sm, ss, sms, eh, em, es, ems, body = m.groups()
        start = int(sh) * 3600 + int(sm) * 60 + int(ss) + int(sms) / 1000
        end = int(eh) * 3600 + int(em) * 60 + int(es) + int(ems) / 1000
        items.append((start, end, re.sub(r'\s+', '', body)))
    return items


def norm(s):
    return re.sub(r'[^\u4e00-\u9fffA-Za-z0-9]', '', s)


def main(node, srt):
    items = parse_srt(srt)
    chars, spans = [], []
    for start, end, text in items:
        for ch in text:
            chars.append(ch)
            spans.append((start, end))
    stream = ''.join(chars)

    node_txt = open(node, encoding='utf-8').read()
    # 引文可能用：半角双引号 " / 全角双引号 “”/ 中文直角引号「」/ 中文方引号 『』
    pairs = re.findall(
        r'\[(\d{2}):(\d{2})\]`?\s*[:：]?\s*[\u201c\u300c\u300e"]([^\u201d\u300d\u300f"]{4,200})[\u201d\u300d\u300f"]',
        node_txt)

    exact = near = far = miss = 0
    problems = []
    for mm, ss, quote in pairs:
        claimed = int(mm) * 60 + int(ss)
        q = norm(quote)
        if len(q) < 5:
            continue
        # 依次尝试更长 key；都失败则退化到 4 字（ASR 同音字/校勘导致的字面差异）
        positions = []
        for klen in (30, 20, 12, 8, 6, 4):
            key = q[:klen]
            if len(key) < 4:
                continue
            positions = [m.start() for m in re.finditer(re.escape(key), stream)]
            if positions:
                break
        if not positions:
            miss += 1
            problems.append(('MISS', claimed, None, quote[:30]))
            continue
        best = None
        for p in positions:
            w_start = spans[p][0]
            w_end = spans[min(p + len(q), len(spans) - 1)][1]
            if w_start - TOL <= claimed <= w_end + TOL:
                best = 0
                break
            delta = min(abs(claimed - w_start), abs(claimed - w_end))
            best = delta if best is None else min(best, delta)
        if best == 0:
            exact += 1
        elif best is not None and best <= TOL:
            near += 1
        else:
            far += 1
            problems.append(('OFF', claimed, best, quote[:30]))

    total = exact + near + far + miss
    print(f'{node.split("/")[-1]}: 共 {total} | 窗口内={exact} 容差={near} 偏离={far} 找不到={miss}')
    for kind, claimed, delta, q in problems[:15]:
        m, s = divmod(claimed, 60)
        if kind == 'OFF':
            print(f'   [X] [{m:02d}:{s:02d}] 偏差 {delta:.0f}s | {q}')
        else:
            print(f'   [?] [{m:02d}:{s:02d}] SRT 找不到 | {q}')
    return far + miss


if __name__ == '__main__':
    sys.exit(0 if main(sys.argv[1], sys.argv[2]) == 0 else 1)
