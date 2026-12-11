# `astra.mode`：coexist 与 prefer 的语义设计

> 状态：**已实现（方案 A）**。实现见 `lib/handoff.js` 与 `lib/astra.js`；`astra.mode` 已作为 enum 暴露在参数页。
> 运行时事实核对自当前安装的 DSH `0.2.2-rc.5`（`@deepseek-ai/dsh-compaction`、`@deepseek-ai/dsh-compaction-basic`）。

## 1. 现状

- `Config.astra.mode` 从 M4 起就存在，默认 `coexist`，文档写“coexist | prefer”，但代码从未读取它。
- 实际行为只有一种：压力超过 `astra.threshold`（默认 0.8）时写一段交接笔记，并把一个**指针块**追加到本轮消息尾部；宿主的自动压缩照常工作。
- GAPS 把这项列为 P0-7：文档承诺了 `prefer`，实现里没有分支。

## 2. 先确认边界：插件能控制什么

DSH 当前版本的压缩是一个服务 seam：`ctx.compaction`（`@deepseek-ai/dsh-compaction`），由 `compaction-basic` 提供一个实现，一个上下文只允许一个实现。

已核对的事实：

| 事实 | 出处 |
|---|---|
| 自动压缩由后端在压力或上下文溢出时触发，策略（`auto`、`thresholdRatio`、`retainRatio`、`headroomTokens`）属于后端配置 | `compaction-basic` 的 config catalog |
| `ctx.compaction` 只有 `compactIfNeeded` / `compactNow` / `compactRegion`，**没有**“请勿压缩”“禁用自动压缩”之类的消费方接口 | `dsh-compaction/src/index.ts` |
| 没有面向模型的 compact 工具，压缩是人命令或自动触发 | `dsh-compaction/README.md` |
| 压缩成功时用一个 summary 节点替换一段历史，最近上下文保留；`compaction/*` 是仅日志事件 | 同上 |

因此，从「光忆」内部**无法阻止**宿主压缩，也不能在运行时否决一次自动压缩。能做到的只有：

1. 提前写交接笔记，让模型在压缩发生前就拿到结构化的会话形状；
2. 在注入块里声明交接笔记的优先级；
3. 记录审计，让用户知道某种模式实际做了什么；
4. 检测压缩事件并在下一轮重申指针（可选的后续项）。

想真正“用交接笔记替代压缩”，只有两条路，都超出本插件的边界：

- **改成不由 `compaction-basic` 自动压缩**：这是 profile 级配置（把后端 `auto` 关掉或换后端），不是光忆能替用户改的；
- **自己实现一个 `CompactionEngine` 后端**：与 `compaction-basic` 在同一上下文冲突（一个上下文只允许一个实现），属于新的 bundle/子系统，不属于 P0。

## 3. 三种候选语义

| 方案 | 含义 | 可行性 | 风险 |
|---|---|---|---|
| **A. 提前交接 + 笔记优先**（推荐） | `prefer` 时更早触发交接（有效阈值取 `threshold` 与 0.65 的较小值），并在指针块里声明“继续工作以交接笔记为准；宿主压缩若发生，摘要只是补充” | 完全在插件内 | 名字容易被读成“关闭压缩”；必须在 UI/文档里说清“不阻止宿主压缩” |
| B. 要求外部关闭压缩 | `prefer` 只在 profile 关闭 `compaction-basic.auto` 时才有意义，插件无法验证 | 低 | 无法保证，用户会以为生效了；不推荐 |
| C. 自带压缩后端 | 实现 `CompactionEngine`，用交接笔记代替摘要 | 高成本、与现有后端冲突 | 超出 P0；需要独立设计与安装方式 |

**建议采用 A。** 它让 `mode` 有真实、可观察、可测试的差异，同时不假装拥有插件没有的控制权。

## 4. 方案 A 的精确行为

### 4.1 触发

