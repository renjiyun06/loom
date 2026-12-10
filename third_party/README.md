# 第三方源码

Loom 通过 Git 子树管理这个目录中的上游项目。普通克隆即可取得源码。

| 目录 | 上游仓库 | 首次导入的提交 |
| --- | --- | --- |
| `worldmonitor/` | [koala73/worldmonitor](https://github.com/koala73/worldmonitor) | `403ff9b5fee7d496f4ecc4c3a2e3fffea5b87d66` |

在 Loom 仓库根目录，从升级分支执行以下命令，将 World Monitor 更新到上游指定的标签或分支。

```text
git subtree pull --prefix=third_party/worldmonitor --squash https://github.com/koala73/worldmonitor.git <上游标签或分支>
```

每次同步的确切上游提交记录在 Git 提交信息的 `git-subtree-split` 字段中。子树保留上游的许可证及署名文件。
