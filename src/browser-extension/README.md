# Loom 会话扩展

在 Loom 仓库运行 `src/browser-extension/build.ps1`。脚本读取 `config/web.local.json`，生成本机加载目录 `runtime/browser-extension` 和分发包 `runtime/loom-browser-extension.zip`。

在运行 Loom 的电脑上，可以把 `extensionLoopbackPort` 设为 1024 到 65535 之间的空闲端口，例如 `18443`。重启 Loom 网页服务、重新构建并加载扩展后，本机面板直连 `http://127.0.0.1:18443`。这个 HTTP 端口只绑定本机回环地址，保留登录校验。扩展只允许嵌入指定地址，不申请其他本机站点的访问权限。端口不可用时面板等待重试，不会自动转到公网。

分发包始终使用 HTTPS，优先选择 `publicOrigin`，未设置时使用 `listenAddress` 和 `port`。未设置 `extensionLoopbackPort` 时，本机加载目录也使用这个 HTTPS 入口。各入口共用 Loom 账号和聊天记录。首次切换到新地址需重新登录，原地址保存的文字草稿和上次选中的会话不会自动迁移。

在 Edge 的 `edge://extensions` 中开启开发人员模式，选择「加载解压缩的扩展」，打开生成的目录。分发到其他电脑时解压 ZIP，选择解压后的目录。

点击工具栏的「Loom 会话」图标，直接打开 Edge 右侧栏。打开和关闭对当前窗口生效。切换标签页、新建标签页、换网站或关闭最初的网页时，仍显示同一个面板。

侧边栏沿用手机端的消息区、活动抽屉、输入区和会话菜单。点击输入框左下角的会话名切换会话，菜单底部可打开会话设置或重置模型上下文。录音需允许扩展使用麦克风。点击 Edge 顶部的「×」关闭面板。关闭后保留文字草稿，未发送的附件需重新选择。

扩展通过窗口级的 `sidePanel.open` 打开私有页面 `sidepanel.html`，无需新建标签页或在网页中注入脚本。修改聊天界面或扩展后重新构建，在 Edge 扩展管理页点击「重新加载」。

工具栏图标上的数字表示正在工作的对话会话数。统计范围为 `config/chat-entries.json` 登记的全部对话入口，只计入状态为 `running` 的会话。最近会话栏的显示数量不影响统计。没有会话在工作时隐藏角标，未登录或连接中断时显示「?」。

扩展的后台页面一直嵌入指定的织境站点，用于接收数量变化和转交面板的数据请求。登录令牌只由该站点读取和保存。首次打开时，面板会从原来的扩展登录环境读取上次使用的会话和文字草稿。排查实际连接地址时，查看构建目录中 `badge.html` 的 `data-src`。

角标使用浅灰底和深灰字，按字形的实际边界居中。工作时数字与原色 Logo 一起绘制为多种分辨率的工具栏图标，空闲时恢复完整 Logo。可通过图标的悬停提示核对数量。

构建后在仓库根目录运行 `runtime/node/node.exe tests/desktop/check-extension-overlay.mjs` 和 `runtime/node/node.exe tests/desktop/check-extension-badge.mjs`。两项测试都使用独立的 Edge 配置，不需要登录真实账号。
