# 光忆面板的取数通道

页面在两种宿主里运行，取数方式不同：

| 宿主 | 页面 origin | 能否直接用 `/api` |
|---|---|---|
| 浏览器 | `http://127.0.0.1:<port>` | 能。与 `/connect` 下发的 cookie 同源 |
| 桌面应用窗口 | `dsh-app://app/` | **不能**。见下 |

## 桌面窗口为什么取不到数

DSH 的浏览器鉴权是这样建立会话的：

1. `GET /connect?token=<进程令牌>` 校验令牌，签发名为 `dsh-auth-<authority>` 的 cookie
2. `302` 重定向到 **`./api/remote.mux`**，其中 `./` 是**当前 origin**

桌面窗口的 `./` 是 `dsh-app://app/`，而实际请求要发往 `http://127.0.0.1:<port>`。cookie 的 authority
和请求的 authority 对不上，`authenticate()` 直接返回 `undefined`，共享 `/api` 通道回 **401**。

`writeUnauthorized()` 写的是纯文本 401，**不带任何 CORS 响应头**。浏览器的跨源规则因此只能报
`Failed to fetch`——连状态码都看不到。这就是"读取失败：Failed to fetch"的来源。

**这不是本插件的问题。** 同一个窗口里「对话」「统计」等其他页签同样取不到数据，它们走的是同一条通道。

## 本插件做的三件事

都不是根因修复，但每一条本身都是必须的：

1. **绝对 URL**（`apiUrl()`）：页面 origin 不等于 HTTP 监听地址时，相对路径会被应用协议吞掉。
2. **显式端口**：`hasUsablePort()` 拒绝无端口的 loopback——那等于 80 端口。
3. **CORS 回显**（`#corsEcho()`）：即使鉴权通过，路由自身的响应也必须带
   `access-control-allow-origin`，否则浏览器仍然拒绝。

## 验证方式

需要在**真实浏览器**里打开 `http://127.0.0.1:<port>/?token=<进程令牌>`。此时页面 origin 与 cookie
authority 一致，鉴权正常建立，所有页签都能取数。

进程令牌是每次启动随机生成、只存在内存里的，插件可以通过
`ctx.connection.authenticatedUrl(baseUrl)` 拼出带令牌的完整地址。

## 相关测试

| 测试 | 守住什么 |
|---|---|
| `test/client-urls.mjs` | 每处 fetch 都走 `apiUrl()`；路由常量不重复 `/api` |
| `test/transport.mjs` | 每条路由响应都带 CORS 回显；handler 必须接 `request` |
| `test/module-shape.mjs` | Host 半不出现 `require`（ES module 里会直接崩溃） |
| `test/activate.mjs` | `apply()` 真的能在最小 context 里跑完 |
