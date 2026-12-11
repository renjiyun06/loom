# 织境会话扩展

在 Loom 仓库运行 `src/browser-extension/build.ps1`。脚本读取本机网页配置，优先使用已配置的公开 HTTPS 入口，并生成可直接加载的 `runtime/browser-extension` 和可分发的 `runtime/loom-browser-extension.zip`。

在 Edge 的 `edge://extensions` 中开启开发人员模式，选择「加载解压缩的扩展」，打开生成的目录。分发到其他电脑时解压 ZIP，选择解压后的目录。点击「织境会话」图标即可在工具栏下方展开聊天面板。点击原网页或按 Esc 可收起。

面板显示当前 Loom 实例的 `?view=extension-chat`，与 Business 共用会话栏和输入区。扩展只申请配置的 Loom 站点访问权限。修改扩展后重新构建，在 Edge 扩展管理页点击「重新加载」。
