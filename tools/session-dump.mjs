#!/usr/bin/env node
// session-dump.mjs — 把 ~/.dsh/sessions 下全部会话日志（zstd+JSONL）解码成便于检索的纯文本，
// 供知识库提炼使用（只读源日志，只写输出目录）。
//
// 用法:
//   node tools/session-dump.mjs stats [--out DIR] [--sessions DIR]
//   node tools/session-dump.mjs dump  [--out DIR] [--sessions DIR] [--schema]
//
// 输出（--out，默认 /tmp/kb-sessions）:
//   raw/<session-id>.md   每个会话一份：逐轮文本（含 thinking 摘要与工具调用，不含工具输出正文）
//   by-session.tsv        每会话一行：id / cwd编码 / 事件数 / 字节数 / 首条用户消息
//   by-event.tsv          每事件一行：sessionId / idx / 事件类型（用于完整 grep 事件类型）
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import os from 'node:os';

const args = process.argv.slice(2);
const cmd = args[0] || 'stats';
const getFlag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const OUT = getFlag('--out', '/tmp/kb-sessions');
const SESSIONS = getFlag('--sessions', path.join(os.homedir(), '.dsh', 'sessions'));

const findLogs = (dir, acc = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) findLogs(p, acc);
    else if (/session.*\.jsonl(\.zstd)?$/.test(e.name)) acc.push(p);
  }
  acc.sort();
  // 同一会话目录可能同时存在旧格式 session.jsonl.zstd 与新格式 session.vN.jsonl.zstd
  // （本机实测 5 例）。按目录去重，优先新格式（版本号大的）。
  const byDir = new Map();
  for (const p of acc) {
    const dirKey = path.dirname(p);
    const ver = Number(/\.v(\d+)\.jsonl/.exec(path.basename(p))?.[1] ?? -1);
    const prev = byDir.get(dirKey);
    if (!prev || ver > prev.ver) byDir.set(dirKey, { p, ver });
  }
  return [...byDir.values()].map((x) => x.p);
};

// DSH 的 session*.jsonl.zstd 是【多帧 zstd 拼接】：整块 zstdDecompressSync 只出第一帧
// （即 {"type":"session",…} 那一行），历史全看不到。所以必须按魔数 28 b5 2f fd 逐帧解、再拼起来。
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const dechunk = (buf) => {
  const parts = [];
  let i = 0;
  while ((i = buf.indexOf(ZSTD_MAGIC, i)) !== -1) {
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(i)));
    } catch {
      /* 尾部截断或非帧起点：跳过 */
    }
    i += 4;
  }
  // 一帧都没解出来时（非 zstd 或单帧异常），退回整块尝试
  return parts.length ? Buffer.concat(parts) : zlib.zstdDecompressSync(buf);
};

const readLog = (file) => {
  const buf = file.endsWith('.zstd')
    ? dechunk(fs.readFileSync(file))
    : fs.readFileSync(file);
  return buf
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return { __unparsed: l.slice(0, 2000) };
      }
    });
};

const clean = (s) => String(s ?? '').trim();
const oneLine = (s, n = 200) => clean(s).replace(/\s+/g, ' ').slice(0, n);

// ── 正文提取：兼容新格式（顶层 role/content）与旧格式 v0（{type,seq,time,data}，正文在 data.content[]）──
const extractText = (v, out = []) => {
  if (v == null) return out;
  if (typeof v === 'string') { if (v.trim()) out.push(v); return out; }
  if (Array.isArray(v)) { for (const it of v) extractText(it, out); return out; }
  if (typeof v === 'object') {
    if (typeof v.text === 'string' && v.text.trim()) out.push(v.text);
    else if (typeof v.content === 'string' && v.content.trim()) out.push(v.content);
    else if (typeof v.thinking === 'string' && v.thinking.trim()) out.push(v.thinking);
    else if (v.content != null) extractText(v.content, out);
    return out;
  }
  return out;
};

// 旧格式的"流式分片"事件是同一段文本的碎片，默认跳过（用 text-chunks 等单独统计即可）
const CHUNK_TYPES = new Set(['assistant/chunk', 'reasoning-chunks', 'text-chunks', 'tool-call-chunks']);

