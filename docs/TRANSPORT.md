# 光忆面板的取数通道

页面在两种宿主里运行，行为不同，必须同时支持：

| 宿主 | 页面 origin | `/api` 能否直连 |
|---|---|---|
| 浏览器标签 | `http://127.0.0.1:<port>` | **能**。与 `/connect` 下发的 cookie 同源 |
| 桌面应用窗口 | `dsh-app://app/` | **不能**。见下 |

## 桌面窗口为什么取不到数

`/connect?token=…` 校验令牌后签发名为 `dsh-auth-<authority>` 的 cookie，再 `302` 重定向到
**`./api/remote.mux`**，其中 `./` 是**当前 origin**。

桌面窗口的页面 origin 是 `dsh-app://app/`，而请求要发往 `http://127.0.0.1:<port>`，属于**跨站**。
Electron 不会为跨站请求附带 localhost 的会话 cookie，鉴权失败返回 **401**；而 401 响应
**不带头部 CORS**，浏览器因此只能报 `Failed to fetch`——连状态码都读不到。

这不是本插件能修的问题：服务端补 CORS 头也没用，因为请求根本没带上凭据。

## 因此采用两条路

**读：Host 注入快照。** `webserver/index-inject` 是同步事件，插件把概览数据和参数列表
作为 `global` 行写进文档（`__GY_MEMORY_SNAPSHOT__`）。数据在后台每 30 秒重建一次，
注入时直接取缓存。客户端先走 HTTP，失败则回退到快照，并在界面顶部说明当前显示的是快照。

**写：仍需 HTTP。** 桌面窗口里保存会提示「请在浏览器中打开同一地址修改」，而不是抛出裸错误。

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
| `test/client-urls.mjs` | 每处 fetch 都走 `apiUrl()`；不接受无端口 origin |
| `test/transport.mjs` | 单路径单注册、GET/POST 分流、CORS 回显、注册函数返回列表、快照注入与回退 |
