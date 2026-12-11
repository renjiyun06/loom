# 织境会话扩展

在 Loom 仓库运行 `src/browser-extension/build.ps1`。脚本读取本机网页配置，优先使用已配置的公开 HTTPS 入口，并生成可直接加载的 `runtime/browser-extension` 和可分发的 `runtime/loom-browser-extension.zip`。

在 Edge 的 `edge://extensions` 中开启开发人员模式，选择「加载解压缩的扩展」，打开生成的目录。按 **Alt+Shift+L** 或点击扩展的工具栏图标，即可从当前网页唤起聊天窗口。快捷键可在 `edge://extensions/shortcuts` 中调整。

聊天窗口打开 Loom 的 `?view=extension-chat` 视图。多会话顶栏和聊天输入区与 Business 共用，网页更新后刷新窗口即可生效。修改扩展启动代码后，重新构建并在 Edge 的扩展管理页点击「重新加载」。
