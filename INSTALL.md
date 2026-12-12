# 安装光忆 (Memory Plus)

> 适用于 **v0.1.0**。光忆以 **DSH bundle 包**分发：发行物是一个插件目录，由 DSH 的插件管理器安装进当前 profile，不需要单独编译。
>
> 三个入口，任选其一，效果相同：
>
> | 环境 | 入口 | 适合谁 |
> |---|---|---|
> | 桌面应用窗口 | 会话里一句自然语言，模型调用 `plugin_manager` | 大多数用户 |
> | 浏览器打开的 DSH Web | 「插件」页 → 安装本地目录 | 用 `dsh web` 起服务的用户 |
> | 终端 | `dsh plugin --profile <profile> add link:<目录>` | 脚本化、CI、排障 |

---

## 1. 前置条件

| 项 | 要求 | 怎么核对 |
|---|---|---|
| DeepSeek Harness | 已在运行；启动后能看到会话界面 | — |
| 运行环境 | 桌面版内置运行时；命令行版需要 Node 22 | `node -v` |
| 插件目录 | 解压后的发行目录**父路径**（索引会向上查找 `package.json`） | 见 §2 |
| 插件依赖 | **无需** `pnpm install`：光忆只依赖 DSH 运行时自带的 `@deepseek-ai/schemastery` | 见 §8「未知插件」 |

光忆没有安装脚本、没有原生模块、不需要构建步骤，安装耗时就是拷贝/建软链的时间。

## 2. 拿到插件目录

### 2.1 从 GitHub Release 下载（推荐）

1. 打开仓库的 **Releases** 页面，下载 v0.1.0 的两个文件：

   | 文件 | 用途 |
   |---|---|
   | `dsh-memory-plus-0.1.0.tgz` | 插件目录包（`pnpm pack` 生成，含 `INSTALL.md`，离线也能照着装） |
   | `dsh-memory-plus-0.1.0.tgz.sha256` | 校验和 |

   > `.tgz` 就是 tar + gzip：Windows 10/11 自带 `tar`，**不需要装解压软件**（见第 2 步）。

2. 解压到**固定、不会被清理、不会移动**的目录，例如：

   ```text
   Windows : D:\DSH-Plugins\dsh-memory-plus-0.1.0
   macOS   : ~/DSH-Plugins/dsh-memory-plus-0.1.0
   Linux   : ~/DSH-Plugins/dsh-memory-plus-0.1.0
   ```

   ```powershell
   # Windows：-C 指定解压到哪里；先建好目录
   New-Item -ItemType Directory -Force "D:\DSH-Plugins\dsh-memory-plus-0.1.0" | Out-Null
   tar -xzf "$env:USERPROFILE\Downloads\dsh-memory-plus-0.1.0.tgz" -C "D:\DSH-Plugins\dsh-memory-plus-0.1.0"
   ```

   ```bash
   # macOS / Linux
   mkdir -p ~/DSH-Plugins/dsh-memory-plus-0.1.0
   tar -xzf ~/Downloads/dsh-memory-plus-0.1.0.tgz -C ~/DSH-Plugins/dsh-memory-plus-0.1.0
   ```

   > ⚠️ 包内所有文件都在一层 **`package/`** 子目录下，`package/package.json` 就是插件清单。解压完**立刻二选一，并记住最终的那一层**（下文称它为「插件目录」`<PluginDir>`）：
   >
   > - **搬平**（推荐，路径更短；§3 的示例都按这一种写）：
   >
   >   ```powershell
   >   $PluginDir = "D:\DSH-Plugins\dsh-memory-plus-0.1.0"
   >   Get-ChildItem "$PluginDir\package" -Force | Move-Item -Destination $PluginDir
   >   Remove-Item "$PluginDir\package"
   >   ```
   >
   >   ```bash
   >   # macOS / Linux
   >   cd ~/DSH-Plugins/dsh-memory-plus-0.1.0 && mv package/* package/.[!.]* . 2>/dev/null; rmdir package
   >   ```
   >
   > - **不搬平**：`<PluginDir>` 就是 `D:\DSH-Plugins\dsh-memory-plus-0.1.0\package`。§3、§7 里凡是写到 `dsh-memory-plus-0.1.0` 结尾的路径，都要补上 `\package`。
   >
   > 搬平后自检（两条都为 `True` 才算对）：`Test-Path "$PluginDir\package.json"`、`!(Test-Path "$PluginDir\package")`。
   >
   > 不要解压到「下载」「临时文件」目录；安装时必须指向**直接包含 `package.json` 的那一层**。

