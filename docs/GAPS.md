# 光忆尚未完成的内容

基线：`main` @ `e1f87dd`（M0–M5.5 已合并），2026-12-06 逐文件核对。

> 2026-12-06 更新：P3-26（2 个红测试）与 P3-27（无 CI）已在分支 `test/repair-and-ci` 修复（`3a40fac`、`2406a3b`），21/21 套件通过；下表保留审计时的原始判断。
>
> 2026-12-06 更新 2：P0-1（技能层）与 P0-2（跨工具导入）已在分支 `feat/skills-import` 实现并接入设置页，P0 剩余 10 项；P0-12 里 `recall.layers.*`、`skills.*`、`import.*` 已暴露，`gate.customDenyRegex` 仍需配置文件。
>
> 2026-12-06 更新 3：`feat/hygiene`（#9）与 `feat/skills-import`（#10）均已合并进 `main`；P0-3 导出、P0-5 保留期/凭证扫描也已落地，P0 剩余 8 项；`/memory review` 已实现。
>
> 2026-12-11 更新 4：CI 在 #11 之后首次转绿（Node 22/24 × Ubuntu/Windows，25/25）；`/memory export` 已接进 `/memory` 命令；导入批次按 `wsKey` 隔离，接受/拒绝的候选跨重扫保留；`import.sources` 显式为空表示「不扫描」；设置页两条写入通道统一到 `_meta/overrides.json`，写入失败返回可读说明，`store.*` 三项标注重启后生效。
>
> 2026-12-11 更新 5：`feat/reminder-archive-switches` 接通了提醒与归档检索开关——`reminders.extract` 关闭两路抽取，`distill.extractReminders` 只关模型半边（prompt 与 schema 同步去掉），`astra.archiveSearch` 真正拒绝 `memory_search(scope:"logs")`。P0 剩余 6 项。
>
> 2026-12-11 更新 6：`feat/p0-settings-keys` 把这两个开关暴露到参数页（`reminders.extract` 为 auto/off 下拉，`distill.extractReminders` 为布尔项），并给设置投影加了 enum 类型；P0-12 只剩 `gate.customDenyRegex`、`astra.mode`、`astra.files`。
>
> 2026-12-11 更新 7：`feat/p0-astra-mode` 实现了 `prefer`——65% 压力时提前写交接笔记，指针块声明笔记优先；`coexist` 行为不变。插件无法关闭宿主压缩（压缩 seam 没有消费方否决接口），这一点已写进设计、设置提示与 DETAIL。P0 剩余 5 项。
>
> 2026-12-11 更新 8：`feat/p0-unattended` 让 `unattended` 有了行为——不创建定时提醒、不在会话开场注入提醒；记录、查询、召回、沉淀与交接照常。P0 剩余 4 项。
>
> 2026-12-11 更新 9：`feat/p0-recall-badges` 让召回在对话里有可见标记——注入消息的 `source.summary` 带上「记忆召回 N 条」，由 DSH Chat 的上下文行直接显示；`ui.recallBadges` 关闭时该行为消失，召回内容仍进入模型。P0 剩余 3 项。
>
> 2026-12-11 更新 10：`feat/p0-trash-restore` 让 `/memory forget` 物理移除源行并写入 `_meta/trash/<id>.json`，`/memory restore <id>` 还原原行与证据并清理墓碑；P0 剩余 2 项（首启向导、剩余设置键）。
>
> 2026-12-11 更新 11：`feat/p0-settings-keys-2` 暴露 `gate.customDenyRegex`（list）与 `astra.files`（整数）到参数页；连同已合并的首启向导与 trash/restore，**P0 清零**。

判定口径：只有**配置里有字段、界面/文档里有入口，但代码路径不存在或未接线**才计入“没做”。纯函数与已接线能力放在末尾“已完成基线”，避免重复劳动。

## P0 死配置与假能力（剩余 0 项）