```
有效阈值 = mode === 'prefer'
  ? Math.min(astra.threshold, PREFER_THRESHOLD)   // PREFER_THRESHOLD = 0.65
  : astra.threshold
```

- 默认 `threshold` 0.8：`prefer` 在约 65% 压力时就开始写第一段，早于宿主压缩（默认 80%）。
- 用户显式把 `threshold` 设得更低（如 0.6）时尊重用户值，不再抬高。
- `minDeltaRatio` 不变：仍然只在压力有真实增量时写下一段，避免同一区间反复写。
- 没有 `tokenMeter` 或没有 session 时，两种模式都安静地不写。

### 4.2 注入块

`coexist` 保持现有文本不变。`prefer` 追加一行，例如：

```
本会话使用交接优先（prefer）：继续工作时以这段笔记为准；宿主压缩若发生，压缩摘要只作补充，
不要用它覆盖笔记里的决定与未决项。
```

指针块仍然很短，笔记正文留在磁盘，不复制进上下文，不破坏前缀缓存。

### 4.3 审计

`handoff` 审计记录增加：

- `mode`：本次实际使用的模式（`coexist` / `prefer`）
- `threshold`：本次生效的阈值（不是配置原值）

这样“为什么这次提前写了”可以直接从 `_meta/handoff.jsonl` 回答。

### 4.4 配置与展示

- 配置值只接受 `coexist` / `prefer`；未知值在运行时归一为 `coexist`，并写一条 warning 审计，不阻断激活。
- 设置页把 `astra.mode` 暴露为 enum 行（复用本轮已经加入的 enum 支持），提示文案必须写“不关闭宿主压缩”。
- 默认保持 `coexist`：不改变现有用户行为。

## 5. 失败与降级

| 情况 | 行为 |
|---|---|
| `astra.mode` 是未知值 | 按 `coexist` 运行，审计记 `mode-invalid` |
| 没有 `tokenMeter` | 不写笔记，两种模式一致 |
| 没有 `ctx.compaction` 服务 | `prefer` 照常工作（交接不依赖压缩服务） |
| 宿主压缩先于交接发生 | 笔记仍会在下一次压力增量后写出；本轮不追加“压缩后重申”逻辑 |
| 交接写盘失败 | 记 warning，不阻断回合，与现在一致 |

## 6. 测试计划

纯函数与接线各一组，不需要 Host：

1. `shouldHandoff` / 新 helper：`coexist` 用配置阈值，`prefer` 取 `min(threshold, 0.65)`；用户显式更低阈值被尊重。
2. `renderHandoffBlock`：`prefer` 多一行且包含“交接优先”，`coexist` 文本与今天逐字一致。
3. `maybeWriteHandoff`（fake tokenMeter）：`prefer` 在 0.65–0.8 之间写笔记，`coexist` 不写；审计里的 `mode` 与 `threshold` 正确。
4. 配置归一：未知模式落到 `coexist` 并留审计。
5. 设置投影：`astra.mode` 是 enum 行，选项为 `coexist` / `prefer`。

## 7. 兼容与迁移

- 默认值不变，现有配置无需迁移。
- 只有显式把 `astra.mode` 设为 `prefer` 的用户才会看到更早的交接与不同的注入文案。
- 磁盘格式不变（`handoffs/<wsKey>/<sessionId>/seg-NN.md`），审计只加字段。

## 8. 已确认的决定

1. `PREFER_THRESHOLD` 固定为 `0.65`，不新增 `astra.preferThreshold` 旋钮；用户显式设置的更低阈值优先。
2. 接受“`prefer` 不阻止宿主压缩”这一语义，并在设置提示与文档里写明。真正替代压缩需要方案 C（自带 `CompactionEngine` 后端），另立项，不属于 P0。
3. `astra.mode` 已在同一个实现 PR 中作为 enum 行暴露到参数页。
4. 监听 `compaction/end` 并在压缩后重申交接指针留到 P2，不阻塞本项。
