# 光忆面板的取数通道

页面在两种宿主里运行，行为不同，必须同时支持：

| 宿主 | 页面 origin | `/api` 能否直连 | `/memory-plus.rpc` |
|---|---|---|---|
| 浏览器标签 | `http://127.0.0.1:<port>` | **能**。与 `/connect` 下发的 cookie 同源 | 能 |
| 桌面应用窗口 | `dsh-app://app/` | **不能**。见下 | **能**（令牌认证，不依赖 cookie） |

## 桌面窗口为什么取不到数

`/connect?token=…` 校验令牌后签发名为 `dsh-auth-<authority>` 的 cookie，再 `302` 重定向到
**`./api/remote.mux`**，其中 `./` 是**当前 origin**。

桌面窗口的页面 origin 是 `dsh-app://app/`，而请求要发往 `http://127.0.0.1:<port>`，属于**跨站**。
Electron 不会为跨站请求附带 localhost 的会话 cookie，鉴权失败返回 **401**；而 401 响应
**不带头部 CORS**，浏览器因此只能报 `Failed to fetch`——连状态码都读不到。

这不是共享 `/api` 通道能修的问题：服务端补 CORS 头也没用，因为请求根本没带上凭据。

## 因此采用三层通道

页面优先用第一条能答的通道，失败才降级到下一条：

| 顺序 | 通道 | 两个宿主都能用 | 说明 |
|---|---|---|---|
| 1 | `/memory-plus.rpc` | **能** | 本插件自己注册的通道，见下 |
| 2 | `/api/memory-plus.*` | 仅浏览器标签 | 共享 carrier 通道，需要会话 cookie |
| 3 | `__GY_MEMORY_SNAPSHOT__` | 仅桌面窗口兜底 | Host 渲染时注入的副本，有延迟 |

### 第 1 层：`/memory-plus.rpc`

注册在 web server 上、刻意放在 `/api` 之外（避免被 carrier 路由遮蔽）。它**不用会话 cookie**，
因此绕开了上面整段跨站问题：

- **认证**：随机令牌，持久化在 `<global>/_meta/rpc-token`。插件重启不会换令牌，所以已打开的页面
  在条目重启后仍然可用。令牌在 `index-inject` 时作为 `__GY_MEMORY_RPC__` 注入页面。
- **CORS**：回显请求的 `origin`，并 `vary: origin`。鉴权失败也带 CORS 头，页面能读到状态码而不是
  只看到 `Failed to fetch`。
- **不触发预检**：读是 GET（令牌走 query），写是 POST 且用 `text/plain` 正文 —— 属于简单请求，
  桌面 origin 不需要协商预检。
- **对端限制**：只接受 loopback，非 loopback 一律 403。能读到页面的人就能拿到令牌，所以没有更多保护。
- **动作**：`overview` / `settings` / `set` / `wizard` / `wizard-complete`。

读和写都走这一层，**桌面窗口里不需要再打开浏览器修改参数**。

### 第 3 层：注入快照什么时候还会用上

只有第 1、2 层都失败时才会显示快照，此时界面会明确说明“下面是注入的快照”。

快照由 `webserver/index-inject` 同步写进文档，数据来自后台每 30 秒重建一次的缓存。为了不让它长期
落后于实际状态，同时：

- 客户端每 30 秒自动重新拉取一次（窗口隐藏时跳过）。
- 点面板上的「刷新」会带上 `refresh=1`，Host 在返回实时数据的同时**同步重建注入快照**。打开面板
  本身不带这个参数，避免每次打开都做一次全量扫描。

## 三个曾经的坑（都有测试守着）

1. **注册必须发生在插件自己的 fiber 上。**
   `HostConnectionService.registerFetchRoute()` 把真正的插入放在 `owner.effect(...)` 里，
   `owner` 是读取该服务的 Context。放在 `ctx.inject([...], scope => …)` 回调里注册，
   该作用域活不过这次调用，effect 从不执行，`register()` 却不报错——路由被静默丢弃。

2. **一条路径只能注册一次。**
   注册表按路径去重，`/settings` 若分成 GET、POST 两条会抛
   `exact Fetch route ... is already registered`，而异常会中止整个注册块，
   导致**所有**路由消失。正确做法是一个注册、在 handler 内按 `request.method` 分发。

3. **激活抛错会连带销毁已注册的路由。**
   `apply()` 抛错时 Cordis 丢弃插件 fiber，teardown 会执行 `owner.effect` 的清理函数——
   把刚注册的路由删掉。所以每个可选功能（样式注入、自动沉淀、快照）都必须独立 try/catch：
   一个功能坏掉只能降级它自己。

第 3 条是排查中最久的：日志显示注册成功，实际随后被自己清理，请求一律 404。

## 相关测试

| 测试 | 守住什么 |
|---|---|
| `test/activate.mjs` | 激活必须跑到 `start:exit`；某阶段抛错时路由仍在 |
| `test/module-shape.mjs` | Host 半不出现 `require`（ES module 里会直接崩溃） |
| `test/client-urls.mjs` | 每处 fetch 都走 `apiUrl()`；不接受无端口 origin；自动刷新与 `refresh=1` 的接线 |
| `test/rpc-route.mjs` | 令牌门、CORS 回显、loopback 限制、动作分发、`refresh=1` 重建快照且失败不影响本次读取 |
| `test/transport.mjs` | 单路径单注册、GET/POST 分流、CORS 回显、注册函数返回列表、快照注入与回退 |
