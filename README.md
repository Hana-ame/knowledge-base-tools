# knowledge-base-tools

一份个人知识库（约 2.7 万个 markdown 节点）的**校验工具链与维护规则**。

不含知识内容——只导出「怎么防止一个大型知识库腐化」这套工具与纪律。

## 目录

```
tools/          33 个脚本：18 道门禁 + KB 分析工具
AGENTS.md       给 AI agent 的工作纪律
INDEX.md        本切片的入口说明
ARCHITECTURE.md 架构参考：这套工具链服务的知识库长什么样
NOTICE.md       边界说明（本仓库有什么、没有什么）
```

## 先看架构

[ARCHITECTURE.md](ARCHITECTURE.md) 描述了这套工具链假设的知识库形状：顶层布局、节点前缀分类、索引四类、六字段约定、审阅档位分布、数量级。

如果你要复刻，从那里开始读。

## 18 道门禁

每道门防一类腐化，退出码统一：`0` = 通过，`1` = 发现问题，`2` = 参数不合法。

| 门 | 防什么 |
|---|---|
| `check-links.sh` | 悬空链接与孤儿节点 |
| `check-related-paths.mjs` | `related` 字段的真实路径可达性 |
| `check-related-quality.mjs` | 自引用、重复目标、标签与路径不符 |
| `check-inline-paths.mjs` | 正文内联链接的真实路径 |
| `check-index-paths.mjs` | 索引层链接的目录深度 |
| `check-archive-refs.mjs` | 归档引用可达性 |
| `check-archive-orphans.mjs` | 归档孤儿文件 |
| `check-portal-whitelist.mjs` | 对外白名单匹配 |
| `tag-audit.mjs` | 标签是否被某个索引承接 |
| `frontmatter-yaml.mjs` | 六字段、日期格式、YAML 语法 |
| `node-integrity.mjs` | 空正文、零标题、id 冲突 |
| `kb-node-validator.py` | 全库节点校验 |
| `check-markdown-structure.mjs` | 代码围栏闭合、末尾换行 |
| `check-table-cols.mjs` | GFM 表格列数一致性 |
| `check-headings.mjs` | 标题层级跳级、多个 H1 |
| `check-updated-vs-source.mjs` | `updated` 早于取数日期 |
| `check-index-counts.mjs` | 索引层派生汇总计数 |
| `updated-drift-check.mjs` | `updated` 与 git 提交日期漂移 |
| `check-tools-manifest.mjs` | 脚本清单与文档一致 |

## 分析工具

`kb-refs.mjs`（引用图）、`kb-verify.mjs`（批量校验）、`kb-index-reachability.mjs`（索引可达）、`kb-axiom-checker.py`（语义判定）、`kb-data-access-catalog.py`（数据格式目录）、`kb-session-inventory.py`（会话清点）、`logic-tree.mjs`、`split-audit.mjs`、`unfiled-migrate.mjs`、`session-dump.mjs`、`verify-bili-timestamps.py`、`review-audit.mjs`、`tag-audit.mjs`、`gate-overlap.mjs`、`gate-selftest.mjs`。

## 跑法

无 npm 依赖，只用 Node 内置模块：

```bash
node tools/check-headings.mjs      # 单道门
node tools/gate-selftest.mjs       # 32 个正反例，验证每道门确实能抓到缺陷
```

工具默认扫描 `notes/` 与 `indexes/`——本仓库不含这两个目录，直接跑会扫空。设计用途是**配合一份同结构的本地知识库**。

## 设计要点

1. **每道门都有正反例自检**（`gate-selftest.mjs` 32 个用例）。门禁静默失效比没有门禁更危险。
2. **判据写在脚本头注释里**，含「为什么这么定」和踩过的坑。改判据前先读那段。
3. **命中数大几乎总是判据错**——这是整个项目反复验证的一条规律。例如标签校验初版命中 633 条，抽样后发现 613 条是合法的描述性文本，真正的缺陷只有 20 条。

## 边界

见 [NOTICE.md](NOTICE.md)：本仓库不含知识内容，文中的 `notes/`、`indexes/` 链接在原库内有效、在此不可达。
