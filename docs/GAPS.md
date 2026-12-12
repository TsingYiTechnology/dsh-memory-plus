# 光忆尚未完成的内容

基线：`main` @ `752b5fc`（v0.1.0 已发布）+ P1 三分支，2026-12-13 逐项对照代码核对。

> 本次核对口径：每条缺口都以**代码现状 + 测试是否存在**为准，不沿用历史更新日志。`pnpm test` 当前 **33/33 套件通过**。

## 相对上一版的校正（先说结论）

上一版停在「更新 11：P0 清零」，之后合入的 #22、#23 与两个提交改变了几处判定：

| 条目 | 上一版写法 | 当前实况 | 改动 |
|---|---|---|---|
| P2-24 面板不实时刷新 | “每次打开一份快照，存储变化后要手动刷新” | **已完成**。`e577b4e`：刷新按钮带 `refresh=1` 拉实时数据并重建快照，客户端每 30 秒自动重拉（隐藏时跳过） | 移入已完成 |
| 桌面窗口改参数 | 多处写“需用浏览器打开同一地址” | **已完成**。`/memory-plus.rpc` token 通道读写同走，桌面与浏览器行为一致（见 [TRANSPORT.md](TRANSPORT.md)） | 移入已完成 |
| P3-25 面板 | “只有 5 页且基本只读” | **部分更新**。仍是 5 页，但参数页已是 13 组可写编辑器（#23）。数据页仍只读，关系/提醒/交接/导入审阅四页仍缺 | 重写描述 |
| P2-22 规则兜底 | “没有针对无 provider 的测试” | **部分更新**。`lib/distill.js:473` 无 provider 返回 null → `used='rules'` 走 `rulesExtract`，路径已接通；`test/smoke.mjs:159` 只测了纯函数 `rulesExtract`，**整条路由（含 provenance=user-confirmed 与 `distill-fallback.jsonl` 审计）仍未测** | 保留，缩小为“路由未测” |

## P0 死配置与假能力（剩余 0 项）

配置字段、界面入口与代码路径已一一对应。要点如下，细节见各实现的测试：

- 技能层、跨工具导入与 `/memory review`、导出与脱敏、首启向导、保留期归档与凭证过滤
- 提醒抽取双开关、`unattended`、`astra.archiveSearch`、`astra.mode=prefer`、召回标记
- 回收站与 `/memory restore`
- 设置页全量暴露（`recall.layers.*`、`skills.*`、`import.*`、`gate.customDenyRegex`、`astra.files` 等），`store.*` 三项标注「重启后生效」

## P1 治理与巩固（剩余 0 项）

| # | 缺口 | 证据 |
|---|---|---|
| 13 | **保护字段与状态机（已完成，`feat/p1-protection`）**。`active / superseded / dormant / archived` 由 `lib/lifecycle.js` 解析，`forgotten` 仍是墓碑；保护来自规则层、`pinned`、显式写入与 `protection` 字段，自动归档与休眠都被它挡住 | `lib/lifecycle.js`、`lib/archive.js`、`lib/lifecycle-store.js`；`test/lifecycle.mjs` |
| 14 | **`supersedes` 与冲突候选（已完成，`feat/p1-supersedes`）**。替代关系是 `_meta/supersedes.jsonl` 里的显式记录，被替代的事实变 `superseded` 且召回不再注入；`conflicts` 不再是空数组，改为真实候选（同层、共享锚点、带修订措辞） | `lib/supersedes.js`、`lib/relations/service.js`；`test/supersedes.mjs` |
| 15 | **巩固链路（已完成，`feat/p1-consolidation`）**。同主题日志事实按共享锚点聚合成一条抽象项目笔记，`derived_from` 回链全部证据；结论只写抽象句、不抄原文，且在证据集增长前不重写 | `lib/consolidation.js`；`test/consolidation.mjs` |
| 16 | ~~导入候选审阅~~ **已完成** | `feat/skills-import` |
| 17 | ~~遗忘彻底~~ **已完成** | `lib/trash.js`；`test/trash.mjs` |

## P2 硬化与检索（剩余 5 项）