// 把一条事件渲染成 compact 文本行；v0 与 v3 都能处理
const renderV0 = (ev) => {
  const t = ev.type || '';
  if (t === 'session') return [`session   ${JSON.stringify({ id: ev.id, cwd: ev.cwd, parentSession: ev.parentSession, origin: ev.origin, agentPreset: ev.agentPreset, delegationDepth: ev.delegationDepth })}`];
  if (t === 'subagent/descriptor') return [`subagent  ${oneLine(JSON.stringify(ev.data), 300)}`];
  if (CHUNK_TYPES.has(t)) return null; // 碎片不计入正文
  const d = ev.data ?? ev;
  if (t === 'user/message') {
    const txt = extractText(d.content ?? d).join('\n');
    return txt.trim() ? [`USER      ${txt.trim()}`] : null;
  }
  if (t === 'assistant/message') {
    const txt = extractText(d.content ?? d.message ?? d).join('\n');
    return txt.trim() ? [`ASSISTANT ${txt.trim()}`] : null;
  }
  if (t === 'tool/call') {
    const name = d.name || d.tool || d.toolName || '?';
    const arg = d.input ?? d.arguments ?? d.args ?? d.params ?? '';
    return [`TOOL_CALL ${name} ${oneLine(typeof arg === 'string' ? arg : JSON.stringify(arg), 400)}`];
  }
  if (t === 'tool/result') {
    const raw = d.result ?? d.output ?? d.content ?? d.value ?? '';
    const s = typeof raw === 'string' ? raw : JSON.stringify(raw);
    return [`TOOL_RES  ${clipResult(s)}`];
  }
  if (t === 'turn/end') return [`TURN_END  reason=${d.reason ?? d.status ?? '?'}`];
  if (t === 'session/title') return [`TITLE     ${oneLine(extractText(d).join(' '), 120)}`];
  return null; // 其余结构性事件不输出，保持紧凑
};

// 工具结果里明显是"大块噪声"的形态：base64、超长单行 JSON、纯数字表
const looksNoisy = (s) =>
  /^[A-Za-z0-9+/=]{400,}$/.test(s) || /^data:image\//.test(s) || /^\s*[0-9a-f]{200,}\s*$/i.test(s);

// 工具结果：保留前 head 字符 + 末尾 tail 字符，便于看到"结论行"
const clipResult = (text, head = 700, tail = 300) => {
  const s = clean(text);
  if (!s) return '';
  if (looksNoisy(s)) return `[noisy result omitted, ${s.length} chars]`;
  const one = s.replace(/\n{3,}/g, '\n\n');
  if (one.length <= head + tail) return one;
  return `${one.slice(0, head)}\n…[${one.length - head - tail} chars omitted]…\n${one.slice(-tail)}`;
};

// 收集一条事件里所有 role/type/text 信息；对未知结构退化为截断 JSON
const blocksOf = (ev) => {
  const out = [];
  const walk = (v, hint) => {
    if (v == null) return;
    if (typeof v === 'string') {
      if (v.trim()) out.push([hint, v]);
      return;
    }
    if (Array.isArray(v)) {
      for (const it of v) walk(it, hint);
      return;
    }
    if (typeof v === 'object') {
      const role = v.role || v.type || hint;
      if (typeof v.text === 'string') out.push([role, v.text]);
      else if (typeof v.content === 'string') out.push([role, v.content]);
      else if (v.content != null) walk(v.content, role);
      if (typeof v.thinking === 'string') out.push([`${role}:thinking`, v.thinking]);
      if (v.name && (v.input || v.arguments)) {
        const a = v.input ?? v.arguments;
        out.push([`tool:${v.name}`, oneLine(typeof a === 'string' ? a : JSON.stringify(a), 400)]);
      }
      if (typeof v.command === 'string') out.push(['bash', v.command]);
      // 工具结果：优先取 result/output/value 这类字段
      for (const k of ['result', 'output', 'value', 'stdout', 'error']) {
        if (typeof v[k] === 'string' && v[k].trim()) out.push([`${hint}:result`, clipResult(v[k])]);
        else if (k === 'result' && v[k] != null && typeof v[k] === 'object')
          out.push([`${hint}:result`, clipResult(JSON.stringify(v[k]))]);
      }
      if (Array.isArray(v.content)) walk(v.content, role);
    }
  };
  const root = ev.role || ev.type ? ev : ev.data ?? ev;
  walk(root, ev.type || ev.role || 'event');
  if (out.length === 0 && ev.__unparsed) out.push(['unparsed', ev.__unparsed]);
  return out;
};

