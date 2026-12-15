# 双开硬隔离与 WSL 副后端生命周期

## 启动前 `realpath` 同步锁死

- [`Underscode.ts`](../../../apps/desktop/src/app/Underscode.ts) 在打开任何 Electron profile 或服务端状态库之前同步执行路径锁死（尚不存在的子目录向上追溯最近已存在祖先取 `realpathSync.native`）。
- 只要 `T3CODE_HOME` 或 `T3CODE_USER_DATA_DIR` 解析后命中 `.t3` 或任何官方 `t3code*` / `T3 Code (*)` 目录（含父子包含关系、junction/symlink 指向，或服务端目录与 Electron 目录互相包含），进程立即抛错退出（fail-closed）。
- 启动锁同时强制注入独立 AUMID/应用名、禁用官方自动更新、禁用 `t3` CLI 覆盖安装、跳过官方 V1 LocalStorage 扫描，且**绝不改写 `APPDATA`**，防止污染编码代理子进程与系统工具链。

## WSL Home 三重封死

- Windows 侧 `T3CODE_HOME` 与 WSL login shell 返回的默认路径在双开场景下不可信，不能直接传给 WSL 后端。
- [`DesktopBackendConfiguration.ts`](../../../apps/desktop/src/backend/DesktopBackendConfiguration.ts) 与 [`DesktopWslEnvironment.ts`](../../../apps/desktop/src/wsl/DesktopWslEnvironment.ts) 在运行时解压（`prepareRuntime`）、旧包清理（`pruneRuntimes`）与启动引导（`DesktopBackendBootstrap.t3Home`）三处统一锁定该 WSL 用户的 `~/.underscode`（或经无软链及当前 UID 校验的 `T3CODE_WSL_HOME`）。路径校验不通过时直接拒绝拉起 WSL 后端，绝不回退 `~/.t3`。

## Secondary WSL 空闲退出码 `79` 与 Primary 豁免

- [`desktopIdleShutdown.ts`](../../../apps/server/src/desktopIdleShutdown.ts) 采用「宁忙勿杀」保守判定：只要存在任一 WebSocket 连接、`mayBeLive` 线程/子智能体、打开的终端、预览、设备会话、启用中的定时任务或远程暴露/隧道，即重置空闲计时；连续空闲满阈值后以 `SERVER_EXIT_CODE_IDLE_SHUTDOWN = 79` 走完整 finalizer 优雅退出。
- [`DesktopBackendManager.ts`](../../../apps/desktop/src/backend/DesktopBackendManager.ts) 强制剥离 primary 后端的 `T3CODE_DESKTOP_IDLE_SHUTDOWN_MS`，确保主后端在桌面打开期间常驻；仅当 secondary WSL 以退出码 `79` 退出时将其置为空闲挂起态（不触发崩溃自动重启），待前端访问 `wsl:*` 环境时经异步 IPC `ensureLocalEnvironmentRunning` 按需唤醒。
- 整个生命周期只管理 `underscode` 自身启动的 backend PID，严禁调用 `wsl --terminate`、`pkill t3` 或修改 distro 级服务。