| # | 缺口 | 证据 |
|---|---|---|
| 1 | **技能层（已实现，`feat/skills-import`）**。`store` 读取 `skills/*.md` 为 `skill` 层；`memory_write(layer:"skill")` 可写；达到 `skills.minSupport/minSessions/minConfidence` 的日志事实自动晋升，原始日志保留 | `lib/skills.js`；`lib/store.js` 的 `writeSkill`；`test/skills.mjs` |
| 2 | **跨工具导入（已实现，`feat/skills-import`）**。扫描 `import.sources` 到 `imports/<ts>/` 候选；`import.minConfidence` 区分项目符号（0.45）与段落（0.30）；`/memory review` 接受后才写入项目笔记，绝不进规则层 | `lib/importer.js`；`test/import.mjs` |
| 3 | **导出与脱敏（已实现，`feat/hygiene`）**。`/memory export` 写 `_meta/export/<ts>/`，`redactOnExport` 决定是否经过 `redactSecrets`，manifest 记录大小、sha256 与命中的凭证类型 | `lib/export.js`；`lib/gate.js` 的 `redactSecrets`；`test/export.mjs` |
| 4 | **首启向导（已实现，`feat/p0-wizard`）**。`shell.overlay` 一屏卡片，三个开关初始值来自当前配置；「开始使用」写 overrides，「保持默认」只写完成标记；已有记忆库自动迁移不弹窗，面板「首启向导」按钮可手动打开 | `lib/wizard.js`；`lib/rpc-route.js` 的 `wizard` 动作；`client.js` |
| 5 | **保留期与读取扫描（已实现，`feat/hygiene`）**。超期 daily/weekly 日志移到 `archive/<layer>/`（归档而非删除，按 mtime 计龄）；读取时 `credentialScan` 过滤含凭证的条目并计数 | `lib/hygiene.js`；`lib/store.js` 的 `setCredentialScan`；`test/hygiene.mjs` |
| 6 | **召回标记（已实现，`feat/p0-recall-badges`）**。注入消息的 `source.summary` 带上「记忆召回 N 条」，DSH Chat 在折叠的上下文行里显示它；`ui.recallBadges` 关闭时不再附带 summary，召回块本身照常注入 | `lib/render.js` 的 `recallNoticeSummary`；`lib/engine.js`；`test/settings.mjs` |
| 7 | **`astra.mode`（已实现，`feat/p0-astra-mode`）**。`prefer` 在 65% 压力时提前写交接笔记，指针块声明笔记优先并记录 `mode`/`threshold` 审计；`coexist` 不变。插件无法阻止宿主压缩 | [`docs/ASTRA-MODE.md`](ASTRA-MODE.md)；`lib/handoff.js`、`lib/astra.js` |
| 8 | **`astra.archiveSearch`（已实现，`feat/reminder-archive-switches`）**。关闭时 `memory_search(scope:"logs")` 在触达 Host 的跨会话检索前直接拒绝；交接指针块不受影响 | `lib/tools.js` 的 `runLogSearch`；`test/astra.mjs` |
| 9 | **提醒抽取开关（已实现，`feat/reminder-archive-switches`）**。`reminders.extract:"off"` 关闭正则与模型两路；`distill.extractReminders:false` 只保留正则，prompt 与输出 schema 同步去掉 reminders | `lib/reminders.js`、`lib/distill.js`；`test/reminders-store.mjs`、`test/distill-parse.mjs` |
| 10 | **`unattended`（已实现，`feat/p0-unattended`）**。不创建定时提醒、不在会话开场注入提醒；记录、查询、召回、沉淀与交接照常。设置提示写明实际抑制范围 | `lib/reminders.js` 的 `reminderDeliveryPlan`；`lib/engine.js`、`lib/distill.js` |
| 11 | **回收站与恢复（已实现，`feat/p0-trash-restore`）**。`/memory forget` 把源行移入 `_meta/trash/<id>.json` 并写墓碑；`/memory restore <id>` 还原原行与证据、清理墓碑并消费记录 | `lib/trash.js`；`lib/commands.js`；`test/trash.mjs` |
| 12 | **设置页缺键（已实现，`feat/p0-settings-keys-2`）**。`recall.layers.*`、`skills.*`、`import.*`、`reminders.extract`、`distill.extractReminders`、`astra.mode`、`gate.customDenyRegex`、`astra.files` 均已暴露；`store.*` 三项标注重启后生效 | `lib/settings.js`；`client.js` 的 list / enum 编辑器 |

## P1 治理与巩固（review 路线里的 M5/M6）

