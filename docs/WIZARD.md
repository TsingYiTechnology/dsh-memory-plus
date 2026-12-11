# 首启向导（`ui.wizard`）设计

> 状态：**已实现**。卡片挂在 `shell.overlay`；状态与迁移在 `lib/wizard.js`，RPC 动作为 `wizard` / `wizard-complete`。
> 目标：让 `ui.wizard` 与 `_meta/wizard.json` 从「定义了但没人读」变成一次真实的首启体验。

## 1. 现状

- `Config.ui.wizard` 默认 `true`；`LAYOUT.wizard` 指向 `_meta/wizard.json`，但 Host 从不读写它。
- `client.js` 没有向导组件；GAPS 把这项列为 P0-4。
- 架构文档已经给了两条约束：向导是 Client 侧卡片/Modal；`unattended=true` 时向导永不出现。

## 2. 目标与非目标

**目标**

- 首次打开记忆面板时，用一个卡片解释「光忆会做什么」，并让用户一次选好三个主动能力。
- 用户选完或跳过之后不再打扰；状态落盘，可审计。
- 写入走已有的 overrides 层，不触发 Loader 重载。

**非目标**

- 不做多步注册流程、不引导 provider / API key 配置（那属于 DSH 设置）。
- 不修改 profile 的 `cordis.patch.yml`。
- 不在 `unattended` 会话里出现。

## 3. 触发与状态

状态文件：`<globalRoot>/_meta/wizard.json`，结构：

```json
{
  "version": 1,
  "completed": true,
  "completedAt": "2026-12-12T00:00:00.000Z",
  "choices": { "recall": true, "distill": true, "reminders": true }
}
```

判定：

```
due = ui.wizard !== false
   && unattended !== true
   && state.completed !== true
   && (首次安装 或 已有记忆但尚未写状态 → 见 §3.1)
```

### 3.1 已有用户不弹窗

升级到带向导的版本时，已有记忆库的用户不应该突然看到一个“首次使用”说明。Host 在第一次查询向导状态时：

- 若状态文件不存在，且全局根已经有任何记忆（`rules/user.md`、`journal/**`、`notes/**`、`skills/**` 任一非空），直接写入 `completed: true`、`migrated: true`，返回 `due: false`；
- 只有空记忆库才返回 `due: true`。

这样“首启”只对新安装成立，已有用户零打扰；代价是开发机上如果已有数据，需要手动删 `_meta/wizard.json` 才能复现。

## 4. 界面

推荐 **一屏卡片**（不是分步向导），挂在 `shell.overlay`：

```
┌─────────────────────────────────────────────┐
│ 光忆已就绪                                  │
│ 它会在每轮对话前主动联想，结束后静默沉淀。  │
│                                             │
│ 存储：~/.dsh-memory                         │
│                                             │
│ [x] 主动召回   每轮把相关记忆带回上下文     │
│ [x] 自动沉淀   每轮结束后判断是否值得记住   │
│ [x] 提醒       从对话中抽取截止日期         │
│                                             │
│            [ 保持默认 ]   [ 开始使用 ]      │
└─────────────────────────────────────────────┘
```

- 三个开关的初始值来自当前生效配置，不是硬编码。
- 「开始使用」只写入与当前值不同的键，然后写完成标记；「保持默认」直接写完成标记，不改配置。
- 两个按钮都会关闭卡片；没有“下次再说”，避免反复打扰。
- 若 `ui.wizard=false` 或 `unattended=true`，Host 直接返回 `due:false`。

备选：卡片放进「光忆」页签顶部而不是浮层。优点是零插槽风险，缺点是用户不打开面板就永远看不到。**推荐浮层**，因为首启的用户很可能还不知道有这个页签。

## 5. 写入路径

1. 客户端对每个改动的开关调用已有的 `action=set`（写 `_meta/overrides.json`，立即生效，不重启）。
2. 全部成功后调用 `action=wizard-complete`，写 `_meta/wizard.json` 并审计。
3. 任一步失败：卡片保持打开并显示错误；不写完成标记，下次再来。

不使用 Loader 的 config editor：它每个字段重启插件，这是此前“第二次保存失败”的根因。

## 6. Host API

都在已有的 `/memory-plus.rpc` 上，复用 token、回环限制与 CORS，不新增路由。

| 方法 | action | 作用 |
|---|---|---|
| GET | `wizard` | 返回 `{ due, version, current: { recall, distill, reminders } }`；首次查询时按 §3.1 迁移 |
| POST | `wizard-complete` | body `{ choices }`，写完成标记，返回 `{ completed: true }` |

新增 `lib/wizard.js`（纯逻辑 + 文件读写）与 `LAYOUT.wizard` 的读取；审计 kind `wizard` 记录 `completedAt`、`choices`、`migrated`。

## 7. 失败与降级

| 情况 | 行为 |
|---|---|
| RPC 不可用（页面没有注入 token） | 不显示向导，避免半残 Modal；下次加载再试 |
| 某个 `set` 失败 | 卡片保留，显示可读错误；已成功的键保持已写入 |
| 完成标记写盘失败 | 卡片保留，不假装完成 |
| `ui.wizard=false` / `unattended=true` | Host 返回 `due:false`，客户端不请求渲染 |
| 状态文件损坏 | 视为未完成；迁移判定仍按记忆库是否为空 |

## 8. 测试计划

- `test/wizard.mjs`（新增套件）：`wizardDue` 矩阵；完成标记写入/读取；损坏文件回退；已有记忆自动迁移。
- `test/rpc-route.mjs`：`wizard` 返回 `due` 与当前值；`wizard-complete` 落盘并审计；token/回环仍生效。
- 客户端：静态断言向导组件注册了 `shell.overlay` 且只在 `due` 时渲染；手动验证 4 条（新根弹出、完成后再进不弹、unattended 不弹、已有库升级不弹）。

## 9. 已确认的决定

1. 形态采用 `shell.overlay` 浮层卡片；「光忆」页签头部的「首启向导」按钮可随时手动打开。
2. 首版只放 `recall.enabled` / `distill.enabled` / `reminders.enabled` 三个开关；`WIZARD_KEYS` 与卡片行保持可扩展。
3. 已有记忆库自动迁移为完成、不弹窗；老用户通过按钮手动查看。