3. 校验下载（可选但建议）：

   ```powershell
   (Get-FileHash "$env:USERPROFILE\Downloads\dsh-memory-plus-0.1.0.tgz" -Algorithm SHA256).Hash.ToLower()
   (Get-Content "$env:USERPROFILE\Downloads\dsh-memory-plus-0.1.0.tgz.sha256" -Raw).Split(' ')[0]
   ```

   两行必须完全相同。

4. 确认插件目录内容包含：

   ```text
   package.json          ← "name": "@local/dsh-memory-plus"
   index.js              ← Host 半入口
   client.js             ← 「光忆」页签（客户端半）
   cordis.patch.yml      ← 挂载声明
   lib\                  ← 引擎；35 个文件，含 lib\relations\
   locale\zh.json        ← 插件卡片标题「光忆」
   icon.svg
   docs\DETAIL.md        ← 插件详情页正文
   INSTALL.md  README.md  LICENSE
   ```

   Windows PowerShell 一行核对（把路径换成你实际的那一层）：

   ```powershell
   Test-Path "D:\DSH-Plugins\dsh-memory-plus-0.1.0\package.json",
             "D:\DSH-Plugins\dsh-memory-plus-0.1.0\index.js",
             "D:\DSH-Plugins\dsh-memory-plus-0.1.0\client.js",
             "D:\DSH-Plugins\dsh-memory-plus-0.1.0\lib\engine.js",
             "D:\DSH-Plugins\dsh-memory-plus-0.1.0\docs\DETAIL.md"
   ```

   五个都应为 `True`。全为 `False` 通常不是包损坏，而是层级选错：若 `<目录>\package\package.json` 存在，插件目录应是 `<目录>\package`（见 §2.1 第 2 步）。只有 `package.json` 也找不到，才说明下载不完整。

### 2.2 从源码（仅开发者；用发行包安装的跳过本节）

   ```powershell
   git clone https://github.com/TsingYiTechnology/dsh-memory-plus.git
   cd dsh-memory-plus
   git checkout v0.1.0        # 锁定发行版本（tag 与 package.json 的 version 由发版工作流强制一致）
   pnpm install               # 只有跑测试才需要；插件本身不读 node_modules
   ```

   要安装的目录就是仓库根目录（**不要**指向里面的 `package/` 之类子目录；源码目录没有那一层）。

   > 发行包解压目录里**没有** `.git`、`pnpm-lock.yaml`、`test/`、`scripts/`，本节命令在那种目录里跑不起来——发行包用户回到 §2.1。

## 3. 三条安装路径

安装的本质只有两件事：**把目录放进当前 profile 的依赖**，以及**把 `@local/dsh-memory-plus` 写进 profile 的 `dsh.profile.bundles`**。用哪种入口，两件事都会被自动完成。

### 3.1 桌面应用窗口（默认）

向 DSH 说：

> 请用 `plugin_manager` 安装本地 bundle：`link:D:\DSH-Plugins\dsh-memory-plus-0.1.0`（macOS/Linux 换成对应绝对路径）。安装前先 `list_bundles` 看看是否已有同名插件，有的话先告诉我它的来源和版本。

模型会依次调用 `plugin_manager` 的 `list_bundles` → `install_bundle`。

