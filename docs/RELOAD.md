# 改完代码怎么生效

不用重启应用。分两步，第二步只有一行：

| 改了什么 | 生效方式 |
|---|---|
| `lib/**`、`index.js`（Host 半） | 重启插件条目 → 立即生效 |
| `client.js`、`lib/panel-css.js`（客户端） | 重启插件条目 → **刷新页面** → 生效 |
| `docs/**`、`test/**` | 不需要任何动作 |

## 为什么这样够

Cordis 的 Loader 把 ESM 模块缓存在进程里，但**插件条目重启会重新 import**。
`dsh-client-modules` 的文档也写明：每个 `internal/plugin`（fiber 销毁/构建）都会把对应条目
标脏，随后的一次协调**重新读取包清单与 bundle 元数据**，所以条目重启后客户端资源会带上新的
内容版本号（`rev`）。页面每次加载都按新的 `rev` 取包，因此**刷新即可**。

只有「应用重启」才需要的情况：改动了 `package.json`、`cordis.patch.yml`，或更换了安装方式。

## 重启插件条目

`plugin_manager` 的 `set_plugin` 关一次再开一次即可，无需退出应用：

```
plugin_manager set_plugin include:memory-plus enabled=false
plugin_manager set_plugin include:memory-plus enabled=true
```

判据写在磁盘上，不用猜：

- `~/.dsh-memory/_meta/activation.log` 增加一对新的 `apply:enter` / `apply:exit`
- `~/.dsh-memory/_meta/routes.log` 出现 `start:exit` 与 `stage:view-rpc ok`
- `~/.dsh-memory/_meta/index-inject.jsonl` 的 `clientRev` 字段 = 页面实际加载的客户端版本

`scripts/reload-check.mjs` 会打印最后几次激活的时间和当前 `client.js` 的哈希，用来确认
「插件真的重新加载了」，以及页面刷新后拿到的版本是否变了。

## 注意

页面不会自己重新拉取 bundle：已经在内存里的模块表是页面加载那一刻建立的。所以客户端改动
**必须刷新一次**；Host 改动不需要。
