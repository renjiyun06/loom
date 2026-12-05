---
name: browser-harness
description: "在 Loom 中用官方 Browser Harness 操作当前命名会话的 Chrome，或连接 Business 卡片指定的标签页。适用于浏览器导航、点击、输入和读取动态页面。"
---

# Browser Harness

先用 `runtime_eval` 读取 `loomSessionId`。把该标识传给 Loom 的本机入口，每次操作从标准输入传入 Harness 的 Python 代码。Loom 的会话浏览器程序负责分配端口、登记用户目录和启动 Chrome，Harness 通过登记的地址附加到该实例。命令退出后保留浏览器。需要查看分配结果时使用 `LoomSessionBrowsers list`。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
'print(page_info())' | node D:\Loom\src\tools\loom-browser.mjs main
```

将示例中的 `main` 换为实际会话标识。用 `list_tabs()` 查看标签页，用 `switch_tab(target_id)` 选定已有页面，用 `new_tab(url)` 打开新页面。任务需要用户接手时保留同一窗口。关闭任务浏览器前，按该次调用的清理约定核对归属，加 `--existing` 只连接已打开的实例。

用户指的是 Business 卡片时，在会话标识后加 `--business`，还可传业务标签页 ID。入口为本次操作绑定卡片标签，结束时释放连接。业务标签页通过卡片原有入口增减。共享 Chrome 的生命周期由卡片管理。

完整 Python 操作参考可用 `D:\Loom\workspace\.tools\browser-harness\Scripts\browser-harness.exe skill` 查看。工作区安装见 [安装说明](references/install.md)，浏览器连接示例见 [工具技能与能力发现](../../../04-工具技能与能力发现.md#直连业务浏览器)。