> 为什么必须用这个入口：桌面版用的是 **`desktop` profile**（Windows 下 `%USERPROFILE%\.dsh\profiles\desktop`），而 `dsh plugin --profile web` 装的是 `web` profile，桌面窗口读不到；命令行也**按设计拒绝**操作 `desktop` profile（`error: profile "desktop" is managed exclusively by the Electron application`）。这两点是桌面端插件安装最常见的失败原因——装完「页签里什么都没有、控制台也不报错」通常就是这个。

### 3.2 浏览器里的 DSH Web

1. 用浏览器打开 DSH Web 地址（启动日志里的 `http://127.0.0.1:<port>`）。
2. 侧栏 **插件** → **安装本地目录 / 本地 bundle**，选择插件目录。
3. 安装后插件出现在列表里，开关为开启。

### 3.3 命令行

```bash
# dsh web 起的服务
dsh plugin --profile web add link:D:/DSH-Plugins/dsh-memory-plus-0.1.0    # Windows 用正斜杠或引号
dsh plugin --profile web add link:~/DSH-Plugins/dsh-memory-plus-0.1.0     # macOS / Linux 用绝对路径

# 只想装、不改代码：用 link: 和 §2.1 第 2 步定下来的 <PluginDir> 即可
# file: 会拷贝一份隔离副本，之后解压目录被移动/删除也不影响已装版本（link: 不能挪目录）
```

> `link:` 安装后**不能移动或重命名该目录**；移动了要重新 `add` 一次。若提示已安装，先 `dsh plugin --profile <profile> remove @local/dsh-memory-plus` 再添加。

## 4. 生效方式

| 场景 | 需要做什么 |
|---|---|
| 首次安装 | 通常热生效；没看到页签就**完全退出应用后重开**（含系统托盘） |
| 命令行 `dsh web` | 重启 `dsh web`，浏览器 `Ctrl+F5` |
| 已装情况下换目录/换版本 | 见 §7 升级 |
| 只改了 `lib/**`、`index.js` | `plugin_manager` 关一次再开一次，无需重启应用 |
| 改了 `client.js` | 同上，然后**刷新页面** |

## 5. 安装后验证

### 5.1 界面上

1. 任意会话的顶部页签多出 **光忆**（排在「对话」「轨迹」「统计」右侧）。
2. 首次打开可能出现一屏**首启向导**：三个开关（主动召回 / 静默沉淀 / 提醒），随便选「开始使用」或「保持默认」即可。
3. 「光忆 → 概览」应显示两个根目录与各层条数；「参数」页顶层只有「总开关」与「存储位置」，其余分组（`unattended` 无人值守、规则注入、召回、自动沉淀、写入门禁、提醒、关系发现、上下文交接、技能、导入、界面、卫生）点进去是子页，每行带悬停说明。
4. 在会话里输入 `/memory`，应返回状态（双根、各层条数、最近一次行为）。

### 5.2 磁盘上（最硬的判据）

光忆在首次激活时就会在全局根写审计轨迹：

| 文件 | 说明 |
|---|---|
| `~/.dsh-memory/_meta/activation.log` | 末尾应有一对新的 `apply:enter` / `apply:exit`（无 `apply:start-failed`） |
| `~/.dsh-memory/_meta/routes.log` | 应出现 `start:exit` 与 `stage:view-rpc ok` |
| `~/.dsh-memory/_meta/wizard.json` | 向导完成后会生成 |

```powershell
Get-Content "$env:USERPROFILE\.dsh-memory\_meta\activation.log" -Tail 4
Get-Content "$env:USERPROFILE\.dsh-memory\_meta\routes.log" -Tail 4
```

`~` 在 Windows 上是 `C:\Users\<你>`。

### 5.3 功能自测（约一分钟）

1. 在任意会话说一句需要记住的偏好，例如「以后这个仓库的提交信息用中文，前缀用 `feat:`/`fix:`」。
2. 等本轮结束；沉淀在 `agent/turn-end` 之后异步进行，跑完再输入 `/memory`，对应层的条数应增加。
3. 开一个新会话问「这个仓库的提交规范是什么」——不主动调用任何工具，回答里应带出刚才那条。
4. `/memory why` 会给出上一次召回的评分构成；`/memory audit <id>` 给出证据链。
5. 想看召回是否进了上下文：回答上方折叠的上下文行会显示「记忆召回 N 条」（`ui.recallBadges`）。