const main = () => {
  const logs = findLogs(SESSIONS);
  if (cmd === 'stats' || args.includes('--schema')) {
    const types = new Map();
    let total = 0;
    const sampleBy = new Map();
    const byVersion = new Map();
    for (const f of logs) {
      const v = /session(\.v\d+)?\.jsonl/.exec(path.basename(f))?.[1] || '(none)';
      byVersion.set(v, (byVersion.get(v) || 0) + 1);
      let evs = [];
      try {
        evs = readLog(f);
      } catch (e) {
        types.set('__decompress_error__', (types.get('__decompress_error__') || 0) + 1);
        continue;
      }
      for (const ev of evs) {
        total += 1;
        const t = ev.type || ev.kind || (ev.role ? `role:${ev.role}` : '__no_type__');
        types.set(t, (types.get(t) || 0) + 1);
        if (!sampleBy.has(t)) sampleBy.set(t, oneLine(JSON.stringify(ev), 300));
      }
    }
    console.log(`session log files: ${logs.length}, events: ${total}`);
    console.log(`by format version: ${[...byVersion.entries()].map(([k, n]) => `${k}=${n}`).join(', ')}`);
    for (const [t, n] of [...types.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`${String(n).padStart(7)}  ${t}`);
      if (args.includes('--schema')) console.log(`         e.g. ${sampleBy.get(t)}`);
    }
    if (cmd === 'stats') return;
  }

  fs.mkdirSync(path.join(OUT, 'raw'), { recursive: true });
  const bySession = [];
  const byEvent = [];
  for (const file of logs) {
    let evs;
    try {
      evs = readLog(file);
    } catch (e) {
      bySession.push([path.basename(path.dirname(file)), '?', 'ERR', '0', oneLine(e.message)]);
      continue;
    }
    const sid = path.basename(path.dirname(file));
    const cwdEnc = path.basename(path.dirname(path.dirname(file)));
    let firstUser = '';
    const lines = [];
    evs.forEach((ev, i) => {
      const t = ev.type || ev.kind || (ev.role ? `role:${ev.role}` : '?');
      byEvent.push(`${sid}\t${i}\t${t}`);
      // 新格式（带 seq/time/data 信封，或 v0 头）走 renderV0；其余走新格式的 blocksOf
      const isV0 = ev.data !== undefined && (ev.seq !== undefined || ev.time !== undefined);
      if (ev.type === 'session' || isV0) {
        const rows = renderV0(ev);
        if (!rows) return;
        for (const row of rows) {
          if (!firstUser && row.startsWith('USER ')) firstUser = oneLine(row.slice(5), 160);
          lines.push(row);
        }
        return;
      }
      const blocks = blocksOf(ev);
      if (blocks.length === 0) return;
      lines.push(`### [${i}] ${t}`);
      for (const [hint, text] of blocks) {
        const body = /\btool:/.test(hint) || hint === 'bash' ? oneLine(text, 500) : clean(text);
        if (!body) continue;
        if (/user/i.test(hint) && !firstUser) firstUser = oneLine(body, 160);
        lines.push(`- (${hint}) ${body}`);
      }
    });
    const body = lines.join('\n');
    fs.writeFileSync(
      path.join(OUT, 'raw', `${sid}.md`),
      `<!-- session ${sid} | cwd-encoded ${cwdEnc} | events ${evs.length} -->\n\n${body}\n`,
    );
    bySession.push([sid, cwdEnc, String(evs.length), String(body.length), firstUser]);
  }
  fs.writeFileSync(path.join(OUT, 'by-session.tsv'), bySession.map((r) => r.join('\t')).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'by-event.tsv'), byEvent.join('\n') + '\n');
  const bytes = bySession.reduce((a, r) => a + Number(r[3]), 0);
  console.log(`dumped ${bySession.length} sessions -> ${OUT}/raw (total ${bytes} chars)`);
  console.log(`wrote ${OUT}/by-session.tsv and ${OUT}/by-event.tsv`);
};
main();
