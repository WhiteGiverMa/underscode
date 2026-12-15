# 日常维护与常见排障

## 打包报 `@electron/get` `SHASUMS256.txt` TLS 断连

- **原因**：即使本地已缓存 Electron zip，`@electron/get` 校验 `SHASUMS256.txt` 时仍硬编码绕过缓存强制联网；且依赖树未装 `global-agent`，`HTTPS_PROXY` / `ELECTRON_GET_USE_PROXY` 会被静默忽略并直连 GitHub 超时。
- **处理**：打包前显式指定镜像环境变量（见 [构建手册](./build-and-packaging.md#步骤-bwindows-隔离目录打包) 中的 `ELECTRON_MIRROR` 与 `ELECTRON_CUSTOM_DIR`）。

## Windows 下 `vp` 参数被截断、跑错目录或 `TS377141` 刷屏

- **参数被拆或管道报错**：`vp.cmd` 经 `cmd.exe` 二次解析时会截断含空格或 `|` 的 `-t "a|b"` 参数；统一改用 `node G:/dev/t3ux/scripts/vp-run.mjs --cwd <dir> <vp-args...>`。
- **Web 测试找不到项目**：跑 `apps/web` 的 `--project unit` 或 `--project browser` 时，`--cwd` 必须传 `<worktree>/apps/web`，不能在仓库根目录跑。

## Windows 测试 `FileSystem.symlink` `EPERM` 假红

- 在未开启 Windows 开发者模式或非管理员令牌下，少数依赖真实符号链接的测试（如 `AntigravityAdapter.test.ts` 中的 symlink 用例）会报 `EPERM`。确认未改动相关生产代码时按本机权限基线处理，不要为此改动业务路径逻辑。

## 多层分支 `merge --no-ff` 静默陷阱

- **同名 `switch case` 零冲突遮蔽**：两个分支在同一 `switch` 的不同位置新增同名 `case` 时，Git `ort` 会无冲突并列保留，靠前的分支静默吞掉靠后的分支。合栈后必须跑目标模块的定向单测与 `typecheck`。
- **展开过渡与即时滚动测试竞态**：折叠面板启用 `180ms` CSS Grid 高度过渡后，浏览器测试若在点击后 `0ms` 立即修改 `scrollTop`，会滚过尚未张开的 `0px` 容器并触发虚拟列表错误回锚；测试需等待展开高度稳定后再滚动。

## 实机调试安全红线

- **线上与本地运行库只读**：官方 `C:\Users\A1337\.t3\userdata`、`/home/celestia/.t3` 以及正在运行的 `G:\dev\t3ux\runtime\t3-home\userdata` 一律只读（需要跑开发服测真实数据时，只复制 `statev2.sqlite` 到临时目录，绝不软链或直连读写）。
- **禁止按模式通杀进程**：禁止执行 `pkill`、`taskkill /IM node.exe` 或 `wsl --terminate`；本机同时运行官方 T3、双开 `underscode` 与网关服务，只允许关停当前任务自己记录的 PID。