## 6. 数据放在哪里 / 怎么卸载与回滚

**数据与本插件解耦**：卸载插件不会删除任何记忆文件，重装后原数据原样可读。

| 根 | 位置 | 内容 |
|---|---|---|
| 全局根 | `~/.dsh-memory/` | 用户规则、跨项目日志、技能、提醒、交接笔记、导入候选、`_meta/` 审计 |
| 项目根 | `<项目>/.dsh-memory/` | 项目规则、项目笔记、项目日志、`index/`（派生缓存，可删） |

三个可选操作，按需选择：

```text
停止使用但保留数据 ：关掉插件开关（或 enabled=false），或卸载插件
彻底移除插件       ：plugin_manager remove_bundle @local/dsh-memory-plus
连数据一起删除     ：在上一行之后，手动删除 ~/.dsh-memory/ 与各项目的 .dsh-memory/
```

> 上面三种操作**只做一种**：界面操作与命令行 `remove` 对 profile 依赖是同一件事，重复执行会让 profile 被改动两次。
> 删除数据前可用 `/memory export` 导出可移植层（默认按 `hygiene.redactOnExport` 脱敏）到 `_meta/export/<时间戳>/`。

## 7. 升级 / 换版本 / 回滚

1. 先确认当前版本：`plugin_manager` 的 `list_bundles` 里 `@local/dsh-memory-plus` 的 `version` 与 `source`。
2. 解压新版本到**新目录**（不要原地覆盖，`link:` 安装正在使用的目录）。
3. 因为已安装同名包，直接再装会报 `already-installed`：先移除、再安装新目录。

   ```text
   plugin_manager remove_bundle   @local/dsh-memory-plus
   plugin_manager install_bundle  link:<新目录绝对路径>
   ```

4. 若返回 `restart-required`，完全退出应用后重开（替换已安装的包必须重启，才会加载新的 JavaScript 模块）。
5. 回滚：把第 3 步的新目录换成旧版本目录，重复一遍。
6. 用 `list_bundles` 复核 `version` 与 `source` 已指向新目录。

> 换目录后建议重新打开一次「光忆」页签并 `Ctrl+F5`，确认版式与参数页是新版本。客户端 bundle 是页面加载那一刻建立的，不刷新可能还跑着旧代码。

## 8. 故障排查

