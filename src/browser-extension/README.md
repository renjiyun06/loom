# 织境会话扩展

在 Loom 仓库运行 `src/browser-extension/build.ps1`。脚本读取 `config/web.local.json`，生成本机加载目录 `runtime/browser-extension` 和分发包 `runtime/loom-browser-extension.zip`。

在运行 Loom 的电脑上，可以把 `extensionLoopbackPort` 设为 1024 到 65535 之间的空闲端口，例如 `18443`。重启 Loom 网页服务、重新构建并加载扩展后，本机面板直连 `http://127.0.0.1:18443`。这个 HTTP 端口只绑定本机回环地址，保留登录校验。扩展只允许嵌入指定地址，不申请其他本机站点的访问权限。端口不可用时面板等待重试，不会自动转到公网。

分发包始终使用 HTTPS，优先选择 `publicOrigin`，未设置时使用 `listenAddress` 和 `port`。未设置 `extensionLoopbackPort` 时，本机加载目录也使用这个 HTTPS 入口。各入口共用 Loom 账号和聊天记录。首次切换到新地址需重新登录，原地址保存的文字草稿和上次选中的会话不会自动迁移。

在 Edge 的 `edge://extensions` 中开启开发人员模式，选择「加载解压缩的扩展」，打开生成的目录。分发到其他电脑时解压 ZIP，选择解压后的目录。

在普通 HTTP 或 HTTPS 网页上点击「织境会话」图标，聊天浮在当前页右上角，宽度最多 600 像素，高度最多 680 像素。面板会盖住一部分网页，保留原排版，不另开窗口。点网页、按 Esc、切换应用或再次点击图标都不会收起。点面板右上角的「×」关闭。

每个标签页独立。切到其他标签再回来，原面板仍在。刷新同源网页时自动恢复面板和文字草稿。换到其他网站后需再点图标。Edge 设置页、新标签页和扩展商店等受保护页面无法显示面板。

扩展通过 `activeTab` 和 `scripting` 在用户点击过的页面上放置手动弹出层。只在 `storage.session` 记住打开面板的标签页和源，关闭时清除。网页只能嵌入 `popup.html`，聊天界面需要扩展在当前标签页发出的一次性凭据才能启动。聊天在独立的扩展源内运行，网页拿不到输入框和消息。

弹窗录音同时取决于浏览器的麦克风授权和所在网页的 `Permissions-Policy`。Loom 聊天主页只为自身、本机加载版和分发版的织境扩展开放麦克风。更新网页服务后，已打开的聊天页需要刷新一次。若某个网站禁止嵌入的面板录音，可回到 Loom 聊天页录音，无需给这个网站新增权限。

面板打包网页端的聊天界面，与 Business 共用会话栏和输入区。调整桌面排版时，`workspace/design-system/tokens.json` 中的 `alwaysSelector` 使这些设置也应用于窄窗口下的扩展。修改界面或扩展后重新构建，在 Edge 扩展管理页点击「重新加载」。

工具栏图标上的数字表示正在工作的对话会话数。统计范围为 `config/chat-entries.json` 登记的全部对话入口，只计入状态为 `running` 的会话。最近会话栏的显示数量不影响统计。没有会话在工作时隐藏角标，未登录或连接中断时显示「?」。

扩展的后台页面一直嵌入指定的织境站点，用于接收数量变化和转交面板的数据请求。登录令牌只由该站点读取和保存。首次打开时，面板会从原来的扩展登录环境读取上次使用的会话和文字草稿。排查实际连接地址时，查看构建目录中 `badge.html` 的 `data-src`。

角标使用浅灰底和深灰字，按字形的实际边界居中。工作时数字与原色 Logo 一起绘制为多种分辨率的工具栏图标，空闲时恢复完整 Logo。可通过图标的悬停提示核对数量。

构建后在仓库根目录运行 `runtime/node/node.exe tests/desktop/check-extension-overlay.mjs` 和 `runtime/node/node.exe tests/desktop/check-extension-badge.mjs`。两项测试都使用独立的 Edge 配置，不需要登录真实账号。