| # | 缺口 | 证据 |
|---|---|---|
| 18 | **多工作区并发未做**。按 `wsKey` 的写锁不存在；`store.writeNote` 是读-改-写、无版本校验，两个工作区或两个会话并发可能互相覆盖；第二工作区并发从未实测 | `lib/` 中 `withLock` / `mutex` / `lockfile` 命中 0 处 |
| 19 | **`memoryIndex` 派生视图与基准未做**。应先做“1 万条合成库 + P95 延迟”再决定是否引入；仓库里没有基准脚本 | `scripts/` 只有 `run-tests.mjs`、`reload-check.mjs` |
| 20 | **语义召回未实现**。只用 BM25 + CJK bigram，换词不命中；embedding 路径为空 | `lib/recall.js:66` 注释明写 `no embeddings, no model call` |
| 21 | **Astra 冷会话归档导出未做**。`archive/<wsKey>/<sessionId>.md` 从未生成；`archive/` 目前只有 hygiene 的 `archive/<layer>/`，归档检索完全依赖宿主 `sessionQuery` | `lib/hygiene.js:54`、`lib/engine.js:557` 仅用于日志归档 |
| 22 | **无 provider 的规则兜底路由未测**。`#askModel` 无 provider → `used='rules'` 已接通，但缺覆盖该路由的测试；`IMPLEMENTATION.md` 的 Not yet verified 仍列此项 | `lib/distill.js:473`、`356-370`；`test/smoke.mjs:159` 只测纯函数 |
| 23 | **暗色主题未验证**。只验了 token 正确性，没有实际外观检查 | `IMPLEMENTATION.md` 的 Not yet verified |
| 24 | ~~面板不实时刷新~~ **已完成** | `e577b4e`；`test/client-urls.mjs`、`test/rpc-route.mjs` |

## P3 工程与文档（剩余 1 项）

| # | 缺口 | 证据 |
|---|---|---|
| 25 | **面板数据页仍只读，缺四页**。现状 5 页：概览 / 条目 / 召回 / 沉淀 / 参数；参数页已有 13 组可写编辑器。仍缺关系图与主题、提醒、交接、导入审阅四页；条目页不能 forget / pin / 编辑 | `client.js:213-219` 的 `PAGES` |
| 26 | ~~测试套件~~ **已完成** | 30/30 通过 |
| 27 | ~~CI~~ **已完成** | `.github/workflows/test.yml`；最近 runs 全绿 |
| 28 | ~~文档状态~~ **已完成** | 见下「文档待办」 |

## 文档与发布待办

| # | 事项 | 说明 |
|---|---|---|
| 29 | **`v0.1.0` 发行说明已过时** | Release 正文“桌面窗口改参数需在浏览器打开”已被 `e577b4e` / `752b5fc` 推翻；正文发布后不可改版本口径，应在下一个 tag 的说明里更正，或就地编辑 Release 正文 |
| 30 | **`docs/IMPLEMENTATION.md` 的 Not yet verified** | 列的三项仍成立，等 #18 / #22 / #23 完成后删除 |
| 31 | **本文件曾落后于代码** | 本次已校准；后续每个合并 PR 应同步更新对应行 |

## 建议顺序

1. **校准已完成**：P0 清零，P1/P2/P3 剩余 8 项，文档待办见上。
2. **治理闭环优先**：`protection` + 状态机 + `supersedes`/冲突候选（P1-13/14）。这是唯一整块没动的功能面。
3. **并发与巩固**：先补 `writeNote` 写锁与并发测试（P2-18），再做 1 万条基准（P2-19），最后才碰派生视图。
4. **低成本的测试债**：无 provider 规则兜底路由测试（P2-22），改一处即可关闭 IMPLEMENTATION 的一条 Not yet verified。
5. **体验补齐**：关系/提醒/交接/导入审阅四页与条目页写操作（P3-25）。语义召回（P2-20）依赖 embedding 能力，单列待决策。

## 已完成基线（不要重做）

M0 骨架与双根、M1 双层注入与检索、M2 静默沉淀与门禁、M3 提醒与双通道、M3.5 事实唯一身份/来源分级/字符预算/日志检索签名、M4 六段交接与压力触发、M5 关系发现（键层/事实图/主题/工作区）、M5.5 面板与参数编辑器；hygiene 保留期归档/读路径凭证过滤/导出脱敏；技能层与自动晋升；跨工具导入与 `/memory review`；首启向导；trash/restore；P0 全部设置键；P0 假能力清零（提醒/归档/引导/回收站/设置键）；参数页两级化；面板实时刷新与 `/memory-plus.rpc` token 通道。
