# 在 Loom 工作区安装 Browser Harness

从 PowerShell 创建工作区专用的 Python 环境，再通过 PyPI 安装 CLI。以下命令重建当前验证过的版本。

```powershell
$browserEnv = 'D:\Loom\workspace\.tools\browser-harness'
uv venv --python 3.12 $browserEnv
uv pip install --index-url https://pypi.org/simple --python "$browserEnv\Scripts\python.exe" 'browser-harness==0.1.15'
& "$browserEnv\Scripts\browser-harness.exe" --version
```

[上游 v0.1.15](https://github.com/browser-use/browser-harness/tree/v0.1.15) 的 Python 操作说明随包提供。Loom 的技能入口、会话目录选择和 Business 标签页连接保存在这个仓库中。升级时确认 PyPI 的稳定版本，更新已有工作区环境内的包，并验证会话隔离及 Business 卡片。
