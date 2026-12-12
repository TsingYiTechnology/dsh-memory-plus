<div align="center">

# 光忆 · Memory Plus

**给 DeepSeek Harness 加一层长期记忆：你不必每次重新交代上下文。**

[![test](https://github.com/TsingYiTechnology/dsh-memory-plus/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/TsingYiTechnology/dsh-memory-plus/actions/workflows/test.yml)
![node](https://img.shields.io/badge/node-22%20%7C%2024-brightgreen)
![license](https://img.shields.io/badge/license-AGPL--3.0-blue)
![plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4D6BFE)

[为什么](#为什么) · [能力总览](#能力总览) · [架构](#架构) · [安装](INSTALL.md) · [使用](#使用) · [配置](#配置) · [开发](#开发) · [文档](#文档索引)

</div>

---

光忆把记忆放在磁盘上：一层层 Markdown 与 JSONL，全部可读、可 grep、可 `git diff`、可手工编辑。DSH 侧只持有可丢弃的派生缓存。它不做「聊天记录摘要」——它做的是**在需要的那一刻，把相关的过去带回来**，并且每一次召回、写入、拒绝都能回答「为什么」。

> 当前状态：**M0–M5.5 已实现**，29 个测试套件在 Node 22/24 × Ubuntu/Windows 上通过。
> 尚未完成的能力与优先级见 [`docs/GAPS.md`](docs/GAPS.md)。

## 为什么

- **零指令召回**：不需要用户问「你记得吗」。每轮边界根据当前情境主动联想，在 `agent/pre-step` 尾部追加，历史前缀零改动，缓存友好。
- **写入必须可解释**：每条事实带来源、置信度与证据链；写入门禁会拒绝凭证、提示词注入、复读与乱码，而不是「先存下来再说」。
- **人工拥有数据**：遗忘、导出、归档、参数调节都有明确入口；关闭插件不会留下不可逆的副作用。
- **失败只降级，不阻塞对话**：沉淀、提醒、关系、面板任一环节坏掉，只影响它自己。

## 能力总览

| 能力 | 一句话 |
|---|---|
| 分层记忆 | 用户规则 / 项目规则 / 项目笔记 / 每日 / 每周 / 技能，双根存储（`~/.dsh-memory` + `<project>/.dsh-memory`） |
| 主动召回 | BM25 + CJK bigram 打分，层级/新鲜度/词面/置信度/置顶/主题多维加权，条数与字符双预算 |
| 静默沉淀 | 每轮结束由子代理判断去留与主题，六道写入门禁后按层落盘；失败降级为规则抽取 |
| 提醒 | 从对话抽取截止日期与承诺，复用 `ctx.schedule` 调度 + 会话开场注入双通道 |
| 关系发现 | 抽取 `file` / `cmd` / `cfg` / `sym` / `term` 锚点，连成事实图与主题，并以共享技术栈/主题比较工作区 |
| 上下文交接 | 接近上下文上限时写六段式交接笔记，注入指针而非副本，与内置压缩并存 |
| 记忆面板 | `conversation.view` 页签：概览 / 条目 / 召回 / 沉淀 / 参数；桌面窗口与浏览器都可读写 |
| 技能晋升 | 反复出现且有多个会话证据的日志事实，按 `skills.*` 阈值晋升为可复用技能，原始日志保留 |
| 跨工具导入 | 扫描 `CLAUDE.md`、`AGENTS.md`、`.cursor/rules` 等外部约定，先成为可审阅候选，accept 后才进项目笔记 |
| 卫生与治理 | 超期日志归档、读路径凭证过滤、导出脱敏、遗忘墓碑、参数即时写入插件自己的覆盖层 |

## 架构

```
                  ┌──────────────────────────── 每轮对话 ────────────────────────────┐
                  │                                                               │
 agent/pre-step ──┼─► 情境提取 ─► 召回打分 ─► 尾部追加召回块（固定预算）              │
                  │                                                               │
 agent/turn-end ──┼─► 静默子代理 ─► 写入门禁 ─► 分层落盘（证据链 + 来源分级）        │
                  │                                                               │
 工具 / 命令 ─────┼─► memory_search / memory_write / /memory … ──► 同一份文件存储    │
                  └───────────────────────────────────────────────────────────────┘
```

**双根布局**

```
~/.dsh-memory/                    <project>/.dsh-memory/
  rules/user.md                      rules.md
  skills/<topic>.md                  notes/<topic>.md
  journal/daily|weekly/              journal/daily|weekly/
  reminders/reminders.jsonl          archive/daily|weekly/
  handoffs/<wsKey>/                  index/            ← 派生缓存，可删
  imports/<ts>/                      _meta/            ← 审计、覆盖层、导入状态
  archive/daily|weekly/
  _meta/                            ← activation / routes / settings / distill 审计
```

**核心决策**

| 决策 | 结论 |
|---|---|
| 存储 | 双根 + 按 `workspaceKey` 分桶；索引只做缓存，文件是唯一事实来源 |
| 主动联想 | 默认开启，`agent/pre-step` 尾部拼接注入，不唤醒额外回合 |
| 自动沉淀 | 默认开启，可指定任意子代理模型；全失败降级为规则兜底 |
| 提醒 | 复用内置调度 + 开场注入，不另建调度器 |
| 交接 | `coexist`：内置压缩照常工作，本插件只持久化「会话的形状」 |
| 配置 | 代码默认 < profile `cordis.patch.yml` < `_meta/overrides.json`，面板写入最后者 |

## 接入 DSH

本仓库是一个 DSH bundle 包：

- `package.json` 的 `dsh.bundle.patch` 指向 [`cordis.patch.yml`](cordis.patch.yml)
- `cordis.patch.yml` 把 `memory-plus` 条目插入 profile：

```yaml
- insert:
    - id: memory-plus
      name: '@local/dsh-memory-plus'
```

**安装**：桌面应用窗口用内置 `plugin_manager`（`install_bundle` → `link:<插件目录>`）；浏览器里打开同一 DSH 地址，可在「插件」页安装本地目录；`dsh web` 服务可用 `dsh plugin --profile web add link:<插件目录>`。三条路径的完整步骤、验证判据、升级回滚与故障排查见 [`INSTALL.md`](INSTALL.md)。

把仓库作为 bundle 安装到 profile 后，**不需要重启应用**：

| 改了什么 | 生效方式 |
|---|---|
| `lib/**`、`index.js` | 重载插件条目 |
| `client.js`、`lib/panel-css.js` | 重载插件条目 → 刷新页面 |
| `docs/**`、`test/**` | 不需要动作 |

安装步骤（桌面窗口 / 浏览器 / 命令行三条路径、验证判据、升级回滚与故障排查）见 [`INSTALL.md`](INSTALL.md)；
精确命令与磁盘判据见 [`docs/RELOAD.md`](docs/RELOAD.md)；桌面窗口为什么需要独立取数通道见 [`docs/TRANSPORT.md`](docs/TRANSPORT.md)。

## 使用

### 命令

| 命令 | 作用 |
|---|---|
| `/memory` | 状态：双根、各层条数、最近一次行为 |
| `/memory why` | 上一次召回的评分构成与被丢弃原因 |
| `/memory audit [id]` | 条目列表，或单条证据链 |
| `/memory reminders` | 待办截止日期 |
| `/memory handoff` | 最新交接笔记 |
| `/memory skills [promote]` | 列出技能，或手动晋升 |
| `/memory import` | 扫描外部约定文件为候选 |
| `/memory review [accept\|reject <id...>]` | 审阅候选；接受只写项目笔记 |
| `/memory export` | 导出全部可移植层，按配置脱敏 |
| `/memory forget <id>` | 写入遗忘墓碑 |
| `/memory open` | 打印双根路径 |
| `/memory topics` / `graph` / `related <id>` | 主题、工作区关系、单条关联 |

### 工具

`memory_search` · `memory_write` · `memory_audit` · `memory_related` · `memory_topics` · `memory_workspaces` · `reminder_list` · `reminder_update`

### 面板

页签「光忆」内分五页：概览、条目、召回、沉淀、参数。读走 Host 注入的快照或 HTTP，写走插件自己的 token 通道；桌面窗口与浏览器行为一致。

## 配置

所有阈值与开关都在面板「参数」页，按 13 个分组展示，每行带悬停说明。写入落在 `_meta/overrides.json`，即时生效、重启仍在，不修改 profile 文件。

- 标有 **「重启后生效」** 的参数（`store.*`）只更新配置，目录在下次激活时切换
- 脱敏、凭证过滤、保留期等卫生参数同样在面板内，分别作用于导出、读取与归档
- 直接编辑文件永远有效：Markdown 与 JSONL 是正式接口

## 开发

```bash
pnpm install
pnpm test          # 29 个套件，失败会列出套件名
```

- 运行时：Node 22 或 24；包管理器 pnpm（版本由 `packageManager` 固定）
- CI：[`.github/workflows/test.yml`](.github/workflows/test.yml)，Node 22/24 × Ubuntu/Windows
- 测试会固定 `TZ=Asia/Shanghai`：提醒断言按上海墙上时间写，UTC runner 与本地结果一致
- `test/module-shape.mjs` 静态检查 Host 半没有 `require` / `module.exports` / `__dirname`；`test/activate.mjs` 真的 import 入口并跑 `apply()`，避免「纯函数全绿、插件起不来」
- 提交前建议：`pnpm test` + 按 [`docs/RELOAD.md`](docs/RELOAD.md) 重载一次插件，确认 `routes.log` 出现 `start:exit`

**仓库结构**

```
index.js              Host 入口：Config、apply()、激活轨迹
client.js             conversation.view 页签（React，无需构建）
lib/                  引擎、存储、召回、沉淀、提醒、关系、交接、技能、导入、导出、设置
  relations/          锚点抽取、事实图、主题、工作区图
test/                 29 个独立测试套件
scripts/              run-tests.mjs（统一入口）、reload-check.mjs（重载判据）
docs/                 架构、细节、缺口清单、传输与重载说明
```

## 文档索引

| 文档 | 内容 |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | 完整设计与扩展点、存储布局、打分、门禁、阶段计划 |
| [`docs/DETAIL.md`](docs/DETAIL.md) | 命令、工具、目录、已知限制 |
| [`docs/RELATION-DISCOVERY.md`](docs/RELATION-DISCOVERY.md) | 关系发现的原型结论与取舍 |
| [`docs/ASTRA-MODE.md`](docs/ASTRA-MODE.md) | `astra.mode` 的语义设计：`coexist` / `prefer` 的边界与降级 |
| [`docs/WIZARD.md`](docs/WIZARD.md) | 首启向导的触发、状态文件与写入路径设计（待确认） |
| [`docs/TRANSPORT.md`](docs/TRANSPORT.md) | 面板在两种宿主里的取数通道与三个注册陷阱 |
| [`docs/RELOAD.md`](docs/RELOAD.md) | 改完代码怎么生效，以及磁盘上的判据 |
| [`docs/IMPLEMENTATION.md`](docs/IMPLEMENTATION.md) | 与运行中安装对照后的事实修正 |
| [`docs/GAPS.md`](docs/GAPS.md) | 尚未完成的能力清单（P0–P3）与建议顺序 |
| [`docs/REVIEW-cognitive-memory-fusion.md`](docs/REVIEW-cognitive-memory-fusion.md) | 认知记忆融合方案的评审记录 |

## 路线图

**已完成**：M0 骨架 → M1 分层+检索+双注入 → M2 自动沉淀 → M3 提醒 → M3.5 身份与稳固 → M5 关系发现 → M4 上下文交接 → M5.5 面板与参数治理。

**进行中**：按 [`docs/GAPS.md`](docs/GAPS.md) 的 P0 → P3 顺序推进——剩余假开关接线、治理闭环（保护字段 / 状态机 / 冲突候选 / 回收站）、检索质量与并发加固、面板体验补齐。

**当前阶段不做**：云端同步、多用户协作、向量数据库。检索是本地词面匹配，语义召回列为后续项而非隐藏承诺。

## 贡献

- 分支从 `main` 切出，提交信息使用 Conventional Commits（`feat:` / `fix:` / `docs:` …）
- PR 需通过 CI；改动涉及传输、存储或设置写入时，请在描述里写明验证方式与磁盘判据
- 新增能力请同时补测试与文档；`test/` 与 `docs/GAPS.md` 需要保持与实现一致

## 许可证

[GNU Affero General Public License v3.0](LICENSE)
