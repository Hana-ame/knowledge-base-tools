# INDEX —— 本仓库导航

## 先读

- [README.md](README.md) —— 这个仓库是什么，18 道门各防什么
- [ARCHITECTURE.md](ARCHITECTURE.md) —— **架构参考**：这套工具链服务的知识库长什么样（目录层级、节点分类、索引体系、字段约定、数量级）
- [NOTICE.md](NOTICE.md) —— **边界说明**：本仓库不含知识内容
- [AGENTS.md](AGENTS.md) —— 给 AI agent 的工作纪律（读库前必看）

## 按用途找工具

### 我要检查链接与路径

| 脚本 | 查什么 |
|---|---|
| `tools/check-links.sh` | 悬空链接、孤儿节点 |
| `tools/check-related-paths.mjs` | `related` 字段路径可达性 |
| `tools/check-related-quality.mjs` | 自引用、重复目标、标签路径不符 |
| `tools/check-inline-paths.mjs` | 正文内联链接路径 |
| `tools/check-index-paths.mjs` | 索引层链接目录深度 |
| `tools/check-archive-refs.mjs` / `check-archive-orphans.mjs` | 归档引用与孤儿 |

### 我要检查元数据

| 脚本 | 查什么 |
|---|---|
| `tools/frontmatter-yaml.mjs` | 六字段、日期格式、YAML 语法、title 被 `#` 截断、tags 类型 |
| `tools/node-integrity.mjs` | 空正文、零标题、id 冲突、跨层同名 |
| `tools/review-audit.mjs` | 审阅置信度档位与判据码 |
| `tools/tag-audit.mjs` | 标签是否被某个索引承接 |
| `tools/updated-drift-check.mjs` | `updated` 与 git 提交日期漂移 |
| `tools/check-updated-vs-source.mjs` | `updated` 早于取数日期 |

### 我要检查正文结构

| 脚本 | 查什么 |
|---|---|
| `tools/check-markdown-structure.mjs` | 代码围栏闭合、末尾换行 |
| `tools/check-table-cols.mjs` | GFM 表格列数一致性 |
| `tools/check-headings.mjs` | 标题层级跳级、多个 H1、缺 H1 |

### 我要分析整个库

| 脚本 | 作用 |
|---|---|
| `tools/kb-refs.mjs` | 引用图（谁引用了谁） |
| `tools/kb-index-reachability.mjs` | 索引可达性 |
| `tools/kb-verify.mjs` | 批量校验 |
| `tools/kb-axiom-checker.py` | 逐节点语义判定（需 LLM） |
| `tools/kb-data-access-catalog.py` | 枚举库内数据格式与读取方法 |
| `tools/logic-tree.mjs` | 逻辑树 |
| `tools/split-audit.mjs` | 拆分审计 |
| `tools/unfiled-migrate.mjs` | 未归类节点迁移 |
| `tools/session-dump.mjs` | 会话日志导出为纯文本 |

### 我要验证门禁本身

| 脚本 | 作用 |
|---|---|
| `tools/gate-selftest.mjs` | **32 个正反例**，确认每道门确实能抓到缺陷 |
| `tools/gate-overlap.mjs` | 门禁分工矩阵（哪道门管哪类缺陷） |
| `tools/check-tools-manifest.mjs` | 脚本清单与文档是否一致 |

## 完整工具清单

见 `tools/` 目录，共 33 个脚本（`.mjs` / `.sh` / `.py`）。
