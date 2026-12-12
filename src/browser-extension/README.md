# 织境会话扩展

在 Loom 仓库运行 `src/browser-extension/build.ps1`。脚本读取 `config/web.local.json`，生成本机加载目录 `runtime/browser-extension` 和分发包 `runtime/loom-browser-extension.zip`。

在运行 Loom 的电脑上，可以把 `extensionLoopbackPort` 设为 1024 到 65535 之间的空闲端口，例如 `18443`。重启 Loom 网页服务、重新构建并加载扩展后，本机面板直连 `http://127.0.0.1:18443`。这个 HTTP 端口只绑定本机回环地址，保留登录校验。扩展只允许嵌入指定地址，不申请其他本机站点的访问权限。端口不可用时面板等待重试，不会自动转到公网。

分发包始终使用 HTTPS，优先选择 `publicOrigin`，未设置时使用 `listenAddress` 和 `port`。未设置 `extensionLoopbackPort` 时，本机加载目录也使用这个 HTTPS 入口。各入口共用 Loom 账号和聊天记录。首次切换到新地址需重新登录，原地址保存的文字草稿和上次选中的会话不会自动迁移。

在 Edge 的 `edge://extensions` 中开启开发人员模式，选择「加载解压缩的扩展」，打开生成的目录。分发到其他电脑时解压 ZIP，选择解压后的目录。点击「织境会话」图标即可在工具栏下方展开聊天面板。点击原网页或按 Esc 可收起。

面板显示当前 Loom 实例的 `?view=extension-chat`，与 Business 共用会话栏和输入区。修改扩展后重新构建，在 Edge 扩展管理页点击「重新加载」。

下拉面板的目标尺寸为 600 × 600 像素，实际高度受屏幕可用空间限制。点击后先显示本地面板，等本地页面加载完成再打开会话页。网页直接请求上次使用的会话，收到消息、登录提示或连接错误后通知扩展显示内容。连接等待超过 8 秒时可点「重新连接」。

扩展页面和 `/extension-chat/` 下的脚本、样式及图标由浏览器私有缓存 5 分钟，消息和画板数据仍由网页实时请求。排查实际连接地址时，查看构建目录中 `popup.html` 的 `data-src`。
