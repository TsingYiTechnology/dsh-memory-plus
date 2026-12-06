# 光忆尚未完成的内容

基线：`main` @ `a5ddf9a`（M0–M5.5 已合并），2026-12-06 逐文件核对。

> 2026-12-06 更新：P3-26（2 个红测试）与 P3-27（无 CI）已在分支 `test/repair-and-ci` 修复（`3a40fac`、`2406a3b`），21/21 套件通过；下表保留审计时的原始判断。
>
> 2026-12-06 更新 2：P0-1（技能层）与 P0-2（跨工具导入）已在分支 `feat/skills-import` 实现并接入设置页，P0 剩余 10 项；P0-12 里 `recall.layers.*`、`skills.*`、`import.*` 已暴露，`gate.customDenyRegex` 仍需配置文件。

判定口径：只有**配置里有字段、界面/文档里有入口，但代码路径不存在或未接线**才计入“没做”。纯函数与已接线能力放在末尾“已完成基线”，避免重复劳动。

## P0 死配置与假能力（剩余 10 项）

| # | 缺口 | 证据 |
|---|---|---|
| 1 | **技能层（已实现，`feat/skills-import`）**。`store` 读取 `skills/*.md` 为 `skill` 层；`memory_write(layer:"skill")` 可写；达到 `skills.minSupport/minSessions/minConfidence` 的日志事实自动晋升，原始日志保留 | `lib/skills.js`；`lib/store.js` 的 `writeSkill`；`test/skills.mjs` |
| 2 | **跨工具导入（已实现，`feat/skills-import`）**。扫描 `import.sources` 到 `imports/<ts>/` 候选；`import.minConfidence` 区分项目符号（0.45）与段落（0.30）；`/memory review` 接受后才写入项目笔记，绝不进规则层 | `lib/importer.js`；`test/import.mjs` |
| 3 | **导出与脱敏未实现**。`hygiene.redactOnExport` 有开关，没有 `/memory export` 或任何打包逻辑 | `index.js:283`；`lib/commands.js` 无 export 分支 |
| 4 | **首启向导未实现**。`ui.wizard`、`_meta/wizard.json` 都已定义，客户端无向导组件，Host 也不读该文件 | `index.js:276`；`lib/paths.js:92`；`client.js` 无 wizard |
| 5 | **保留期与读取扫描（已实现，`feat/hygiene`）**。超期 daily/weekly 日志移到 `archive/<layer>/`（归档而非删除，按 mtime 计龄）；读取时 `credentialScan` 过滤含凭证的条目并计数 | `lib/hygiene.js`；`lib/store.js` 的 `setCredentialScan`；`test/hygiene.mjs` |
| 6 | **召回标记未实现**。`ui.recallBadges` 只在设置页出现，对话里没有任何“来自召回”的标记 | `index.js:280`；`client.js` 无 badge |
| 7 | **`astra.mode` 无效**。文档写 `coexist | prefer`，代码只有 coexist 行为，`prefer` 分支不存在 | `lib/astra.js:9` 仅为注释；无 `.mode` 读取 |
| 8 | **`astra.archiveSearch` 是空开关**。`#handoffBlock` 两个分支返回同一个值，`memory_search(scope:"logs")` 也不检查它 | `lib/engine.js:716-717` |
| 9 | **提醒抽取开关无效**。`distill.extractReminders` 从未被读取；`reminders.extract` 也未接线，正则与模型抽取恒开，只受 `reminders.enabled` 控制 | `lib/distill.js:348`；`index.js:145,183` |
| 10 | **`unattended` 只是展示位**。只在概览里回显，没有任何行为差异（该抑制的提示/通知并不存在） | `lib/overview.js:112`；全库仅此一处 |
| 11 | **回收站与恢复缺失**。`_meta/trash` 只被创建从不写入；`/memory forget` 只追加墓碑，文件行不删、缓存只做内存失效，没有 restore | `lib/commands.js:132-141`；`lib/paths.js:88`；`lib/store.js:327-341` |
| 12 | **设置页缺键**。`recall.layers.*`、`skills.*`、`import.*` 已暴露；`gate.customDenyRegex`（数组）、`astra.mode`、`astra.files`、`distill.extractReminders` 仍未暴露 | `lib/settings.js`；`client.js` 的 list 编辑器 |

## P1 治理与巩固（review 路线里的 M5/M6）

| # | 缺口 | 说明 |
|---|---|---|
| 13 | **没有保护字段与状态机** | 计划中的 `active / superseded / dormant / archived / forgotten` 一个都没有；没有 `protection`，自动维护无法区分“可动”与“不可动” |
| 14 | **没有 `supersedes` 与冲突候选** | 关系服务里 `conflicts` 恒为空数组，是占位；召回不会抑制被替代结论，也不会生成待裁决冲突 | `lib/relations/service.js:110` |
| 15 | **没有“巩固”链路** | 无同主题聚合 → 子代理产出抽象笔记 → `derived_from` 回链；frontmatter 里也没有 `derived_from` 字段。关系发现只做到“连边/成主题”，没做到“生成新记忆” |
| 16 | **`/memory review` 缺失** | 导入候选审阅依赖它，命令表里没有 |
| 17 | **遗忘不彻底** | 读取路径已隐藏（唯一身份 + 墓碑覆盖全部 occurrence），但源文件行仍在、没有物理清理、没有还原；用户要求的“忘记”只完成一半 |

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
| 25 | **面板只有 5 页且基本只读** | 概览/条目/召回/沉淀/参数；缺关系图与主题、提醒、交接、导入审阅、向导；条目页不能 forget / pin / 编辑，只有参数页可写 |
| 26 | **2 个测试是红的** | 21 个套件：19 通过。`test/activate.mjs` 因未安装依赖（`@deepseek-ai/schemastery` 找不到）0/4；`test/smoke.mjs` 硬编码 `E:\Projects\dsh-memory-plus`，13/14 |
| 27 | **没有 CI** | 仓库无 `.github/`，测试只在本地手跑 |
| 28 | **文档状态过期** | `README.md:5` 仍写“架构设计完成，尚未实现”；DETAIL / ARCHITECTURE 把导入、技能、向导当作已有能力描述 |

## 建议顺序

1. **先止血**：装依赖让 `activate` 转绿，去掉 `smoke` 的硬编码路径，补 CI（P3-26/27）。
2. **清理假能力**：要么实现，要么从设置页与文档里删掉——技能层、导入、导出、向导、hygiene、recallBadges、`astra.mode`、`astra.archiveSearch`、提醒抽取开关（P0 全部）。留着死开关比没有更伤信任。
3. **治理闭环**：`protection` + 状态机 + `supersedes`/冲突候选 + forget 的 trash/restore（P1-13/14/17）。
4. **巩固与并发**：`derived_from` 链路，再做 1 万条基准，最后才碰派生视图与写锁（P1-15、P2-18/19）。
5. **体验补齐**：关系/提醒/交接面板页、首启向导、导入审阅（P3-25）。

## 已完成基线（不要重做）

M0 骨架与双根、M1 双层注入与检索、M2 静默沉淀与门禁、M3 提醒与双通道、M3.5 事实唯一身份/来源分级/字符预算/日志检索签名、M4 六段交接与压力触发、M5 关系发现（键层/事实图/主题/工作区）、M5.5 面板与参数编辑器；设置页覆盖的阈值均已接线。