| # | 缺口 | 说明 |
|---|---|---|
| 13 | **没有保护字段与状态机** | 计划中的 `active / superseded / dormant / archived / forgotten` 一个都没有；没有 `protection`，自动维护无法区分“可动”与“不可动” |
| 14 | **没有 `supersedes` 与冲突候选** | 关系服务里 `conflicts` 恒为空数组，是占位；召回不会抑制被替代结论，也不会生成待裁决冲突 | `lib/relations/service.js:110` |
| 15 | **没有“巩固”链路** | 无同主题聚合 → 子代理产出抽象笔记 → `derived_from` 回链；技能晋升已写 `derived_from` 字段，但尚未实现“把同主题日志巩固成一条抽象结论” |
| 16 | **`/memory review`（已实现，`feat/skills-import`）** | 导入候选的列出、接受、拒绝已可用；接受写项目笔记，不写规则层 |
| 17 | **遗忘彻底（已实现，`feat/p0-trash-restore`）** | 源行物理移入 `_meta/trash/<id>.json`，`/memory restore` 可还原原行与证据；墓碑在恢复时清除 | `lib/trash.js`；`test/trash.mjs` |

## P2 硬化与检索质量

| # | 缺口 | 说明 |
|---|---|---|
| 18 | **多工作区并发未做** | 架构 §5.9 承诺的按 `wsKey` 写锁不存在；`store.writeNote` 是读-改-写，无版本校验，两个工作区/两个会话并发可能互相覆盖。第二工作区并发从未实测 |
| 19 | **`memoryIndex` 派生视图与基准未做** | review 要求先做“1 万条合成库 + P95 延迟”再决定是否引入；仓库里没有基准脚本 |
| 20 | **语义召回未实现** | 明确记录为已知限制：只用 BM25 + CJK bigram，换词不命中；embedding 路径为空 |
| 21 | **Astra 冷会话归档导出未做** | `archive/<wsKey>/<sessionId>.md` 从未生成，归档检索完全依赖宿主 `sessionQuery` |
| 22 | **无 provider 的规则兜底未验证** | 代码有 rules fallback，但没有针对“profile 无 subagent provider”的测试；`IMPLEMENTATION.md` 的 Not yet verified 仍列此项 |
| 23 | **暗色主题未验证** | 只验证了 token 正确性，没有实际外观检查 |
| 24 | **面板不实时刷新** | 每次打开渲染一份快照，存储变化后要手动刷新 |

## P3 工程与文档

| # | 缺口 | 说明 |
|---|---|---|
| 25 | **面板只有 5 页且基本只读** | 概览/条目/召回/沉淀/参数；缺关系图与主题、提醒、交接、导入审阅；条目页不能 forget / pin / 编辑，只有参数页可写（首启向导已用浮层实现） |
| 26 | **测试已转绿（`test/repair-and-ci`，已合并）** | pnpm hoisted 布局修复依赖解析，smoke 去掉硬编码路径；当前 29/29 套件通过 |
| 27 | **CI 已补（`test/repair-and-ci`，已合并）** | `.github/workflows/test.yml`：Node 22/24 × Ubuntu/Windows |
| 28 | **文档状态已校正** | `README.md` 改为已实现状态；`DETAIL.md` 补了技能/导入/hygiene 的实际行为；`ARCHITECTURE.md` 仍保留设计口径 |

## 建议顺序

1. **先止血**：装依赖让 `activate` 转绿，去掉 `smoke` 的硬编码路径，补 CI（P3-26/27）。
2. **P0 已完成清零**：向导、trash/restore、全部设置键均已落地，后续从治理闭环开始。
3. **治理闭环**：`protection` + 状态机 + `supersedes`/冲突候选（P1-13/14）。
4. **巩固与并发**：`derived_from` 链路，再做 1 万条基准，最后才碰派生视图与写锁（P1-15、P2-18/19）。
5. **体验补齐**：关系/提醒/交接面板页、导入审阅（P3-25）。

## 已完成基线（不要重做）

M0 骨架与双根、M1 双层注入与检索、M2 静默沉淀与门禁、M3 提醒与双通道、M3.5 事实唯一身份/来源分级/字符预算/日志检索签名、M4 六段交接与压力触发、M5 关系发现（键层/事实图/主题/工作区）、M5.5 面板与参数编辑器；设置页覆盖的阈值均已接线。

2026-12-06 追加：hygiene 保留期归档 / 读路径凭证过滤 / 导出与脱敏、技能层读写与自动晋升、跨工具导入与 `/memory review`、设置页 list 编辑器；全量测试 25/25。