| 现象 | 先看什么 | 处理 |
|---|---|---|
| 页签里没有「光忆」 | `~/.dsh-memory/_meta/activation.log` 有没有新的 `apply:enter` | 没有 → 插件没有激活：检查 `list_bundles` 里是否已在 `dsh.profile.bundles`，装的是否是**桌面端在读的 profile** |
| 激活了但没有页签 | `~/.dsh-memory/_meta/index-inject.jsonl` 的 `clientRev` | 客户端 bundle 没被页面加载：完全重启应用并 `Ctrl+F5`。仍不行请把该文件最后一行（含 `clientRev`、`origin`）反馈 |
| 面板提示「显示的是快照」 | `routes.log` 里有没有 `stage:view-rpc ok` | 正常情况下桌面窗口走 `/memory-plus.rpc`，不需要浏览器。仍显示快照说明这层通道没答上：先看 `stage:view-rpc`，再点面板上的「刷新」重试 |
| 参数页保存失败 | `routes.log` 的 `stage:view-rpc ok`；是否被非 loopback 访问 | 写配置同样走 `/memory-plus.rpc`，**不需要**换到浏览器。仍失败时把面板上的报错原文和 `routes.log` 最后几行一起反馈 |
| 概览页 404 / 面板报 `Failed to fetch` | `routes.log` 是否缺少 `start:exit` / `stage:view-rpc ok` | 路由没注册成功：多半是 `apply()` 中途抛错，看 `activation.log` 的 `apply:start-failed` 行 |
| `apply:start-failed` 出现 | 报错文本 | 先确认插件目录完整（§2.1 五项检查）；把该行原文连同版本号反馈 |
| 安装报「找不到 pnpm」 | 宿主安装器实际调用的 pnpm 路径与版本 | 先记录该路径与版本再反馈（常见于终端 PATH 与宿主环境不一致），不要盲目全局安装或重装插件 |
| 安装报 `already-installed` | `list_bundles` 的来源与版本 | 按 §7 第 3 步先移除再安装 |
| 安装报 `profile "desktop" is managed exclusively by the Electron application` | 用的是 `dsh plugin --profile desktop` | 桌面版请改走 §3.1 的 `plugin_manager`；命令行入口只用于 `web` 等非桌面 profile |
| 安装报「未知插件 / 无法解析依赖」 | 插件目录是否含 `node_modules` | **正常情况**：光忆的运行时依赖（`@deepseek-ai/schemastery`）由 DSH 自带，不需要插件自带 `node_modules`；`pnpm install` 只用于跑测试 |
| 沉淀似乎没发生 | `~/.dsh-memory/_meta/distill.jsonl`（`distill-fallback.jsonl` 也出现则表示走了降级） | 沉淀依赖 `ctx.subagents` 的 `spawn` provider；profile 缺该 provider 时按设计降级为规则抽取（置信度更低）。正常 profile 自带该 provider |
| 召回一条都没有 | 参数页 `recall.minScore` / `minLexical`；`/memory why` | 阈值过高会一条都不召；先用默认值，或临时把 `minScore` 调低验证链路 |
| 卡片上显示的是英文名「Memory Plus」 | 界面语言 | 插件卡片按 `locale/zh.json` 显示「光忆」，切换成中文界面后即为中文 |
| 会话打不开、报 `failed to project session` | 是否由旧版本写入过 `text: null` 的召回通知 | 该修复工具不在发行包里。发行包用户下载后运行：`Invoke-WebRequest "https://raw.githubusercontent.com/TsingYiTechnology/dsh-memory-plus/v0.1.0/tools/repair-null-notice.mjs" -OutFile "$env:TEMP\repair-null-notice.mjs"`，然后 `node "$env:TEMP\repair-null-notice.mjs"`（先 dry run，确认后加 `--apply`）；有源码就在仓库根跑 `node tools/repair-null-notice.mjs` |

### 收集故障信息时请附带

- DSH 版本（桌面端：关于/设置页；命令行：`dsh --version`）、操作系统
- 当前 profile（桌面端为 `desktop`）与 `list_bundles` 里本插件的 `version` / `source`
- 安装入口（桌面 / 浏览器 / 命令行）与执行的 spec
- 插件目录绝对路径，以及 `Test-Path "<插件目录>\package.json"` 的结果（用来判断 `package/` 有没有搬平）
- `activation.log`、`routes.log` 的尾部各 5 行与最早的一条底层错误原文
- **公开前脱敏**：删除 API key、cookie、个人目录用户名与无关会话内容

## 9. 已知限制（安装前值得知道）

以下是 v0.1.0 **按设计如此**、不是安装故障的行为：

- **检索是基于字面的**（BM25 + 中文 bigram）。换了说法但没有共同字词的内容召回不到；语义召回尚未实现。
- **写配置需要浏览器**打开同一个 DSH 地址；桌面窗口可读、可用命令行与工具写，但参数页保存会提示去浏览器。
- **面板不实时刷新**：每次打开渲染一份快照，存储变化后需重新打开页签。
- **没有保护字段与冲突裁决**：自动维护不会区分「可动」与「不可动」的结论。
- **多工作区并发写未加锁**：两个会话同时写同一项目的笔记可能互相覆盖（概率低，但存在）。

完整清单和优先级见 [`docs/GAPS.md`](docs/GAPS.md)。
